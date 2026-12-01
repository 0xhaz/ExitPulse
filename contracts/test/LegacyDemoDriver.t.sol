// SPDX-License-Identifier: MIT
pragma solidity 0.8.29;
import {ExitPulseBase} from "./ExitPulse.t.sol";
import {LegacyDemoDriver, LegacyDemoActor} from "../src/demo/LegacyDemoDriver.sol";
import {IERC4626} from "@openzeppelin/contracts/interfaces/IERC4626.sol";

contract LegacyDemoDriverTest is ExitPulseBase {
    LegacyDemoDriver driver;
    function setUp() public override {
        super.setUp();
        driver = new LegacyDemoDriver(IERC4626(address(vault)), queue);
    }
    function testOneSignerControlsDistinctCohortControllersAndClaimsActualAssets() public {
        driver.seed();
        driver.requestPair();
        assertEq(driver.epoch(), 1);
        assertEq(queue.requestedShares(1, address(driver.alice())), 60e6);
        assertEq(queue.requestedShares(1, address(driver.bob())), 40e6);
        vm.warp(block.timestamp + 5);
        queue.sealIfMature(1);
        // The inherited base already borrowed 100; borrow the driver's new cash.
        pool.borrow(100e6);
        _repay(25e6);
        _settle(bytes32(uint256(1)), 100e6);
        assertEq(queue.claimableAssets(1, address(driver.alice())), 15e6);
        assertEq(queue.claimableAssets(1, address(driver.bob())), 10e6);
        uint256 beforeAssets = asset.balanceOf(address(this));
        driver.claimAlice(15e6);
        _repay(75e6);
        _settle(bytes32(uint256(2)), 100e6);
        driver.claimBob(40e6);
        driver.claimAlice(45e6);
        assertEq(asset.balanceOf(address(this)), beforeAssets + 25e6);
        assertEq(queue.reservedAssets(), 0);
        assertEq(queue.trackedEscrowShares(), 0);
    }
    function testActorAndDriverOwnerGuardsAndOneShotSeed() public {
        vm.prank(bob); vm.expectRevert("Demo owner only"); driver.seed();
        driver.seed();
        vm.expectRevert("Already seeded"); driver.seed();
        LegacyDemoActor actor = driver.alice();
        vm.prank(alice); vm.expectRevert("Demo owner only"); actor.request(60e6);
        vm.prank(bob); vm.expectRevert("Demo owner only"); driver.requestPair();
        driver.requestPair();
        vm.expectRevert(); driver.requestPair();
    }
    function testExistingQueueCannotSilentlyMixWithTheDemoPair() public {
        driver.seed();
        vm.prank(alice); queue.requestExit(60e6, alice, 0);
        vm.expectRevert("Demo queue is not empty or already requested"); driver.requestPair();
        assertEq(vault.balanceOf(address(driver.alice())), 60e6);
    }
}
