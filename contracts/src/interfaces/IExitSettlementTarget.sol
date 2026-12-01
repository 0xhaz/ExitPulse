// SPDX-License-Identifier: MIT
pragma solidity 0.8.29;

interface IExitSettlementTarget {
    function settleHead(bytes32 commandId, uint256 epoch, uint256 maxShares) external returns (uint8, uint256, uint256);
    function publishQueueSnapshot() external;
    function queueSequence() external view returns (uint256);
}

interface IExitLiquiditySignal {
    function publishSnapshot() external;
    function liquiditySequence() external view returns (uint256);
    function maxExecutableShares() external view returns (uint256);
}
