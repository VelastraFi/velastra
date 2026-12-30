// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.26;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {VelastraLadder} from "../VelastraLadder.sol";

/// Test only. Calls any contract while it is being transferred.
contract EvilToken is ERC20("Evil", "EVIL") {
    address[] public targets;
    bytes[] public calls;
    uint256 public tried;
    uint256 public succeeded;
    bool private busy;

    constructor() {
        _mint(msg.sender, 1e30);
        _mint(address(this), 1e30);
    }

    function arm(address[] calldata t, bytes[] calldata c) external {
        targets = t;
        calls = c;
    }

    function approveAs(address token, address to) external {
        ERC20(token).approve(to, type(uint256).max);
    }

    function _update(address from, address to, uint256 v) internal override {
        super._update(from, to, v);
        if (busy) return;
        busy = true;
        for (uint256 i; i < calls.length; ++i) {
            ++tried;
            (bool ok,) = targets[i].call(calls[i]);
            if (ok) ++succeeded;
        }
        busy = false;
    }
}

/// Test only. Re-enters when it is refunded in native coin.
contract Reenterer {
    VelastraLadder public immutable ladder;
    uint256 public tried;
    uint256 public succeeded;
    bytes private again;

    constructor(VelastraLadder l) {
        ladder = l;
    }

    function open(VelastraLadder.OpenParams calldata p, uint256 value) external payable {
        again = abi.encodeCall(ladder.open, (p));
        ladder.open{value: value}(p);
    }

    receive() external payable {
        ++tried;
        (bool ok,) = address(ladder).call{value: address(this).balance}(again);
        if (ok) ++succeeded;
    }
}
