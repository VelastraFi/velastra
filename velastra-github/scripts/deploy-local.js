// Deploys to the local X Layer copy only, and writes the address the app reads.
const { ethers, network, artifacts } = require("hardhat");
const { writeFileSync } = require("node:fs");
(async () => {
  const url = network.config.url || "";
  if (!/^http:\/\/(127\.0\.0\.1|localhost):/.test(url)) throw new Error("Refusing to deploy: not a local node");
  const c = await (await ethers.getContractFactory("VelastraLadder")).deploy("0x315e413A11AB0df498eF83873012430ca36638Ae");
  await c.waitForDeployment();
  const { abi } = await artifacts.readArtifact("VelastraLadder");
  writeFileSync("web/deployment.json", JSON.stringify({ local: true, ladder: await c.getAddress(), abi }));
  console.log("VelastraLadder (local)", await c.getAddress());
})().catch((e) => { console.error(e.message); process.exit(1); });
