const { ethers } = require("hardhat");
const { time } = require("@nomicfoundation/hardhat-network-helpers");

const A = {
  npm: "0x315e413A11AB0df498eF83873012430ca36638Ae",
  router: "0x4f0c28f5926afda16bf2506d5d9e57ea190f9bca",
  pool: "0x9f73888fb725a3409548bc8d2e42365ac063e148", // USDC/WOKB 0.05%
  usdc: "0xb6ceceab302e2e4948951ee7843fc24e92933061", // token0, 6 decimals
  wokb: "0xe538905cf8410324e03a5a23c1c177a474d59b2b", // token1, 18 decimals
};
const MAX = 2n ** 128n - 1n;
const FEE = 500, SPACING = 10, OKB = ethers.parseEther;
const erc20 = ["function balanceOf(address) view returns (uint256)", "function approve(address,uint256) returns (bool)", "function deposit() payable", "function allowance(address,address) view returns (uint256)", "function transfer(address,uint256) returns (bool)"];
const routerAbi = ["function exactInputSingle((address tokenIn,address tokenOut,uint24 fee,address recipient,uint256 amountIn,uint256 amountOutMinimum,uint160 sqrtPriceLimitX96)) payable returns (uint256)"];
const poolAbi = ["function slot0() view returns (uint160,int24,uint16,uint16,uint16,uint8,bool)"];
const npmAbi = ["function balanceOf(address) view returns (uint256)", "function ownerOf(uint256) view returns (address)", "function positions(uint256) view returns (uint96,address,address,address,uint24,int24,int24,uint128,uint256,uint256,uint128,uint128)", "function multicall(bytes[]) payable returns (bytes[])", "function transferFrom(address,address,uint256)", "function createAndInitializePoolIfNecessary(address,address,uint24,uint160) payable returns (address)"];

async function setup() {
  const [admin, treasury, alice, bob, trader] = await ethers.getSigners();
  const ladder = await (await ethers.getContractFactory("VelastraLadder")).deploy(A.npm);
  const usdc = new ethers.Contract(A.usdc, erc20, trader), wokb = new ethers.Contract(A.wokb, erc20, trader);
  const router = new ethers.Contract(A.router, routerAbi, trader), pool = new ethers.Contract(A.pool, poolAbi, trader);
  const npm = new ethers.Contract(A.npm, npmAbi, trader);
  await wokb.deposit({ value: OKB("9500") });
  await wokb.approve(A.router, ethers.MaxUint256);
  await usdc.approve(A.router, ethers.MaxUint256);
  const addr = await ladder.getAddress();
  return { admin, treasury, alice, bob, trader, ladder, usdc, wokb, router, pool, npm, addr };
}
const swap = async (f, zeroForOne, amountIn, to = f.trader) =>
  f.router.exactInputSingle([zeroForOne ? A.usdc : A.wokb, zeroForOne ? A.wokb : A.usdc, FEE, to.address, amountIn, 0, 0]);
const deadline = async () => (await time.latest()) + 600;

// OKB-only ladder: OKB is token1, so its bins sit below the current tick.
async function okbBins(f, amounts, widthTicks = 10) {
  const [, tick] = await f.pool.slot0();
  let upper = Math.floor(Number(tick) / SPACING) * SPACING;
  return amounts.map((a) => { const b = { tickLower: upper - widthTicks, tickUpper: upper, amount0: 0n, amount1: a }; upper -= widthTicks; return b; });
}
async function params(f, bins, o = {}) {
  const [p] = await f.pool.slot0();
  return { token0: A.usdc, token1: A.wokb, fee: FEE, minSqrtPriceX96: (p * 995n) / 1000n, maxSqrtPriceX96: (p * 1005n) / 1000n, deadline: await deadline(), bins, ...o };
}
const SHAPE = ["1", "2", "3", "2", "1"].map(OKB), TOTAL = OKB("9");
async function openAs(f, who, amounts = SHAPE) {
  const value = amounts.reduce((x, y) => x + y, 0n);
  await f.ladder.connect(who).open(await params(f, await okbBins(f, amounts)), { value });
  return idsOf((await f.ladder.laddersOf(who)).at(-1));
}
const idsOf = (l) => Array.from({ length: Number(l.count) }, (_, i) => l.firstId + BigInt(i));

// Closing and collecting use the app's own code, sent by the owner to Uniswap.
const POOL = { token0: { decimals: 6 }, token1: { decimals: 18 } }, far = 4102444800n;
const load = (f, ids) => Promise.all(ids.map(async (id) => { const p = await f.npm.positions(id); return { id, lower: Number(p[5]), upper: Number(p[6]), liquidity: p[7] }; }));
async function withdraw(f, who, ids, { bps = 10000, mins, coins = [A.usdc, A.wokb], unwrap = true, opts = {} } = {}) {
  const u = await import("../web/uniswap.js");
  return f.npm.connect(who).multicall(u.withdrawCalls(await load(f, ids), coins, who.address, bps, mins ?? ids.map(() => [0n, 0n]), far, unwrap), opts);
}
async function collect(f, who, ids) { const u = await import("../web/uniswap.js"); return f.npm.connect(who).multicall(u.collectCalls(await load(f, ids), [A.usdc, A.wokb], who.address, true)); }
async function feesOf(f, who, ids) { const u = await import("../web/uniswap.js"); return u.sumFees(await f.npm.connect(who).multicall.staticCall(u.feeCalls(await load(f, ids), who.address))); }
/** The contract must be empty after every action: no coins, no positions, no approvals left open. */
async function empty(f, what = "") {
  const { expect } = require("chai");
  for (const t of [f.usdc, f.wokb]) { expect(await t.balanceOf(f.addr), "coins left " + what).to.equal(0n); expect(await t.allowance(f.addr, A.npm), "approval left " + what).to.equal(0n); }
  expect(await f.npm.balanceOf(f.addr), "positions held " + what).to.equal(0n); expect(await ethers.provider.getBalance(f.addr), "OKB left " + what).to.equal(0n);
}


module.exports = { MAX, A, FEE, OKB, SHAPE, TOTAL, SPACING, setup, swap, deadline, okbBins, params, openAs, idsOf, load, withdraw, collect, feesOf, empty, POOL, far };
