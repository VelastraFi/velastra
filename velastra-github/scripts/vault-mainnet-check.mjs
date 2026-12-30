// Runs the whole vault flow on X Layer's current mainnet state, with its real post-quantum verifier and Velastra's real contract, inside one
// read-only call: create a vault, open a ladder, lock it, try a forged signature, then release it with the right key. Nothing is signed by a wallet or sent.
import { readFileSync } from "node:fs";
import { createPublicClient, decodeAbiParameters, encodeDeployData, http, keccak256, parseAbi, parseAbiParameters, parseEther, stringToHex } from "viem";
import { buildBins } from "../web/math.js"; import { NPM } from "../web/uniswap.js"; import { actions, keyFromSeed, prove } from "../web/vault-key.js";
const read = (p) => JSON.parse(readFileSync(new URL(p, import.meta.url))), P = read("../artifacts/contracts/test/VaultProbe.sol/VaultProbe.json"), c = createPublicClient({ transport: http("https://rpc.xlayer.tech") });
const LADDER = "0xfE7BB809926B759daA9f7D13a0817791c356bC96", FROM = "0xe538905cf8410324e03A5A23C1c177a474D59b2b", bytes = (n) => crypto.getRandomValues(new Uint8Array(n)); // FROM only needs to hold OKB for the call
const pool = read("../web/pools.json")[0], [price, tick] = await c.readContract({ address: pool.address, abi: parseAbi(["function slot0() view returns (uint160,int24,uint16,uint16,uint16,uint8,bool)"]), functionName: "slot0" });
const late = BigInt(Math.floor(Date.now() / 1000) + 3600), amount = parseEther("0.01"), k = keyFromSeed(bytes(32)), stranger = keyFromSeed(bytes(32)), blockNumber = await c.getBlockNumber(), chainId = await c.getChainId();
const open = { token0: pool.token0.address, token1: pool.token1.address, fee: pool.fee, minSqrtPriceX96: 0n, maxSqrtPriceX96: price * 2n, deadline: late, bins: buildBins({ pool, tick: Number(tick), side: 1, percent: 10, count: 5, shape: "curve", amount }) };
const none = { salt: "0x" + "0".repeat(64), deadline: 0n, key: "0x", signature: "0x" }, T = parseAbiParameters("address,address,uint256,bool,bool,bytes,bool,bool,uint256");
const run = async (good, forged) => decodeAbiParameters(T, (await c.call({ account: FROM, value: amount, blockNumber, gas: 25_000_000n, data: encodeDeployData({ abi: P.abi, bytecode: P.bytecode, args: [LADDER, NPM, open, k.hash, good, forged] }) })).data);
const [vault, me, first] = await run(none, none), ids = Array.from({ length: 5 }, (_, i) => first + BigInt(i)), job = { chainId, vault, action: actions.release(ids, me), deadline: late };
const [, , , locked, forgedWorked, why, goodWorked, back, gas] = await run(prove(k, job).proof, prove({ ...stranger, key: k.key }, job).proof);
const checks = [["5 real positions locked in the vault", locked], [`a forged signature is refused (${why})`, !forgedWorked && why === keccak256(stringToHex("BadProof()")).slice(0, 10)], ["the right key releases them", goodWorked && back]];
for (const [n, ok] of checks) console.log(ok ? "  ✔" : "  ✘", n); console.log(`  release: ${gas} gas for 5 positions, about ${(Number(gas + 130000n) * Number(await c.getGasPrice()) / 1e18).toFixed(7)} OKB. Chain ${chainId}, block ${blockNumber}.`); process.exit(checks.every((x) => x[1]) ? 0 : 1);
