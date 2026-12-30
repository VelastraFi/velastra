// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.26;

/// Test only. Hardhat doesn't have X Layer's verifier, so the test checks each signature in JavaScript and records the result here.
/// scripts/vault-mainnet-check.mjs runs the vault against the real one.
contract FakeVerifier {
    mapping(bytes32 => bool) public valid;

    function record(bytes calldata input) external {
        valid[keccak256(input)] = true;
    }

    fallback(bytes calldata input) external returns (bytes memory) {
        return abi.encode(valid[keccak256(input)] ? 1 : 0);
    }
}
