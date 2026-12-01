// SPDX-License-Identifier: MIT
pragma solidity 0.8.29;
import {Test} from "forge-std/Test.sol";
import {IERC4626} from "@openzeppelin/contracts/interfaces/IERC4626.sol";
import {MockAsset} from "../src/demo/MockAsset.sol";
import {ExitPulseQueue4626} from "../src/ExitPulseQueue4626.sol";
import {LiquiditySignalAdapter} from "../src/LiquiditySignalAdapter.sol";
import {IExitLiquiditySignal} from "../src/interfaces/IExitSettlementTarget.sol";
import {PricedSource} from "./VariablePrice.t.sol";

contract CohortFuzzTest is Test {
    MockAsset asset;
    PricedSource source;
    ExitPulseQueue4626 queue;
    address[] actors;
    uint256[] original;
    uint256 total;
    uint256 paid;

    function _market(uint256 count, uint256 seed) private {
        asset = new MockAsset();
        source = new PricedSource(asset, 0);
        queue = new ExitPulseQueue4626(IERC4626(address(source)), 1e27, 1000e6);
        LiquiditySignalAdapter signal = new LiquiditySignalAdapter(address(queue), IERC4626(address(source)));
        queue.configure(address(this), IExitLiquiditySignal(address(signal)));
        for (uint256 i; i < count; ++i) {
            address who = address(uint160(0x1000 + i));
            uint256 q = (1 + uint256(keccak256(abi.encode(seed, i))) % 100) * 1e6;
            actors.push(who);
            original.push(q);
            total += q;
            asset.mint(who, q);
            vm.startPrank(who);
            asset.approve(address(source), q);
            source.deposit(q, who);
            source.approve(address(queue), q);
            queue.requestExit(q, who, 0);
            vm.stopPrank();
        }
        if (count < 8) {
            vm.warp(block.timestamp + 5);
            queue.sealIfMature(1);
        }
        assertTrue(queue.cohort(1).isSealed);
    }

    function testFuzzOneToEightMembersPartialFillsAndClaimOrder(uint8 rawCount, uint96 seed, uint32 rawBudget) public {
        uint256 count = bound(rawCount, 1, 8);
        _market(count, seed);
        asset.mint(address(source), uint256(seed) % total);
        (,, uint256 first) = queue.settleHead(bytes32(uint256(1)), 1, 1 + uint256(rawBudget) % total);
        for (uint256 i; i < count; ++i) {
            uint256 f = queue.fulfilledShares(1, actors[i]);
            assertEq(f * original[0], queue.fulfilledShares(1, actors[0]) * original[i]);
            uint256 a = queue.claimableAssets(1, actors[i]);
            if (a > 0) {
                paid += a;
                vm.prank(actors[i]);
                queue.claimAssets(1, a, actors[i]);
            }
        }
        asset.mint(address(source), uint256(seed) % 1e6);
        (,, uint256 second) = queue.settleHead(bytes32(uint256(2)), 1, total);
        for (uint256 i = count; i > 0; --i) {
            address who = actors[i - 1];
            assertEq(queue.fulfilledShares(1, who), original[i - 1]);
            uint256 a = queue.claimableAssets(1, who);
            if (a > 0) {
                paid += a;
                vm.prank(who);
                queue.claimAssets(1, a, who);
            }
        }
        assertEq(paid, first + second);
        assertEq(queue.reservedAssets(), 0);
        assertEq(queue.trackedEscrowShares(), 0);
        assertEq(asset.balanceOf(address(queue)), 0);
        assertEq(queue.activeEpochs().length, 0);
    }

    function testEighthControllerSealsAndNinthStartsNewCohort() public {
        _market(8, 42);
        address ninth = address(0x9999);
        asset.mint(ninth, 1e6);
        vm.startPrank(ninth);
        asset.approve(address(source), 1e6);
        source.deposit(1e6, ninth);
        source.approve(address(queue), 1e6);
        uint256 epoch = queue.requestExit(1e6, ninth, 0);
        vm.stopPrank();
        assertEq(epoch, 2);
        assertEq(queue.headEpoch(), 1);
        assertEq(queue.cohort(1).members.length, 8);
    }
}
