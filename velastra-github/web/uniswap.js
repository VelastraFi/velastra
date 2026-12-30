// Collecting and closing: calls the owner sends straight to Uniswap's position manager. No Velastra contract is involved.
import { decodeFunctionResult, encodeFunctionData, parseAbi } from "viem";
import { holdings } from "./math.js";

export const NPM = "0x315e413A11AB0df498eF83873012430ca36638Ae";
const WOKB = "0xe538905cf8410324e03a5a23c1c177a474d59b2b", ZERO = "0x0000000000000000000000000000000000000000", ALL = 2n ** 128n - 1n;
export const npmAbi = parseAbi([
  "function positions(uint256) view returns (uint96,address,address,address,uint24,int24,int24,uint128,uint256,uint256,uint128,uint128)",
  "function ownerOf(uint256) view returns (address)", "function multicall(bytes[]) payable returns (bytes[])",
  "function decreaseLiquidity((uint256 tokenId,uint128 liquidity,uint256 amount0Min,uint256 amount1Min,uint256 deadline)) payable returns (uint256,uint256)",
  "function collect((uint256 tokenId,address recipient,uint128 amount0Max,uint128 amount1Max)) payable returns (uint256,uint256)",
  "function burn(uint256) payable", "function unwrapWETH9(uint256,address) payable", "function sweepToken(address,uint256,address) payable",
]);
const call = (functionName, args) => encodeFunctionData({ abi: npmAbi, functionName, args });
const collect = (id, recipient) => call("collect", [{ tokenId: id, recipient, amount0Max: ALL, amount1Max: ALL }]);

/**
 * Pay every position out to its owner. To turn wrapped OKB into OKB, the coins have to pause inside Uniswap's contract until the last call,
 * and anyone can take what is lying there. No one gets a turn in between unless one of the coins itself runs hostile code while it moves.
 * So `unwrap` is only for coins on Velastra's own list. With any other coin everything goes directly to the owner, as wrapped OKB.
 */
const payOut = (positions, tokens, to, unwrap) => (unwrap && tokens.some((t) => t.toLowerCase() === WOKB)
  ? [...positions.map((p) => collect(p.id, ZERO)), ...tokens.map((t) => (t.toLowerCase() === WOKB ? call("unwrapWETH9", [0n, to]) : call("sweepToken", [t, 0n, to])))]
  : positions.map((p) => collect(p.id, to)));

export const collectCalls = (positions, tokens, to, unwrap) => payOut(positions, tokens, to, unwrap);
/** Fees waiting in a ladder, from a simulated multicall of collects. */
export const feeCalls = (positions, owner) => positions.map((p) => collect(p.id, owner));
export const sumFees = (results) => results.reduce((s, data) => { const [a, b] = decodeFunctionResult({ abi: npmAbi, functionName: "collect", data }); return [s[0] + a, s[1] + b]; }, [0n, 0n]);

/** Withdraw `bps` of every position plus its fees, and remove the position when it's all of it. `mins` has one pair per position. */
export function withdrawCalls(positions, tokens, to, bps, mins, deadline, unwrap) {
  const cut = positions.map((p, i) => ({ id: p.id, part: (p.liquidity * BigInt(bps)) / 10000n, min: mins[i] })).filter((p) => p.part > 0n);
  return [
    ...cut.map((p) => call("decreaseLiquidity", [{ tokenId: p.id, liquidity: p.part, amount0Min: p.min[0], amount1Min: p.min[1], deadline }])),
    ...payOut(positions, tokens, to, unwrap),
    ...(bps === 10000 ? positions.map((p) => call("burn", [p.id])) : []),
  ];
}
/** The least of each coin every position may return if the price stays within 0.5% of now. Uniswap enforces it. */
export function withdrawMins(positions, sqrtP, pool, bps) {
  const d = [pool.token0.decimals, pool.token1.decimals];
  return positions.map((p) => { const [a, b] = [9975n, 10025n].map((k) => holdings(p.liquidity, p.lower, p.upper, (sqrtP * k) / 10000n, pool)); return d.map((x, i) => BigInt(Math.floor(Math.max(0, ((Math.min(a[i], b[i]) * bps) / 10000) * 0.999) * 10 ** x))); });
}
