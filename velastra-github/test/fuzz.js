// Shared by fuzz-*.test.js, one file per seed so they can run at the same time.
const { expect } = require("chai");
const { loadFixture } = require("@nomicfoundation/hardhat-network-helpers");
const { A, OKB, SPACING, setup, swap, okbBins, params, idsOf, withdraw, collect, empty } = require("./helpers");
const U = (n) => BigInt(n) * 10n ** 6n;

module.exports = (first, steps = 60) => describe(`VelastraLadder: random run ${first}`, () => {
  it("never keeps a coin or position, and every user can always close alone", async function () {
    this.timeout(420000); // the first run downloads pool data; later runs take seconds
    const f = await loadFixture(setup); let seed = first; const did = {};
    const rnd = (n) => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) % n; };
    const users = [f.alice, f.bob, f.admin]; let live = []; await swap(f, false, OKB("400"));
    for (const u of users) { await swap(f, false, OKB("20"), u); await f.usdc.connect(u).approve(f.addr, 2n ** 255n); }
    for (let i = 0; i < steps; i++) {
      const what = live.length ? ["open", "open", "swap", "swap", "swap", "part", "close", "collect", "gift"][rnd(9)] : "open";
      if (what === "open") {
        const u = users[rnd(3)], n = 1 + rnd(5), others = await Promise.all(users.filter((x) => x !== u).map((x) => f.usdc.balanceOf(x)));
        if (rnd(2)) { const a = Array.from({ length: n }, () => OKB("0.01") * BigInt(1 + rnd(900))); await f.ladder.connect(u).open(await params(f, await okbBins(f, a, SPACING * (1 + rnd(4)))), { value: a.reduce((x, y) => x + y, 0n) }); }
        else { const lo = (Math.floor(Number((await f.pool.slot0())[1]) / SPACING) + 1) * SPACING; await f.ladder.connect(u).open(await params(f, Array.from({ length: n }, (_, k) => ({ tickLower: lo + k * 20, tickUpper: lo + (k + 1) * 20, amount0: U(1 + rnd(40)), amount1: 0n })))); }
        const ids = idsOf((await f.ladder.laddersOf(u)).at(-1)); expect(ids.length).to.equal(n); for (const id of ids) expect(await f.npm.ownerOf(id)).to.equal(u.address);
        expect(await Promise.all(users.filter((x) => x !== u).map((x) => f.usdc.balanceOf(x)))).to.deep.equal(others); live.push([u, ids]); // nobody else paid
      } else if (what === "swap") { const up = rnd(2), have = await (up ? f.usdc : f.wokb).balanceOf(f.trader); await swap(f, !!up, (have * BigInt(5 + rnd(40))) / 100n); }
      else {
        const k = rnd(live.length), [u, ids] = live[k], stranger = users.find((x) => x !== u);
        if (what === "collect") await collect(f, u, ids); else if (what === "part") await withdraw(f, u, ids, { bps: 1 + rnd(9999) });
        else if (what === "gift") { for (const id of ids) await f.npm.connect(u).transferFrom(u, stranger, id); live[k] = [stranger, ids]; }
        else { await expect(withdraw(f, stranger, ids, { opts: { gasLimit: 9_000_000 } })).to.be.revertedWith("Not approved"); await withdraw(f, u, ids); live.splice(k, 1); }
      }
      did[what] = (did[what] ?? 0) + 1; await empty(f, "after " + what);
    }
    for (const [u, ids] of live) await withdraw(f, u, ids);
    for (const u of users) expect(await f.npm.balanceOf(u)).to.equal(0n); for (const t of [f.usdc, f.wokb]) expect(await t.balanceOf(A.npm)).to.equal(0n);
    console.log("      ", JSON.stringify(did)); for (const k of ["open", "swap", "part", "close", "collect", "gift"]) expect(did[k] ?? 0, k).to.be.gt(0);
  });
});
