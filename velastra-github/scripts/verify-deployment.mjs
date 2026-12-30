// Checks a deployed contract against this source, then records it for the public build.
// node scripts/verify-deployment.mjs <address> [--write]     RPC=... overrides the network connection (tests only; it can't be combined with --write)
import { readFileSync, writeFileSync } from "node:fs";
import { createPublicClient, getAddress, http } from "viem";
import { xLayer } from "viem/chains";
const [address, flag] = process.argv.slice(2), read = (p) => JSON.parse(readFileSync(new URL(p, import.meta.url)));
if (process.env.RPC && flag === "--write") throw new Error("Refusing to record a deployment read from a custom RPC");
const { abi } = read("../artifacts/contracts/VelastraLadder.sol/VelastraLadder.json");
const { buildInfo } = read("../artifacts/contracts/VelastraLadder.sol/VelastraLadder.dbg.json");
const out = JSON.parse(readFileSync(new URL(buildInfo, new URL("../artifacts/contracts/VelastraLadder.sol/", import.meta.url)))).output.contracts["contracts/VelastraLadder.sol"].VelastraLadder.evm.deployedBytecode;
const c = createPublicClient({ chain: xLayer, transport: http(process.env.RPC) }), at = getAddress(address), get = (functionName, args = []) => c.readContract({ address: at, abi, functionName, args });
const code = await c.getCode({ address: at }); if (!code) throw new Error("No contract at that address on X Layer");
// Immutable values are filled in at deployment, so blank them before comparing. They are checked by reading them below.
const blank = (hex) => { const b = Buffer.from(hex.replace(/^0x/, ""), "hex"); for (const refs of Object.values(out.immutableReferences)) for (const { start, length } of refs) b.fill(0, start, start + length); return b; };
const checks = [["code matches this source", blank(code).equals(blank(out.object))]];
const eq = (n, a, b) => checks.push([n, String(a).toLowerCase() === String(b).toLowerCase()]);
eq("position manager", await get("positionManager"), "0x315e413A11AB0df498eF83873012430ca36638Ae"); eq("Uniswap factory", await get("factory"), "0x4B2ab38DBF28D31D467aA8993f6c2585981D6804"); eq("wrapped OKB", await get("wrappedNative"), "0xe538905cf8410324e03A5A23C1c177a474D59b2b");
checks.push(["nobody is in charge: open is the only function that changes anything", abi.filter((x) => x.type === "function" && !["view", "pure"].includes(x.stateMutability)).map((x) => x.name).join() === "open"]);
for (const [n, ok] of checks) console.log(ok ? "  ✔" : "  ✘", n);
if (checks.some(([, ok]) => !ok)) { console.error("NOT recorded: a check failed"); process.exit(1); }
if (flag === "--write") { writeFileSync(new URL("../web/deployment.public.json", import.meta.url), JSON.stringify({ local: false, ladder: at, abi })); console.log("Recorded for the public build"); }
