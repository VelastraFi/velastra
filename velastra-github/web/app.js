import { createPublicClient, createWalletClient, custom, http, parseAbi, parseUnits, formatUnits, BaseError } from "viem";
import { xLayer } from "viem/chains";
import pools from "./pools.json";
import deployment from "./deployment.json";
import { SHAPES, buildBins, holdings, priceAt } from "./math.js";
import { VELA, findToken, loadPool, loadToken } from "./tokens.js";
import { NPM, collectCalls, feeCalls, npmAbi, sumFees, withdrawCalls, withdrawMins } from "./uniswap.js";

const WOKB = "0xe538905cf8410324e03a5a23c1c177a474d59b2b";
const LOCAL = import.meta.env.DEV && deployment.local && ["127.0.0.1", "localhost"].includes(location.hostname);
// Until there's a public deployment the app is view-only outside this computer: the local contract's address means nothing
// on X Layer, and anyone could put their own contract there. Nothing may be approved or sent to it.
const VIEW_ONLY = deployment.local && !LOCAL;
const LOCAL_WALLET = "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266"; // public test account of the local node
const client = createPublicClient({ chain: xLayer, batch: { multicall: true }, ccipRead: false, transport: http(LOCAL ? `${location.origin}/rpc` : undefined), pollingInterval: 500 });
const poolAbi = parseAbi(["function slot0() view returns (uint160,int24,uint16,uint16,uint16,uint8,bool)"]);
const erc = parseAbi(["function balanceOf(address) view returns (uint256)", "function allowance(address,address) view returns (uint256)", "function approve(address,uint256) returns (bool)"]);
const npm = { address: NPM, abi: npmAbi };
const ladder = { address: deployment.ladder, abi: deployment.abi };

const view = document.querySelector("#view"), walletBtn = document.querySelector("#wallet");
let account = null, wallet = null, stats = null, routeId = 0;

// ------------------------------------------------------------ helpers
/** Bar heights are set from script, not with style="", so the site can forbid inline styles. */
const size = (root) => root.querySelectorAll("[data-h]").forEach((e) => (e.style.height = `${e.dataset.h}%`));
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const same = (a, b) => a.toLowerCase() === b.toLowerCase();
const isOkb = (t) => same(t.address, WOKB);
const sym = (t) => (isOkb(t) ? "OKB" : t.symbol);
const num = (x) => (x === 0 ? "0" : Math.abs(x) < 1e-6 ? "<0.000001" : x.toLocaleString("en-US", { maximumSignificantDigits: x >= 1000 ? 6 : 5 }));
const usd = (x) => (x == null || Number.isNaN(x) ? "–" : "$" + x.toLocaleString("en-US", { notation: "compact", maximumFractionDigits: 1 }));
const STABLE = /^(USDC|USDG|USDT|USD₮0)$/;
// Show prices the way people quote them: stablecoins last, then OKB.
const rank = (t) => (!t.custom && STABLE.test(t.symbol) ? 2 : isOkb(t) ? 1 : 0); // an added token can call itself USDC
const flipped = (p) => rank(p.token0) > rank(p.token1);
const base = (p) => (flipped(p) ? p.token1 : p.token0), quote = (p) => (flipped(p) ? p.token0 : p.token1);
const shown = (tick, p) => (flipped(p) ? 1 / priceAt(tick, p) : priceAt(tick, p));
const name = (p) => `${sym(base(p))}/${sym(quote(p))}`;
/** Very small prices are quoted per million, which is easier to read than a row of zeros. */
const lot = (p, tick) => (shown(tick, p) < 1e-4 ? 1e6 : 1);
const unit = (p, tick) => (lot(p, tick) > 1 ? `1M ${sym(base(p))}` : sym(base(p)));
/** Dollars per coin a pool is quoted in: 1 for a stablecoin, or OKB's price in its main pool. */
const dollars = async (t) => (!t.custom && STABLE.test(t.symbol) ? 1 : isOkb(t) ? shown(Number((await slot0(pools[0]))[1]), pools[0]) : null);
const addrLink = (a) => `<a href="https://www.oklink.com/x-layer/token/${a}" target="_blank" rel="noopener noreferrer">${a}</a>`;
const listed = (p) => !p.token0.custom && !p.token1.custom;
const extra = new Map(); // pools opened through a pasted token, by lowercase address
const slot0 = (p) => client.readContract({ address: p.address, abi: poolAbi, functionName: "slot0" });
let toastTimer;
function toast(m) { const t = document.querySelector("#toast"); t.textContent = m; t.classList.add("on"); clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove("on"), 5000); }
const REASONS = { PriceMoved: "The price moved. Check the new price and try again.", Expired: "This took too long to confirm. Try again.", UnsupportedToken: "This token takes a cut on transfers, which ladders can't support.", "Price slippage check": "The price moved, so you'd receive less than shown. Try again.", "Transaction too old": "This took too long to confirm. Try again.", "Not approved": "This wallet no longer owns these positions." };
const rejected = (e) => e?.code === 4001 || (e instanceof BaseError && e.walk((x) => x.code === 4001)?.code === 4001);
function explain(e) {
  if (rejected(e)) return "You cancelled the request in your wallet.";
  if (e?.code === -32002) return "Your wallet already has a request waiting. Open it to continue.";
  if (e instanceof BaseError) {
    const r = e.walk((x) => x.data?.errorName)?.data?.errorName;
    if (r) return REASONS[r] ?? `The contract refused this (${r}).`;
    const said = e.walk((x) => x.reason)?.reason; if (REASONS[said]) return REASONS[said];
    return e.shortMessage;
  }
  return e.message;
}
async function send(req) {
  if (VIEW_ONLY) throw new Error("Velastra isn't open yet.");
  await useXLayer();
  const { request } = await client.simulateContract({ account, ...req });
  const hash = await wallet.writeContract(request);
  const r = await client.waitForTransactionReceipt({ hash });
  if (r.status !== "success") throw new Error("The transaction failed on-chain. Nothing was deposited or withdrawn.");
  return r;
}
async function deadline() { const b = await client.getBlock(); return BigInt(Math.max(Number(b.timestamp), Math.floor(Date.now() / 1000)) + 1200); }

