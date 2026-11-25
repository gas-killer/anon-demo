// SPDX-License-Identifier: AGPL-3.0-only
pragma solidity 0.8.36;

import {Test} from "forge-std/Test.sol";
import {LibClone} from "solady/utils/LibClone.sol";
import {TacitEvmPoolGK} from "../src/TacitEvmPoolGK.sol";
import {TacitEvmPoolRouterGK, TacitBoxGK} from "../src/TacitEvmPoolRouterGK.sol";
import {AcceptTransact} from "./upstream/TacitEvmPool.t.sol";
import {StateUpdateType, StateChangeHandlerLib} from "gas-killer-sdk/StateChangeHandlerLib.sol";
import {MockSchnorrStakeRegistry} from "./mocks/MockSchnorrStakeRegistry.sol";

/// Exposes the router's call policy and box deployment.
contract RouterHarness is TacitEvmPoolRouterGK {
    constructor(address pool_, address avs_, address registry_)
        TacitEvmPoolRouterGK(pool_, address(0), address(0), address(0), address(0), avs_, registry_)
    {}

    function authorize(StateUpdateType kind, address target, uint256 value, bytes memory data) external view {
        _authorizeCall(0, kind, target, value, data);
    }

    function deployBox(bytes32 salt) external returns (address) {
        return _deployBox(salt);
    }
}

