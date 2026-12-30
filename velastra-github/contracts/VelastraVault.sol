// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.26;

interface IPositions {
    struct CollectParams {
        uint256 tokenId;
        address recipient;
        uint128 amount0Max;
        uint128 amount1Max;
    }

    function transferFrom(address from, address to, uint256 tokenId) external;
    function collect(CollectParams calldata) external payable returns (uint256, uint256);
}

/// @title VelastraVault (prototype)
/// @notice One person's vault for Uniswap v3 positions. Taking a position out at once needs their wallet and their post-quantum key.
/// @dev Not audited. The vault can do two things with a position: pass on its fees, and hand it over. It never handles its coins.
///      Each key alone can only start an exit that waits `delay`, so losing one key doesn't lock the positions, and stealing one key
///      gives the holder of both time to move them first. The wallet's exit doesn't use X Layer's verifier, which can be switched off.
contract VelastraVault {
    /// @dev X Layer's native ML-DSA-65 (FIPS 204) check. Input: key (1952) || signature (3309) || message. Returns 1 or 0.
    address public constant VERIFIER = 0x786C617965720000000000000000000000000100;
    uint256 private constant KEY_LENGTH = 1952;
    uint256 private constant SIGNATURE_LENGTH = 3309;
    uint256 public constant MIN_DELAY = 3 days;
    uint256 public constant MAX_DELAY = 90 days;
    /// @notice How long a finished wait can be used before it has to be started again.
    uint256 public constant WINDOW = 14 days;

    IPositions public immutable positions;
    address public immutable owner;
    /// @notice keccak256 of the post-quantum public key. The key itself is sent with each use.
    bytes32 public immutable keyHash;
    uint256 public immutable delay;

    struct Exit {
        address to;
        uint64 readyAt;
    }

    struct Proof {
        bytes32 salt;
        uint256 deadline;
        bytes key;
        bytes signature;
    }

    Exit public walletExit;
    Exit public keyExit;
    mapping(bytes32 digest => bool) public used;

    event Released(address indexed to, uint256[] ids);
    event ExitStarted(address indexed to, uint256 readyAt, bool byWallet);
    event WalletExitCancelled();

    error NotOwner();
    error BadSettings();
    error BadProof();
    error VerifierUnavailable();
    error NotReady();
    error OnlyPositions();

    modifier onlyOwner() {
        if (msg.sender != owner) revert NotOwner();
        _;
    }

    constructor(IPositions positions_, address owner_, bytes32 keyHash_, uint256 delay_) {
        if (owner_ == address(0) || keyHash_ == bytes32(0) || delay_ < MIN_DELAY || delay_ > MAX_DELAY) revert BadSettings();
        (positions, owner, keyHash, delay) = (positions_, owner_, keyHash_, delay_);
    }

    /// @notice Lock a position by sending it here with safeTransferFrom.
    function onERC721Received(address, address, uint256, bytes calldata) external view returns (bytes4) {
        if (msg.sender != address(positions)) revert OnlyPositions();
        return this.onERC721Received.selector;
    }

    // ------------------------------------------------------------ wallet and post-quantum key together

    /// @notice Hand positions over at once.
    function release(uint256[] calldata ids, address to, Proof calldata proof) external onlyOwner {
        _check(keccak256(abi.encode("release", keccak256(abi.encode(ids)), to)), proof);
        _release(ids, to);
    }

    // ------------------------------------------------------------ one key alone, after the wait

    /// @notice For a lost post-quantum key, or if X Layer's verifier is switched off.
    function startWalletExit(address to) external onlyOwner {
        walletExit = _exit(to, true);
    }

    /// @notice For a lost or retired wallet key. Anyone can submit it for the holder of the post-quantum key.
    function startKeyExit(address to, Proof calldata proof) external {
        _check(keccak256(abi.encode("exit", to)), proof);
        keyExit = _exit(to, false);
    }

    /// @notice Stop an exit started with a stolen wallet key. Anyone can submit it for the holder of the post-quantum key.
    function cancelWalletExit(Proof calldata proof) external {
        _check(keccak256("cancel"), proof);
        delete walletExit;
        emit WalletExitCancelled();
    }

    function finishExit(uint256[] calldata ids, bool byWallet) external {
        Exit memory e = byWallet ? walletExit : keyExit;
        if (e.readyAt == 0 || block.timestamp < e.readyAt || block.timestamp > e.readyAt + WINDOW) revert NotReady();
        _release(ids, e.to);
    }

    // ------------------------------------------------------------ wallet alone

    /// @notice Send trading fees to the owner. The positions stay locked.
    function collect(uint256[] calldata ids) external onlyOwner {
        for (uint256 i; i < ids.length; ++i) {
            positions.collect(IPositions.CollectParams(ids[i], owner, type(uint128).max, type(uint128).max));
        }
    }

    /// @notice What the post-quantum key signs. It names this chain, this vault and one exact action, and works once.
    function digestOf(bytes32 action, bytes32 salt, uint256 deadline) public view returns (bytes32) {
        return keccak256(abi.encode("Velastra vault v1", block.chainid, address(this), action, salt, deadline));
    }

    // ------------------------------------------------------------ internal

    function _exit(address to, bool byWallet) private returns (Exit memory e) {
        if (to == address(0)) revert BadSettings();
        e = Exit(to, uint64(block.timestamp + delay));
        emit ExitStarted(to, e.readyAt, byWallet);
    }

    function _release(uint256[] calldata ids, address to) private {
        if (to == address(0) || to == address(this)) revert BadSettings();
        for (uint256 i; i < ids.length; ++i) positions.transferFrom(address(this), to, ids[i]);
        emit Released(to, ids);
    }

    function _check(bytes32 action, Proof calldata p) private {
        bytes32 digest = digestOf(action, p.salt, p.deadline);
        // Lengths are fixed, so bytes can't be moved between the key, the signature and the message.
        if (block.timestamp > p.deadline || used[digest] || p.key.length != KEY_LENGTH || p.signature.length != SIGNATURE_LENGTH || keccak256(p.key) != keyHash) revert BadProof();
        used[digest] = true;
        (bool ok, bytes memory out) = VERIFIER.staticcall(bytes.concat(p.key, p.signature, digest));
        if (!ok || out.length != 32) revert VerifierUnavailable();
        if (abi.decode(out, (uint256)) != 1) revert BadProof();
    }
}
