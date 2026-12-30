const { expect } = require("chai");
const { ethers } = require("hardhat");
const { loadFixture } = require("@nomicfoundation/hardhat-network-helpers");
const { A, FEE, OKB, SHAPE, TOTAL, SPACING, setup, swap, deadline, okbBins, params, openAs, idsOf, load, withdraw, collect, feesOf, empty, POOL, far } = require("./helpers");
const native = (a) => ethers.provider.getBalance(a.address), gas = async (tx) => { const r = await (await tx).wait(); return r.gasUsed * r.gasPrice; };

describe("VelastraLadder: open and close", () => {
  it("gives every position to the user and keeps nothing", async () => {
    const f = await loadFixture(setup), ids = await openAs(f, f.alice);
    expect(ids.length).to.equal(5);
    for (const t of ids) expect(await f.npm.ownerOf(t)).to.equal(f.alice.address);
    await empty(f); expect((await f.ladder.laddersOf(f.bob)).length).to.equal(0);
  });

  it("opens a USDC-only ladder above the price, taking only what was approved", async () => {
    const f = await loadFixture(setup), amount = 100_000_000n;
    await swap(f, false, OKB("20"), f.alice); await f.usdc.connect(f.alice).approve(f.addr, amount * 2n);
    const lo = (Math.floor(Number((await f.pool.slot0())[1]) / SPACING) + 1) * SPACING;
    const bins = [0, 1].map((i) => ({ tickLower: lo + i * 50, tickUpper: lo + (i + 1) * 50, amount0: amount, amount1: 0n })), before = await f.usdc.balanceOf(f.alice);
    await f.ladder.connect(f.alice).open(await params(f, bins));
    expect(before - (await f.usdc.balanceOf(f.alice))).to.be.closeTo(amount * 2n, 10n); await empty(f);
  });

  it("returns what the pool doesn't take, in OKB, when a bin spans the price", async () => {
    const f = await loadFixture(setup), t = Math.floor(Number((await f.pool.slot0())[1]) / SPACING) * SPACING, before = await native(f.alice);
    await swap(f, false, OKB("20"), f.alice); await f.usdc.connect(f.alice).approve(f.addr, 50_000_000n);
    const spent = await gas(f.ladder.connect(f.alice).open(await params(f, [{ tickLower: t - 500, tickUpper: t + 500, amount0: 50_000_000n, amount1: OKB("50") }]), { value: OKB("50") }));
    const used = (await f.ladder.queryFilter(f.ladder.filters.LadderOpened(), "latest")).at(-1).args.used1;
    expect(used).to.be.lt(OKB("10")); expect(before - (await native(f.alice)) - used).to.be.closeTo(spent, OKB("0.001")); await empty(f);
  });

  it("rejects moved prices, late transactions, bad bins and wrong payments", async () => {
    const f = await loadFixture(setup), L = f.ladder.connect(f.alice), bins = await okbBins(f, SHAPE), [p] = await f.pool.slot0();
    const no = (tx, err) => expect(tx).to.be.revertedWithCustomError(f.ladder, err);
    await no(L.open(await params(f, bins, { minSqrtPriceX96: p + 1n }), { value: TOTAL }), "PriceMoved");
    await no(L.open(await params(f, bins, { maxSqrtPriceX96: p - 1n }), { value: TOTAL }), "PriceMoved");
    await no(L.open(await params(f, bins, { deadline: 1 }), { value: TOTAL }), "Expired");
    await no(L.open(await params(f, []), { value: 0 }), "BadBins");
    await no(L.open(await params(f, await okbBins(f, Array(41).fill(1000n))), { value: 41000n }), "BadBins");
    await no(L.open(await params(f, bins), { value: TOTAL - 1n }), "UnexpectedNative"); await no(L.open(await params(f, bins), { value: TOTAL + 1n }), "UnexpectedNative");
    await no(L.open(await params(f, bins, { fee: 123 }), { value: TOTAL }), "NoPool");
    await no(L.open(await params(f, bins, { token0: A.wokb, token1: A.usdc }), { value: TOTAL }), "NoPool");
    await expect(f.alice.sendTransaction({ to: f.addr, value: 1n })).to.be.reverted;
  });

  it("refuses tokens that take a cut on transfer", async () => {
    const f = await loadFixture(setup), t = await (await ethers.getContractFactory("FeeToken", f.alice)).deploy();
    const ta = await t.getAddress(), first = BigInt(ta) < BigInt(A.wokb), q96 = 2n ** 96n, [token0, token1] = first ? [ta, A.wokb] : [A.wokb, ta];
    await f.npm.connect(f.alice).createAndInitializePoolIfNecessary(token0, token1, FEE, q96); await t.approve(f.addr, OKB("10"));
    const bin = first ? { tickLower: 10, tickUpper: 20, amount0: OKB("10"), amount1: 0n } : { tickLower: -20, tickUpper: -10, amount0: 0n, amount1: OKB("10") };
    await expect(f.ladder.connect(f.alice).open({ token0, token1, fee: FEE, minSqrtPriceX96: 0, maxSqrtPriceX96: q96 * 2n, deadline: await deadline(), bins: [bin] })).to.be.revertedWithCustomError(f.ladder, "UnsupportedToken");
  });

  it("closes on Uniswap alone: everything back in OKB, and the positions gone", async () => {
    const f = await loadFixture(setup), ids = await openAs(f, f.alice), before = await native(f.alice);
    const spent = await gas(withdraw(f, f.alice, ids));
    expect((await native(f.alice)) - before + spent).to.be.closeTo(TOTAL, 1000n); // Uniswap rounds each bin down by a few wei
    for (const t of ids) await expect(f.npm.ownerOf(t)).to.be.reverted;
    expect(await f.wokb.balanceOf(A.npm)).to.equal(0n);
  });

  it("pays all trading fees to the user", async () => {
    const f = await loadFixture(setup); await swap(f, false, OKB("1200"));
    const ids = await openAs(f, f.alice, ["40", "80", "120", "80", "40"].map(OKB)); await swap(f, true, await f.usdc.balanceOf(f.trader)); await swap(f, false, OKB("1200")); // down through the ladder and back up
    const [u, w] = await feesOf(f, f.alice, ids), usdc = await f.usdc.balanceOf(f.alice), okb = await native(f.alice); expect(u).to.be.gt(0n); expect(w).to.be.gt(0n);
    const spent = await gas(collect(f, f.alice, ids));
    expect((await f.usdc.balanceOf(f.alice)) - usdc).to.equal(u); expect((await native(f.alice)) - okb + spent).to.equal(w);
    expect(await feesOf(f, f.alice, ids)).to.deep.equal([0n, 0n]);
  });

  it("withdraws a share, and enforces the least the user agreed to receive", async () => {
    const f = await loadFixture(setup), u = await import("../web/uniswap.js"); await swap(f, false, OKB("400"));
    await f.ladder.connect(f.alice).open(await params(f, await okbBins(f, SHAPE, 100)), { value: TOTAL }); const ids = idsOf((await f.ladder.laddersOf(f.alice))[0]); // 5% wide
    const before = await load(f, ids), [p] = await f.pool.slot0(), half = u.withdrawMins(before, p, POOL, 5000); const sum = half.reduce((s, m) => s + m[1], 0n); expect(sum).to.be.gt((TOTAL * 45n) / 100n); expect(sum).to.be.lt(TOTAL / 2n);
    await withdraw(f, f.alice, ids, { bps: 5000, mins: half });
    for (const [i, x] of (await load(f, ids)).entries()) expect(x.liquidity).to.equal(before[i].liquidity - before[i].liquidity / 2n);
    const mins = u.withdrawMins(await load(f, ids), (await f.pool.slot0())[0], POOL, 10000);
    await swap(f, true, await f.usdc.balanceOf(f.trader)); // someone pushes the price through the ladder first
    await expect(withdraw(f, f.alice, ids, { mins, opts: { gasLimit: 9_000_000 } })).to.be.revertedWith("Price slippage check");
    await withdraw(f, f.alice, ids);
  });

  it("handles the 40-bin maximum", async () => {
    const f = await loadFixture(setup), o = await (await f.ladder.connect(f.alice).open(await params(f, await okbBins(f, Array(40).fill(OKB("0.1")))), { value: OKB("4") })).wait();
    const l = (await f.ladder.laddersOf(f.alice))[0], c = await (await withdraw(f, f.alice, Array.from({ length: 40 }, (_, i) => l.firstId + BigInt(i)))).wait();
    console.log(`      40 bins: ${o.gasUsed} gas to open, ${c.gasUsed} to close`); expect(o.gasUsed).to.be.lt(20_000_000n); await empty(f);
  });
});