// ------------------------------------------------------------ wallet
let listening = false;
async function useXLayer() {
  if (LOCAL || (await wallet.getChainId()) === xLayer.id) return;
  const no = new Error("Switch your wallet to X Layer to continue.");
  try { await wallet.switchChain({ id: xLayer.id }); }
  catch (e) { if (rejected(e)) throw no; try { await wallet.addChain({ chain: xLayer }); } catch { throw no; } }
  if ((await wallet.getChainId()) !== xLayer.id) throw no;
}
let chosen = null;
async function connect() {
  if (VIEW_ONLY) return toast("Velastra isn't open yet. You can look around without a wallet.");
  if (LOCAL) {
    // The local copy shares X Layer's chain id, so a real wallet could sign for mainnet by mistake. Test account only.
    account = LOCAL_WALLET; wallet = createWalletClient({ account, chain: xLayer, transport: http(`${location.origin}/rpc`) });
  } else {
    const p = window.okxwallet ?? window.ethereum;
    if (!p) return toast("No wallet found. Install OKX Wallet, then reload this page.");
    [account] = await p.request({ method: "eth_requestAccounts" });
    wallet = createWalletClient({ account, chain: xLayer, transport: custom(p) });
    if (!listening) { p.on?.("accountsChanged", ([a]) => { account = a ?? null; label(); route(); }); listening = true; }
    await useXLayer().catch((e) => toast(explain(e)));
  }
  label(); route();
}
const label = () => { walletBtn.textContent = account ? `${LOCAL ? "Test wallet " : ""}${account.slice(0, 6)}…${account.slice(-4)}` : LOCAL ? "Use test wallet" : "Connect wallet"; };
walletBtn.onclick = () => !account && connect().catch((e) => toast(explain(e)));

