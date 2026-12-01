// SPDX-License-Identifier: MIT
pragma solidity 0.8.29;
import {Vm} from "forge-std/Test.sol";
import {IReactive} from "@reactive/src/interfaces/IReactive.sol";
import {ExitPulseBase} from "./ExitPulse.t.sol";

/// @notice Failure drills on real queue assets with a local provider accounting model.
/// These tests do not establish live provider billing or callback gas headroom.
contract RecoveryTest is ExitPulseBase {
    uint256 private recordNonce;

    function _forward(Vm.Log[] memory logs, bool ackOnly) private {
        for (uint256 i; i < logs.length; ++i) {
            Vm.Log memory l = logs[i];
            if (l.topics.length != 4) continue;
            if (ackOnly && l.emitter != address(executor)) continue;
            if (!ackOnly && l.emitter != address(queue) && l.emitter != address(signal)) continue;
            IReactive.LogRecord memory record;
            record.chainId = 84532;
            record.contractAddress = l.emitter;
            record.topic0 = uint256(l.topics[0]);
            record.topic1 = uint256(l.topics[1]);
            record.topic2 = uint256(l.topics[2]);
            record.topic3 = uint256(l.topics[3]);
            record.data = l.data;
            record.opCode = 4;
            record.blockNumber = block.number;
            record.blockHash = uint256(keccak256(abi.encode("local-block", block.number)));
            record.txHash = ++recordNonce;
            record.logIndex = i;
            system.deliverLog(engine, record);
        }
    }

    function _facts() private {
        vm.recordLogs();
        queue.publishQueueSnapshot();
        signal.publishSnapshot();
        _forward(vm.getRecordedLogs(), false);
    }

    function _tick(uint256 elapsed) private {
        vm.warp(block.timestamp + elapsed);
        IReactive.LogRecord memory record;
        record.chainId = block.chainid;
        record.contractAddress = engine.CRON();
        record.topic0 = engine.CRON_TOPIC();
        record.opCode = 1;
        record.data = abi.encode(block.number);
        system.deliverLog(engine, record);
    }

    function testLostAckRetryCannotAllocateTwiceAndBothFreshFactsAreRequired() public {
        _request(); _repay(25e6); _facts();
        bytes memory payload = system.lastPayload();
        (bytes32 id,,,,,,,) = engine.flight();
        vm.recordLogs();
        proxy.deliver(address(executor), address(engine), payload);
        Vm.Log[] memory original = vm.getRecordedLogs();
        assertEq(queue.reservedAssets(), 25e6);
        _tick(15);
        assertEq(system.lastPayload(), payload);
        vm.recordLogs();
        proxy.deliver(address(executor), address(engine), payload);
        Vm.Log[] memory duplicate = vm.getRecordedLogs();
        assertEq(queue.reservedAssets(), 25e6);
        assertEq(queue.trackedEscrowShares(), 75e6);
        assertEq(queue.claimableAssets(1, alice), 15e6);
        _forward(duplicate, true);
        (bytes32 afterId,,,,,,,bool active) = engine.flight();
        assertEq(afterId, id); assertFalse(active);
        uint256 count = system.callbacks();
        _forward(original, false);
        assertEq(system.callbacks(), count);
        // New executable liquidity, with the post-ACK queue snapshot already cached.
        vm.recordLogs(); _repay(75e6);
        _forward(vm.getRecordedLogs(), false);
        assertEq(system.callbacks(), count + 1);
        proxy.deliver(address(executor), address(engine), system.lastPayload());
        assertEq(queue.reservedAssets(), 100e6);
    }

    function testEngineDebtRequiresNativeFundingAndResumePreservesUnresolvedCommand() public {
        _request(); _repay(25e6); _facts();
        bytes memory payload = system.lastPayload();
        (bytes32 id,,,,,,,) = engine.flight();
        system.setDebt(address(engine), 0.01 ether);
        vm.deal(address(this), 1 ether);
        system.depositTo{value: 0.005 ether}(address(engine));
        assertEq(system.debt(address(engine)), 0.005 ether);
        assertEq(system.reserves(address(engine)), 0);
        vm.expectRevert("Cooldown or debt"); engine.resume();
        vm.expectRevert(); engine.coverDebt();
        vm.deal(address(engine), 0.007 ether);
        vm.prank(bob); engine.coverDebt();
        assertEq(system.debt(address(engine)), 0);
        assertEq(address(engine).balance, 0.002 ether);
        vm.prank(bob); engine.resume();
        assertEq(system.lastPayload(), payload);
        (bytes32 afterId,,,,,,uint8 retries,bool active) = engine.flight();
        assertEq(afterId, id); assertEq(retries, 0); assertTrue(active);
        vm.expectRevert("Cooldown or debt"); engine.resume();
        assertEq(queue.reservedAssets(), 0);
        proxy.deliver(address(executor), address(engine), payload);
        assertEq(queue.reservedAssets(), 25e6);
    }

    function testExecutorDebtCoverUsesOnlyNativeBalanceAndFixedProvider() public {
        _request(); _repay(25e6); _facts();
        bytes memory payload = system.lastPayload();
        proxy.setDebt(address(executor), 0.001 ether);
        vm.expectRevert("Executor provider debt");
        proxy.deliver(address(executor), address(engine), payload);
        vm.deal(address(this), 1 ether);
        proxy.depositTo{value: 0.0004 ether}(address(executor));
        assertEq(proxy.debt(address(executor)), 0.0006 ether);
        assertEq(proxy.reserves(address(executor)), 0);
        vm.expectRevert(); executor.coverDebt();
        vm.deal(address(executor), 0.0006 ether);
        vm.prank(alice); executor.coverDebt();
        assertEq(proxy.debt(address(executor)), 0);
        assertEq(address(executor).balance, 0);
        assertEq(queue.trackedEscrowShares(), 100e6);
        assertEq(asset.balanceOf(address(queue)), 0);
        proxy.deliver(address(executor), address(engine), payload);
        assertEq(queue.reservedAssets(), 25e6);
    }

    function testRetryExhaustionStopsCronUntilCooldownBoundedResume() public {
        _request(); _repay(25e6); _facts();
        bytes memory payload = system.lastPayload();
        _tick(15); _tick(30); _tick(60); _tick(60);
        assertEq(system.callbacks(), 4);
        assertTrue(engine.recoverySuspended()); assertFalse(engine.cronEnabled());
        uint256 subscriptions = system.subscriptions();
        uint256 unsubscriptions = system.unsubscriptions();
        for (uint256 i; i < 10; ++i) _tick(60);
        assertEq(system.callbacks(), 4);
        assertEq(system.subscriptions(), subscriptions);
        assertEq(system.unsubscriptions(), unsubscriptions);
        vm.prank(alice); engine.resume();
        assertEq(system.lastPayload(), payload);
        assertEq(system.callbacks(), 5);
        assertEq(system.subscriptions(), subscriptions + 1);
        assertFalse(engine.recoverySuspended()); assertTrue(engine.cronEnabled());
        vm.expectRevert("Cooldown or debt"); engine.resume();
    }

    function testReserveDepositsClearDebtBeforeCreditingExcess() public {
        vm.deal(address(this), 1 ether);
        system.setDebt(address(engine), 0.01 ether);
        system.depositTo{value: 0.004 ether}(address(engine));
        assertEq(system.debt(address(engine)), 0.006 ether);
        assertEq(system.reserves(address(engine)), 0);
        system.depositTo{value: 0.008 ether}(address(engine));
        assertEq(system.debt(address(engine)), 0);
        assertEq(system.reserves(address(engine)), 0.002 ether);
        assertEq(address(engine).balance, 0);
        proxy.setDebt(address(executor), 0.001 ether);
        proxy.depositTo{value: 0.003 ether}(address(executor));
        assertEq(proxy.debt(address(executor)), 0);
        assertEq(proxy.reserves(address(executor)), 0.002 ether);
    }

    function testMissedCapacityRefreshBudgetSuspendsThenFreshSnapshotsRecover() public {
        _request(); _facts();
        assertEq(system.callbacks(), 0);
        for (uint256 i; i < 6; ++i) _tick(60);
        assertEq(system.callbacks(), 6);
        assertEq(queue.reservedAssets(), 0);
        _tick(60);
        assertTrue(engine.recoverySuspended()); assertFalse(engine.cronEnabled());
        _tick(60); assertEq(system.callbacks(), 6);
        _repay(25e6); // Model a missed publication: do not forward its log.
        engine.resume();
        bytes memory refresh = system.lastPayload();
        vm.recordLogs();
        proxy.deliver(address(executor), address(engine), refresh);
        _forward(vm.getRecordedLogs(), false);
        assertEq(queue.reservedAssets(), 0); // Refresh itself never settles.
        proxy.deliver(address(executor), address(engine), system.lastPayload());
        assertEq(queue.claimableAssets(1, alice), 15e6);
        assertEq(queue.claimableAssets(1, bob), 10e6);
    }

    function testFundedClaimsRemainUsableWhileBothProvidersHaveDebt() public {
        _request(); _repay(25e6); _settle(bytes32(uint256(10)), 100e6);
        system.setDebt(address(engine), 1 ether);
        proxy.setDebt(address(executor), 1 ether);
        vm.prank(alice); queue.claimAssets(1, 15e6, alice);
        vm.prank(bob); queue.claimAssets(1, 10e6, bob);
        assertEq(asset.balanceOf(alice), 15e6);
        assertEq(asset.balanceOf(bob), 10e6);
        assertEq(queue.pendingShares(1, alice), 45e6);
        assertEq(queue.pendingShares(1, bob), 30e6);
        assertEq(queue.reservedAssets(), 0);
    }

    function testLowGasFailureRollsBackAndIdenticalPayloadCanLaterSucceed() public {
        _request(); _repay(25e6); _facts();
        bytes memory payload = system.lastPayload();
        (bytes32 id,,,,,,,) = engine.flight();
        (bool success,) = address(proxy).call{gas: 30_000}(abi.encodeCall(proxy.deliver, (address(executor), address(engine), payload)));
        assertFalse(success);
        assertEq(queue.reservedAssets(), 0);
        assertEq(queue.trackedEscrowShares(), 100e6);
        (,,,,,,,bool terminal) = executor.outcomes(id);
        assertFalse(terminal);
        proxy.deliver(address(executor), address(engine), payload);
        assertEq(queue.reservedAssets(), 25e6);
    }
}
