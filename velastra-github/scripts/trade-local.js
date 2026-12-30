// Local copy only. Run with PHASE=up to buy USDC with OKB, open an OKB ladder in the app,
// then PHASE=through to trade down through that ladder and back up, so it earns fees in both coins.
const { ethers, network } = require("hardhat");
(async () => {
  if (!/^http:\/\/(127\.0\.0\.1|localhost):/.test(network.config.url || "")) throw new Error("Refusing to trade: not a local node");
  const t = (await ethers.getSigners())[4], R = "0x4f0c28f5926afda16bf2506d5d9e57ea190f9bca";
  const OKB = "0xe538905cf8410324e03a5a23c1c177a474d59b2b", USDC = "0xb6ceceab302e2e4948951ee7843fc24e92933061";
  const erc = (a) => new ethers.Contract(a, ["function approve(address,uint256) returns (bool)", "function balanceOf(address) view returns (uint256)", "function deposit() payable"], t);
  const router = new ethers.Contract(R, ["function exactInputSingle((address,address,uint24,address,uint256,uint256,uint160)) payable returns (uint256)"], t);
  const pool = new ethers.Contract("0x9f73888fb725a3409548bc8d2e42365ac063e148", ["function slot0() view returns (uint160,int24,uint16,uint16,uint16,uint8,bool)"], t);
  const tick = async () => Number((await pool.slot0())[1]);
  const swap = async (a, b, amt) => (await router.exactInputSingle([a, b, 500, t.address, amt, 0, 0])).wait();
  const buyUsdc = async (n) => { await (await erc(OKB).deposit({ value: ethers.parseEther(n) })).wait(); await swap(OKB, USDC, ethers.parseEther(n)); };
  const log = [await tick()];
  for (const a of [OKB, USDC]) await (await erc(a).approve(R, ethers.MaxUint256)).wait();
  if (process.env.PHASE === "through") { await swap(USDC, OKB, await erc(USDC).balanceOf(t)); log.push(await tick()); await buyUsdc("1200"); }
  else await buyUsdc("1200");
  log.push(await tick());
  console.log("tick", log.join(" -> "));
})().catch((e) => { console.error(e.shortMessage || e.message); process.exit(1); });
