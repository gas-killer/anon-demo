// SPDX-License-Identifier: AGPL-3.0-only
pragma solidity 0.8.36;

import {Test, Vm} from "forge-std/Test.sol";
import {VmSafe} from "forge-std/Vm.sol";
import {TacitEvmPoolGK} from "../src/TacitEvmPoolGK.sol";
import {TacitEvmPoolRouterGK} from "../src/TacitEvmPoolRouterGK.sol";
import {AcceptTransact} from "./upstream/TacitEvmPool.t.sol";
import {StateUpdateType} from "gas-killer-sdk/StateChangeHandlerLib.sol";
import {MockSchnorrStakeRegistry} from "./mocks/MockSchnorrStakeRegistry.sol";

uint256 constant P = 21888242871839275222246405745257275088548364400416034343698204186575808495617;

/// Stands in for PoseidonT5: the router only needs some hash of the four inputs that the test can reproduce.
contract MockPoseidon {
    function hash(uint256[4] memory inputs) external pure returns (uint256) {
        return uint256(keccak256(abi.encode(inputs))) % P;
    }
}

/// A real receive-box sweep settled through the router's call policy, flat: the operators' program replays what
/// `sweepReceive` did (its storage writes, the box's CREATE2, `close()`, the pool's `transact` and the `Received` log),
/// and the pool runs its `transact` natively, proof check included. Nested settlement of the same sweep is covered by
/// the Sepolia e2e run.
contract SweepSettlementTest is Test {
    TacitEvmPoolGK pool;
    TacitEvmPoolRouterGK router;
    MockSchnorrStakeRegistry registry;
    MockPoseidon poseidon;
    address keeper = makeAddr("keeper");

    uint256 constant NPK = 12345;
    uint16 constant FEE_BPS = 100;
    uint256 constant AMOUNT = 1 ether;
    uint256 constant FEE = 0.005 ether;

    function setUp() public {
        vm.roll(100);
        registry = new MockSchnorrStakeRegistry();
        poseidon = new MockPoseidon();
        pool = new TacitEvmPoolGK(address(new AcceptTransact()), address(0xA75), address(registry));
        router = new TacitEvmPoolRouterGK(address(pool), address(0), address(poseidon), address(0xA75), address(registry));
        vm.deal(router.receiveBoxOf(NPK, FEE_BPS), AMOUNT); // someone paid the receive box
    }

    /// The sweep a keeper would send: deposit the box's balance as one note for NPK, paying itself FEE.
    function _sweepCall() internal view returns (bytes memory data, uint256 newRoot) {
        (, , uint256 rho,) = router.receiveState(NPK, FEE_BPS);
        (bytes32 head_, uint256 size) = pool.head();
        TacitEvmPoolRouterGK.Tx memory t;
        t.extAmount = int256(AMOUNT);
        t.relayer = keeper;
        t.fee = FEE;
        newRoot = uint256(keccak256("new root")) % P;
        t.publicInputs[0] = uint256(head_);
        t.publicInputs[1] = uint256(head_);
        t.publicInputs[2] = newRoot;
        t.publicInputs[3] = size;
        t.publicInputs[4] = AMOUNT - FEE;
        t.publicInputs[5] = uint256(
            keccak256(abi.encode(block.chainid, address(pool), address(0), t.extAmount, keeper, FEE, keccak256(""), keccak256("")))
        ) % P;
        t.publicInputs[6] = pool.ASSET_FIELD();
        t.publicInputs[9] = poseidon.hash([pool.ASSET_FIELD(), AMOUNT - FEE, NPK, rho]);
        data = abi.encodeCall(TacitEvmPoolRouterGK.sweepReceive, (NPK, FEE_BPS, t));
    }

    /// What the operators sign for `data`: the router's final storage writes, then its CREATE2s and CALLs in trace
    /// order, then its logs (the router's last act is emitting `Received`).
    function _program(bytes memory data) internal returns (StateUpdateType[] memory types, bytes[] memory args) {
        uint256 snap = vm.snapshotState();
        vm.recordLogs();
        vm.startStateDiffRecording();
        vm.prank(keeper);
        (bool ok,) = address(router).call(data);
        Vm.AccountAccess[] memory acc = vm.stopAndReturnStateDiff();
        Vm.Log[] memory logs = vm.getRecordedLogs();
        vm.revertToState(snap);
        require(ok, "simulated sweep reverted");

        types = new StateUpdateType[](32);
        args = new bytes[](32);
        uint256 n;
        bytes32[] memory slots = new bytes32[](16);
        bytes32[] memory vals = new bytes32[](16);
        uint256 ns;
        for (uint256 i; i < acc.length; ++i) {
            for (uint256 j; j < acc[i].storageAccesses.length; ++j) {
                Vm.StorageAccess memory s = acc[i].storageAccesses[j];
                if (!s.isWrite || s.reverted || s.account != address(router)) continue;
                uint256 k;
                while (k < ns && slots[k] != s.slot) k++;
                if (k == ns) slots[ns++] = s.slot;
                vals[k] = s.newValue;
            }
        }
        for (uint256 k; k < ns; ++k) {
            types[n] = StateUpdateType.STORE;
            args[n++] = abi.encode(slots[k], vals[k]);
        }
        bytes32 salt = keccak256(abi.encode(keccak256("tacit-evm-pool-receive-box-v1"), NPK, FEE_BPS));
        for (uint256 i; i < acc.length; ++i) {
            Vm.AccountAccess memory a = acc[i];
            if (a.accessor != address(router) || a.reverted) continue;
            if (a.kind == VmSafe.AccountAccessKind.Create) {
                types[n] = StateUpdateType.CREATE2;
                args[n++] = abi.encode(salt, a.value, a.data);
            } else if (a.kind == VmSafe.AccountAccessKind.Call) {
                types[n] = StateUpdateType.CALL;
                args[n++] = abi.encode(a.account, a.value, a.data, bytes32(0), type(uint256).max);
            }
        }
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].emitter != address(router)) continue;
            require(logs[i].topics.length == 3, "Received has three topics");
            types[n] = StateUpdateType.LOG3;
            args[n++] = abi.encode(logs[i].data, logs[i].topics[0], logs[i].topics[1], logs[i].topics[2]);
        }
        assembly {
            mstore(types, n)
            mstore(args, n)
        }
    }

    function _settle(StateUpdateType[] memory types, bytes[] memory args, bytes memory err) internal {
        bytes memory updates = abi.encode(types, args);
        uint256 ti = router.stateTransitionCount();
        bytes4 sel = TacitEvmPoolRouterGK.sweepReceive.selector;
        registry.expect(router.getMessageHash(ti, sel, updates));
        if (err.length != 0) vm.expectRevert(err);
        router.verifyAndUpdate(uint32(block.number - 1), updates, ti, sel, 0, address(0), new address[](0));
    }

    function test_flat_sweep_settles_through_the_policy() public {
        address box = router.receiveBoxOf(NPK, FEE_BPS);
        (bytes memory data, uint256 newRoot) = _sweepCall();
        (StateUpdateType[] memory types, bytes[] memory args) = _program(data);

        // The program is what the policy expects: a receive box's CREATE2, its close(), the pool's transact.
        uint256 creates;
        uint256 calls;
        for (uint256 i; i < types.length; ++i) {
            if (types[i] == StateUpdateType.CREATE2) creates++;
            if (types[i] == StateUpdateType.CALL) calls++;
        }
        assertEq(creates, 1, "one receive box deployed");
        assertEq(calls, 2, "close() on the box, then transact on the pool");

        vm.recordLogs();
        _settle(types, args, "");

        assertEq(box.balance, 0, "the box was emptied");
        assertEq(router.receiveCount(box), 1);
        assertEq(pool.root(), bytes32(newRoot), "the note was inserted");
        assertEq(pool.owed(), AMOUNT - FEE);
        assertEq(address(pool).balance, AMOUNT - FEE);
        assertEq(keeper.balance, FEE, "the keeper was paid its fee");
        assertEq(address(router).balance, 0, "nothing left in the router");
        assertEq(router.stateTransitionCount(), 1);
    }

    function test_forged_sweep_with_an_extra_call_is_rejected() public {
        (bytes memory data,) = _sweepCall();
        (StateUpdateType[] memory types, bytes[] memory args) = _program(data);
        uint256 n = types.length;
        StateUpdateType[] memory t2 = new StateUpdateType[](n + 1);
        bytes[] memory a2 = new bytes[](n + 1);
        for (uint256 i; i < n; ++i) {
            t2[i] = types[i];
            a2[i] = args[i];
        }
        // Move the swept ETH somewhere else instead of leaving it for the deposit.
        t2[n] = StateUpdateType.CALL;
        a2[n] = abi.encode(makeAddr("attacker"), uint256(0), "", bytes32(0), type(uint256).max);
        _settle(t2, a2, abi.encodeWithSelector(TacitEvmPoolRouterGK.CallNotAllowed.selector, n));
    }
}
