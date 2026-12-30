// Drives the real release build, with its security headers, in headless Chrome with a simulated wallet. Needs npm run node (8545), a local
// deploy, and npm run deploy:page (5195). First without a public contract, then with the local one standing in for it.
// Every call the page makes to X Layer's public RPC is rerouted to the local copy, so nothing here can reach mainnet.
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { build } from "vite";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";
import { createPublicClient, createWalletClient, encodeFunctionData, getAddress, http, parseAbi, parseEther } from "viem";
import { xLayer } from "viem/chains";
import { buildBins } from "../web/math.js";
import { NPM, npmAbi, withdrawCalls } from "../web/uniswap.js";

const RPC = xLayer.rpcUrls.default.http[0]; // what the app uses in public mode
const NODE = "http://127.0.0.1:8545", APP = "http://velastra.localhost:5185/", DEPLOY = "http://127.0.0.1:5195/";
const ME = "0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC", OTHER = "0x90F79bf6EB2c4f870365E785982E1f101E93b906"; // public Hardhat test accounts
const USDC = "0xB6CEceAB302E2E4948951eE7843FC24E92933061", WOKB = "0xe538905cf8410324e03A5A23C1c177a474D59b2b", ROUTER = "0x4f0c28f5926afda16bf2506d5d9e57ea190f9bca";
const POOL = "#/pool/0x9f73888fb725a3409548bc8d2e42365ac063e148";
const dep = JSON.parse(readFileSync(new URL("../web/deployment.json", import.meta.url)));
const chain = createPublicClient({ chain: xLayer, transport: http(NODE, { timeout: 150000 }) });
const erc = parseAbi(["function balanceOf(address) view returns (uint256)", "function allowance(address,address) view returns (uint256)"]);
const usdcOf = (a) => chain.readContract({ address: USDC, abi: erc, functionName: "balanceOf", args: [a] });
const allowance = () => chain.readContract({ address: USDC, abi: erc, functionName: "allowance", args: [ME, dep.ladder] });
const ask = (functionName, args) => chain.readContract({ address: dep.ladder, abi: dep.abi, functionName, args });
const held = (who = ME) => chain.readContract({ address: NPM, abi: erc, functionName: "balanceOf", args: [who] });
const idsOf = ({ firstId, count }) => Array.from({ length: Number(count) }, (_, i) => firstId + BigInt(i));
const liquidity = async (ids) => (await Promise.all(ids.map((id) => chain.readContract({ address: NPM, abi: npmAbi, functionName: "positions", args: [id] })))).map((p) => p[7]);
const nothingKept = async () => { assert.equal(await usdcOf(dep.ladder), 0n); assert.equal(await held(dep.ladder), 0n); assert.equal(await chain.getBalance({ address: dep.ladder }), 0n); };
const root = new URL("../", import.meta.url);
await build({ configFile: new URL("vite.config.js", root).pathname.replaceAll("%20", " "), logLevel: "error" });
await build({ configFile: new URL("vite.config.js", root).pathname.replaceAll("%20", " "), mode: "wallet-test", logLevel: "error" });
let site = "dist/";
// The two https-only rules are left out, because this test server is plain http on this computer.
const headers = Object.fromEntries(readFileSync(new URL("dist/_headers", root), "utf8").split("\n").slice(1).filter(Boolean).map((l) => l.trim().split(/: (.*)/s).slice(0, 2)).filter(([k]) => k !== "Strict-Transport-Security").map(([k, v]) => [k, v.replace("; upgrade-insecure-requests", "")]));
const TYPES = { html: "text/html", js: "text/javascript", css: "text/css", png: "image/png" };
const server = createServer((q, r) => { const p = q.url.split("?")[0] === "/" ? "index.html" : q.url.split("?")[0].slice(1); try { if (p.includes("..")) throw 0; const b = readFileSync(new URL(site + p, root)); r.writeHead(200, { ...headers, "content-type": TYPES[p.split(".").pop()] ?? "text/plain", "cache-control": "no-store" }).end(b); } catch { r.writeHead(404).end(); } }).listen(5185, "127.0.0.1");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// The simulated wallet. `W` is its state, changed by the test between steps.
const WALLET = `(() => { const W = window.W = { chain: "0x1", account: "${ME}", knows: true, refuseSwitch: false, refuseTx: false, log: [], sent: [], on: {} };
  const fail = (code, message) => { throw Object.assign(new Error(message), { code }); };
  window.okxwallet = { on: (e, f) => { (W.on[e] ??= []).push(f); }, async request({ method, params }) { W.log.push(method);
    if (method === "eth_requestAccounts" || method === "eth_accounts") return [W.account];
    if (method === "eth_chainId") return W.chain;
    if (method === "wallet_switchEthereumChain") { if (W.refuseSwitch) fail(4001, "User rejected"); if (!W.knows) fail(4902, "Unknown chain"); W.chain = params[0].chainId; return null; }
    if (method === "wallet_addEthereumChain") { W.added = params[0]; W.knows = true; W.chain = params[0].chainId; return null; }
    if (method === "eth_sendTransaction") { if (W.chain !== "0xc4") fail(-32000, "WRONG CHAIN"); if (W.refuseTx) fail(4001, "User rejected"); W.sent.push(params[0]); }
    const r = await (await fetch("${RPC}", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) })).json();
    if (r.error) fail(r.error.code, r.error.message); return r.result; } }; })()`;

