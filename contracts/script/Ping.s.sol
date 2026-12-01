// SPDX-License-Identifier: MIT
pragma solidity 0.8.29;

import {Script} from "forge-std/Script.sol";
import {IPayable} from "@reactive/src/interfaces/IPayable.sol";
import {OmniPingSource} from "../src/ping/OmniPingSource.sol";
import {OmniPingReactive} from "../src/ping/OmniPingReactive.sol";
import {OmniPingReceiver} from "../src/ping/OmniPingReceiver.sol";

abstract contract PingScript is Script {
    address internal constant BASE_PROXY = 0x476F44b11F5C942c58f4c8E3d0300E5710743585;

    function operator() internal view returns (address result) {
        result = vm.envAddress("DEPLOYER_ADDRESS");
        require(result != address(0), "Set public DEPLOYER_ADDRESS");
    }
}

contract DeployPingSource is PingScript {
    function run() external returns (OmniPingSource result) {
        require(block.chainid == 84532, "Base Sepolia only");
        address signer = operator();
        vm.startBroadcast(signer);
        result = new OmniPingSource(signer);
        vm.stopBroadcast();
    }
}

contract DeployPingEngine is PingScript {
    function run() external returns (OmniPingReactive result) {
        require(block.chainid == 5318007, "Lasna only");
        address signer = operator();
        address source = vm.envAddress("PING_SOURCE_ADDRESS");
        uint256 gas = vm.envOr("PING_CALLBACK_GAS", uint256(1_500_000));
        require(gas <= type(uint64).max, "Callback gas overflow");
        vm.startBroadcast(signer);
        result = new OmniPingReactive(source, signer, uint64(gas));
        vm.stopBroadcast();
    }
}

contract DeployPingReceiver is PingScript {
    function run() external returns (OmniPingReceiver result) {
        require(block.chainid == 84532 && BASE_PROXY.code.length > 0, "Missing Base proxy");
        address signer = operator();
        address engine = vm.envAddress("PING_ENGINE_ADDRESS");
        vm.startBroadcast(signer);
        result = new OmniPingReceiver(IPayable(payable(BASE_PROXY)), engine);
        vm.stopBroadcast();
    }
}

contract ActivatePing is PingScript {
    function run() external {
        require(block.chainid == 5318007, "Lasna only");
        address signer = operator();
        address engine = vm.envAddress("PING_ENGINE_ADDRESS");
        address receiver = vm.envAddress("PING_RECEIVER_ADDRESS");
        require(engine.code.length > 0, "Missing engine");
        require(OmniPingReactive(payable(engine)).operator() == signer, "Wrong engine operator");
        vm.startBroadcast(signer);
        OmniPingReactive(payable(engine)).activate(receiver);
        vm.stopBroadcast();
    }
}

contract RequestPing is PingScript {
    function run() external returns (uint256 nonce) {
        require(block.chainid == 84532, "Base Sepolia only");
        address signer = operator();
        address source = vm.envAddress("PING_SOURCE_ADDRESS");
        bytes32 challenge = vm.envBytes32("PING_CHALLENGE");
        require(source.code.length > 0 && OmniPingSource(source).operator() == signer, "Wrong source operator");
        vm.startBroadcast(signer);
        nonce = OmniPingSource(source).requestPing(challenge);
        vm.stopBroadcast();
    }
}
