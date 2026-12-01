// SPDX-License-Identifier: MIT
pragma solidity 0.8.29;
import {StdInvariant} from "forge-std/StdInvariant.sol";
import {ExitPulseBase} from "./ExitPulse.t.sol";
import {ExitPulseQueue4626} from "../src/ExitPulseQueue4626.sol";
import {CreditPoolFixture} from "../src/demo/CreditPoolFixture.sol";
import {MockAsset} from "../src/demo/MockAsset.sol";
import {SettlementExecutor} from "../src/SettlementExecutor.sol";
import {LocalProxy} from "./LocalTransport.sol";
import {Vm} from "forge-std/Vm.sol";

contract ConservationHandler {
    Vm constant vm = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));
    ExitPulseQueue4626 queue;
    CreditPoolFixture pool;
    MockAsset asset;
    LocalProxy proxy;
    SettlementExecutor executor;
    address engine;
    address alice;
    address bob;
    uint256 public paidAlice;
    uint256 public paidBob;
    uint256 public nonce;
    uint256 public applied;
    uint256 public replayed;

    constructor(
        ExitPulseQueue4626 q,
        CreditPoolFixture p,
        MockAsset a,
        LocalProxy x,
        SettlementExecutor e,
        address en,
        address al,
        address bo
    ) {
        queue = q;
        pool = p;
        asset = a;
        proxy = x;
        executor = e;
        engine = en;
        alice = al;
        bob = bo;
        asset.approve(address(pool), type(uint256).max);
    }

    function repayAndSettle(uint256 raw) external {
        uint256 debt = pool.debt();
        if (debt == 0) return;
        uint256 a = 1 + raw % debt;
        pool.repay(a);
        uint256 beforeReserve = queue.reservedAssets();
        _settle(++nonce);
        if (queue.reservedAssets() > beforeReserve) ++applied;
    }

    function replay() external {
        if (nonce == 0) return;
        uint256 beforeReserve = queue.reservedAssets();
        _settle(nonce);
        require(beforeReserve == queue.reservedAssets(), "Duplicate economic effect");
        ++replayed;
    }

    function _settle(uint256 id) private {
        proxy.deliver(
            address(executor), engine, abi.encodeCall(executor.settle, (address(0), bytes32(id), 1, 100e6, 1, 1))
        );
    }

    function claimAlice(uint256 raw) external {
        uint256 a = queue.claimableAssets(1, alice);
        if (a == 0) return;
        a = 1 + raw % a;
        paidAlice += a;
        vm.prank(alice);
        queue.claimAssets(1, a, alice);
    }

    function claimBob(uint256 raw) external {
        uint256 a = queue.claimableAssets(1, bob);
        if (a == 0) return;
        a = 1 + raw % a;
        paidBob += a;
        vm.prank(bob);
        queue.claimAssets(1, a, bob);
    }
}

contract ConservationInvariantTest is ExitPulseBase {
    ConservationHandler handler;

    function setUp() public override {
        super.setUp();
        _request();
        handler = new ConservationHandler(queue, pool, asset, proxy, executor, address(engine), alice, bob);
        asset.transfer(address(handler), 100e6);
        targetContract(address(handler));
    }

    function invariantIndependentConservationModel() public view {
        uint256 repaid = 100e6 - pool.debt();
        uint256 filled = repaid / 5 * 5;
        assertEq(queue.fulfilledShares(1, alice), filled * 3 / 5);
        assertEq(queue.fulfilledShares(1, bob), filled * 2 / 5);
        assertEq(queue.reservedAssets(), filled - handler.paidAlice() - handler.paidBob());
        assertEq(asset.balanceOf(address(queue)), queue.reservedAssets());
        assertEq(queue.trackedEscrowShares(), 100e6 - filled);
        assertEq(pool.cash() + pool.debt(), pool.principal());
        assertEq(queue.claimableAssets(1, alice) + handler.paidAlice(), filled * 3 / 5);
        assertEq(queue.claimableAssets(1, bob) + handler.paidBob(), filled * 2 / 5);
    }
}