const dir = mkdtempSync(join(tmpdir(), "vela-"));
const ch = spawn("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", ["--headless=new", "--remote-debugging-port=0", `--user-data-dir=${dir}`, "about:blank"]);
const wsUrl = await new Promise((ok, no) => { let s = ""; ch.stderr.on("data", (d) => { s += d; const m = s.match(/ws:\/\/\S+/); if (m) ok(m[0]); }); setTimeout(() => no(new Error("Chrome did not start")), 20000); });
const page = (await (await fetch(`http://127.0.0.1:${new URL(wsUrl).port}/json`)).json()).find((t) => t.type === "page");
const ws = new WebSocket(page.webSocketDebuggerUrl); await new Promise((r) => (ws.onopen = r));
let n = 0, rpcDown = false; const wait = new Map(), errors = [], escaped = [];
const cdp = (method, params = {}) => new Promise((ok, no) => { const id = ++n; wait.set(id, (m) => (m.error ? no(new Error(method + ": " + m.error.message)) : ok(m.result))); ws.send(JSON.stringify({ id, method, params })); });
const CORS = [{ name: "access-control-allow-origin", value: "*" }, { name: "access-control-allow-headers", value: "*" }, { name: "content-type", value: "application/json" }];
async function paused({ requestId, request }) {
  if (request.url.startsWith(RPC)) {
    if (rpcDown) return cdp("Fetch.failRequest", { requestId, errorReason: "ConnectionFailed" });
    if (request.method === "OPTIONS") return cdp("Fetch.fulfillRequest", { requestId, responseCode: 204, responseHeaders: CORS });
    const post = request.postData ?? (await cdp("Fetch.getRequestPostData", { requestId }).catch(() => ({}))).postData;
    const body = await (await fetch(NODE, { method: "POST", headers: { "content-type": "application/json" }, body: post })).text();
    return cdp("Fetch.fulfillRequest", { requestId, responseCode: 200, responseHeaders: CORS, body: Buffer.from(body).toString("base64") });
  }
  return cdp("Fetch.continueRequest", { requestId });
}
ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id) { wait.get(m.id)(m); wait.delete(m.id); }
  else if (m.method === "Fetch.requestPaused") paused(m.params).catch((x) => { if (!/Invalid InterceptionId/.test(x.message)) errors.push("intercept: " + x.message); });
  else if (m.method === "Runtime.exceptionThrown") errors.push(m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text);
  else if (m.method === "Log.entryAdded" && m.params.entry.source === "security") errors.push("blocked by the security rules: " + m.params.entry.text);
  else if (m.method === "Runtime.consoleAPICalled" && m.params.type === "error") errors.push(m.params.args.map((a) => a.description ?? a.value).join(" "));
  else if (m.method === "Network.responseReceived" && /rpc|xlayer|okx|drpc|ankr|publicnode/i.test(new URL(m.params.response.url).host) && m.params.response.remoteIPAddress) escaped.push(m.params.response.url); };
