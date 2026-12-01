// SPDX-License-Identifier: MIT
pragma solidity 0.8.29;
import {IERC4626} from "@openzeppelin/contracts/interfaces/IERC4626.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {ExitPulseEvents} from "./libraries/ExitPulseEvents.sol";

interface IQueueEscrow {
    function trackedEscrowShares() external view returns (uint256);
}

contract LiquiditySignalAdapter is ExitPulseEvents {
    address public immutable target;
    IERC4626 public immutable source;
    address public immutable asset;
    uint256 public liquiditySequence;

    constructor(address target_, IERC4626 source_) {
        require(target_ != address(0), "Zero target");
        target = target_;
        source = source_;
        asset = source_.asset();
    }

    function maxExecutableShares() public view returns (uint256) {
        return Math.min(source.maxRedeem(target), IQueueEscrow(target).trackedEscrowShares());
    }

    function publishSnapshot() external {
        uint256 capacity = maxExecutableShares();
        // A zero capacity may reflect no custody, not a paused source. Pricing remains an estimate.
        emit LiquiditySnapshotV2(
            target,
            asset,
            ++liquiditySequence,
            capacity,
            source.previewRedeem(1e27),
            source.maxDeposit(target) == 0,
            uint64(block.timestamp),
            2
        );
    }
}