/// What a signed program may make the pool and the router do. Programs are built by hand here; the pool tests in
/// TacitEvmPoolGK.t.sol cover the programs real transacts produce.
contract CallPolicyTest is Test {
    TacitEvmPoolGK pool;
    RouterHarness router;
    MockSchnorrStakeRegistry registry;
    address bob = makeAddr("bob");

    function setUp() public {
        vm.roll(100);
        registry = new MockSchnorrStakeRegistry();
        pool = new TacitEvmPoolGK(address(new AcceptTransact()), address(0xA75), address(registry));
        router = new RouterHarness(address(pool), address(0xA75), address(registry));
        vm.deal(address(pool), 1 ether); // something a forged program could try to move
    }

    // ── the pool ──

    function _one(StateUpdateType t, bytes memory arg) internal pure returns (bytes memory) {
        StateUpdateType[] memory types = new StateUpdateType[](1);
        bytes[] memory args = new bytes[](1);
        types[0] = t;
        args[0] = arg;
        return abi.encode(types, args);
    }

    function _call(address target, uint256 value, bytes memory data) internal pure returns (bytes memory) {
        return _one(StateUpdateType.CALL, abi.encode(target, value, data, bytes32(0), type(uint256).max));
    }

    /// Settle `updates` as a signed transact() program.
    function _settle(bytes memory updates) internal {
        _settleExpecting(updates, "");
    }

    /// Stage `updates` as signed, then settle it, expecting `err` when it is set. The expectation is armed after the
    /// view calls staging makes, so it applies to the settlement.
    function _settleExpecting(bytes memory updates, bytes memory err) internal {
        uint256 ti = pool.stateTransitionCount();
        bytes4 sel = TacitEvmPoolGK.transact.selector;
        registry.expect(pool.getMessageHash(ti, sel, updates));
        if (err.length != 0) vm.expectRevert(err);
        pool.verifyAndUpdate(uint32(block.number - 1), updates, ti, sel, 0, address(0), new address[](0));
    }

    function _notAllowed() internal pure returns (bytes memory) {
        return abi.encodeWithSelector(TacitEvmPoolGK.CallNotAllowed.selector, 0);
    }

    function test_pool_allows_a_plain_eth_payout() public {
        _settle(_call(bob, 0.1 ether, ""));
        assertEq(bob.balance, 0.1 ether);
    }

    function test_pool_allows_the_checkBacked_self_call() public {
        _settle(_call(address(pool), 0, abi.encodeCall(TacitEvmPoolGK.checkBacked, ())));
    }

    function test_pool_rejects_a_call_with_data() public {
        address token = makeAddr("token");
        _settleExpecting(_call(token, 0, abi.encodeWithSignature("transfer(address,uint256)", bob, 1)), _notAllowed());
    }

    function test_pool_rejects_other_self_calls() public {
        bytes memory data = abi.encodeWithSignature("supportsInterface(bytes4)", bytes4(0x01ffc9a7));
        _settleExpecting(_call(address(pool), 0, data), abi.encodeWithSelector(StateChangeHandlerLib.SelfCall.selector, 0, bytes4(data)));
    }

    function test_pool_rejects_checkBacked_with_value() public {
        _settleExpecting(_call(address(pool), 1, abi.encodeCall(TacitEvmPoolGK.checkBacked, ())), _notAllowed());
    }

    function test_pool_allows_the_forced_transfer_create() public {
        bytes memory initcode = abi.encodePacked(hex"73", bob, hex"ff"); // PUSH20 bob SELFDESTRUCT
        _settle(_one(StateUpdateType.CREATE, abi.encode(uint256(0.2 ether), initcode, address(0))));
        assertEq(bob.balance, 0.2 ether);
    }

    function test_pool_rejects_other_deployments() public {
        bytes memory initcode = hex"600a600c600039600a6000f3602a60005260206000f3";
        _settleExpecting(_one(StateUpdateType.CREATE, abi.encode(uint256(0), initcode, address(0))), _notAllowed());
        _settleExpecting(_one(StateUpdateType.CREATE2, abi.encode(bytes32(0), uint256(0), initcode)), _notAllowed());
    }

    // ── the router ──

    function _rejected() internal {
        vm.expectRevert(abi.encodeWithSelector(TacitEvmPoolRouterGK.CallNotAllowed.selector, 0));
    }

    function test_router_allows_nesting_only_the_pool() public {
        router.authorize(StateUpdateType.NESTED, address(pool), 1 ether, "");
        _rejected();
        router.authorize(StateUpdateType.NESTED, bob, 0, "");
    }

    function test_router_allows_deploying_only_a_box() public {
        bytes memory boxInit = LibClone.initCode_PUSH0(router.boxImpl());
        router.authorize(StateUpdateType.CREATE2, address(0), 0, boxInit);
        _rejected();
        router.authorize(StateUpdateType.CREATE2, address(0), 1, boxInit);
        _rejected();
        router.authorize(StateUpdateType.CREATE2, address(0), 0, LibClone.initCode_PUSH0(bob));
        _rejected();
        router.authorize(StateUpdateType.CREATE, address(0), 0, boxInit);
    }

    function test_router_allows_emptying_a_box_into_itself() public {
        address box = router.deployBox(keccak256("salt"));
        router.authorize(StateUpdateType.CALL, box, 0, abi.encodeCall(TacitBoxGK.close, ()));
        router.authorize(StateUpdateType.CALL, box, 0, abi.encodeCall(TacitBoxGK.release, (address(0), address(router), 1 ether)));
    }

    function test_router_rejects_other_box_calls() public {
        address box = router.deployBox(keccak256("salt"));
        _rejected(); // releasing anywhere but the router
        router.authorize(StateUpdateType.CALL, box, 0, abi.encodeCall(TacitBoxGK.release, (address(0), bob, 1 ether)));
        _rejected(); // with value
        router.authorize(StateUpdateType.CALL, box, 1, abi.encodeCall(TacitBoxGK.close, ()));
        _rejected(); // running a call intent
        router.authorize(StateUpdateType.CALL, box, 0, abi.encodeWithSelector(TacitBoxGK.run.selector, uint256(0)));
        _rejected(); // a plain transfer to the box
        router.authorize(StateUpdateType.CALL, box, 0, "");
    }

    function test_router_rejects_calls_to_anything_but_a_box() public {
        _rejected();
        router.authorize(StateUpdateType.CALL, bob, 0, "");
        _rejected();
        router.authorize(StateUpdateType.CALL, address(pool), 0, abi.encodeCall(TacitBoxGK.close, ()));
        address impl = router.boxImpl();
        _rejected(); // the box implementation itself isn't a box
        router.authorize(StateUpdateType.CALL, impl, 0, abi.encodeCall(TacitBoxGK.close, ()));
    }
}
