const { expect } = require("chai");
const { ethers } = require("hardhat");
const { loadFixture } = require("@nomicfoundation/hardhat-network-helpers");
const { MAX, A, FEE, OKB, SHAPE, TOTAL, setup, okbBins, params, openAs, idsOf, withdraw, empty, far } = require("./helpers");
const refused = (f, tx, err) => expect(tx).to.be.revertedWithCustomError(f.ladder, err), Q96 = 2n ** 96n;

/** Two pools between a hostile token and OKB, at a price of 1. */
async function evil() {
  const f = await loadFixture(setup), t = await (await ethers.getContractFactory("EvilToken", f.alice)).deploy(), ta = await t.getAddress();
  const first = BigInt(ta) < BigInt(A.wokb), [token0, token1] = first ? [ta, A.wokb] : [A.wokb, ta];
  for (const fee of [FEE, 3000]) await f.npm.connect(f.alice).createAndInitializePoolIfNecessary(token0, token1, fee, Q96);
  await t.approve(f.addr, MAX); for (const to of [A.npm, A.router, f.addr]) { await t.approveAs(ta, to); await t.approveAs(A.wokb, to); }
  const bin = (i, step = 10) => (first ? { tickLower: step * (i + 1), tickUpper: step * (i + 2), amount0: OKB("10"), amount1: 0n } : { tickLower: -step * (i + 2), tickUpper: -step * (i + 1), amount0: 0n, amount1: OKB("10") });
  const p = (n, fee = FEE) => ({ token0, token1, fee, minSqrtPriceX96: (Q96 * 999n) / 1000n, maxSqrtPriceX96: (Q96 * 1001n) / 1000n, deadline: far, bins: Array.from({ length: n }, (_, i) => bin(i, fee === FEE ? 10 : 60)) });
  return { ...f, t, ta, p, first, token0, token1 };
}
const npmI = new ethers.Interface(["function mint((address,address,uint24,int24,int24,uint256,uint256,uint256,uint256,address,uint256))", "function transferFrom(address,address,uint256)", "function collect((uint256,address,uint128,uint128))", "function decreaseLiquidity((uint256,uint128,uint256,uint256,uint256))"]);
const ercI = new ethers.Interface(["function transferFrom(address,address,uint256)", "function transfer(address,uint256)"]);