// ------------------------------------------------------------ pools
async function loadStats() {
  if (stats) return stats;
  const r = await fetch(`https://api.geckoterminal.com/api/v2/networks/x-layer/pools/multi/${pools.map((p) => p.address).join(",")}`);
  if (!r.ok) throw new Error("stats");
  stats = Object.fromEntries((await r.json()).data.map((d) => [d.attributes.address.toLowerCase(), { tvl: +d.attributes.reserve_in_usd, vol: +d.attributes.volume_usd.h24 }]));
  return stats;
}
async function poolsView(id) {
  const rows = (s) => pools.map((p) => ({ p, ...(s?.[p.address.toLowerCase()] ?? {}) })).sort((a, b) => (b.vol ?? 0) - (a.vol ?? 0)).map(({ p, tvl, vol }) => {
    const daily = tvl ? (vol * p.fee) / 1e6 / tvl : null;
    return `<tr><td><a href="#/pool/${p.address}"><b>${esc(name(p))}</b></a><span class="fee">${p.fee / 1e4}%</span></td><td>${usd(tvl)}</td><td>${usd(vol)}</td><td>${daily == null ? "–" : (daily * 100).toFixed(daily < 0.001 ? 3 : 2) + "%"}</td><td><a class="btn quiet" href="#/pool/${p.address}" aria-label="Build a ladder in ${esc(name(p))}">Build</a></td></tr>`;
  }).join("");
  const draw = (s, msg = "") => { const typed = view.querySelector("#token")?.value ?? "", focused = document.activeElement?.id === "token";
    view.innerHTML = `<h1>Pools</h1><p class="sub">Uniswap v3 pools on X Layer, by 24-hour volume. Pick one and shape your liquidity.</p>
    <form class="find" id="find"><label for="token">Use any token</label><input id="token" type="text" autocomplete="off" spellcheck="false" placeholder="Token address, 0x…" value="${esc(typed)}"><button class="btn">Find pools</button><p class="hint">Or try <a href="#/token/${VELA}">Velastra’s own token</a>.</p></form>${msg}<div class="scroll"><table><thead><tr><th>Pool</th><th>Liquidity</th><th>Volume 24h</th><th title="Yesterday's fees divided by liquidity. Not a forecast.">Fees / liquidity 24h</th><th></th></tr></thead><tbody>${rows(s)}</tbody></table></div>`;
    if (focused) view.querySelector("#token").focus();
    view.querySelector("#find").onsubmit = (e) => { e.preventDefault(); const a = view.querySelector("#token").value.trim(); if (a) location.hash = `#/token/${encodeURIComponent(a)}`; }; };
  draw(stats);
  try { const s = await loadStats(); if (id === routeId) draw(s); } catch { if (id === routeId) draw(null, `<p class="hint err">Market stats aren't available right now. You can still open a pool.</p>`); }
}

// ------------------------------------------------------------ any token
async function tokenView(id, address) {
  view.innerHTML = `<h1>Token</h1><p class="sub">Looking for its pools on X Layer…</p>`;
  let r;
  try { r = await findToken(client, decodeURIComponent(address)); }
  catch (e) { if (id !== routeId) return; view.innerHTML = `<h1>Token not found</h1><p class="sub"></p><a class="btn" href="#/pools">Back to pools</a>`; view.querySelector(".sub").textContent = explain(e); return; }
  if (id !== routeId) return;
  if (r.preview) return poolView(id, null, r);
  const { token: t, tax } = r, link = addrLink(t.address);
  const warn = `${t.custom ? "Anyone can create a token with any name, so check that this is the address you expect." : ""}${tax ? ` It has a trading tax of ${tax.buy}% on buys and ${tax.sell}% on sells.` : ""}`;
  const head = `<h1>${esc(sym(t))}</h1><p class="sub addr">${link}<br>${warn}</p>`;
  if (!r.pools.length) { view.innerHTML = `${head}<div class="empty">This token has no Uniswap v3 pool with OKB, USDC, USD₮0 or USDG, which Velastra needs to build a range. Pools on other versions of Uniswap aren't supported.<br><a class="btn" href="#/pools">Back to pools</a></div>`; return; }
  for (const { pool } of r.pools) extra.set(pool.address.toLowerCase(), pool);
  view.innerHTML = `${head}<div class="scroll"><table><thead><tr><th>Pool</th><th title="How much of the paired coin the pool holds. In a shallow pool, small trades move the price a lot.">In the pool</th><th></th></tr></thead><tbody>${r.pools.map(({ pool, quote: q, depth }) => `<tr><td><a href="#/pool/${pool.address}"><b>${esc(name(pool))}</b></a><span class="fee">${pool.fee / 1e4}%</span></td><td>${num(depth)} ${esc(sym(q))}</td><td><a class="btn quiet" href="#/pool/${pool.address}" aria-label="Build a ladder in ${esc(name(pool))}, ${pool.fee / 1e4}% fee">Build</a></td></tr>`).join("")}</tbody></table></div>`;
}
/** A pool from the list, one found through a pasted token, or one read from its address (a shared link). */
async function findPool(address) {
  const p = pools.find((x) => same(x.address, address)) ?? extra.get(address.toLowerCase()); if (p || !/^0x[0-9a-f]{40}$/i.test(address)) return p;
  const get = (n, t) => client.readContract({ address, abi: parseAbi([`function ${n}() view returns (${t})`]), functionName: n });
  const got = await Promise.all([get("token0", "address"), get("token1", "address"), get("fee", "uint24")]).catch(() => null); if (!got) return null;
  const real = await loadPool(client, await loadToken(client, got[0]), await loadToken(client, got[1]), got[2]); // the factory decides, not the contract at this address
  if (!real || !same(real.address, address) || !real.tickSpacing) return null;
  extra.set(address.toLowerCase(), real); return real;
}

