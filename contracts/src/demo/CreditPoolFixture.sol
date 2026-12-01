// SPDX-License-Identifier: MIT
pragma solidity 0.8.29;
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {IExitLiquiditySignal} from "../interfaces/IExitSettlementTarget.sol";

/// @notice Lossless, no-interest test fixture. Only the configured borrower may borrow.
contract CreditPoolFixture is ReentrancyGuard {
    using SafeERC20 for IERC20;
    IERC20 public immutable asset;
    address public immutable guardian;
    address public immutable borrower;
    address public provider;
    IExitLiquiditySignal public signal;
    uint256 public cash;
    uint256 public debt;
    uint256 public principal;
    bool public paused;
    event Borrowed(uint256 assets);
    event Repaid(address indexed payer, uint256 assets);
    error Unauthorized();
    error InvalidConfiguration();

    constructor(IERC20 asset_, address borrower_) {
        asset = asset_;
        borrower = borrower_;
        guardian = msg.sender;
    }

    function configure(address provider_, IExitLiquiditySignal signal_) external {
        if (msg.sender != guardian) revert Unauthorized();
        if (provider != address(0) || provider_ == address(0) || address(signal_) == address(0)) {
            revert InvalidConfiguration();
        }
        provider = provider_;
        signal = signal_;
    }

    function available() public view returns (uint256) {
        return paused ? 0 : cash;
    }

    function invest(uint256 amount) external nonReentrant {
        if (msg.sender != provider) revert Unauthorized();
        asset.safeTransferFrom(msg.sender, address(this), amount);
        cash += amount;
        principal += amount;
    }

    function withdraw(uint256 amount) external nonReentrant {
        if (msg.sender != provider) revert Unauthorized();
        require(amount <= available(), "Insufficient cash");
        cash -= amount;
        principal -= amount;
        asset.safeTransfer(provider, amount);
    }

    function borrow(uint256 amount) external nonReentrant {
        if (msg.sender != borrower) revert Unauthorized();
        require(amount > 0 && amount <= available(), "Insufficient cash");
        cash -= amount;
        debt += amount;
        asset.safeTransfer(borrower, amount);
        emit Borrowed(amount);
        signal.publishSnapshot();
    }

    function repay(uint256 amount) external nonReentrant {
        require(amount > 0 && amount <= debt, "Invalid repayment");
        asset.safeTransferFrom(msg.sender, address(this), amount);
        cash += amount;
        debt -= amount;
        emit Repaid(msg.sender, amount);
        signal.publishSnapshot();
    }

    function setPaused(bool value) external {
        if (msg.sender != guardian) revert Unauthorized();
        paused = value;
        signal.publishSnapshot();
    }
}
