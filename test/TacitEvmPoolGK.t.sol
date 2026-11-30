// SPDX-License-Identifier: AGPL-3.0-only
pragma solidity 0.8.36;

import {Test, Vm} from "forge-std/Test.sol";
import {TacitEvmPoolGK} from "../src/TacitEvmPoolGK.sol";
import {AcceptTransact} from "./upstream/TacitEvmPool.t.sol";
import {GasKillerSDK} from "gas-killer-sdk/GasKillerSDK.sol";
import {StateUpdateType, StateChangeHandlerLib} from "gas-killer-sdk/StateChangeHandlerLib.sol";
import {MockSchnorrStakeRegistry} from "./mocks/MockSchnorrStakeRegistry.sol";

/// Rejects plain ETH, so a payout to it takes forceSafeTransferETH's fallback path.
contract RejectsEth {}

/// The pool's logic on both paths, with a verifier that accepts every proof (the relation itself is upstream's and is
/// exercised with real proofs on Sepolia by scripts/e2e-sepolia.mjs). The Gas Killer path is emulated the way the
/// operators produce a diff: run transact() on a snapshot, record what it wrote, called and logged, roll back, and
/// apply that through verifyAndUpdate against a registry that accepts the signature.
contract TacitEvmPoolGKTest is Test {
    uint256 constant P = 21888242871839275222246405745257275088548364400416034343698204186575808495617;

    TacitEvmPoolGK pool;
    MockSchnorrStakeRegistry registry;
    address alice = makeAddr("alice");
    address bob = makeAddr("bob");
    address relayer = makeAddr("relayer");
    address settler = makeAddr("settler");
    uint256 leafSeed = 1;

    struct Tx {
        uint256[11] pub;
        address recipient;
        int256 extAmount;
        address relayer;
        uint256 fee;
        bytes memo0;
        bytes memo1;
    }

    function setUp() public {
        vm.roll(100);
        registry = new MockSchnorrStakeRegistry();
        pool = new TacitEvmPoolGK(address(new AcceptTransact()), address(0xA75), address(registry));
        vm.deal(alice, 100 ether);
        vm.deal(settler, 100 ether);
    }

    // ── building transactions ──

    function _publicAmount(int256 extAmount, uint256 fee) internal pure returns (uint256) {
        int256 pa = (extAmount - int256(fee)) % int256(P);
        if (pa < 0) pa += int256(P);
        return uint256(pa);
    }

    /// A transact spending `nfs` (zero = unused) with two fresh output leaves when `inserts`, against the pool's head.
    function _tx(bytes32[2] memory nfs, bool inserts, address recipient, int256 extAmount, address relayer_, uint256 fee)
        internal
        returns (Tx memory t)
    {
        (bytes32 head_, uint256 size) = pool.head();
        t.recipient = recipient;
        t.extAmount = extAmount;
        t.relayer = relayer_;
        t.fee = fee;
        t.memo0 = abi.encodePacked(keccak256(abi.encode("memo0", leafSeed)), bytes32(0), bytes1(0x02));
        t.memo1 = abi.encodePacked(keccak256(abi.encode("memo1", leafSeed)), bytes32(0), bytes1(0x03));
        t.pub[0] = uint256(head_);
        t.pub[1] = uint256(head_);
        t.pub[2] = inserts ? uint256(keccak256(abi.encode("root", leafSeed))) % P : uint256(head_);
        t.pub[3] = size;
        t.pub[4] = _publicAmount(extAmount, fee);
        t.pub[5] = uint256(
            keccak256(abi.encode(block.chainid, address(pool), recipient, extAmount, relayer_, fee, keccak256(t.memo0), keccak256(t.memo1)))
        ) % P;
        t.pub[6] = pool.ASSET_FIELD();
        t.pub[7] = uint256(nfs[0]);
        t.pub[8] = uint256(nfs[1]);
        if (inserts) {
            t.pub[9] = uint256(keccak256(abi.encode("leaf0", leafSeed))) % P;
            t.pub[10] = uint256(keccak256(abi.encode("leaf1", leafSeed))) % P;
        }
        leafSeed++;
    }

    function _calldata(Tx memory t) internal pure returns (bytes memory) {
        uint256[2] memory a;
        uint256[2][2] memory b;
        return abi.encodeCall(TacitEvmPoolGK.transact, (a, b, a, t.pub, t.recipient, t.extAmount, t.relayer, t.fee, t.memo0, t.memo1));
    }

    function _direct(Tx memory t, address from) internal {
        uint256 value = t.extAmount > 0 ? uint256(t.extAmount) : 0;
        vm.prank(from);
        (bool ok, bytes memory ret) = address(pool).call{value: value}(_calldata(t));
        if (!ok) {
            assembly {
                revert(add(ret, 0x20), mload(ret))
            }
        }
    }

    function _deposit(uint256 amount) internal returns (Tx memory t) {
        t = _tx([bytes32(0), bytes32(0)], true, address(0), int256(amount), address(0), 0);
        _direct(t, alice);
    }

    // ── emulating the Gas Killer operators ──

    struct Diff {
        bytes updates;
        uint256 transitionIndex;
        uint256 value; // the msg.value the call was simulated with
    }

    /// What the operators sign for `data` sent by `from` with `value`: the pool's storage writes (final values), then
    /// its calls (payouts, then the backing check) with its log between them, in the order transact() makes them.
    function _sign(bytes memory data, address from, uint256 value) internal returns (Diff memory d) {
        d.transitionIndex = pool.stateTransitionCount();
        d.value = value;
        uint256 snap = vm.snapshotState();
        vm.deal(from, from.balance + value);
        vm.recordLogs();
        vm.startStateDiffRecording();
        vm.prank(from);
        (bool ok,) = address(pool).call{value: value}(data);
        Vm.AccountAccess[] memory acc = vm.stopAndReturnStateDiff();
        Vm.Log[] memory logs = vm.getRecordedLogs();
        vm.revertToState(snap);
        require(ok, "simulated call reverted: nothing is signed");

        bytes32[] memory slots = new bytes32[](64);
        bytes32[] memory vals = new bytes32[](64);
        uint256 ns;
        for (uint256 i; i < acc.length; ++i) {
            for (uint256 j; j < acc[i].storageAccesses.length; ++j) {
                Vm.StorageAccess memory s = acc[i].storageAccesses[j];
                if (!s.isWrite || s.reverted || s.account != address(pool)) continue;
                uint256 k;
                while (k < ns && slots[k] != s.slot) k++;
                if (k == ns) slots[ns++] = s.slot;
                vals[k] = s.newValue;
            }
        }
        StateUpdateType[] memory types = new StateUpdateType[](64);
        bytes[] memory args = new bytes[](64);
        uint256 n;
        for (uint256 k; k < ns; ++k) {
            types[n] = StateUpdateType.STORE;
            args[n++] = abi.encode(slots[k], vals[k]);
        }
        // Calls the pool makes (depth 1 of the simulated call): payouts first, the self-call after the log.
        for (uint256 pass; pass < 2; ++pass) {
            if (pass == 1) {
                for (uint256 i; i < logs.length; ++i) {
                    if (logs[i].emitter != address(pool)) continue;
                    require(logs[i].topics.length == 3, "Transact has three topics");
                    types[n] = StateUpdateType.LOG3;
                    args[n++] = abi.encode(logs[i].data, logs[i].topics[0], logs[i].topics[1], logs[i].topics[2]);
                }
            }
            for (uint256 i; i < acc.length; ++i) {
                Vm.AccountAccess memory a = acc[i];
                if (a.accessor != address(pool) || a.reverted) continue;
                bool isCall = a.kind == VmSafe.AccountAccessKind.Call;
                bool isCreate = a.kind == VmSafe.AccountAccessKind.Create;
                if (!isCall && !isCreate) continue;
                bool self = a.account == address(pool);
                if ((pass == 0) == self) continue;
                // v0.2.0 encodings: a CALL pins nothing here (zero result hash) and forwards all gas; a CREATE
                // leaves its address unchecked.
                if (isCreate) {
                    types[n] = StateUpdateType.CREATE;
                    args[n++] = abi.encode(a.value, a.data, address(0));
                } else {
                    types[n] = StateUpdateType.CALL;
                    args[n++] = abi.encode(a.account, a.value, a.data, bytes32(0), type(uint256).max);
                }
            }
        }
        assembly {
            mstore(types, n)
            mstore(args, n)
        }
        d.updates = abi.encode(types, args);
    }

    /// The digest the quorum signs. It binds the chain, the pool and the msg.value a transition is settled with.
    function _hash(Diff memory d, uint256 value) internal view returns (bytes32) {
        bytes4 sel = TacitEvmPoolGK.transact.selector;
        return value == 0 ? pool.getMessageHash(d.transitionIndex, sel, d.updates) : pool.getMessageHashWithValue(d.transitionIndex, sel, d.updates, value);
    }

    /// Stage `d` as signed for `value`, as the operators would, and settle it with `value`.
    function _settle(Diff memory d, uint256 value) internal returns (uint256 gasUsed) {
        registry.expect(_hash(d, value));
        vm.prank(settler);
        uint256 g = gasleft();
        _verify(d.updates, d.transitionIndex, value);
        gasUsed = g - gasleft();
    }

    /// solidity-sdk v0.2.0's seven-argument verifyAndUpdate: the pool rebuilds the digest itself.
    function _verify(bytes memory updates, uint256 transitionIndex, uint256 value) internal {
        pool.verifyAndUpdate{value: value}(
            uint32(block.number - 1), updates, transitionIndex, TacitEvmPoolGK.transact.selector, 0, address(0), new address[](0)
        );
    }

    // ── tests ──

    function test_direct_path_unchanged() public {
        Tx memory d = _deposit(1 ether);
        assertEq(pool.root(), bytes32(d.pub[2]));
        assertEq(pool.nextIndex(), 2);
        assertEq(pool.owed(), 1 ether);
        assertEq(address(pool).balance, 1 ether);
        assertEq(pool.stateTransitionCount(), 1, "a direct transact is a transition too");

        Tx memory w = _tx([bytes32(uint256(11)), bytes32(0)], true, bob, -0.4 ether, relayer, 0.01 ether);
        _direct(w, makeAddr("anyone"));
        assertEq(bob.balance, 0.4 ether);
        assertEq(relayer.balance, 0.01 ether);
        assertEq(pool.owed(), 0.59 ether);
        assertEq(address(pool).balance, 0.59 ether);
        assertTrue(pool.nullified(bytes32(uint256(11))));
        assertEq(pool.stateTransitionCount(), 2);
    }

    function test_gk_withdraw_matches_direct() public {
        _deposit(1 ether);
        Tx memory w = _tx([bytes32(uint256(11)), bytes32(uint256(12))], true, bob, -0.4 ether, relayer, 0.01 ether);
        bytes memory data = _calldata(w);

        // The same transact landed directly, for comparison.
        uint256 snap = vm.snapshotState();
        _direct(w, settler);
        bytes32 rootDirect = pool.root();
        uint256 owedDirect = pool.owed();
        vm.revertToState(snap);

        Diff memory d = _sign(data, makeAddr("simulated caller"), 0);
        vm.recordLogs();
        uint256 g = _settle(d, 0);
        emit log_named_uint("verifyAndUpdate gas (mock registry; add ~17k for the real Schnorr check)", g);

        assertEq(bob.balance, 0.4 ether);
        assertEq(relayer.balance, 0.01 ether);
        assertEq(pool.root(), rootDirect);
        assertEq(pool.root(), bytes32(w.pub[2]));
        assertEq(pool.nextIndex(), 4);
        assertEq(pool.owed(), owedDirect);
        assertEq(address(pool).balance, owedDirect);
        assertTrue(pool.nullified(bytes32(uint256(11))));
        assertTrue(pool.nullified(bytes32(uint256(12))));
        assertTrue(pool.everKnownRoot(bytes32(w.pub[2])));
        assertEq(pool.stateTransitionCount(), 2);

        // The Transact log the wallet's indexer reads comes from the pool, as on the direct path.
        Vm.Log[] memory logs = vm.getRecordedLogs();
        bool found;
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].emitter == address(pool) && logs[i].topics[0] == TacitEvmPoolGK.Transact.selector) {
                assertEq(logs[i].topics[1], bytes32(uint256(11)));
                assertEq(logs[i].topics[2], bytes32(uint256(12)));
                found = true;
            }
        }
        assertTrue(found, "Transact emitted by the pool");
    }

    function test_gk_private_transfer() public {
        _deposit(1 ether);
        Tx memory t = _tx([bytes32(uint256(21)), bytes32(0)], true, address(0), 0, relayer, 0.001 ether);
        Diff memory d = _sign(_calldata(t), makeAddr("simulated caller"), 0);
        _settle(d, 0);
        assertEq(pool.root(), bytes32(t.pub[2]));
        assertEq(relayer.balance, 0.001 ether);
        assertEq(pool.owed(), 0.999 ether);
    }

    function test_gk_full_withdraw_no_insert() public {
        _deposit(1 ether);
        bytes32 rootBefore = pool.root();
        Tx memory w = _tx([bytes32(uint256(31)), bytes32(0)], false, bob, -1 ether, address(0), 0);
        Diff memory d = _sign(_calldata(w), makeAddr("simulated caller"), 0);
        _settle(d, 0);
        assertEq(bob.balance, 1 ether);
        assertEq(pool.root(), rootBefore);
        assertEq(pool.owed(), 0);
        assertEq(address(pool).balance, 0);
    }

    function test_gk_withdraw_to_contract_that_rejects_eth() public {
        _deposit(1 ether);
        address sink = address(new RejectsEth());
        Tx memory w = _tx([bytes32(uint256(41)), bytes32(0)], true, sink, -0.3 ether, address(0), 0);
        Diff memory d = _sign(_calldata(w), makeAddr("simulated caller"), 0);
        _settle(d, 0);
        assertEq(sink.balance, 0.3 ether, "forced through the CREATE fallback");
        assertEq(address(pool).balance, pool.owed());
    }

    /// A deposit's diff credits ETH, so it must not settle without that ETH. Two locks: the signed digest binds the
    /// msg.value it was analyzed with, and the diff ends with checkBacked(), which reverts if the pool would owe more
    /// than it holds.
    function test_gk_deposit_without_its_eth_reverts() public {
        _deposit(1 ether);
        Tx memory d = _tx([bytes32(0), bytes32(0)], true, address(0), 5 ether, address(0), 0);
        Diff memory s = _sign(_calldata(d), alice, 5 ether);

        registry.expect(_hash(s, 5 ether));
        // Sent with no ETH, the pool rebuilds the zero-value digest, which nobody signed.
        vm.prank(settler);
        vm.expectRevert(GasKillerSDK.InvalidQuorumSignature.selector);
        _verify(s.updates, s.transitionIndex, 0);

        // Short by one wei, or over by one: the signature covers exactly 5 ether.
        vm.prank(settler);
        vm.expectRevert(GasKillerSDK.InvalidQuorumSignature.selector);
        _verify(s.updates, s.transitionIndex, 5 ether - 1);
        vm.prank(settler);
        vm.expectRevert(GasKillerSDK.InvalidQuorumSignature.selector);
        _verify(s.updates, s.transitionIndex, 5 ether + 1);

        // Even if the quorum signed the same diff as a zero-value transition, checkBacked() refuses it: the settlement
        // reverts with RevertingContext wrapping Unbacked().
        registry.expect(_hash(s, 0));
        vm.prank(settler);
        (bool ok, bytes memory ret) = address(pool).call(
            abi.encodeCall(
                pool.verifyAndUpdate,
                (uint32(block.number - 1), s.updates, s.transitionIndex, TacitEvmPoolGK.transact.selector, 0, address(0), new address[](0))
            )
        );
        assertFalse(ok);
        assertEq(bytes4(ret), StateChangeHandlerLib.RevertingContext.selector);
        bytes memory inner;
        assembly {
            inner := add(ret, 4)
            mstore(inner, sub(mload(ret), 4))
        }
        (,, bytes memory revertData,) = abi.decode(inner, (uint256, address, bytes, bytes));
        assertEq(bytes4(revertData), TacitEvmPoolGK.Unbacked.selector);

        assertEq(pool.owed(), 1 ether);
        assertEq(pool.root(), bytes32(_rootOf(1)));
    }

    function test_gk_deposit_with_its_eth_settles() public {
        _deposit(1 ether);
        Tx memory d = _tx([bytes32(0), bytes32(0)], true, address(0), 5 ether, address(0), 0);
        Diff memory s = _sign(_calldata(d), alice, 5 ether);
        _settle(s, 5 ether);
        assertEq(pool.owed(), 6 ether);
        assertEq(address(pool).balance, 6 ether);
        assertEq(pool.root(), bytes32(d.pub[2]));
    }

    /// A diff writes absolute values. One signed before another transact landed must not land on top of it.
    function test_gk_diff_is_stale_after_any_transact() public {
        _deposit(1 ether);
        Tx memory w = _tx([bytes32(uint256(51)), bytes32(0)], true, bob, -0.2 ether, address(0), 0);
        Diff memory d = _sign(_calldata(w), makeAddr("simulated caller"), 0);

        _deposit(1 ether); // lands first, directly

        registry.expect(_hash(d, 0));
        vm.expectRevert(GasKillerSDK.InvalidTransitionIndex.selector);
        _verify(d.updates, d.transitionIndex, 0);
    }

    function test_gk_diff_cannot_be_settled_twice() public {
        _deposit(1 ether);
        Tx memory w = _tx([bytes32(uint256(61)), bytes32(0)], true, bob, -0.2 ether, address(0), 0);
        Diff memory d = _sign(_calldata(w), makeAddr("simulated caller"), 0);
        _settle(d, 0);
        vm.expectRevert(GasKillerSDK.InvalidTransitionIndex.selector);
        _verify(d.updates, d.transitionIndex, 0);
        assertEq(bob.balance, 0.2 ether);
    }

    function test_gk_below_quorum_rejected() public {
        _deposit(1 ether);
        Tx memory w = _tx([bytes32(uint256(71)), bytes32(0)], true, bob, -0.2 ether, address(0), 0);
        Diff memory d = _sign(_calldata(w), makeAddr("simulated caller"), 0);
        registry.expect(_hash(d, 0));
        registry.setSignedWeight(registry.thresholdWeight() - 1);
        vm.expectRevert(GasKillerSDK.InvalidQuorumSignature.selector);
        _verify(d.updates, d.transitionIndex, 0);
    }

    function test_gk_tampered_diff_rejected() public {
        _deposit(1 ether);
        Tx memory w = _tx([bytes32(uint256(81)), bytes32(0)], true, bob, -0.2 ether, address(0), 0);
        Diff memory d = _sign(_calldata(w), makeAddr("simulated caller"), 0);
        registry.expect(_hash(d, 0));
        // Change the payload: the pool rebuilds a digest nobody signed.
        bytes memory forged = abi.encodePacked(d.updates);
        forged[forged.length - 1] ^= 0x01;
        vm.expectRevert(GasKillerSDK.InvalidQuorumSignature.selector);
        _verify(forged, d.transitionIndex, 0);
    }

    function test_checkBacked_is_public_and_holds() public {
        _deposit(1 ether);
        pool.checkBacked();
        // ETH forced in by other means is surplus: still backed.
        vm.deal(address(pool), 2 ether);
        pool.checkBacked();
    }

    function test_constructor_guards() public {
        vm.expectRevert(TacitEvmPoolGK.ZeroAddress.selector);
        new TacitEvmPoolGK(address(0), address(1), address(registry));
        vm.expectRevert(TacitEvmPoolGK.NotAContract.selector);
        new TacitEvmPoolGK(address(registry), address(1), address(0xBEEF));
    }

    function test_supports_gk_interfaces() public view {
        assertTrue(pool.supportsInterface(0x01ffc9a7));
        assertTrue(pool.supportsInterface(0x57a9b002), "IGasKillerSDK v0.2.0: the router only routes targets reporting it");
        assertTrue(pool.supportsInterface(0x0fd29ece), "IGasKillerValueBound: the service settles valued tasks only on this");
        assertEq(pool.schnorrRegistry(), address(registry));
    }

    function _rootOf(uint256 seed) internal pure returns (uint256) {
        return uint256(keccak256(abi.encode("root", seed))) % P;
    }
}

import {VmSafe} from "forge-std/Vm.sol";