const js = async (expression) => { const r = await cdp("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true }); if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description); return r.result.value; };
const until = async (e, what = e, ms = 45000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await js(e).catch(() => false)) return; await sleep(100); } throw new Error(`Timed out: ${what}. Page says: ${await js("document.body.innerText.slice(0,900)")}`); };
const text = (s) => js(`document.querySelector(${JSON.stringify(s)})?.textContent ?? ""`);
const click = (s) => js(`document.querySelector(${JSON.stringify(s)}).click()`);
const type = (v) => js(`(()=>{const e=document.querySelector("#amount");e.value=${JSON.stringify(v)};e.dispatchEvent(new Event("input",{bubbles:true}))})()`);
const toast = (s) => until(`document.querySelector("#toast.on")?.textContent.includes(${JSON.stringify(s)})`, `toast "${s}"`);
const open = async (hash, state = {}) => { await cdp("Page.navigate", { url: "about:blank" }); await cdp("Page.navigate", { url: APP + hash }); await until(`!!window.W && document.querySelector("#view")?.children.length>0`); await js(`Object.assign(W, ${JSON.stringify(state)})`); };
const button = (s) => until(`document.querySelector("#go")?.textContent===${JSON.stringify(s)}`, `button "${s}"`);
const step = async (name, f) => { const t = Date.now(); await f(); console.log(`  ✔ ${name} (${Date.now() - t}ms)`); };

