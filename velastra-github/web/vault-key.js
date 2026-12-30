// The post-quantum half of a vault: ML-DSA-65 (FIPS 204), empty context, as X Layer's verifier expects.
import { ml_dsa65 } from "@noble/post-quantum/ml-dsa.js";
import { bytesToHex, concat, encodeAbiParameters, hexToBytes, keccak256, stringToHex } from "viem";

export const VERIFIER = "0x786c617965720000000000000000000000000100";
export const keyFromSeed = (seed) => { const k = ml_dsa65.keygen(seed); return { secret: k.secretKey, key: bytesToHex(k.publicKey), hash: keccak256(k.publicKey) }; };
const abi = (types, values) => encodeAbiParameters(types.map((type) => ({ type })), values);
export const actions = {
  release: (ids, to) => keccak256(abi(["string", "bytes32", "address"], ["release", keccak256(abi(["uint256[]"], [ids])), to])),
  exit: (to) => keccak256(abi(["string", "address"], ["exit", to])),
  cancel: () => keccak256(stringToHex("cancel")),
};
export const digestOf = (chainId, vault, action, salt, deadline) => keccak256(abi(["string", "uint256", "address", "bytes32", "bytes32", "uint256"], ["Velastra vault v1", BigInt(chainId), vault, action, salt, deadline]));
/** Sign one action for one vault. */
export function prove(k, { chainId, vault, action, deadline, salt = bytesToHex(crypto.getRandomValues(new Uint8Array(32))) }) {
  const digest = digestOf(chainId, vault, action, salt, deadline), signature = bytesToHex(ml_dsa65.sign(hexToBytes(digest), k.secret));
  return { proof: { salt, deadline, key: k.key, signature }, input: concat([k.key, signature, digest]) };
}
export const verify = (input) => { const b = hexToBytes(input); return ml_dsa65.verify(b.slice(1952, 5261), b.slice(5261), b.slice(0, 1952)); };
