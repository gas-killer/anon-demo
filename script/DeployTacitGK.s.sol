// SPDX-License-Identifier: AGPL-3.0-only
pragma solidity 0.8.36;

import {Script, console2} from "forge-std/Script.sol";
import {TransactVerifier} from "../src/upstream/TransactVerifier.sol";
import {TacitEvmPoolGK} from "../src/TacitEvmPoolGK.sol";
import {TacitEvmPoolRouterGK} from "../src/TacitEvmPoolRouterGK.sol";

/// @notice Deploys the Gas Killer fork of Tacit's EVM pool: the ceremony's Groth16 verifier, TacitEvmPoolGK wired to
///         Gas Killer's Schnorr stake registry, and Tacit's router (receive boxes, deposit boxes, withdraw-and-call)
///         pointed at it. Writes deployments/<chainid>.json.
///
///   source .env   # PRIVATE_KEY, SEPOLIA_RPC_URL
///   forge script script/DeployTacitGK.s.sol --rpc-url sepolia --broadcast
///
/// Defaults are the live Sepolia Gas Killer deployment (read from the OnchainLife consumer); override with
/// GK_SCHNORR_REGISTRY / GK_AVS. No zRouter on Sepolia, so the router's swap entry points are off, as on MegaETH.
contract DeployTacitGK is Script {
    /// Runtime code hash of the ceremony verifier Tacit runs on Ethereum, Base and Robinhood Chain
    /// (0x000000b1c0e84CEc8AdF8278B90c4d6400DfB153).
    bytes32 constant CEREMONY_VERIFIER_CODEHASH = 0x2d705e73a5284201595f32d5e1a53ade69d080d18f2f5574db478ce618bba3ac;

    /// The testnet fleet's registry since 2026-10-20. It implements ISchnorrApprovalRegistry, which nested settlement needs.
    address constant SEPOLIA_SCHNORR_REGISTRY = 0xC3550328D09EDC4dfda4f171fB1CE39269A2E4f0;
    address constant SEPOLIA_GK_AVS = 0x0eF3c25243004C0F81Dc678c3411E619D61577ef;
    /// poseidon-solidity's deterministic PoseidonT5: the same address on every chain.
    address constant POSEIDON_T5 = 0x555333f3f677Ca3930Bf7c56ffc75144c51D9767;

    function run() external {
        address registry = vm.envOr("GK_SCHNORR_REGISTRY", SEPOLIA_SCHNORR_REGISTRY);
        address avs = vm.envOr("GK_AVS", SEPOLIA_GK_AVS);
        require(registry.code.length != 0, "no Schnorr registry at GK_SCHNORR_REGISTRY");
        require(POSEIDON_T5.code.length != 0, "PoseidonT5 is not deployed on this chain");

        vm.startBroadcast(vm.envUint("PRIVATE_KEY"));
        uint256 startBlock = block.number;
        // VERIFIER reuses a deployed ceremony verifier (its code hash is checked below); creating one costs ~4.4M gas.
        address reuse = vm.envOr("VERIFIER", address(0));
        TransactVerifier verifier = reuse != address(0) ? TransactVerifier(reuse) : new TransactVerifier();
        TacitEvmPoolGK pool = new TacitEvmPoolGK(address(verifier), avs, registry);
        TacitEvmPoolRouterGK router = new TacitEvmPoolRouterGK(address(pool), address(0), POSEIDON_T5, avs, registry);
        vm.stopBroadcast();

        require(address(verifier).codehash == CEREMONY_VERIFIER_CODEHASH, "verifier is not the ceremony's");

        console2.log("verifier", address(verifier));
        console2.log("pool    ", address(pool));
        console2.log("router  ", address(router));

        string memory k = "deployment";
        vm.serializeUint(k, "chainId", block.chainid);
        vm.serializeUint(k, "deployBlock", startBlock);
        vm.serializeAddress(k, "verifier", address(verifier));
        vm.serializeAddress(k, "pool", address(pool));
        vm.serializeAddress(k, "router", address(router));
        // The client derives receive boxes from the first and call escrows from the second (client/patch-tacit.mjs).
        vm.serializeAddress(k, "receiveBoxImpl", router.receiveBoxImpl());
        vm.serializeAddress(k, "boxImpl", router.boxImpl());
        vm.serializeAddress(k, "poseidonT5", POSEIDON_T5);
        vm.serializeAddress(k, "schnorrRegistry", registry);
        string memory out = vm.serializeAddress(k, "gkAvs", avs);
        vm.writeJson(out, string.concat(vm.projectRoot(), "/deployments/", vm.toString(block.chainid), ".json"));
    }
}
