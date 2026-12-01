// SPDX-License-Identifier: MIT
pragma solidity 0.8.29;

abstract contract ExitPulseEvents {
    event QueueSnapshotV2(
        address indexed target,
        address indexed asset,
        uint256 indexed seq,
        uint256 headEpoch,
        uint256 pendingShares,
        uint256 quantumShares,
        bool isSealed,
        bool settlementPaused,
        uint256 totalPendingShares,
        uint64 observedAt,
        uint32 schemaVersion
    );
    event LiquiditySnapshotV2(
        address indexed target,
        address indexed asset,
        uint256 indexed seq,
        uint256 maxExecutableShares,
        uint256 indicativeAssetPerShareRay,
        bool sourcePaused,
        uint64 observedAt,
        uint32 schemaVersion
    );
    event CommandResultV2(
        bytes32 indexed commandId,
        address indexed target,
        uint256 indexed epoch,
        uint8 result,
        uint256 filledShares,
        uint256 receivedAssets,
        uint256 queueSeqAfter,
        uint256 liquiditySeqAfter,
        uint64 observedAt,
        bool duplicate
    );
}
