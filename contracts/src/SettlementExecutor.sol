// SPDX-License-Identifier: MIT
pragma solidity 0.8.29;
import {AbstractCallback} from "@reactive/src/base/AbstractCallback.sol";
import {IPayable} from "@reactive/src/interfaces/IPayable.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {ExitPulseEvents} from "./libraries/ExitPulseEvents.sol";
import {IExitSettlementTarget, IExitLiquiditySignal} from "./interfaces/IExitSettlementTarget.sol";

contract SettlementExecutor is AbstractCallback, ReentrancyGuard, ExitPulseEvents {
    struct Outcome {
        bytes32 payloadHash;
        uint256 epoch;
        uint8 result;
        uint256 filledShares;
        uint256 receivedAssets;
        uint256 queueSeq;
        uint256 liquiditySeq;
        bool terminal;
    }
    IExitSettlementTarget public immutable target;
    IExitLiquiditySignal public immutable signal;
    mapping(bytes32 => Outcome) public outcomes;

    constructor(IPayable proxy, address engine, IExitSettlementTarget target_, IExitLiquiditySignal signal_)
        AbstractCallback(proxy, engine)
    {
        require(
            address(proxy) != address(0) && engine != address(0) && address(target_) != address(0)
                && address(signal_) != address(0),
            "Zero identity"
        );
        target = target_;
        signal = signal_;
    }

    function settle(
        address reactive,
        bytes32 id,
        uint256 epoch,
        uint256 maxShares,
        uint256 queueSeq,
        uint256 liquiditySeq
    ) external onlyServiceProvider onlyCallbackSender(reactive) nonReentrant {
        bytes32 hash = keccak256(abi.encode(epoch, maxShares, queueSeq, liquiditySeq));
        Outcome storage o = outcomes[id];
        if (o.terminal) {
            require(hash == o.payloadHash, "Payload mismatch");
            _ack(id, o, true);
            return;
        }
        (uint8 result, uint256 fill, uint256 received) = target.settleHead(id, epoch, maxShares);
        target.publishQueueSnapshot();
        signal.publishSnapshot();
        o.payloadHash = hash;
        o.epoch = epoch;
        o.result = result;
        o.filledShares = fill;
        o.receivedAssets = received;
        o.queueSeq = target.queueSequence();
        o.liquiditySeq = signal.liquiditySequence();
        o.terminal = true;
        _ack(id, o, false);
    }

    function _ack(bytes32 id, Outcome storage o, bool duplicate) private {
        emit CommandResultV2(
            id,
            address(target),
            o.epoch,
            o.result,
            o.filledShares,
            o.receivedAssets,
            o.queueSeq,
            o.liquiditySeq,
            uint64(block.timestamp),
            duplicate
        );
    }

    function refresh(address reactive, bytes32) external onlyServiceProvider onlyCallbackSender(reactive) nonReentrant {
        target.publishQueueSnapshot();
        signal.publishSnapshot();
    }

    function coverDebt() external {
        _coverDebt();
    }
}
