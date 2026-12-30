// Looks up any token on X Layer and the Uniswap v3 pools it has. Everything here is read from the chain; nothing is trusted from the token itself
// beyond its name, which anyone can fake, so the page always shows the address too.
import { getAddress, isAddress, parseAbi, parseEther } from "viem";

const FACTORY = "0x4B2ab38DBF28D31D467aA8993f6c2585981D6804", ZERO = "0x0000000000000000000000000000000000000000";
const VECT_CURVE = "0x57350aAC04DcbfDa0aDCCE69808232D138f57Bd4";
export const VELA = "0xa589173B15596615D688E297298fcd92cc42f204";
export const QUOTES = [
  { address: "0xe538905cf8410324e03A5A23C1c177a474D59b2b", symbol: "WOKB", decimals: 18 },
  { address: "0xB6CEceAB302E2E4948951eE7843FC24E92933061", symbol: "USDC", decimals: 6 },
  { address: "0x779Ded0c9e1022225f8E0630b35a9b54bE713736", symbol: "USD₮0", decimals: 6 },
  { address: "0x4ae46a509F6b1D9056937BA4500cb143933D2dc8", symbol: "USDG", decimals: 6 },
];
const SPACING = { 100: 1, 500: 10, 3000: 60, 10000: 200 };
const erc = parseAbi(["function symbol() view returns (string)", "function decimals() view returns (uint8)", "function totalSupply() view returns (uint256)", "function balanceOf(address) view returns (uint256)"]);
const factory = parseAbi(["function getPool(address,address,uint24) view returns (address)"]);
const poolAbi = parseAbi(["function liquidity() view returns (uint128)"]);
const launch = parseAbi(["function curve() view returns (address)", "function locked() view returns (bool)", "function buyTaxBps() view returns (uint256)", "function sellTaxBps() view returns (uint256)", "function quoteBuy(address,uint256) view returns (uint256,uint256,uint256)"]);
const same = (a, b) => a.toLowerCase() === b.toLowerCase();
const order = (a, b) => (BigInt(a.address) < BigInt(b.address) ? [a, b] : [b, a]);

export async function loadToken(client, address) {
  const known = QUOTES.find((q) => same(q.address, address)); if (known) return known;
  const read = (functionName) => client.readContract({ address, abi: erc, functionName });
  const [symbol, decimals, supply] = await Promise.all([read("symbol"), read("decimals"), read("totalSupply")]);
  if (decimals > 36) throw new Error("bad decimals");
  // Drop control and direction-changing characters, which can disguise a name.
  return { address: getAddress(address), symbol: symbol.replace(/[\p{C}\p{Z}]/gu, "").slice(0, 14) || "?", decimals, supply: Number(supply) / 10 ** decimals, custom: true };
}
/** One pool by its coins and fee, or null if it doesn't exist. */
export async function loadPool(client, a, b, fee) {
  const address = await client.readContract({ address: FACTORY, abi: factory, functionName: "getPool", args: [a.address, b.address, fee] });
  if (address === ZERO) return null;
  const [token0, token1] = order(a, b); return { address, fee, tickSpacing: SPACING[fee], token0, token1 };
}
/** The token, its usable pools (deepest first within each paired coin), and its launch price if it's still on VECT's curve. */
export async function findToken(client, input) {
  if (!isAddress(input, { strict: false })) throw new Error("That isn't a token address. It should start with 0x and have 42 characters.");
  const token = await loadToken(client, input.toLowerCase()).catch((e) => { if (e?.name === "HttpRequestError" || e?.walk?.((x) => x.name === "HttpRequestError" || x.name === "TimeoutError")) throw e; throw new Error("There's no token at that address on X Layer."); });
  const pairs = QUOTES.filter((q) => !same(q.address, token.address)).flatMap((q) => Object.keys(SPACING).map((fee) => [q, +fee]));
  const found = (await Promise.all(pairs.map(async ([q, fee]) => {
    const pool = await loadPool(client, token, q, fee); if (!pool) return null;
    const [liquidity, held] = await Promise.all([client.readContract({ address: pool.address, abi: poolAbi, functionName: "liquidity" }), client.readContract({ address: q.address, abi: erc, functionName: "balanceOf", args: [pool.address] })]);
    return liquidity > 0n ? { pool, quote: q, depth: Number(held) / 10 ** q.decimals } : null;
  }))).filter(Boolean);
  const maybe = (functionName) => client.readContract({ address: token.address, abi: launch, functionName }).catch(() => null);
  const [curve, locked, buy, sell] = token.custom ? await Promise.all(["curve", "locked", "buyTaxBps", "sellTaxBps"].map(maybe)) : [];
  const tax = buy || sell ? { buy: Number(buy ?? 0n) / 100, sell: Number(sell ?? 0n) / 100 } : null;
  let preview = null;
  if (!found.length && locked && curve && same(curve, VECT_CURVE)) {
    const spend = parseEther("0.001"), [out, fee] = await client.readContract({ address: VECT_CURVE, abi: launch, functionName: "quoteBuy", args: [token.address, spend] });
    const okb = QUOTES[0], [token0, token1] = order(token, okb), perToken = Number(spend - fee) / Number(out); // raw OKB units per raw token unit
    const raw = token0 === token ? perToken : 1 / perToken;
    preview = { fee: 10000, tickSpacing: 200, token0, token1, preview: true, tick: Math.floor(Math.log(raw) / Math.log(1.0001)) };
  }
  return { token, tax, preview, pools: found.sort((a, b) => QUOTES.indexOf(a.quote) - QUOTES.indexOf(b.quote) || b.depth - a.depth) };
}
