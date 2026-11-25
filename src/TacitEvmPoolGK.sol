// SPDX-License-Identifier: AGPL-3.0-only
pragma solidity 0.8.36;

import {SafeTransferLib} from "solady/utils/SafeTransferLib.sol";
import {GasKillerNestedSDK} from "gas-killer-sdk/GasKillerNestedSDK.sol";
import {StateUpdateType} from "gas-killer-sdk/StateChangeHandlerLib.sol";
import {ITransactVerifier} from "./upstream/TacitEvmPool.sol";

/// @title TacitEvmPoolGK
/// @notice Tacit's native-ETH shielded pool (src/upstream/TacitEvmPool.sol, src-company/tacit@39f13cc) with Gas Killer
///         settlement added. The relation, public inputs, events and storage meaning are unchanged, so the Tacit
///         wallet library, its proving key and its indexer work against this pool as they do against the original.
///
///         Two ways to land the same transact():
///         1. Directly, exactly as upstream: the pool checks the Groth16 proof on chain.
///         2. Through Gas Killer: the operator quorum runs transact() off chain (proof check included) and signs the
///            resulting diff (nullifiers, root, tree size, the Transact log, the ETH payouts). Anyone submits it with
///            `verifyAndUpdate`, which checks one aggregate Schnorr signature and applies the diff. The pairing check
///            never runs on chain.
///
///         The direct path is always open, so the pool never depends on Gas Killer being up.
///
///         Changes from upstream, all marked `GK:` below:
///         - inherits GasKillerNestedSDK (GasKillerSDK plus nested settlement, so a router's sweep can settle the pool's
///           deposit as a frame of its tree); the registry and AVS are fixed at construction (no owner, as upstream);
///         - transact() is `trackState`, so every landed transact moves the transition counter. A signed diff writes
///           absolute values, so it must not land on top of a state it was not computed from; the counter makes any
///           diff signed before another transact landed revert with InvalidTransitionIndex;
///         - native ETH only. On the Gas Killer path `msg.sender` is whatever address the task names, so an ERC-20
///           deposit's transferFrom(msg.sender) could be signed against someone else's allowance;
///         - `owed` tracks the ETH the pool owes its notes, and a deposit ends with an external self-call to
///           `checkBacked()`. The signed digest already binds the msg.value a deposit settles with; the self-call is
///           recorded as a CALL in the signed diff, so it also runs again at settlement and reverts unless the pool
///           holds what it owes;
///         - a call policy (`_allowSelfCall`, `_authorizeCall`): a signed program may only pay out ETH (plain
///           transfers, or the forced-transfer fallback for a recipient that rejects ETH) and call `checkBacked()`.
///           It can't call other contracts as the pool, deploy code or settle a nested frame.
///
///         The quorum is still the pool's trust root: a program writes the root, the nullifiers and `owed` directly,
///         which no policy can check without re-running the proof. The policy only keeps a forged program from
///         reaching further than that.
contract TacitEvmPoolGK is GasKillerNestedSDK {
    ITransactVerifier public immutable VERIFIER;
    /// @notice The pooled asset: always address(0), native ETH. Kept for interface parity with the upstream pool.
    address public constant ASSET = address(0);
    /// @notice The circuit's `asset` public input: keccak256(abi.encode(chainid, pool, ASSET)) mod P.
    uint256 public immutable ASSET_FIELD;

    uint256 internal constant P = 21888242871839275222246405745257275088548364400416034343698204186575808495617;
    int256 internal constant P_INT = int256(P);
    uint256 internal constant VALUE_MAX = 1 << 120; // the circuit's value range

    /// @notice The current Merkle root.
    bytes32 public root;
    /// Tree size + 1 when each root was the head, 0 for a root the pool never held. The head's entry is the pool's size.
    mapping(bytes32 => uint256) internal _sizeOf;
    /// @notice Whether a nullifier has been spent.
    mapping(bytes32 => bool) public nullified;
    /// @notice GK: the ETH the pool owes its notes: every deposit in, less every withdrawal and fee out.
    ///         The pool's balance never falls below it (ETH sent to it by other means is surplus no note can claim).
    uint256 public owed;

    /// @notice One transact(). `firstIndex` is the tree position of `outLeaf0` (`outLeaf1` follows it); when both
    ///         leaves are zero nothing was inserted and `newRoot` is the unchanged head.
    event Transact(
        bytes32 indexed nf0,
        bytes32 indexed nf1,
        bytes32 outLeaf0,
        bytes32 outLeaf1,
        uint256 firstIndex,
        bytes32 newRoot,
        address recipient,
        int256 extAmount,
        address relayer,
        uint256 fee,
        bytes memo0,
        bytes memo1
    );

    error ZeroAddress();
    error NotAContract();
    error WrongAsset();
    error StaleRoot();
    error UnknownMembershipRoot();
    error WrongInsertionIndex();
    error PoolFull();
    error AlreadyNullified();
    error BadProof();
    error ValueOutOfRange();
    error EthValueMismatch();
    /// GK: a deposit's ETH did not arrive (a signed deposit settled without its value).
    error Unbacked();
    /// GK: op `index` of a signed program is outside the pool's call policy.
    error CallNotAllowed(uint256 index);

    /// @param verifier_ the ceremony's Groth16 verifier for transact.circom.
    /// @param avs_ the Gas Killer AVS (service manager) this pool is scoped to.
    /// @param schnorrRegistry_ the SchnorrStakeRegistry whose quorum signs this pool's diffs.
    constructor(address verifier_, address avs_, address schnorrRegistry_) {
        if (verifier_ == address(0) || schnorrRegistry_ == address(0)) revert ZeroAddress();
        if (verifier_.code.length == 0 || schnorrRegistry_.code.length == 0) revert NotAContract();
        VERIFIER = ITransactVerifier(verifier_);
        ASSET_FIELD = uint256(keccak256(abi.encode(block.chainid, address(this), address(0)))) % P;
        // Poseidon(0, 0), depth 32: the root of an all-empty tree.
        bytes32 empty = bytes32(uint256(21443572485391568159800782191812935835534334817699172242223315142338162256601));
        root = empty;
        _sizeOf[empty] = 1;
        _setAvsAddress(avs_);
        _setSchnorrRegistry(schnorrRegistry_);
    }

    /// @notice The pool's leaf count (always even): where the next insertion starts.
    function nextIndex() public view returns (uint256) {
        return _sizeOf[root] - 1;
    }

    /// @notice The current root and leaf count: what an inserting proof is built against (`oldRoot`, `startIndex`).
    function head() external view returns (bytes32, uint256) {
        return (root, nextIndex());
    }

    /// @notice Whether `r` has ever been the pool's root: the roots a `root` public input may name.
    function everKnownRoot(bytes32 r) external view returns (bool) {
        return _sizeOf[r] != 0;
    }

    /// @notice The leaf count when `r` was the head; reverts for a root the pool never held.
    function rootSize(bytes32 r) external view returns (uint256) {
        uint256 s = _sizeOf[r];
        if (s == 0) revert UnknownMembershipRoot();
        return s - 1;
    }

    /// @notice `nullified` for each of `nfs`.
    function isSpent(bytes32[] calldata nfs) external view returns (bool[] memory spent) {
        spent = new bool[](nfs.length);
        for (uint256 i; i < nfs.length; ++i) {
            spent[i] = nullified[nfs[i]];
        }
    }

    /// @notice Deposit, private transfer and withdraw in one relation. `extAmount > 0` takes that much ETH as
    ///         msg.value; `extAmount < 0` pays `-extAmount` to `recipient`; `extAmount == 0` is an in-pool transfer.
    ///         A non-zero `fee` is paid to `relayer` from the pool in the same call, whatever the sign of `extAmount`.
    ///         `recipient`, `extAmount`, `relayer`, `fee` and both memos are bound by `extDataHash`, which the pool
    ///         recomputes, so none can be changed after the owner signs.
    /// @dev GK: `trackState` makes this a Gas Killer transition. Send it directly to have the pool check the proof, or
    ///      hand its calldata to the Gas Killer router and settle the signed diff with `verifyAndUpdate`.
    function transact(
        uint256[2] calldata pA,
        uint256[2][2] calldata pB,
        uint256[2] calldata pC,
        uint256[11] calldata publicInputs,
        address recipient,
        int256 extAmount,
        address relayer,
        uint256 fee,
        bytes calldata memo0,
        bytes calldata memo1
    ) external payable trackState {
        // GK: the upstream body, split into steps. The SDK's assembly is not marked memory-safe, which stops the
        // compiler moving variables off the stack, so the single upstream function no longer compiles. The checks,
        // their order and the writes are the upstream ones.
        Ext memory x = Ext(recipient, extAmount, relayer, fee);
        (bool inserts, uint256 firstIndex) = _checkHead(publicInputs);
        _checkExt(publicInputs, x, keccak256(memo0), keccak256(memo1));

        if (!VERIFIER.verifyProof(pA, pB, pC, publicInputs)) revert BadProof();

        bytes32 newRoot = _record(publicInputs, inserts, firstIndex);
        _settle(x);
        _emitTransact(publicInputs, firstIndex, newRoot, x, memo0, memo1);

        // GK: the one place ETH comes in. An external call (not a view call, which would be a STATICCALL the diff
        // leaves out), so the signed diff carries it and settlement runs it after the stores above.
        if (extAmount > 0) TacitEvmPoolGK(address(this)).checkBacked();
    }

    /// The external data a proof binds through `extDataHash`.
    struct Ext {
        address recipient;
        int256 extAmount;
        address relayer;
        uint256 fee;
    }

    /// Asset, head, membership root and nullifier checks. → whether this transact inserts, and where.
    function _checkHead(uint256[11] calldata publicInputs) internal view returns (bool inserts, uint256 firstIndex) {
        if (publicInputs[6] != ASSET_FIELD) revert WrongAsset();
        inserts = publicInputs[9] != 0 || publicInputs[10] != 0;
        bytes32 head_ = root;
        firstIndex = _sizeOf[head_] - 1;
        if (inserts) {
            if (bytes32(publicInputs[1]) != head_) revert StaleRoot();
            if (publicInputs[3] != firstIndex) revert WrongInsertionIndex();
            if (firstIndex + 2 > (1 << 32)) revert PoolFull();
        }
        if (_sizeOf[bytes32(publicInputs[0])] == 0) revert UnknownMembershipRoot();
    }

    /// Range and address checks on the external data, the nullifiers, then extDataHash and publicAmount.
    function _checkExt(uint256[11] calldata publicInputs, Ext memory x, bytes32 memo0Hash, bytes32 memo1Hash) internal view {
        if (x.extAmount <= -int256(VALUE_MAX) || x.extAmount >= int256(VALUE_MAX)) revert ValueOutOfRange();
        if (x.fee >= VALUE_MAX) revert ValueOutOfRange();
        if (x.fee != 0 && x.relayer == address(0)) revert ZeroAddress();
        if (x.extAmount < 0 && x.recipient == address(0)) revert ZeroAddress();

        bytes32 nf0 = bytes32(publicInputs[7]);
        bytes32 nf1 = bytes32(publicInputs[8]);
        if (nf0 != bytes32(0) && nullified[nf0]) revert AlreadyNullified();
        if (nf1 != bytes32(0) && nf1 == nf0) revert AlreadyNullified();
        if (nf1 != bytes32(0) && nullified[nf1]) revert AlreadyNullified();

        uint256 wantExtHash = uint256(
            keccak256(abi.encode(block.chainid, address(this), x.recipient, x.extAmount, x.relayer, x.fee, memo0Hash, memo1Hash))
        ) % P;
        if (publicInputs[5] != wantExtHash) revert BadProof();
        if (publicInputs[4] != _publicAmount(x.extAmount, x.fee)) revert BadProof();
    }

    /// Spends the nullifiers and moves the head. → the root after this transact.
    function _record(uint256[11] calldata publicInputs, bool inserts, uint256 firstIndex) internal returns (bytes32 newRoot) {
        bytes32 nf0 = bytes32(publicInputs[7]);
        bytes32 nf1 = bytes32(publicInputs[8]);
        if (nf0 != bytes32(0)) nullified[nf0] = true;
        if (nf1 != bytes32(0)) nullified[nf1] = true;
        newRoot = root;
        if (inserts) {
            newRoot = bytes32(publicInputs[2]);
            root = newRoot;
            _sizeOf[newRoot] = firstIndex + 3;
        }
    }

    function _emitTransact(
        uint256[11] calldata publicInputs,
        uint256 firstIndex,
        bytes32 newRoot,
        Ext memory x,
        bytes calldata memo0,
        bytes calldata memo1
    ) internal {
        emit Transact(
            bytes32(publicInputs[7]), bytes32(publicInputs[8]), bytes32(publicInputs[9]), bytes32(publicInputs[10]),
            firstIndex, newRoot, x.recipient, x.extAmount, x.relayer, x.fee, memo0, memo1
        );
    }

    /// @notice GK: reverts unless the pool holds at least what it owes its notes. transact() calls it after every
    ///         deposit; anyone may call it.
    /// @dev Deliberately not `view`: transact() must reach it with CALL so Gas Killer records it in the diff.
    function checkBacked() external {
        if (address(this).balance < owed) revert Unbacked();
    }

    // ──────────────────── GK: call policy ────────────────────

    /// GK: a signed program's one self-call is the deposit's `checkBacked()`. It takes no arguments and only reads.
    function _allowSelfCall(bytes4 selector) internal pure override returns (bool) {
        return selector == this.checkBacked.selector;
    }

    /// GK: what transact() itself does, and nothing else. `_settle` pays the recipient and the relayer with solady's
    /// `forceSafeTransferETH`: a plain call with no data, or, if the recipient rejects it, a CREATE of
    /// `PUSH20 <recipient> SELFDESTRUCT` (22 bytes) carrying the amount. A deposit then calls `checkBacked()` on the
    /// pool itself, with no value; `_allowSelfCall` admits that selector, and this hook still sees the call.
    function _authorizeCall(uint256 index, StateUpdateType kind, address target, uint256 value, bytes memory data)
        internal
        view
        override
    {
        if (kind == StateUpdateType.CALL && data.length == 0) return;
        if (kind == StateUpdateType.CALL && target == address(this) && value == 0 && data.length == 4) {
            if (bytes4(data) == this.checkBacked.selector) return;
        }
        if (kind == StateUpdateType.CREATE && data.length == 22 && data[0] == 0x73 && data[21] == 0xff) return;
        revert CallNotAllowed(index);
    }

    function _publicAmount(int256 extAmount, uint256 fee) internal pure returns (uint256) {
        int256 pa = (extAmount - int256(fee)) % P_INT;
        if (pa < 0) pa += P_INT;
        return uint256(pa);
    }

    function _settle(Ext memory x) internal {
        uint256 inflow = x.extAmount > 0 ? uint256(x.extAmount) : 0;
        if (msg.value != inflow) revert EthValueMismatch();
        uint256 outflow = (x.extAmount < 0 ? uint256(-x.extAmount) : 0) + x.fee;
        // GK: in minus out. A spend can only move value the circuit proved its notes hold, so this cannot underflow
        // while the pool is backed; checked arithmetic reverts if it ever would.
        owed = owed + inflow - outflow;
        if (x.extAmount < 0) SafeTransferLib.forceSafeTransferETH(x.recipient, uint256(-x.extAmount));
        if (x.fee != 0) SafeTransferLib.forceSafeTransferETH(x.relayer, x.fee);
    }
}
