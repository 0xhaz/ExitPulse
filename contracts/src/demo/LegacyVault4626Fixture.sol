// SPDX-License-Identifier: MIT
pragma solidity 0.8.29;
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {ERC4626} from "@openzeppelin/contracts/token/ERC20/extensions/ERC4626.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {CreditPoolFixture} from "./CreditPoolFixture.sol";
import {IExitLiquiditySignal} from "../interfaces/IExitSettlementTarget.sol";

contract LegacyVault4626Fixture is ERC4626, ReentrancyGuard {
    using SafeERC20 for IERC20;
    CreditPoolFixture public immutable pool;
    address public immutable guardian;
    IExitLiquiditySignal public signal;

    constructor(IERC20 asset_, CreditPoolFixture pool_) ERC20("Demo Credit Vault", "dcUSD") ERC4626(asset_) {
        pool = pool_;
        guardian = msg.sender;
        asset_.forceApprove(address(pool_), type(uint256).max);
    }

    function configureSignal(IExitLiquiditySignal value) external {
        require(
            msg.sender == guardian && address(signal) == address(0) && address(value) != address(0),
            "Configuration frozen"
        );
        signal = value;
    }

    function totalAssets() public view override returns (uint256) {
        return pool.principal();
    }

    function maxDeposit(address) public view override returns (uint256) {
        return pool.paused() ? 0 : type(uint256).max;
    }

    function maxMint(address) public view override returns (uint256) {
        return pool.paused() ? 0 : type(uint256).max;
    }

    function maxWithdraw(address owner) public view override returns (uint256) {
        return Math.min(convertToAssets(balanceOf(owner)), pool.available());
    }

    function maxRedeem(address owner) public view override returns (uint256) {
        return Math.min(balanceOf(owner), convertToShares(pool.available()));
    }

    function _deposit(address caller, address receiver, uint256 assets, uint256 shares) internal override nonReentrant {
        require(address(signal) != address(0) && assets > 0 && shares > 0, "Not ready or zero deposit");
        super._deposit(caller, receiver, assets, shares);
        pool.invest(assets);
        signal.publishSnapshot();
    }

    function _withdraw(address caller, address receiver, address owner, uint256 assets, uint256 shares)
        internal
        override
        nonReentrant
    {
        pool.withdraw(assets);
        super._withdraw(caller, receiver, owner, assets, shares);
        signal.publishSnapshot();
    }
}
