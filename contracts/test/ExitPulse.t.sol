// SPDX-License-Identifier: MIT
pragma solidity 0.8.29;
import {Test, Vm} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IERC4626} from "@openzeppelin/contracts/interfaces/IERC4626.sol";
import {IPayable} from "@reactive/src/interfaces/IPayable.sol";
import {IReactive} from "@reactive/src/interfaces/IReactive.sol";
import {MockAsset} from "../src/demo/MockAsset.sol";
import {CreditPoolFixture} from "../src/demo/CreditPoolFixture.sol";
import {LegacyVault4626Fixture} from "../src/demo/LegacyVault4626Fixture.sol";
import {ExitPulseQueue4626} from "../src/ExitPulseQueue4626.sol";
import {LiquiditySignalAdapter} from "../src/LiquiditySignalAdapter.sol";
import {SettlementExecutor} from "../src/SettlementExecutor.sol";
import {ExitPulseReactive} from "../src/ExitPulseReactive.sol";
import {IExitSettlementTarget, IExitLiquiditySignal} from "../src/interfaces/IExitSettlementTarget.sol";
import {LocalSystem, LocalProxy} from "./LocalTransport.sol";

contract ExitPulseBase is Test {
    MockAsset asset;
    CreditPoolFixture pool;
    LegacyVault4626Fixture vault;
    ExitPulseQueue4626 queue;
    LiquiditySignalAdapter signal;
    SettlementExecutor executor;
    ExitPulseReactive engine;
    LocalSystem system;
    LocalProxy proxy;
    address alice = address(0xA11CE);
    address bob = address(0xB0B);
    address constant SYSTEM = 0x8888888888888888888888888888888888888888;

    function setUp() public virtual {
        vm.chainId(84532);
        vm.warp(1000);
        vm.etch(SYSTEM, address(new LocalSystem()).code);
        system = LocalSystem(payable(SYSTEM));
        proxy = new LocalProxy();
        asset = new MockAsset();
        pool = new CreditPoolFixture(asset, address(this));
        vault = new LegacyVault4626Fixture(asset, pool);
        queue = new ExitPulseQueue4626(IERC4626(address(vault)), 1e27, 1000e6);
        signal = new LiquiditySignalAdapter(address(queue), IERC4626(address(vault)));
        pool.configure(address(vault), IExitLiquiditySignal(address(signal)));
        vault.configureSignal(IExitLiquiditySignal(address(signal)));
        engine = new ExitPulseReactive(84532, address(queue), address(signal), address(asset), 1000e6, 1_500_000);
        executor = new SettlementExecutor(
            IPayable(payable(address(proxy))),
            address(engine),
            IExitSettlementTarget(address(queue)),
            IExitLiquiditySignal(address(signal))
        );
        queue.configure(address(executor), IExitLiquiditySignal(address(signal)));
        engine.activate(address(executor));
        _deposit(alice, 60e6);
        _deposit(bob, 40e6);
        pool.borrow(100e6);
    }

    function _deposit(address who, uint256 amount) internal {
        asset.mint(who, amount);
        vm.startPrank(who);
        asset.approve(address(vault), amount);
        vault.deposit(amount, who);
        vault.approve(address(queue), amount);
        vm.stopPrank();
    }

    function _request() internal {
        vm.prank(alice);
        queue.requestExit(60e6, alice, 0);
        vm.prank(bob);
        queue.requestExit(40e6, bob, 0);
        vm.warp(block.timestamp + 5);
        queue.sealIfMature(1);
    }

    function _repay(uint256 amount) internal {
        asset.approve(address(pool), amount);
        pool.repay(amount);
    }

    function _settle(bytes32 id, uint256 cap) internal {
        proxy.deliver(
            address(executor), address(engine), abi.encodeCall(executor.settle, (address(0), id, 1, cap, 1, 1))
        );
    }
}

