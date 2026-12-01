// SPDX-License-Identifier: MIT
pragma solidity 0.8.29;

import {Test} from "forge-std/Test.sol";
import {IPayable} from "@reactive/src/interfaces/IPayable.sol";
import {IReactive} from "@reactive/src/interfaces/IReactive.sol";
import {OmniPingSource} from "../src/ping/OmniPingSource.sol";
import {OmniPingReactive} from "../src/ping/OmniPingReactive.sol";
import {OmniPingReceiver} from "../src/ping/OmniPingReceiver.sol";
import {LocalSystem, LocalProxy} from "./LocalTransport.sol";

contract OmniPingTest is Test {
    address constant SYSTEM = 0x8888888888888888888888888888888888888888;
    LocalSystem system;
    LocalProxy proxy;
    OmniPingSource source;
    OmniPingReactive engine;
    OmniPingReceiver receiver;
    bytes32 constant CHALLENGE = keccak256("ExitPulse authenticated ping");

    function setUp() public {
        vm.chainId(5318007);
        vm.etch(SYSTEM, address(new LocalSystem()).code);
        system = LocalSystem(payable(SYSTEM));
        proxy = new LocalProxy();
        source = new OmniPingSource(address(this));
        engine = new OmniPingReactive(address(source), address(this), 1_500_000);
        receiver = new OmniPingReceiver(IPayable(payable(address(proxy))), address(engine));
        engine.activate(address(receiver));
    }

    function record(uint256 nonce) internal view returns (IReactive.LogRecord memory l) {
        l.chainId = 84532;
        l.contractAddress = address(source);
        l.topic0 = engine.PING_TOPIC();
        l.topic1 = nonce;
        l.topic2 = uint256(CHALLENGE);
        l.opCode = 3;
    }

    function testTypedRoundTripUsesInjectedEngineAndDeduplicates() public {
        assertEq(source.requestPing(CHALLENGE), 1);
        system.deliverLog(engine, record(1));
        assertEq(system.callbacks(), 1);
        assertEq(system.lastRecipient(), address(receiver));
        proxy.deliver(address(receiver), address(engine), system.lastPayload());
        assertEq(receiver.challenges(1), CHALLENGE);
        assertEq(receiver.receivedCount(), 1);
        proxy.deliver(address(receiver), address(engine), system.lastPayload());
        system.deliverLog(engine, record(1));
        assertEq(receiver.receivedCount(), 1);
        assertEq(system.callbacks(), 1);
    }

    function testSourceAndActivationAreRestricted() public {
        vm.prank(address(0xB0B));
        vm.expectRevert("Unauthorized operator");
        source.requestPing(CHALLENGE);
        vm.expectRevert("Zero challenge");
        source.requestPing(bytes32(0));
        vm.expectRevert("Configuration frozen");
        engine.activate(address(receiver));
    }

    function testBothCallbackIdentitiesAndOnlySystemAreRequired() public {
        vm.expectRevert();
        receiver.acknowledge(address(engine), 1, CHALLENGE);
        vm.expectRevert();
        proxy.deliver(address(receiver), address(0xB0B), abi.encodeCall(receiver.acknowledge, (address(0), 1, CHALLENGE)));
        IReactive.LogRecord memory l = record(1);
        vm.expectRevert();
        engine.react(l);
        assertEq(receiver.receivedCount(), 0);
    }

    function testWrongOriginsAndMalformedRecordsCannotSchedule() public {
        IReactive.LogRecord memory l = record(1);
        l.chainId = 1;
        system.deliverLog(engine, l);
        l = record(1);
        l.contractAddress = address(0xB0B);
        system.deliverLog(engine, l);
        l = record(1);
        l.opCode = 4;
        system.deliverLog(engine, l);
        l = record(1);
        l.data = hex"00";
        system.deliverLog(engine, l);
        assertEq(system.callbacks(), 0);
        assertEq(engine.lastDispatchedNonce(), 0);
    }

    function testConflictingDuplicateCannotReplaceChallenge() public {
        proxy.deliver(address(receiver), address(engine), abi.encodeCall(receiver.acknowledge, (address(0), 1, CHALLENGE)));
        vm.expectRevert("Challenge mismatch");
        proxy.deliver(address(receiver), address(engine), abi.encodeCall(receiver.acknowledge, (address(0), 1, bytes32(uint256(1)))));
        assertEq(receiver.challenges(1), CHALLENGE);
        assertEq(receiver.receivedCount(), 1);
    }
}