// ------------------------------------------------------------ build
async function poolView(id, address, launched) {
  const pool = launched?.preview ?? (await findPool(address)); if (id !== routeId) return;
  if (!pool) { location.hash = "#/pools"; return; }
  view.innerHTML = `<h1>${esc(name(pool))}</h1><p class="sub">Loading the current price…</p>`;
  const wide = pool.token0.custom || pool.token1.custom; // new tokens move far more than OKB does
  const coins = [pool.token0, pool.token1];
  // Connecting or switching wallet redraws the page: keep what was chosen for this pool.
  if (chosen?.at !== pool.address) chosen = { at: pool.address, st: { side: wide ? (pool.token0.custom ? 0 : 1) : isOkb(pool.token0) ? 0 : 1, percent: wide ? 100 : 10, count: 15, shape: "curve", text: "" } };
  const st = chosen.st;
  let [sqrtP, tick] = pool.preview ? [0n, pool.tick] : await slot0(pool); tick = Number(tick);
  const rate = wide && base(pool).custom && base(pool).supply ? await dollars(quote(pool)).catch(() => null) : null; // for market value
  const times = lot(pool, tick), per = unit(pool, tick), at = (t) => shown(t, pool) * times;
  let balance = null;
  const readBalance = async () => { if (!account) return null; const t = coins[st.side]; return isOkb(t) ? client.getBalance({ address: account }) : client.readContract({ address: t.address, abi: erc, functionName: "balanceOf", args: [account] }); };
  if (id !== routeId) return;
  view.innerHTML = `<h1>${esc(name(pool))}</h1><p class="sub">${pool.preview ? "Launch price now" : `${pool.fee / 1e4}% fee. Current price`} <b id="price">${num(at(tick))}</b> ${esc(sym(quote(pool)))} per ${esc(per)}.</p>
  ${pool.preview ? `<p class="sub addr">This is a preview. ${esc(sym(launched.token))} is still on its VECT launch curve: it can't be moved between wallets yet, and it has no Uniswap v3 pool to hold a ladder.${launched.tax ? ` It also has a trading tax of ${launched.tax.buy}% on buys and ${launched.tax.sell}% on sells.` : ""}<br>${launched.token.address}</p>` : ""}
  ${!pool.preview && wide ? `<p class="sub addr" id="warn">${coins.filter((t) => t.custom).map((t) => `${esc(t.symbol)} isn't on Velastra's list: ${addrLink(t.address)}`).join("<br>")}<br>Anyone can create a token with any name. Check the address, and remember that it could become worthless or impossible to sell.</p>` : ""}
  <div class="build"><section aria-label="Ladder preview"><div class="chart" id="chart"></div><div class="axis" id="axis"></div><p class="hint gap" id="story"></p></section>
  <form class="panel" id="form">
    <fieldset><legend>Goal</legend><div class="seg goals" id="side">${[base(pool), quote(pool)].map((t, i) => `<button type="button" data-v="${coins.indexOf(t)}"><b>${i ? "Buy" : "Sell"} ${esc(sym(base(pool)))} as it ${i ? "falls" : "rises"}</b><span>Deposit ${esc(sym(t))}</span></button>`).join("")}</div></fieldset>
    <div><label for="amount">Amount <output id="bal"></output></label><input id="amount" type="text" inputmode="decimal" autocomplete="off" placeholder="0.0" value="${esc(st.text)}"></div>
    <fieldset><legend>Shape</legend><div class="seg" id="shape">${Object.entries(SHAPES).map(([k, s]) => `<button type="button" data-v="${k}">${s.label}</button>`).join("")}</div></fieldset>
    <div><label for="percent">Range <output id="po"></output></label><input id="percent" type="range" min="${wide ? 10 : 1}" max="${wide ? 900 : 60}" step="${wide ? 10 : 1}" value="${st.percent}"></div>
    <div><label for="count">Price bins <output id="co"></output></label><input id="count" type="range" min="1" max="40" value="${st.count}"></div>
    <button class="btn wide" id="go"></button><p class="hint" id="msg">Velastra charges nothing. Your positions go straight to your wallet, and closing them doesn't depend on Velastra.${LOCAL || VIEW_ONLY ? "" : " The contract that opens them hasn't been independently audited, so only deposit what you can afford to lose."}</p>
  </form></div>`;
  const $ = (s) => view.querySelector(s);
  const amount = () => { try { return /^\d*\.?\d+$|^\d+\.$/.test(st.text) ? parseUnits(st.text, coins[st.side].decimals) : 0n; } catch { return 0n; } };
  const bins = (a) => buildBins({ pool, tick, ...st, amount: a });
  function draw() {
    const w = bins(10n ** 18n), heights = w.map((b) => Number(b.amount0 + b.amount1)), max = Math.max(...heights);
    const edge = at(st.side === 0 ? w.at(-1).tickUpper : w.at(-1).tickLower), now = at(tick), up = edge > now;
    $("#chart").className = "chart" + (up ? "" : " rev"); $("#axis").className = "axis" + (up ? "" : " rev");
    $("#chart").innerHTML = `<span class="now"></span>${heights.map((s) => `<i data-h="${(s / max) * 100}"></i>`).join("")}`; size($("#chart"));
    $("#price").textContent = num(now); $("#axis").innerHTML = `<b>${num(now)} now</b><span>${num(edge)}</span>`;
    const from = sym(coins[st.side]), to = sym(coins[1 - st.side]);
    $("#story").textContent = `Your ${from} waits ${up ? "above" : "below"} the current price. As ${sym(base(pool))} ${up ? "rises" : "falls"} toward ${num(edge)}, it converts to ${to} and ${pool.preview ? "would earn" : "earns"} fees on trades inside the range. Outside the range it earns nothing.${rate ? ` ${sym(base(pool))}'s market value is about ${usd((now / times) * base(pool).supply * rate)} now and would be ${usd((edge / times) * base(pool).supply * rate)} at the end of the range.` : ""}`;
    for (const [sel, v] of [["#side", st.side], ["#shape", st.shape]]) view.querySelectorAll(`${sel} button`).forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.v === String(v))));
    $("#po").textContent = up ? `+${st.percent}%` : `−${Math.round((st.percent / (100 + st.percent)) * 100)}%`; $("#co").textContent = st.count;
    $("#bal").textContent = balance == null ? "" : `Balance ${num(+formatUnits(balance, coins[st.side].decimals))}`;
    const a = amount(), go = $("#go");
    if (pool.preview) { go.disabled = true; go.textContent = "Preview only"; return; }
    if (VIEW_ONLY) { go.disabled = true; go.textContent = "Not open yet"; return; }
    go.disabled = !!account && (a === 0n || (balance != null && a > balance));
    go.textContent = !account ? (LOCAL ? "Use test wallet" : "Connect wallet") : a === 0n ? "Enter an amount" : balance != null && a > balance ? `Not enough ${from}` : "Open ladder";
  }
  const refresh = async () => {
    if (pool.preview) return;
    const side = st.side, b = await readBalance().catch(() => null);
    if (id !== routeId || side !== st.side) return;
    balance = b; draw();
  };
  view.querySelectorAll("#side button").forEach((b) => (b.onclick = () => { st.side = +b.dataset.v; balance = null; draw(); refresh(); }));
  view.querySelectorAll("#shape button").forEach((b) => (b.onclick = () => { st.shape = b.dataset.v; draw(); }));
  $("#percent").oninput = (e) => { st.percent = +e.target.value; draw(); };
  $("#count").oninput = (e) => { st.count = +e.target.value; draw(); };
  $("#amount").oninput = (e) => { st.text = e.target.value.trim().replace(",", "."); draw(); };
  $("#form").onsubmit = async (ev) => {
    ev.preventDefault(); if (pool.preview) return;
    if (!account) return connect().catch((e) => toast(explain(e)));
    const go = $("#go"), msg = $("#msg"), t = coins[st.side], a = amount(), native = isOkb(t);
    go.disabled = true; msg.className = "hint";
    try {
      if (!native) {
        const ok = await client.readContract({ address: t.address, abi: erc, functionName: "allowance", args: [account, ladder.address] });
        if (ok < a) { go.textContent = `Approve ${sym(t)}…`; await send({ address: t.address, abi: erc, functionName: "approve", args: [ladder.address, a] }); }
      }
      go.textContent = "Opening ladder…";
      // Read the price again: an approval can take a while, and in a small pool anyone can push the price. Never open at one the user hasn't seen.
      const seen = tick; [sqrtP, tick] = await slot0(pool); tick = Number(tick);
      if (Math.abs(tick - seen) > 100) throw new Error(REASONS.PriceMoved);
      await send({ ...ladder, functionName: "open", value: native ? a : 0n, args: [{ token0: pool.token0.address, token1: pool.token1.address, fee: pool.fee, minSqrtPriceX96: (sqrtP * 9975n) / 10000n, maxSqrtPriceX96: (sqrtP * 10025n) / 10000n, deadline: await deadline(), bins: bins(a) }] });
      toast("Ladder opened"); location.hash = "#/portfolio";
    } catch (e) { msg.textContent = explain(e); msg.className = "hint err"; draw(); refresh(); }
  };
  draw(); refresh();
}

// ------------------------------------------------------------ portfolio
/** One ladder as it is now: the positions opened together that this wallet still owns. Null once they're all closed. */
async function loadLadder({ firstId, count }) {
  const ids = Array.from({ length: Number(count) }, (_, i) => firstId + BigInt(i));
  const got = await client.multicall({ contracts: ids.flatMap((t) => [{ ...npm, functionName: "ownerOf", args: [t] }, { ...npm, functionName: "positions", args: [t] }]) });
  // A closed position no longer exists, which Uniswap reports as an error. Any other failure must not look like an empty portfolio.
  const lost = got.find((r) => r.status === "failure" && !/nonexistent token|Invalid token ID/.test(r.error.message)); if (lost) throw lost.error;
  const ps = ids.flatMap((t, i) => { const [o, p] = [got[2 * i], got[2 * i + 1]]; return o.status === "success" && p.status === "success" && same(o.result, account) && (p.result[7] > 0n || p.result[10] > 0n || p.result[11] > 0n) ? [{ id: t, token0: p.result[2], token1: p.result[3], fee: p.result[4], lower: p.result[5], upper: p.result[6], liquidity: p.result[7] }] : []; });
  if (!ps.length) return null;
  const l = ps[0], pool = pools.find((p) => p.fee === l.fee && same(p.token0.address, l.token0) && same(p.token1.address, l.token1)) ?? (await loadPool(client, await loadToken(client, l.token0), await loadToken(client, l.token1), l.fee));
  if (!pool) return null;
  const [[sqrtP, tick], fees] = await Promise.all([slot0(pool), client.simulateContract({ account, ...npm, functionName: "multicall", args: [feeCalls(ps, account)] }).then((r) => sumFees(r.result))]);
  const each = ps.map((p) => holdings(p.liquidity, p.lower, p.upper, sqrtP, pool));
  const held = each.reduce((a, b) => [a[0] + b[0], a[1] + b[1]], [0, 0]), px = priceAt(Number(tick), pool);
  const bars = ps.map((p, i) => ({ lo: shown(p.lower, pool), v: each[i][0] * px + each[i][1], active: p.lower <= tick && tick < p.upper })).sort((a, b) => a.lo - b.lo);
  return { id: firstId, ps, pool, sqrtP, held, fees, bars, active: bars.some((b) => b.active) };
}
async function portfolioView(id) {
  const head = `<h1>Portfolio</h1><p class="sub">Your ladders on X Layer. The positions are in your wallet, and only you can collect from them or close them.</p>`;
  if (VIEW_ONLY) { view.innerHTML = `${head}<div class="empty">Velastra isn't open yet, so there are no ladders to show.<br><a class="btn" href="#/pools">Look at the pools</a></div>`; return; }
  if (!account) { view.innerHTML = `${head}<div class="empty">Connect a wallet to see your ladders.<br><button class="btn" id="c">${LOCAL ? "Use test wallet" : "Connect wallet"}</button></div>`; view.querySelector("#c").onclick = () => connect().catch((e) => toast(explain(e))); return; }
  view.innerHTML = `${head}<p class="hint">Loading your ladders…</p>`;
  const opened = await client.readContract({ ...ladder, functionName: "laddersOf", args: [account] });
  const list = (await Promise.all([...opened].reverse().map(loadLadder))).filter(Boolean);
  if (id !== routeId) return;
  if (!list.length) { view.innerHTML = `${head}<div class="empty">You have no open ladders.<br><a class="btn" href="#/pools">Choose a pool</a></div>`; return; }
  view.innerHTML = head + list.map((l) => {
    const t = [l.pool.token0, l.pool.token1], max = Math.max(...l.bars.map((b) => b.v)), pair = (a) => t.map((k, i) => `${num(a[i])} ${esc(sym(k))}`).join("<br>");
    const f = l.fees.map((x, i) => +formatUnits(x, t[i].decimals));
    return `<article class="card" data-id="${l.id}"><div><h2>${esc(name(l.pool))}</h2><span class="hint">${l.active ? "In range, earning fees" : "Out of range, not earning"}</span><div class="mini" aria-hidden="true">${l.bars.map((b) => `<i class="${b.active ? "done" : ""}" data-h="${Math.max(4, (b.v / max) * 100)}"></i>`).join("")}</div></div>
    <dl><dt>Holdings</dt><dd>${pair(l.held)}</dd></dl><dl><dt>Fees earned</dt><dd>${pair(f)}</dd></dl>
    <div class="acts"><button class="btn quiet" data-a="collect" ${f[0] + f[1] === 0 ? "disabled" : ""}>Collect fees</button><button class="btn quiet" data-a="half">Withdraw half</button><button class="btn quiet" data-a="all">Close</button></div>${!listed(l.pool) && [l.pool.token0, l.pool.token1].some(isOkb) ? `<p class="hint exit">OKB from this ladder arrives as wrapped OKB (WOKB), because ${esc((l.pool.token0.custom ? l.pool.token0 : l.pool.token1).symbol)} isn't on Velastra's list.</p>` : ""}</article>`;
  }).join("");
  size(view);
  view.querySelectorAll(".card button").forEach((b) => (b.onclick = async () => {
    const l = list.find((x) => String(x.id) === b.closest(".card").dataset.id), a = b.dataset.a, text = b.textContent;
    b.closest(".card").querySelectorAll("button").forEach((x) => (x.disabled = true)); b.textContent = "Working…";
    try {
      const t = [l.pool.token0.address, l.pool.token1.address], unwrap = listed(l.pool), bps = a === "half" ? 5000 : 10000;
      const calls = a === "collect" ? collectCalls(l.ps, t, account, unwrap) : withdrawCalls(l.ps, t, account, bps, withdrawMins(l.ps, l.sqrtP, l.pool, bps), await deadline(), unwrap);
      await send({ ...npm, functionName: "multicall", args: [calls] });
      toast({ collect: "Fees collected", half: "Half withdrawn", all: "Ladder closed" }[a]);
    } catch (e) { toast(explain(e)); b.textContent = text; }
    if (id === routeId) route();
  }));
}

// ------------------------------------------------------------ router
async function route() {
  const id = ++routeId, [, page = "pools", arg] = location.hash.split("/");
  document.querySelectorAll("nav a").forEach((a) => (a.hash === `#/${page === "portfolio" ? page : "pools"}` ? a.setAttribute("aria-current", "page") : a.removeAttribute("aria-current")));
  try { await (page === "portfolio" ? portfolioView(id) : page === "pool" ? poolView(id, arg ?? "") : page === "token" ? tokenView(id, arg ?? "") : poolsView(id)); }
  catch (e) { console.error(e); if (id === routeId) { view.innerHTML = `<h1>Couldn't load this page</h1><p class="sub"></p><button class="btn" id="r">Try again</button>`; view.querySelector(".sub").textContent = explain(e); view.querySelector("#r").onclick = route; } }
}
if (LOCAL) { const n = document.querySelector("#notice"); n.textContent = "Local test copy of X Layer. No real funds. Contract not audited."; n.hidden = false; }
window.addEventListener("hashchange", () => { chosen = null; route(); view.focus({ preventScroll: true }); scrollTo(0, 0); });
label(); route();
