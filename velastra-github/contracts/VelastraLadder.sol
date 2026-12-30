// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.26;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

interface IWrappedNative is IERC20 {
    function deposit() external payable;
    function withdraw(uint256) external;
}

interface IV3Factory {
    function getPool(address, address, uint24) external view returns (address);
}

interface IV3Pool {
    function slot0() external view returns (uint160, int24, uint16, uint16, uint16, uint8, bool);
}

interface IPositionManager {
    struct MintParams {
        address token0;
        address token1;
        uint24 fee;
        int24 tickLower;
        int24 tickUpper;
        uint256 amount0Desired;
        uint256 amount1Desired;
        uint256 amount0Min;
        uint256 amount1Min;
        address recipient;
        uint256 deadline;
    }

    function factory() external view returns (address);
    function WETH9() external view returns (address);
    function mint(MintParams calldata) external payable returns (uint256, uint128, uint256, uint256);
}

/// @title VelastraLadder
/// @notice Opens a shaped liquidity position as a set of Uniswap v3 price bins, owned by the caller from the first moment.
/// @dev Not audited. This contract never holds a position, and holds coins only within the transaction that opens a ladder.
///      It has no admin, no fee, no upgrade path and no way to act on a position afterwards: collecting fees and closing
///      are done by the owner on Uniswap's own contract. It can only ever pull coins from the wallet that is calling it.
contract VelastraLadder is ReentrancyGuard {
    using SafeERC20 for IERC20;

    uint256 public constant MAX_BINS = 40;

    IPositionManager public immutable positionManager;
    IV3Factory public immutable factory;
    IWrappedNative public immutable wrappedNative;

    struct Bin {
        int24 tickLower;
        int24 tickUpper;
        uint256 amount0;
        uint256 amount1;
    }

    struct OpenParams {
        address token0;
        address token1;
        uint24 fee;
        uint160 minSqrtPriceX96;
        uint160 maxSqrtPriceX96;
        uint256 deadline;
        Bin[] bins;
    }

    /// @notice Which positions were opened together: `count` Uniswap positions, numbered from `firstId`.
    struct Ladder {
        uint128 firstId;
        uint128 count;
    }

    /// @dev A label for apps to group positions by. It grants nothing, and says nothing about who owns them now.
    mapping(address opener => Ladder[]) private _ladders;

    event LadderOpened(address indexed owner, address indexed pool, uint256 firstId, uint256 count, uint256 used0, uint256 used1);

    error Expired();
    error BadBins();
    error NoPool();
    error PriceMoved();
    error UnsupportedToken();
    error UnexpectedNative();
    error UnexpectedPosition();
    error NativeTransferFailed();

    constructor(IPositionManager positionManager_) {
        positionManager = positionManager_;
        factory = IV3Factory(positionManager_.factory());
        wrappedNative = IWrappedNative(positionManager_.WETH9());
    }

    /// @dev Native coin only arrives by unwrapping a refund.
    receive() external payable {
        if (msg.sender != address(wrappedNative)) revert UnexpectedNative();
    }

    /// @notice Mint one Uniswap v3 position per bin to the caller. Anything the pool doesn't take is returned at once.
    /// @dev Send native coin to have it wrapped and used for the wrapped-native side; it must equal that side's total.
    function open(OpenParams calldata p) external payable nonReentrant returns (uint256 firstId) {
        if (block.timestamp > p.deadline) revert Expired();
        uint256 n = p.bins.length;
        if (n == 0 || n > MAX_BINS) revert BadBins();
        address pool = factory.getPool(p.token0, p.token1, p.fee);
        if (pool == address(0) || p.token0 >= p.token1) revert NoPool();

        uint256 total0 = 0;
        uint256 total1 = 0;
        for (uint256 i; i < n; ++i) {
            total0 += p.bins[i].amount0;
            total1 += p.bins[i].amount1;
        }
        bool native0 = msg.value > 0 && p.token0 == address(wrappedNative);
        bool native1 = msg.value > 0 && p.token1 == address(wrappedNative);
        if (msg.value > 0 && !native0 && !native1) revert UnexpectedNative();
        _pull(p.token0, total0, native0);
        _pull(p.token1, total1, native1);

        // After the transfers in, so nothing a token does while moving can shift the price between this check and the mints.
        (uint160 price,,,,,,) = IV3Pool(pool).slot0();
        if (price < p.minSqrtPriceX96 || price > p.maxSqrtPriceX96) revert PriceMoved();

        IERC20(p.token0).forceApprove(address(positionManager), total0);
        IERC20(p.token1).forceApprove(address(positionManager), total1);
        uint256 used0;
        uint256 used1;
        (firstId, used0, used1) = _mint(p, n);
        IERC20(p.token0).forceApprove(address(positionManager), 0);
        IERC20(p.token1).forceApprove(address(positionManager), 0);

        _ladders[msg.sender].push(Ladder(uint128(firstId), uint128(n)));
        emit LadderOpened(msg.sender, pool, firstId, n, used0, used1);
        _refund(p.token0, total0 - used0, native0);
        _refund(p.token1, total1 - used1, native1);
    }

    /// @notice The ladders a wallet has opened, including ones it has since closed or given away.
    function laddersOf(address opener) external view returns (Ladder[] memory) {
        return _ladders[opener];
    }

    // ---------------------------------------------------------------- internal

    function _mint(OpenParams calldata p, uint256 n) private returns (uint256 firstId, uint256 used0, uint256 used1) {
        for (uint256 i; i < n; ++i) {
            Bin calldata b = p.bins[i];
            (uint256 tokenId,, uint256 a0, uint256 a1) = positionManager.mint(
                IPositionManager.MintParams({
                    token0: p.token0,
                    token1: p.token1,
                    fee: p.fee,
                    tickLower: b.tickLower,
                    tickUpper: b.tickUpper,
                    amount0Desired: b.amount0,
                    amount1Desired: b.amount1,
                    // The price band bounds every bin, because nothing in this loop can move the price.
                    amount0Min: 0,
                    amount1Min: 0,
                    recipient: msg.sender,
                    deadline: p.deadline
                })
            );
            if (i == 0) firstId = tokenId;
            // Only a token that mints positions while it is being moved could break the sequence.
            else if (tokenId != firstId + i) revert UnexpectedPosition();
            used0 += a0;
            used1 += a1;
        }
    }

    function _pull(address token, uint256 amount, bool native) private {
        if (native) {
            if (msg.value != amount) revert UnexpectedNative();
            wrappedNative.deposit{value: amount}();
        } else if (amount > 0) {
            uint256 before = IERC20(token).balanceOf(address(this));
            IERC20(token).safeTransferFrom(msg.sender, address(this), amount);
            // Tokens that take a cut on transfer would leave the mint short, so refuse them.
            if (IERC20(token).balanceOf(address(this)) - before != amount) revert UnsupportedToken();
        }
    }

    function _refund(address token, uint256 amount, bool native) private {
        if (amount == 0) return;
        if (native) {
            wrappedNative.withdraw(amount);
            (bool ok,) = msg.sender.call{value: amount}("");
            if (!ok) revert NativeTransferFailed();
        } else {
            IERC20(token).safeTransfer(msg.sender, amount);
        }
    }
}
