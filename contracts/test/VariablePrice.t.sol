// SPDX-License-Identifier: MIT
pragma solidity 0.8.29;
import {Test} from "forge-std/Test.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {ERC4626} from "@openzeppelin/contracts/token/ERC20/extensions/ERC4626.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IERC4626} from "@openzeppelin/contracts/interfaces/IERC4626.sol";
import {MockAsset} from "../src/demo/MockAsset.sol";
import {ExitPulseQueue4626} from "../src/ExitPulseQueue4626.sol";
import {LiquiditySignalAdapter} from "../src/LiquiditySignalAdapter.sol";
import {IExitLiquiditySignal} from "../src/interfaces/IExitSettlementTarget.sol";

contract PricedSource is ERC4626 {
    uint8 private immutable offset;
    bool public fee;
    bool public lie;

    constructor(IERC20 asset_, uint8 offset_) ERC20("Price test shares", "PTS") ERC4626(asset_) {
        offset = offset_;
    }

    function _decimalsOffset() internal view override returns (uint8) {
        return offset;
    }

    function setFee(bool value) external {
        fee = value;
    }

    function setLie(bool value) external {
        lie = value;
    }

    function previewRedeem(uint256 shares) public view override returns (uint256) {
        uint256 a = super.previewRedeem(shares);
        return fee ? a * 99 / 100 : a;
    }

    function redeem(uint256 shares, address receiver, address owner) public override returns (uint256) {
        uint256 a = super.redeem(shares, receiver, owner);
        return lie ? a + 1 : a;
    }
}

contract VariablePriceTest is Test {
    MockAsset asset;
    PricedSource source;
    ExitPulseQueue4626 queue;
    address alice = address(0xA11CE);
    address bob = address(0xB0B);

    function setupMarket(uint8 offset, uint256 floor) internal {
        asset = new MockAsset();
        source = new PricedSource(asset, offset);
        queue = new ExitPulseQueue4626(IERC4626(address(source)), floor, 1000 * 10 ** source.decimals());
        LiquiditySignalAdapter signal = new LiquiditySignalAdapter(address(queue), IERC4626(address(source)));
        queue.configure(address(this), IExitLiquiditySignal(address(signal)));
        for (uint256 i; i < 2; ++i) {
            address who = i == 0 ? alice : bob;
            uint256 assets = i == 0 ? 3e6 : 2e6;
            asset.mint(who, assets);
            vm.startPrank(who);
            asset.approve(address(source), assets);
            source.deposit(assets, who);
            source.approve(address(queue), type(uint256).max);
            queue.requestExit(source.balanceOf(who), who, 0);
            vm.stopPrank();
        }
        vm.warp(block.timestamp + 5);
        queue.sealIfMature(1);
    }

    function testVariableRateCumulativeProceedsAndDustAfterEarlyClaim() public {
        setupMarket(0, 1e27);
        asset.mint(address(source), 5e6);
        (, uint256 fill, uint256 first) = queue.settleHead(bytes32(uint256(1)), 1, 1e6);
        assertEq(fill, 1e6);
        assertGt(first, 1e6);
        uint256 early = queue.claimableAssets(1, alice);
        vm.prank(alice);
        queue.claimAssets(1, early, alice);
        asset.mint(address(source), 3e6);
        (,, uint256 second) = queue.settleHead(bytes32(uint256(2)), 1, 4e6);
        uint256 a = queue.claimableAssets(1, alice);
        uint256 b = queue.claimableAssets(1, bob);
        assertEq(early + a + b, first + second);
        assertEq(queue.reservedAssets(), a + b);
        vm.prank(bob);
        queue.claimAssets(1, b, bob);
        vm.prank(alice);
        queue.claimAssets(1, a, alice);
        assertEq(queue.reservedAssets(), 0);
        assertEq(asset.balanceOf(address(queue)), 0);
    }

    function testShare18Asset6DecimalsUseRawUnitRate() public {
        setupMarket(12, 1e15);
        (uint8 result, uint256 shares, uint256 received) = queue.settleHead(bytes32(uint256(1)), 1, 5e18);
        assertEq(result, 0);
        assertEq(shares, 5e18);
        assertEq(received, 5e6);
        assertEq(queue.claimableAssets(1, alice), 3e6);
        assertEq(queue.claimableAssets(1, bob), 2e6);
    }

    function testFloorNoOpDoesNotConsumeCustody() public {
        setupMarket(0, 2e27);
        (uint8 result, uint256 shares, uint256 received) = queue.settleHead(bytes32(uint256(1)), 1, 5e6);
        assertEq(result, 5);
        assertEq(shares, 0);
        assertEq(received, 0);
        assertEq(queue.trackedEscrowShares(), 5e6);
        assertEq(queue.reservedAssets(), 0);
    }

    function testRedemptionFeesAllocateActualReceipt() public {
        setupMarket(0, 9e26);
        source.setFee(true);
        (,, uint256 received) = queue.settleHead(bytes32(uint256(1)), 1, 5e6);
        assertEq(received, 4_950_000);
        assertEq(queue.claimableAssets(1, alice) + queue.claimableAssets(1, bob), received);
    }

    function testFalseSourceReturnRollsBackEntireRedemption() public {
        setupMarket(0, 1e27);
        source.setLie(true);
        vm.expectRevert(ExitPulseQueue4626.ReceiptMismatch.selector);
        queue.settleHead(bytes32(uint256(1)), 1, 5e6);
        assertEq(source.balanceOf(address(queue)), 5e6);
        assertEq(queue.trackedEscrowShares(), 5e6);
        assertEq(queue.reservedAssets(), 0);
        assertEq(asset.balanceOf(address(source)), 5e6);
    }
}
