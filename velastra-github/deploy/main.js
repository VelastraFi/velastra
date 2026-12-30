// Runs only on this computer. The wallet signs; no key ever reaches this page. Every read goes through the wallet's own connection.
import { createPublicClient, createWalletClient, custom, encodeDeployData, formatEther, getAddress } from "viem";
import { xLayer } from "viem/chains";
import artifact from "../artifacts/contracts/VelastraLadder.sol/VelastraLadder.json";

const NPM = "0x315e413A11AB0df498eF83873012430ca36638Ae";
const $ = (s) => document.querySelector(s), say = (m) => ($("#status").textContent = m);
const why = (e) => (e?.code === 4001 || e?.walk?.((x) => x.code === 4001)?.code === 4001 ? "You cancelled in your wallet. Nothing was deployed." : e?.shortMessage ?? e?.message ?? String(e));
let account, chain, wallet, ready = null, sent = false;

$("#connect").onclick = async () => {
  try {
    const p = window.okxwallet ?? window.ethereum;
    if (!p) throw new Error("No wallet found. Open this page in the browser where OKX Wallet is installed.");
    [account] = await p.request({ method: "eth_requestAccounts" });
    chain = createPublicClient({ chain: xLayer, transport: custom(p) }); wallet = createWalletClient({ account, chain: xLayer, transport: custom(p) });
    if ((await wallet.getChainId()) !== 196) await wallet.switchChain({ id: 196 });
    if ((await wallet.getChainId()) !== 196) throw new Error("Switch your wallet to X Layer, then try again.");
    p.on?.("accountsChanged", () => !sent && location.reload()); p.on?.("chainChanged", () => !sent && location.reload());
    $("#who").textContent = getAddress(account); $("#balance").textContent = `${(+formatEther(await chain.getBalance({ address: account }))).toFixed(5)} OKB`;
    $("#connect").hidden = true; $("#form").hidden = false; say("");
  } catch (e) { say(why(e)); }
};
$("#form").onsubmit = async (ev) => {
  ev.preventDefault(); const go = $("#go"); if (sent) return; go.disabled = true;
  try {
    if (!ready) {
      const data = encodeDeployData({ abi: artifact.abi, bytecode: artifact.bytecode, args: [NPM] });
      const [gas, price] = await Promise.all([chain.estimateGas({ account, data }), chain.getGasPrice()]);
      ready = { data, gas: (gas * 12n) / 10n };
      $("#cost").textContent = `Estimated network fee: ${(+formatEther(gas * price)).toFixed(6)} OKB.`; go.textContent = "Deploy with my wallet"; say("Ready. Your wallet will ask you to confirm once.");
    } else {
      say("Confirm in your wallet…"); const hash = await wallet.sendTransaction({ data: ready.data, gas: ready.gas }); sent = true;
      say(`Sent. Waiting for X Layer…\nTransaction: ${hash}`); const r = await chain.waitForTransactionReceipt({ hash });
      if (r.status !== "success") throw new Error(`The deployment failed on X Layer. Transaction: ${hash}`);
      go.hidden = true; document.body.dataset.contract = r.contractAddress; say(`Deployed.\nContract: ${getAddress(r.contractAddress)}\nTransaction: ${hash}\nBefore the site uses it, check it with: node scripts/verify-deployment.mjs <address>`); return;
    }
  } catch (e) { say(sent ? `${why(e)}\nDon't deploy again before checking the transaction in your wallet.` : why(e)); }
  go.disabled = sent;
};