contract ExitPulseTest is ExitPulseBase {
    function testPartialAndFinalClaimsConserveActualAssets() public {
        _request();
        assertEq(vault.maxRedeem(address(queue)), 0);
        assertEq(vault.previewRedeem(60e6), 60e6);
        _repay(25e6);
        _settle(bytes32(uint256(1)), 100e6);
        assertEq(queue.claimableAssets(1, alice), 15e6);
        assertEq(queue.claimableAssets(1, bob), 10e6);
        assertEq(queue.pendingShares(1, alice), 45e6);
        assertEq(queue.pendingShares(1, bob), 30e6);
        assertEq(asset.balanceOf(address(queue)), 25e6);
        assertEq(queue.reservedAssets(), 25e6);
        vm.prank(alice);
        queue.claimAssets(1, 15e6, alice);
        _repay(75e6);
        _settle(bytes32(uint256(2)), 100e6);
        assertEq(queue.claimableAssets(1, alice), 45e6);
        assertEq(queue.claimableAssets(1, bob), 40e6);
        vm.prank(bob);
        queue.claimAssets(1, 40e6, bob);
        vm.prank(alice);
        queue.claimAssets(1, 45e6, alice);
        assertEq(asset.balanceOf(alice), 60e6);
        assertEq(asset.balanceOf(bob), 40e6);
        assertEq(queue.reservedAssets(), 0);
        assertEq(queue.activeEpochs().length, 0);
        assertEq(pool.principal(), 0);
    }

    function testDuplicateCommandCannotRedeemTwiceAndAlteredPayloadFails() public {
        _request();
        _repay(25e6);
        _settle(bytes32(uint256(1)), 100e6);
        _settle(bytes32(uint256(1)), 100e6);
        assertEq(queue.reservedAssets(), 25e6);
        assertEq(queue.trackedEscrowShares(), 75e6);
        vm.expectRevert("Payload mismatch");
        _settle(bytes32(uint256(1)), 99e6);
    }

    function testBothCallbackIdentitiesRequired() public {
        vm.expectRevert();
        executor.settle(address(engine), bytes32(0), 1, 1e6, 0, 0);
        vm.expectRevert();
        proxy.deliver(address(executor), alice, abi.encodeCall(executor.settle, (address(0), bytes32(0), 1, 1e6, 0, 0)));
        IReactive.LogRecord memory forged = _queueRecord(1, 100e6);
        vm.expectRevert();
        engine.react(forged);
    }

    function testOperatorRevocationAndShareAllowanceDoesNotAuthorizeClaim() public {
        _request();
        _repay(25e6);
        _settle(bytes32(uint256(1)), 100e6);
        vm.prank(alice);
        vault.approve(bob, type(uint256).max);
        vm.prank(bob);
        vm.expectRevert();
        queue.claimAssetsFor(1, 1, bob, alice);
        vm.prank(alice);
        queue.setOperator(bob, true);
        vm.prank(bob);
        queue.claimAssetsFor(1, 1, alice, alice);
        vm.prank(alice);
        queue.setOperator(bob, false);
        vm.prank(bob);
        vm.expectRevert();
        queue.claimAssetsFor(1, 1, bob, alice);
        assertEq(queue.claimableAssets(1, alice), 15e6 - 1);
    }

    function testUnfundedAndPausedSettlementNeverCreatesClaimability() public {
        _request();
        _settle(bytes32(uint256(1)), 100e6);
        assertEq(queue.reservedAssets(), 0);
        _repay(25e6);
        queue.setPause(1, true);
        _settle(bytes32(uint256(2)), 100e6);
        assertEq(queue.reservedAssets(), 0);
        queue.setPause(1, false);
        _settle(bytes32(uint256(3)), 100e6);
        queue.setPause(1, true);
        vm.prank(alice);
        queue.claimAssets(1, 15e6, alice);
        assertEq(asset.balanceOf(alice), 15e6);
    }

    function testRequestsAndSealAreAtomicAndBounded() public {
        vm.prank(alice);
        vm.expectRevert();
        queue.requestExit(1, alice, 0);
        assertEq(queue.lastEpoch(), 0);
        assertEq(vault.balanceOf(alice), 60e6);
        vm.prank(alice);
        queue.requestExit(60e6, alice, 0);
        vm.expectRevert();
        queue.sealIfMature(1);
        vm.warp(block.timestamp + 5);
        queue.sealIfMature(1);
        assertTrue(queue.cohort(1).isSealed);
        vm.prank(bob);
        queue.requestExit(40e6, bob, 0);
        vm.warp(block.timestamp + 5);
        queue.sealIfMature(2);
        _repay(25e6);
        proxy.deliver(
            address(executor),
            address(engine),
            abi.encodeCall(executor.settle, (address(0), bytes32(uint256(1)), 2, 40e6, 1, 1))
        );
        assertEq(queue.claimableAssets(2, bob), 0);
    }

    function _queueRecord(uint256 seq, uint256 pending) internal view returns (IReactive.LogRecord memory l) {
        l.chainId = 84532;
        l.contractAddress = address(queue);
        l.topic0 = engine.QUEUE_TOPIC();
        l.topic1 = uint256(uint160(address(queue)));
        l.topic2 = uint256(uint160(address(asset)));
        l.topic3 = seq;
        l.opCode = 4;
        l.data = abi.encode(uint256(1), pending, uint256(5), true, false, pending, uint64(block.timestamp), uint32(2));
    }

    function _capacityRecord(uint256 seq, uint256 amount) internal view returns (IReactive.LogRecord memory l) {
        l.chainId = 84532;
        l.contractAddress = address(signal);
        l.topic0 = engine.LIQUIDITY_TOPIC();
        l.topic1 = uint256(uint160(address(queue)));
        l.topic2 = uint256(uint160(address(asset)));
        l.topic3 = seq;
        l.opCode = 4;
        l.data = abi.encode(amount, uint256(1e27), false, uint64(block.timestamp), uint32(2));
    }

    function _ackRecord(bytes32 id, uint256 qSeq, uint256 lSeq) internal view returns (IReactive.LogRecord memory l) {
        l.chainId = 84532;
        l.contractAddress = address(executor);
        l.topic0 = engine.ACK_TOPIC();
        l.topic1 = uint256(id);
        l.topic2 = uint256(uint160(address(queue)));
        l.topic3 = 1;
        l.opCode = 4;
        l.data = abi.encode(uint8(0), uint256(25e6), uint256(25e6), qSeq, lSeq, uint64(block.timestamp), false);
    }

    function testStatefulJoinAndBothAckBarriers() public {
        system.deliverLog(engine, _capacityRecord(1, 25e6));
        assertEq(system.callbacks(), 0);
        system.deliverLog(engine, _queueRecord(1, 100e6));
        assertEq(system.callbacks(), 1);
        (bytes32 id,,,,,,,) = engine.flight();
        system.deliverLog(engine, _ackRecord(id, 2, 2));
        assertEq(system.callbacks(), 1);
        system.deliverLog(engine, _queueRecord(2, 75e6));
        assertEq(system.callbacks(), 1);
        system.deliverLog(engine, _capacityRecord(2, 75e6));
        assertEq(system.callbacks(), 2);
        system.deliverLog(engine, _queueRecord(1, 100e6));
        assertEq(system.callbacks(), 2);
    }

    function testMalformedSnapshotsCannotPoisonCache() public {
        IReactive.LogRecord memory l = _queueRecord(1, 100e6);
        l.data =
            abi.encode(
            uint256(1), uint256(100e6), uint256(5), uint256(2), uint256(0), uint256(100e6), uint256(1), uint256(2)
        );
        system.deliverLog(engine, l);
        (uint256 seq,,,,,,,,) = engine.queue();
        assertEq(seq, 0);
        l = _queueRecord(1, 100e6);
        l.topic1 |= 1 << 200;
        system.deliverLog(engine, l);
        (seq,,,,,,,,) = engine.queue();
        assertEq(seq, 0);
    }

    function testNoopRefreshSuppressionAndCapacityChangeRecovery() public {
        system.deliverLog(engine, _queueRecord(1, 100e6));
        system.deliverLog(engine, _capacityRecord(1, 25e6));
        (bytes32 id,,,,,,,) = engine.flight();
        IReactive.LogRecord memory ack = _ackRecord(id, 2, 2);
        ack.data = abi.encode(uint8(2), uint256(0), uint256(0), uint256(2), uint256(2), uint64(block.timestamp), false);
        system.deliverLog(engine, ack);
        system.deliverLog(engine, _queueRecord(2, 100e6));
        system.deliverLog(engine, _capacityRecord(2, 25e6));
        assertEq(system.callbacks(), 1);
        system.deliverLog(engine, _queueRecord(3, 100e6));
        system.deliverLog(engine, _capacityRecord(3, 25e6));
        assertEq(system.callbacks(), 1);
        system.deliverLog(engine, _capacityRecord(4, 0));
        system.deliverLog(engine, _capacityRecord(5, 25e6));
        assertEq(system.callbacks(), 2);
    }

    function testNoopAckCannotSuppressNewEconomicFactsAlreadyReceived() public {
        system.deliverLog(engine, _queueRecord(1, 100e6));
        system.deliverLog(engine, _capacityRecord(1, 25e6));
        (bytes32 id,,,,,,,) = engine.flight();
        system.deliverLog(engine, _queueRecord(2, 100e6));
        system.deliverLog(engine, _capacityRecord(2, 75e6));
        IReactive.LogRecord memory ack = _ackRecord(id, 2, 2);
        ack.data = abi.encode(uint8(5), uint256(0), uint256(0), uint256(2), uint256(2), uint64(block.timestamp), false);
        system.deliverLog(engine, ack);
        assertEq(system.callbacks(), 2);
    }

    function testRetriesKeepPayloadAndSuspendAfterBudget() public {
        system.deliverLog(engine, _queueRecord(1, 100e6));
        system.deliverLog(engine, _capacityRecord(1, 25e6));
        bytes memory original = system.lastPayload();
        IReactive.LogRecord memory tick;
        tick.chainId = block.chainid;
        tick.contractAddress = engine.CRON();
        tick.topic0 = engine.CRON_TOPIC();
        tick.opCode = 1;
        tick.data = abi.encode(uint256(1));
        vm.warp(block.timestamp + 15);
        system.deliverLog(engine, tick);
        assertEq(system.lastPayload(), original);
        vm.warp(block.timestamp + 30);
        system.deliverLog(engine, tick);
        vm.warp(block.timestamp + 60);
        system.deliverLog(engine, tick);
        vm.warp(block.timestamp + 60);
        system.deliverLog(engine, tick);
        assertEq(system.callbacks(), 4);
        assertTrue(engine.recoverySuspended());
        assertFalse(engine.cronEnabled());
    }

    function testFuzzPartialFairnessAndClaimConservation(uint32 raw) public {
        uint256 amount = bound(uint256(raw), 5, 100e6);
        amount = amount / 5 * 5;
        _request();
        _repay(amount);
        _settle(bytes32(uint256(1)), 100e6);
        uint256 a = queue.claimableAssets(1, alice);
        uint256 b = queue.claimableAssets(1, bob);
        assertEq(a * 40, b * 60);
        assertEq(a + b, amount);
        assertEq(queue.reservedAssets(), amount);
        vm.prank(bob);
        queue.claimAssets(1, b, bob);
        vm.prank(alice);
        queue.claimAssets(1, a, alice);
        assertEq(queue.reservedAssets(), 0);
        assertEq(pool.cash() + pool.debt(), pool.principal());
    }
}
