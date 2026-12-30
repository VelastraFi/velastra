// Writes web/pools.json: the most traded Uniswap v3 pools on X Layer, with token details read from the chain.
import { createPublicClient, http, parseAbi } from "viem";
import { xLayer } from "viem/chains";
import { writeFileSync } from "node:fs";
const c = createPublicClient({ chain: xLayer, batch: { multicall: true }, transport: http("https://rpc.xlayer.tech") });
const pool = parseAbi(["function token0() view returns (address)", "function token1() view returns (address)", "function fee() view returns (uint24)", "function tickSpacing() view returns (int24)"]);
const erc = parseAbi(["function symbol() view returns (string)", "function decimals() view returns (uint8)"]);
const read = (address, abi, functionName) => c.readContract({ address, abi, functionName });
const pages = await Promise.all([1, 2].map((p) => fetch(`https://api.geckoterminal.com/api/v2/networks/x-layer/pools?page=${p}&sort=h24_volume_usd_desc`).then((r) => r.json())));
const list = pages.flatMap((p) => p.data).filter((p) => p.relationships.dex.data.id === "uniswap-v3-x-layer" && Number(p.attributes.reserve_in_usd) > 20000);
const tokens = {};
const token = (a) => (tokens[a] ??= Promise.all([read(a, erc, "symbol"), read(a, erc, "decimals")]).then(([symbol, decimals]) => ({ address: a, symbol, decimals })));
const out = await Promise.all(list.map(async (p) => {
  const address = p.attributes.address;
  const [t0, t1, fee, tickSpacing] = await Promise.all(["token0", "token1", "fee", "tickSpacing"].map((f) => read(address, pool, f)));
  return { address, fee, tickSpacing, token0: await token(t0), token1: await token(t1) };
}));
writeFileSync(new URL("../web/pools.json", import.meta.url), JSON.stringify(out, null, 1));
console.log(out.length, "pools:", out.map((p) => `${p.token0.symbol}/${p.token1.symbol} ${p.fee / 1e4}%`).join(", "));