const snap = await chain.request({ method: "evm_snapshot" });
let failed = null;
try {
  // Give the simulated wallet some USDC on the local copy.
  const w = createWalletClient({ account: ME, chain: xLayer, transport: http(NODE, { timeout: 150000 }) });
  await chain.waitForTransactionReceipt({ hash: await w.writeContract({ address: ROUTER, abi: parseAbi(["function exactInputSingle((address,address,uint24,address,uint256,uint256,uint160)) payable returns (uint256)"]), functionName: "exactInputSingle", args: [[WOKB, USDC, 500, ME, parseEther("20"), 0n, 0n]], value: parseEther("20") }) });
  const start = await usdcOf(ME); assert(start > 1_000_000000n);

  // The local copy downloads pool data the first time it's touched, which is slower than the app is willing to wait.
  // Run the same deposit and withdrawal once here, then roll them back.
  const warm = await chain.request({ method: "evm_snapshot" }), t0 = Date.now(), go = async (r) => chain.waitForTransactionReceipt({ hash: await w.writeContract(r) });
  const pool = JSON.parse(readFileSync(new URL("../web/pools.json", import.meta.url)))[0], me = { address: dep.ladder, abi: dep.abi }, late = 4102444800n;
  const [price, tick] = await chain.readContract({ address: pool.address, abi: parseAbi(["function slot0() view returns (uint160,int24,uint16,uint16,uint16,uint8,bool)"]), functionName: "slot0" });
  await go({ address: USDC, abi: parseAbi(["function approve(address,uint256) returns (bool)"]), functionName: "approve", args: [dep.ladder, 300_000000n] });
  await go({ ...me, functionName: "open", args: [{ token0: pool.token0.address, token1: pool.token1.address, fee: pool.fee, minSqrtPriceX96: price - 1n, maxSqrtPriceX96: price + 1n, deadline: late, bins: buildBins({ pool, tick: Number(tick), side: 0, percent: 10, count: 15, shape: "curve", amount: 300_000000n }) }] });
  const first = idsOf((await ask("laddersOf", [ME])).at(-1)), warmL = await liquidity(first);
  await go({ address: NPM, abi: npmAbi, functionName: "multicall", args: [withdrawCalls(first.map((id, i) => ({ id, liquidity: warmL[i] })), [USDC, WOKB], ME, 10000, first.map(() => [0n, 0n]), late, true)] });
  await chain.request({ method: "evm_revert", params: [warm] }); console.log(`  (loaded pool data in ${Date.now() - t0}ms)`);

  // A hostile coin with a small pool of its own, at a price of 1 OKB.
  const evil = JSON.parse(readFileSync(new URL("../artifacts/contracts/test/Hostile.sol/EvilToken.json", import.meta.url))), EVIL = getAddress((await chain.waitForTransactionReceipt({ hash: await w.deployContract({ abi: evil.abi, bytecode: evil.bytecode }) })).contractAddress);
  const isFirst = BigInt(EVIL) < BigInt(WOKB), [token0, token1] = isFirst ? [EVIL, WOKB] : [WOKB, EVIL], Q96 = 2n ** 96n, E = parseEther;
  await go({ address: NPM, abi: parseAbi(["function createAndInitializePoolIfNecessary(address,address,uint24,uint160) payable returns (address)"]), functionName: "createAndInitializePoolIfNecessary", args: [token0, token1, 3000, Q96] });
  await go({ address: EVIL, abi: evil.abi, functionName: "approve", args: [dep.ladder, E("5")] });
  await go({ ...me, functionName: "open", value: E("5"), args: [{ token0, token1, fee: 3000, minSqrtPriceX96: 0n, maxSqrtPriceX96: Q96 * 2n, deadline: late, bins: [{ tickLower: -6000, tickUpper: 6000, amount0: E("5"), amount1: E("5") }] }] });
  { const id = idsOf((await ask("laddersOf", [ME])).at(-1))[0]; await go({ address: NPM, abi: parseAbi(["function transferFrom(address,address,uint256)"]), functionName: "transferFrom", args: [ME, "0x000000000000000000000000000000000000dEaD", id] }); } // out of the way of the portfolio steps

  { // Load this pool's data too: the same trades, deposit and close as the last steps, rolled back.
    const again = await chain.request({ method: "evm_snapshot" }), t1 = Date.now(), at = await chain.readContract({ address: "0x4B2ab38DBF28D31D467aA8993f6c2585981D6804", abi: parseAbi(["function getPool(address,address,uint24) view returns (address)"]), functionName: "getPool", args: [token0, token1, 3000] });
    const buy = (n) => go({ address: ROUTER, abi: parseAbi(["function exactInputSingle((address,address,uint24,address,uint256,uint256,uint160)) payable returns (uint256)"]), functionName: "exactInputSingle", args: [[WOKB, EVIL, 3000, ME, E(n), 0n, 0n]], value: E(n) });
    await buy("1"); const [, t] = await chain.readContract({ address: at, abi: parseAbi(["function slot0() view returns (uint160,int24,uint16,uint16,uint16,uint8,bool)"]), functionName: "slot0" });
    await go({ address: EVIL, abi: evil.abi, functionName: "approve", args: [dep.ladder, E("10")] });
    await go({ ...me, functionName: "open", args: [{ token0, token1, fee: 3000, minSqrtPriceX96: 0n, maxSqrtPriceX96: Q96 * 9n, deadline: late, bins: buildBins({ pool: { tickSpacing: 60 }, tick: Number(t), side: isFirst ? 0 : 1, percent: 100, count: 15, shape: "curve", amount: E("10") }) }] });
    await buy("6"); const ids = idsOf((await ask("laddersOf", [ME])).at(-1)), L = await liquidity(ids);
    await go({ address: NPM, abi: npmAbi, functionName: "multicall", args: [withdrawCalls(ids.map((id, i) => ({ id, liquidity: L[i] })), [token0, token1], ME, 10000, ids.map(() => [0n, 0n]), late, false)] });
    await chain.request({ method: "evm_revert", params: [again] }); console.log(`  (loaded the hostile coin's pool in ${Date.now() - t1}ms)`);
  }

  for (const d of ["Page", "Runtime", "Network", "Log"]) await cdp(d + ".enable");
  await cdp("Network.setCacheDisabled", { cacheDisabled: true });
  await cdp("Fetch.enable", { patterns: [{ urlPattern: RPC + "*" }] });
  await cdp("Page.addScriptToEvaluateOnNewDocument", { source: WALLET });

  await step("the release build draws its charts and holds no test address", async () => {
    await open(POOL); await until(`document.querySelectorAll("#chart i").length===15 && document.querySelector("#chart i").getBoundingClientRect().height>5`);
    const all = ["index.html", ...(await js(`[...document.querySelectorAll("script[src],link[href]")].map(e=>new URL(e.src||e.href).pathname.slice(1))`))].map((p) => readFileSync(new URL("dist/" + p, root), "latin1").toLowerCase()).join("");
    assert.equal(all.includes(dep.ladder.slice(2).toLowerCase()), false);
  });

  await step("the security rules stop injected scripts, outside connections and framing", async () => {
    await open(POOL); const seen = errors.length;
    assert.equal(await js(`(()=>{const s=document.createElement("script");s.textContent="window.injected=1";document.body.append(s);document.body.insertAdjacentHTML("beforeend",'<img src=x onerror="window.injected=1">');return new Promise(r=>setTimeout(()=>r(window.injected??0),300))})()`), 0);
    assert.equal(await js(`fetch("http://127.0.0.1:5195/").then(()=>"sent",()=>"blocked")`), "blocked");
    assert.match(headers["Content-Security-Policy"], /frame-ancestors 'none'/); await sleep(200);
    assert(errors.length > seen, "the attempts were not reported"); errors.length = seen; // these were on purpose
  });

  await step("without a public contract, nothing can be connected, approved or sent", async () => {
    await open(POOL); await button("Not open yet"); await type("5");
    assert.equal(await js(`document.querySelector("#go").disabled`), true);
    await click("#wallet"); await toast("isn't open yet");
    await js(`document.querySelector("#form").requestSubmit()`); await sleep(300);
    assert.deepEqual(await js("W.log"), []);
    await js(`location.hash="#/portfolio"`); await until(`document.querySelector("#view").innerText.includes("isn't open yet")`);
  });

  assert.deepEqual(escaped, [], "a request reached the real network"); // stop before any wallet step
  site = ".wallet-test/"; // from here on, the build that has a contract
  await step("refusing the network switch sends nothing and adds nothing", async () => {
    await open(POOL, { refuseSwitch: true }); await button("Connect wallet"); await click("#wallet"); await toast("Switch your wallet to X Layer");
    await button("Enter an amount"); await type("1"); await button("Open ladder"); await click("#go");
    await until(`document.querySelector("#msg").textContent.includes("Switch your wallet to X Layer")`);
    assert.deepEqual(await js("W.sent"), []); assert.equal(await js(`W.log.includes("wallet_addEthereumChain")`), false);
  });

  await step("a wallet that doesn't know X Layer gets it added", async () => {
    await open(POOL, { knows: false }); await click("#wallet"); await until(`W.chain==="0xc4"`);
    const a = await js("W.added"); assert.equal(a.chainId, "0xc4"); assert.equal(a.nativeCurrency.symbol, "OKB");
    await until(`document.querySelector("#wallet").textContent.startsWith("0x3C44")`);
  });

  await step("connecting keeps the range, bins, shape, goal and amount already chosen", async () => {
    await open(POOL); await until(`document.querySelectorAll("#chart i").length===15`); const set = (s, v) => js(`(()=>{const e=document.querySelector("${s}");e.value="${v}";e.dispatchEvent(new Event("input",{bubbles:true}))})()`);
    await js(`[...document.querySelectorAll("#side button")].find(b=>b.textContent.endsWith("Deposit USDC")).click()`); await click('#shape [data-v="even"]'); await set("#percent", 23); await set("#count", 31); await type("7");
    const now = () => js(`JSON.stringify([document.querySelector("#percent").value,document.querySelector("#count").value,document.querySelector("#amount").value,...["#side","#shape"].map(s=>document.querySelector(s+" [aria-pressed=true]").textContent),document.querySelectorAll("#chart i").length,document.querySelector("#po").textContent])`), before = await now();
    await click("#wallet"); await until(`document.querySelector("#wallet").textContent.startsWith("0x3C44") && document.querySelector("#bal").textContent.includes("Balance")`); assert.equal(await now(), before); assert(before.includes('"23","31","7"'), before);
  });

  await step("every listed pool can be opened", async () => {
    await js(`location.hash="#/pools"`); await until(`document.querySelectorAll("tbody tr").length===18`); assert.equal(await js(`document.querySelectorAll("tbody a.btn").length`), 18);
    const pools = JSON.parse(readFileSync(new URL("../web/pools.json", import.meta.url))), p = pools.find((x) => [x.token0, x.token1].some((t) => t.symbol === "xETH"));
    await js(`location.hash="#/pool/${p.address}"`); await button("Enter an amount"); assert.equal(await js(`!!document.querySelector("#warn")`), false);
  });

  await step("a pasted token shows its real pools, and a wrong address is refused", async () => {
    const pools = JSON.parse(readFileSync(new URL("../web/pools.json", import.meta.url))), p = pools.find((x) => [x.token0, x.token1].some((t) => t.symbol === "xETH")), t = [p.token0, p.token1].find((x) => x.symbol === "xETH");
    const look = async (a) => { await js(`location.hash="#/pools"`); await until(`!!document.querySelector("#find")`); await js(`(()=>{document.querySelector("#token").value=${JSON.stringify(a)};document.querySelector("#find").requestSubmit()})()`); };
    await look("<img src=x onerror=window.injected=1>"); await until(`document.querySelector("#view").innerText.includes("isn't a token address")`); assert.equal(await js("window.injected??0"), 0);
    await look(ME); await until(`document.querySelector("#view").innerText.includes("no token at that address")`);
    await look(t.address.toLowerCase()); await until(`!!document.querySelector('a.btn[href="#/pool/${p.address}" i]')`, "xETH pool found", 90000); assert(await js(`document.querySelector("#view").innerText.includes("Anyone can create a token")`));
    await js(`document.querySelector('a.btn[href="#/pool/${p.address}" i]').click()`); await button("Enter an amount");
  });

  await step("more than the balance can't be deposited", async () => {
    await js(`location.hash=${JSON.stringify(POOL)}`); await button("Enter an amount"); await js(`[...document.querySelectorAll("#side button")].find(b=>b.textContent.endsWith("Deposit USDC")).click()`);
    await until(`document.querySelector("#bal").textContent.includes("Balance")`); await type("99999999"); await button("Not enough USDC"); assert.equal(await js(`document.querySelector("#go").disabled`), true); await type("300"); await button("Open ladder");
  });

  await step("rejecting the request changes nothing", async () => {
    await js("W.refuseTx=true"); await click("#go"); await until(`document.querySelector("#msg").textContent.includes("You cancelled")`);
    assert.equal(await allowance(), 0n); assert.equal(await usdcOf(ME), start); await js("W.refuseTx=false");
  });

  await step("a USDC deposit approves exactly the amount, and the positions land in the user's own wallet", async () => {
    await button("Open ladder"); await click("#go"); await until(`location.hash==="#/portfolio" && !!document.querySelector(".card")`, "ladder in portfolio", 90000);
    const sent = await js("W.sent"); assert.equal(sent.length, 2);
    assert.equal(sent[0].to.toLowerCase(), USDC.toLowerCase()); assert.equal(BigInt("0x" + sent[0].data.slice(74)), 300_000000n);
    assert.equal(sent[1].to.toLowerCase(), dep.ladder.toLowerCase()); assert.equal(await allowance(), 0n);
    const used = start - (await usdcOf(ME)); assert(used > 299_999900n && used <= 300_000000n); assert.equal(await held(), 15n); await nothingKept();
    assert.match(await text(".card dd"), /(299\.99|300)\d* USDC/);
  });

  await step("switching accounts in the wallet shows that account's ladders only", async () => {
    const swap = (a) => js(`(W.account="${a}", W.on.accountsChanged.forEach(f=>f(["${a}"])), W.on.accountsChanged.length)`);
    await js(`location.hash="#/portfolio"`); await until(`!!document.querySelector(".card")`);
    assert.equal(await swap(OTHER), 1); await until(`document.querySelector("#view").innerText.includes("no open ladders")`);
    await swap(ME); await until(`!!document.querySelector(".card")`);
  });

  await step("if X Layer can't be reached, the portfolio says so instead of looking empty", async () => {
    rpcDown = true; await js("window.dispatchEvent(new Event('hashchange'))"); await until(`document.querySelector("#view").innerText.includes("Couldn't load this page")`); rpcDown = false;
    await click("#r"); await until(`!!document.querySelector(".card")`); errors.length = 0; // the failed loads were on purpose
  });

  await step("withdrawing half, then closing, goes to Uniswap only and returns the USDC", async () => {
    const ids = idsOf((await ask("laddersOf", [ME])).at(-1)), whole = await liquidity(ids); await js("W.sent.length=0");
    await click('.card [data-a="half"]'); await toast("Half withdrawn"); assert.deepEqual(await liquidity(ids), whole.map((x) => x - x / 2n)); const back = 300_000000n - (start - (await usdcOf(ME))); assert(back > 149_999000n && back <= 150_000000n, "half: " + back);
    await until(`/(149\\.99|150)\\d* USDC/.test(document.querySelector(".card dd")?.textContent)`); await click('.card [data-a="all"]'); await until(`document.querySelector("#view").innerText.includes("no open ladders")`, "ladder closed", 90000);
    const lost = start - (await usdcOf(ME)); assert(lost >= 0n && lost < 100n, `lost ${lost} units`); assert.equal(await held(), 0n);
    assert.deepEqual([...new Set((await js("W.sent")).map((x) => x.to.toLowerCase()))], [NPM.toLowerCase()]); console.log(`      USDC lost to rounding: ${Number(lost) / 1e6}`);
  });

  await step("an unlisted coin comes with a warning, and a price pushed during the approval stops the deposit", async () => {
    await js(`location.hash="#/token/${EVIL}"`); await until(`!!document.querySelector('a.btn[href^="#/pool/"]')`, "hostile coin's pool", 90000); await click('a.btn[href^="#/pool/"]'); await button("Enter an amount");
    assert((await text("#warn")).includes(EVIL)); await js(`[...document.querySelectorAll("#side button")].find(b=>b.textContent.endsWith("Deposit EVIL")).click()`); await until(`document.querySelector("#bal").textContent.includes("Balance")`); await type("10"); await button("Open ladder"); await js("W.sent.length=0");
    await go({ address: ROUTER, abi: parseAbi(["function exactInputSingle((address,address,uint24,address,uint256,uint256,uint160)) payable returns (uint256)"]), functionName: "exactInputSingle", args: [[WOKB, EVIL, 3000, ME, E("1"), 0n, 0n]], value: E("1") });
    await click("#go"); await until(`document.querySelector("#msg").textContent.includes("The price moved")`); assert.equal((await js("W.sent")).length, 1); assert.equal(await held(), 0n);
  });

  await step("a hostile coin can't take the OKB when its ladder is closed", async () => {
    await button("Open ladder"); await click("#go"); await until(`location.hash==="#/portfolio" && !!document.querySelector(".card")`, "hostile ladder", 90000); assert((await text(".card .exit")).includes("wrapped OKB")); await nothingKept();
    // Buy the coin so the ladder converts part of itself to OKB, then have the coin try to grab whatever OKB rests in Uniswap's contract.
    await go({ address: ROUTER, abi: parseAbi(["function exactInputSingle((address,address,uint24,address,uint256,uint256,uint160)) payable returns (uint256)"]), functionName: "exactInputSingle", args: [[WOKB, EVIL, 3000, ME, E("6"), 0n, 0n]], value: E("6") });
    const thief = "0x00000000000000000000000000000000badc0de1"; await go({ address: EVIL, abi: evil.abi, functionName: "arm", args: [[NPM], [encodeFunctionData({ abi: npmAbi, functionName: "unwrapWETH9", args: [1n, thief] })]] });
    const wokb = () => chain.readContract({ address: WOKB, abi: erc, functionName: "balanceOf", args: [ME] }), before = await wokb();
    await js("window.dispatchEvent(new Event('hashchange'))"); await until(`/[1-9]\\S* OKB/.test(document.querySelector(".card dd")?.textContent)`, "OKB in the ladder"); await click('.card [data-a="all"]'); await until(`document.querySelector("#view").innerText.includes("no open ladders")`, "closed", 90000);
    assert.equal(await chain.getBalance({ address: thief }), 0n); const got = (await wokb()) - before; assert(got > E("1"), "OKB back: " + got); assert.equal(await held(), 0n); console.log(`      wrapped OKB back: ${Number(got) / 1e18}`);
  });

  await step("the deploy page deploys a contract that passes the checker", async () => {
    await cdp("Page.navigate", { url: DEPLOY }); await until(`!!window.W && !!document.querySelector("#connect")?.onclick`); await js("W.chain='0xc4'"); await click("#connect"); await until(`!document.querySelector("#form").hidden`);
    const status = (s) => until(`document.querySelector("#status").textContent.includes("${s}")`, s, 90000);
    await click("#go"); await status("Ready."); console.log("     ", await text("#cost")); assert.deepEqual(await js("W.sent"), []);
    await js("W.refuseTx=true"); await click("#go"); await status("Nothing was deployed"); await js("W.refuseTx=false"); await click("#go"); await status("Deployed.");
    const at = await js("document.body.dataset.contract"), run = (a) => new Promise((ok) => { const c = spawn(process.execPath, [new URL("scripts/verify-deployment.mjs", root).pathname.replaceAll("%20", " "), a], { env: { ...process.env, RPC: NODE } }); let o = ""; c.stdout.on("data", (d) => (o += d)); c.stderr.on("data", (d) => (o += d)); c.on("close", (code) => ok([code, o])); });
    const [code, out] = await run(at); assert.equal(code, 0, out); assert(out.includes("✔ code matches this source")); assert.notEqual((await run(USDC))[0], 0);
  });
  assert.deepEqual(escaped, [], "a request reached the real network");
  assert.deepEqual(errors, []);
  console.log("  no page errors, and no RPC call left this computer");
} catch (e) { failed = e; const s = await cdp("Page.captureScreenshot", { format: "png" }).catch(() => null); if (s) writeFileSync(join(tmpdir(), "velastra-wallet-failure.png"), Buffer.from(s.data, "base64")); console.error("  ✘", e.message, "\n  page errors:", errors); }
finally { ws.close(); server.close(); rmSync(new URL(".wallet-test", root), { recursive: true, force: true }); ch.kill(); await chain.request({ method: "evm_revert", params: [snap] }); await sleep(500); rmSync(dir, { recursive: true, force: true, maxRetries: 5 }); }
process.exit(failed ? 1 : 0);
