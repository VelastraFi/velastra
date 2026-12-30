// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.26;

import {VelastraLadder} from "../VelastraLadder.sol";
import {VelastraVault, IPositions} from "../VelastraVault.sol";

interface INft {
    function safeTransferFrom(address, address, uint256) external;
    function ownerOf(uint256) external view returns (address);
}

/// Test only, and never deployed. Its constructor runs the whole flow inside one read-only call on X Layer (scripts/vault-mainnet-check.mjs).
contract VaultProbe {
    constructor(VelastraLadder ladder, INft nft, VelastraLadder.OpenParams memory p, bytes32 keyHash, VelastraVault.Proof memory good, VelastraVault.Proof memory forged) payable {
        VelastraVault vault = new VelastraVault(IPositions(address(nft)), address(this), keyHash, 7 days);
        uint256 first = ladder.open{value: msg.value}(p);
        uint256[] memory ids = new uint256[](p.bins.length);
        for (uint256 i; i < ids.length; ++i) {
            ids[i] = first + i;
            nft.safeTransferFrom(address(this), address(vault), ids[i]);
        }
        bool locked = nft.ownerOf(first) == address(vault);
        bool forgedWorked;
        bool goodWorked;
        uint256 gasUsed;
        bytes memory why;
        if (good.key.length > 0) {
            (forgedWorked, why) = address(vault).call(abi.encodeCall(vault.release, (ids, address(this), forged)));
            uint256 g = gasleft();
            (goodWorked,) = address(vault).call(abi.encodeCall(vault.release, (ids, address(this), good)));
            gasUsed = g - gasleft();
        }
        bytes memory out = abi.encode(address(vault), address(this), first, locked, forgedWorked, why, goodWorked, nft.ownerOf(first) == address(this), gasUsed);
        assembly {
            return(add(out, 32), mload(out))
        }
    }
}
