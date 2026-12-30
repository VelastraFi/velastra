const { expect } = require("chai");
const { ethers, network } = require("hardhat");
const { loadFixture, time, setCode } = require("@nomicfoundation/hardhat-network-helpers");
const { MAX, A, OKB, setup, swap, openAs, withdraw, feesOf, far } = require("./helpers");
const DAY = 86400, VERIFIER = "0x786C617965720000000000000000000000000100";

async function vaults() {
  const f = await loadFixture(setup), V = await import("../web/vault-key.js");
  await setCode(VERIFIER, (await require("hardhat").artifacts.readArtifact("FakeVerifier")).deployedBytecode);
  const fake = await ethers.getContractAt("FakeVerifier", VERIFIER), k = V.keyFromSeed(new Uint8Array(32).fill(7)), wrong = V.keyFromSeed(new Uint8Array(32).fill(8));
  const F = await ethers.getContractFactory("VelastraVault"), make = (owner = f.alice.address, hash = k.hash, delay = 7 * DAY) => F.deploy(A.npm, owner, hash, delay);
  const vault = await make(), at = await vault.getAddress(), chainId = Number((await ethers.provider.getNetwork()).chainId);
  const pm = new ethers.Contract(A.npm, ["function safeTransferFrom(address,address,uint256)", "function transferFrom(address,address,uint256)", "function ownerOf(uint256) view returns (address)", "function approve(address,uint256)", "function setApprovalForAll(address,bool)"], f.alice);
  await swap(f, false, OKB("1200")); const ids = await openAs(f, f.alice, ["40", "80", "120", "80", "40"].map(OKB)); for (const id of ids) await pm.safeTransferFrom(f.alice, at, id);
  // Sign, check the signature for real in JavaScript, and tell the stand-in verifier the answer.
  const sign = async (action, o = {}) => { const r = V.prove(o.k ?? k, { chainId, vault: at, action, deadline: far, ...o }); if (V.verify(r.input)) await fake.record(r.input); return r.proof; };
  const ownersAre = async (who) => { for (const id of ids) expect(await pm.ownerOf(id)).to.equal(who.address ?? who); };
  return { ...f, V, k, wrong, make, vault, at, pm, ids, sign, ownersAre, act: V.actions };
}
const npmOf = (f) => f.npm;
const no = (f, tx, err) => expect(tx).to.be.revertedWithCustomError(f.vault, err);