describe("VelastraLadder: attacks", () => {
  it("a hostile coin can't re-enter, or touch another user's coins or positions", async () => {
    const f = await evil(), victim = await openAs(f, f.bob);
    // The victim also left an unlimited approval open, which a normal app would never ask for.
    await f.wokb.connect(f.bob).deposit({ value: OKB("50") }); await f.wokb.connect(f.bob).approve(f.addr, ethers.MaxUint256);
    const tries = [[f.addr, f.ladder.interface.encodeFunctionData("open", [f.p(1)])], [A.wokb, ercI.encodeFunctionData("transferFrom", [f.bob.address, f.ta, 1n])], [A.wokb, ercI.encodeFunctionData("transferFrom", [f.addr, f.ta, 1n])],
      [A.npm, npmI.encodeFunctionData("transferFrom", [f.bob.address, f.ta, victim[0]])], [A.npm, npmI.encodeFunctionData("collect", [[victim[0], f.ta, MAX, MAX]])], [A.npm, npmI.encodeFunctionData("decreaseLiquidity", [[victim[0], 1n, 0, 0, far]])]];
    await f.t.arm(tries.map((x) => x[0]), tries.map((x) => x[1])); await f.ladder.connect(f.alice).open(f.p(3));
    expect(await f.t.tried()).to.be.gte(BigInt(tries.length * 3)); expect(await f.t.succeeded()).to.equal(0n);
    expect(await f.wokb.balanceOf(f.bob)).to.equal(OKB("50")); for (const id of victim) expect(await f.npm.ownerOf(id)).to.equal(f.bob.address);
    expect(await f.t.balanceOf(f.addr)).to.equal(0n); await empty(f); await withdraw(f, f.bob, victim);
  });

  it("an open approval can only ever be used by the wallet that gave it", async () => {
    const f = await loadFixture(setup); await f.wokb.connect(f.bob).deposit({ value: TOTAL }); await f.wokb.connect(f.bob).approve(f.addr, ethers.MaxUint256);
    await expect(f.ladder.connect(f.alice).open(await params(f, await okbBins(f, SHAPE)))).to.be.reverted; // alice has no OKB to pull
    expect(await f.wokb.balanceOf(f.bob)).to.equal(TOTAL);
    await f.ladder.connect(f.bob).open(await params(f, await okbBins(f, SHAPE))); expect(await f.wokb.balanceOf(f.bob)).to.be.lt(100n);
  });

  it("a hostile coin that moves the price while being pulled in is caught", async () => {
    const f = await evil(); await f.ladder.connect(f.alice).open(f.p(3));
    // Also put OKB on the other side, so the hostile coin has something to trade against.
    const other = f.first ? { tickLower: -200, tickUpper: -10, amount0: 0n, amount1: OKB("5") } : { tickLower: 10, tickUpper: 200, amount0: OKB("5"), amount1: 0n };
    await f.ladder.connect(f.bob).open({ ...f.p(1), bins: [other] }, { value: OKB("5") });
    await f.t.arm([A.router], [f.router.interface.encodeFunctionData("exactInputSingle", [[f.ta, A.wokb, FEE, f.ta, OKB("4"), 0, 0]])]);
    await refused(f, f.ladder.connect(f.alice).open(f.p(2)), "PriceMoved");
  });

  it("a hostile coin can't take the OKB while a ladder closes", async () => {
    const f = await evil(); await f.ladder.connect(f.alice).open(f.p(1));
    const mixed = f.first ? { tickLower: -200, tickUpper: -10, amount0: 0n, amount1: OKB("2.5") } : { tickLower: 10, tickUpper: 200, amount0: OKB("2.5"), amount1: 0n };
    await f.ladder.connect(f.bob).open({ ...f.p(1), bins: [mixed, mixed] }, { value: OKB("5") });
    // Trade into bob's range so that it holds both coins, then arm the coin to grab any OKB resting in Uniswap's contract.
    await f.t.approve(A.router, MAX); await f.router.connect(f.alice).exactInputSingle([f.ta, A.wokb, FEE, f.alice.address, OKB("2"), 0, 0]);
    const thief = ethers.Wallet.createRandom().address, grab = new ethers.Interface(["function unwrapWETH9(uint256,address)"]).encodeFunctionData("unwrapWETH9", [1n, thief]);
    await f.t.arm([A.npm], [grab]); const ids = idsOf((await f.ladder.laddersOf(f.bob))[0]), coins = [f.token0, f.token1];
    const snap = await ethers.provider.send("evm_snapshot", []), before = await f.wokb.balanceOf(f.bob);
    await withdraw(f, f.bob, ids, { coins, unwrap: false }); // what the app does for a coin that isn't on its list
    expect(await ethers.provider.getBalance(thief)).to.equal(0n); expect((await f.wokb.balanceOf(f.bob)) - before).to.be.gt(OKB("2.9"));
    await ethers.provider.send("evm_revert", [snap]);
    await withdraw(f, f.bob, ids, { coins, unwrap: true }); expect(await ethers.provider.getBalance(thief), "the theft this prevents").to.be.gt(OKB("1.4"));
  });

  it("a hostile coin that slips its own position into the middle of a ladder is caught", async () => {
    const f = await evil(), b = f.p(1, 3000).bins[0];
    await f.t.arm([A.npm], [npmI.encodeFunctionData("mint", [[f.token0, f.token1, 3000, b.tickLower, b.tickUpper, b.amount0, b.amount1, 0, 0, f.ta, far]])]);
    await refused(f, f.ladder.connect(f.alice).open(f.p(3)), "UnexpectedPosition");
  });

  it("a contract refunded in OKB can't re-enter", async () => {
    const f = await loadFixture(setup), r = await (await ethers.getContractFactory("Reenterer", f.alice)).deploy(f.addr), t = Math.floor(Number((await f.pool.slot0())[1]) / 10) * 10;
    // Priced so that part of the OKB is refunded: the bin is above the price, where no OKB is needed, next to one that takes it all.
    const bins = [{ tickLower: t - 10, tickUpper: t, amount0: 0n, amount1: OKB("3") }, { tickLower: t - 20, tickUpper: t - 10, amount0: 0n, amount1: OKB("2") + 7n }];
    await r.open(await params(f, bins), OKB("5") + 7n, { value: OKB("6") });
    expect(await r.tried()).to.be.gt(0n);
    expect(await r.succeeded()).to.equal(0n); await empty(f);
  });

  it("has nobody in charge and nothing else to call", async () => {
    const f = await loadFixture(setup), ids = await openAs(f, f.alice);
    const writes = f.ladder.interface.fragments.filter((x) => x.type === "function" && !["view", "pure"].includes(x.stateMutability)).map((x) => x.name); expect(writes).to.deep.equal(["open"]);
    expect(await f.ladder.positionManager()).to.equal(A.npm); expect((await f.ladder.wrappedNative()).toLowerCase()).to.equal(A.wokb);
    await expect(withdraw(f, f.bob, ids, { opts: { gasLimit: 9_000_000 } })).to.be.revertedWith("Not approved");
  });

  it("anything sent to it by mistake never mixes with a user's money", async () => {
    const f = await loadFixture(setup); await f.wokb.connect(f.trader).transfer(f.addr, OKB("3")); 
    const ids = await openAs(f, f.alice), before = await ethers.provider.getBalance(f.alice), r = await (await withdraw(f, f.alice, ids)).wait();
    expect((await ethers.provider.getBalance(f.alice)) - before + r.gasUsed * r.gasPrice).to.be.closeTo(TOTAL, 1000n); expect(await f.wokb.balanceOf(f.addr)).to.equal(OKB("3"));
  });
});