describe("VelastraVault", () => {
  it("releases at once with both keys, and the position still closes on Uniswap", async () => {
    const f = await vaults(); await f.ownersAre(f.at); const p = await f.sign(f.act.release(f.ids, f.alice.address));
    const r = await (await f.vault.connect(f.alice).release(f.ids, f.alice, p)).wait(); console.log("      gas to release 5 positions (stand-in verifier):", r.gasUsed.toString());
    await f.ownersAre(f.alice); await withdraw(f, f.alice, f.ids);
  });

  it("a stolen wallet key alone gets nothing now, and its exit can be stopped", async () => {
    const f = await vaults(), thief = f.bob, v = f.vault.connect(f.alice); // the thief acts as alice
    await no(f, v.release(f.ids, thief, await f.sign(f.act.release(f.ids, thief.address), { k: f.wrong })), "BadProof");
    await no(f, v.release(f.ids, thief, { ...(await f.sign(f.act.release(f.ids, thief.address), { k: f.wrong })), key: f.k.key }), "BadProof");
    await expect(f.pm.transferFrom(f.at, thief, f.ids[0])).to.be.reverted;
    await v.startWalletExit(thief); await no(f, f.vault.finishExit(f.ids, true), "NotReady");
    await time.increase(6 * DAY); await f.vault.connect(f.trader).cancelWalletExit(await f.sign(f.act.cancel()));
    await time.increase(2 * DAY); await no(f, f.vault.finishExit(f.ids, true), "NotReady"); await f.ownersAre(f.at);
  });

  it("a stolen post-quantum key alone gets nothing now, and the holder of both moves first", async () => {
    const f = await vaults(), thief = f.bob;
    await no(f, f.vault.connect(thief).release(f.ids, thief, await f.sign(f.act.release(f.ids, thief.address))), "NotOwner");
    await f.vault.connect(thief).startKeyExit(thief, await f.sign(f.act.exit(thief.address))); await no(f, f.vault.finishExit(f.ids, false), "NotReady");
    await f.vault.connect(f.alice).release(f.ids, f.alice, await f.sign(f.act.release(f.ids, f.alice.address))); await time.increase(8 * DAY);
    await expect(f.vault.finishExit(f.ids, false)).to.be.reverted; await f.ownersAre(f.alice);
  });

  it("a lost key never locks the positions, even with X Layer's verifier switched off", async () => {
    const f = await vaults(); const proof = await f.sign(f.act.release(f.ids, f.alice.address)); await setCode(VERIFIER, "0x");
    await no(f, f.vault.connect(f.alice).release(f.ids, f.alice, proof), "VerifierUnavailable");
    await f.vault.connect(f.alice).startWalletExit(f.alice); await time.increase(7 * DAY + 1); await f.vault.finishExit(f.ids, true); await f.ownersAre(f.alice);
  });

  it("a lost wallet key is covered by the post-quantum key, to a new address", async () => {
    const f = await vaults(); await f.vault.connect(f.trader).startKeyExit(f.admin, await f.sign(f.act.exit(f.admin.address)));
    await time.increase(7 * DAY + 1); await f.vault.connect(f.trader).finishExit(f.ids, false); await f.ownersAre(f.admin);
  });

  it("an exit that was never used runs out", async () => {
    const f = await vaults(); await f.vault.connect(f.alice).startWalletExit(f.alice); await time.increase(22 * DAY); await no(f, f.vault.finishExit(f.ids, true), "NotReady");
  });

  it("a signature can't be reused, changed, moved to another vault, or used late", async () => {
    const f = await vaults(), v = f.vault.connect(f.alice), a = f.alice.address, action = f.act.release(f.ids, a), p = await f.sign(action);
    await no(f, v.release(f.ids, f.bob, p), "BadProof"); await no(f, v.release(f.ids.slice(1), a, p), "BadProof"); await no(f, v.release(f.ids, a, { ...p, salt: ethers.ZeroHash }), "BadProof"); await no(f, v.release(f.ids, a, { ...p, deadline: far + 1n }), "BadProof");
    await no(f, v.release(f.ids, a, { ...p, signature: p.signature + "00" }), "BadProof"); await no(f, v.startKeyExit(a, p), "BadProof"); await no(f, v.cancelWalletExit(p), "BadProof");
    const other = await f.make(); await no(f, other.connect(f.alice).release(f.ids, a, p), "BadProof");
    await no(f, v.release(f.ids, a, await f.sign(action, { deadline: 1n })), "BadProof");
    await v.release(f.ids, a, p); for (const id of f.ids) await f.pm.safeTransferFrom(a, f.at, id); await no(f, v.release(f.ids, a, p), "BadProof"); await f.ownersAre(f.at);
  });

  it("approvals given before locking stop working", async () => {
    const f = await vaults(); await f.vault.connect(f.alice).release(f.ids, f.alice, await f.sign(f.act.release(f.ids, f.alice.address)));
    await f.pm.approve(f.bob, f.ids[0]); await f.pm.setApprovalForAll(f.bob, true); await f.pm.safeTransferFrom(f.alice, f.at, f.ids[0]);
    await expect(f.pm.connect(f.bob).transferFrom(f.at, f.bob, f.ids[0])).to.be.reverted;
    await expect(withdraw(f, f.bob, [f.ids[0]], { opts: { gasLimit: 9_000_000 } })).to.be.revertedWith("Not approved");
  });

  it("the wallet can collect fees while the positions stay locked, and gets only fees", async () => {
    const f = await vaults(), L = async () => (await Promise.all(f.ids.map((id) => npmOf(f).positions(id)))).map((p) => p[7]);
    await swap(f, true, await f.usdc.balanceOf(f.trader)); const l = await L(), u = await f.usdc.balanceOf(f.alice);
    await no(f, f.vault.connect(f.bob).collect(f.ids), "NotOwner"); await f.vault.connect(f.alice).collect(f.ids);
    expect(await f.usdc.balanceOf(f.alice)).to.be.gt(u); expect(await L()).to.deep.equal(l); await f.ownersAre(f.at);
  });

  it("refuses unsafe settings and other collections", async () => {
    const f = await vaults(); for (const x of [[ethers.ZeroAddress], [f.alice.address, ethers.ZeroHash], [f.alice.address, f.k.hash, DAY], [f.alice.address, f.k.hash, 91 * DAY]]) await expect(f.make(...x)).to.be.revertedWithCustomError(f.vault, "BadSettings");
    await no(f, f.vault.onERC721Received(f.alice, f.alice, 1, "0x"), "OnlyPositions");
  });
});
