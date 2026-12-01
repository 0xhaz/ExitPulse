// SPDX-License-Identifier: MIT
pragma solidity 0.8.29;
import {AbstractReactive} from "@reactive/src/base/AbstractReactive.sol";
import {IReactive} from "@reactive/src/interfaces/IReactive.sol";
import {ISystemContract} from "@reactive/src/interfaces/ISystemContract.sol";

interface IExecutorCallback {
    function settle(
        address reactive,
        bytes32 id,
        uint256 epoch,
        uint256 maxShares,
        uint256 queueSeq,
        uint256 liquiditySeq
    ) external;
    function refresh(address reactive, bytes32 id) external;
}

contract ExitPulseReactive is AbstractReactive {
    uint256 public constant QUEUE_TOPIC = uint256(
        keccak256("QueueSnapshotV2(address,address,uint256,uint256,uint256,uint256,bool,bool,uint256,uint64,uint32)")
    );
    uint256 public constant LIQUIDITY_TOPIC =
        uint256(keccak256("LiquiditySnapshotV2(address,address,uint256,uint256,uint256,bool,uint64,uint32)"));
    uint256 public constant ACK_TOPIC = uint256(
        keccak256("CommandResultV2(bytes32,address,uint256,uint8,uint256,uint256,uint256,uint256,uint64,bool)")
    );
    uint256 public constant CRON_TOPIC = uint256(keccak256("Cron10(uint256)"));
    address public constant CRON = address(0x0000000000000000000000000000000000fffFfF);

    struct QueueCache {
        uint256 seq;
        uint256 epoch;
        uint256 pending;
        uint256 quantum;
        bool isSealed;
        bool paused;
        bytes32 logId;
        uint64 observedAt;
        uint64 receivedAt;
    }

    struct CapacityCache {
        uint256 seq;
        uint256 shares;
        uint256 rate;
        bool paused;
        bytes32 logId;
        uint64 observedAt;
        uint64 receivedAt;
    }

    struct Flight {
        bytes32 id;
        uint256 epoch;
        uint256 cap;
        uint256 queueSeq;
        uint256 liquiditySeq;
        uint64 sentAt;
        uint8 retries;
        bool active;
    }
    QueueCache public queue;
    CapacityCache public capacity;
    Flight public flight;
    uint256 public immutable originChainId;
    address public immutable target;
    address public immutable signal;
    address public immutable asset;
    address public immutable guardian;
    uint256 public immutable maxSharesPerCallback;
    uint64 public immutable callbackGas;
    address public executor;
    bool public activated;
    bool public recoverySuspended;
    bool public cronEnabled;
    uint256 public requiredQueueSeq;
    uint256 public requiredLiquiditySeq;
    uint256 public nonce;
    uint256 public refreshNonce;
    uint256 public lastRefresh;
    uint256 public lastResume;
    uint8 public refreshes;
    bytes32 public suppressedFingerprint;
    bytes32 public flightFingerprint;
    bytes32 public flightQueueLog;
    bytes32 public flightCapacityLog;
    event CallbackDispatched(
        bytes32 indexed commandId,
        uint256 indexed epoch,
        uint256 queueSeq,
        uint256 liquiditySeq,
        uint256 maxShares,
        uint32 attempt,
        bytes32 queueLogId,
        bytes32 liquidityLogId
    );
    event RecoveryRequired(bytes32 indexed commandId, uint8 reason);

    constructor(uint256 baseChain, address target_, address signal_, address asset_, uint256 cap, uint64 gas_) {
        require(
            baseChain != 0 && target_ != address(0) && signal_ != address(0) && asset_ != address(0) && cap >= 1e6
                && gas_ >= 100_000,
            "Invalid configuration"
        );
        originChainId = baseChain;
        target = target_;
        signal = signal_;
        asset = asset_;
        maxSharesPerCallback = cap;
        callbackGas = gas_;
        guardian = msg.sender;
    }

    function activate(address executor_) external {
        require(msg.sender == guardian && !activated && executor_ != address(0), "Frozen or unauthorized");
        executor = executor_;
        activated = true;
        _subscription(target, QUEUE_TOPIC, uint256(uint160(target)), uint256(uint160(asset)));
        _subscription(signal, LIQUIDITY_TOPIC, uint256(uint160(target)), uint256(uint160(asset)));
        _subscription(executor_, ACK_TOPIC, REACTIVE_IGNORE, uint256(uint160(target)));
    }

    function _subscription(address emitter, uint256 topic, uint256 t1, uint256 t2) private {
        SYSTEM.subscribe(originChainId, emitter, topic, t1, t2, REACTIVE_IGNORE);
    }

    function react(IReactive.LogRecord calldata log_) external override onlySystem {
        if (!activated) return;
        if (
            log_.chainId == block.chainid && log_.contractAddress == CRON && log_.topic0 == CRON_TOPIC
                && log_.opCode == 1 && log_.data.length == 32
        ) {
            _tick();
            return;
        }
        if (log_.chainId != originChainId || log_.opCode != 4) return;
        if (log_.contractAddress == executor && log_.topic0 == ACK_TOPIC) {
            _acceptAck(log_);
            return;
        }
        if (log_.topic1 != uint256(uint160(target)) || log_.topic2 != uint256(uint160(asset))) return;
        if (log_.contractAddress == target && log_.topic0 == QUEUE_TOPIC) {
            if (log_.data.length != 256 || log_.topic3 <= queue.seq) return;
            uint256[8] memory d = abi.decode(log_.data, (uint256[8]));
            if (
                d[3] > 1 || d[4] > 1 || d[6] > type(uint64).max || d[7] != 2 || d[1] > 1e24 || d[5] > 8e24
                    || d[1] > d[5] || d[2] > 1e6 || (d[0] == 0 && (d[1] != 0 || d[2] != 0 || d[3] != 0))
                    || (d[1] > 0 && d[0] == 0) || (d[3] == 1 && d[1] > 0 && d[2] == 0)
            ) return;
            queue = QueueCache(
                log_.topic3,
                d[0],
                d[1],
                d[2],
                d[3] == 1,
                d[4] == 1,
                _identity(log_),
                uint64(d[6]),
                uint64(block.timestamp)
            );
        } else if (log_.contractAddress == signal && log_.topic0 == LIQUIDITY_TOPIC) {
            if (log_.data.length != 160 || log_.topic3 <= capacity.seq) return;
            uint256[5] memory d = abi.decode(log_.data, (uint256[5]));
            if (d[2] > 1 || d[3] > type(uint64).max || d[4] != 2 || d[0] > 8e24) return;
            capacity = CapacityCache(
                log_.topic3, d[0], d[1], d[2] == 1, _identity(log_), uint64(d[3]), uint64(block.timestamp)
            );
        } else {
            return;
        }
        if (suppressedFingerprint != bytes32(0) && _fingerprint() != suppressedFingerprint) {
            suppressedFingerprint = bytes32(0);
        }
        _cron((queue.pending > 0 || flight.active) && !recoverySuspended);
        _join();
    }

    function _acceptAck(IReactive.LogRecord calldata l) private {
        if (
            l.data.length != 224 || l.topic2 != uint256(uint160(target)) || bytes32(l.topic1) != flight.id
                || !flight.active || l.topic3 != flight.epoch
        ) return;
        uint256[7] memory d = abi.decode(l.data, (uint256[7]));
        if (d[0] > 5 || d[5] > type(uint64).max || d[6] > 1 || (d[0] == 0 && (d[1] == 0 || d[2] == 0))) return;
        requiredQueueSeq = d[3];
        requiredLiquiditySeq = d[4];
        flight.active = false;
        if (d[0] == 0) {
            refreshes = 0;
            suppressedFingerprint = bytes32(0);
        } else {
            suppressedFingerprint = flightFingerprint;
        }
        _join();
        _cron((queue.pending > 0 || flight.active) && !recoverySuspended);
    }

    function _identity(IReactive.LogRecord calldata l) private pure returns (bytes32) {
        return keccak256(abi.encode(l.chainId, l.contractAddress, l.blockHash, l.txHash, l.logIndex));
    }

    function _fingerprint() private view returns (bytes32) {
        return keccak256(
            abi.encode(
                queue.epoch, queue.pending, queue.quantum, queue.paused, capacity.shares, capacity.rate, capacity.paused
            )
        );
    }

    function _join() private {
        if (
            !activated || recoverySuspended || flight.active || queue.seq == 0 || capacity.seq == 0 || !queue.isSealed
                || queue.pending == 0 || queue.paused || capacity.paused || capacity.shares < queue.quantum
                || queue.seq < requiredQueueSeq || capacity.seq < requiredLiquiditySeq
                || _fingerprint() == suppressedFingerprint
        ) return;
        uint256 cap = capacity.shares < queue.pending ? capacity.shares : queue.pending;
        if (cap > maxSharesPerCallback) cap = maxSharesPerCallback;
        bytes32 id =
            keccak256(abi.encode(block.chainid, address(this), originChainId, executor, target, uint32(2), ++nonce));
        flight = Flight(id, queue.epoch, cap, queue.seq, capacity.seq, uint64(block.timestamp), 0, true);
        flightFingerprint = _fingerprint();
        flightQueueLog = queue.logId;
        flightCapacityLog = capacity.logId;
        _dispatch();
        _cron(true);
    }

    function _dispatch() private {
        Flight memory f = flight;
        SYSTEM.requestCallbackV_1_0(
            ISystemContract.CallbackConfiguration_V_1_0(
                originChainId,
                executor,
                callbackGas,
                abi.encodeCall(IExecutorCallback.settle, (address(0), f.id, f.epoch, f.cap, f.queueSeq, f.liquiditySeq))
            )
        );
        emit CallbackDispatched(
            f.id, f.epoch, f.queueSeq, f.liquiditySeq, f.cap, uint32(f.retries) + 1, flightQueueLog, flightCapacityLog
        );
    }

    function _tick() private {
        if (recoverySuspended) return;
        if (flight.active) {
            uint256 wait = flight.retries == 0 ? 15 : flight.retries == 1 ? 30 : 60;
            if (block.timestamp < flight.sentAt + wait) return;
            if (flight.retries == 3) {
                _suspend(1);
                return;
            }
            ++flight.retries;
            flight.sentAt = uint64(block.timestamp);
            _dispatch();
        } else if (queue.pending > 0 && block.timestamp >= lastRefresh + 60) {
            if (refreshes == 6) {
                _suspend(2);
                return;
            }
            _refresh();
        } else if (queue.pending == 0) {
            _cron(false);
        }
    }

    function _refresh() private {
        ++refreshes;
        lastRefresh = block.timestamp;
        SYSTEM.requestCallbackV_1_0(
            ISystemContract.CallbackConfiguration_V_1_0(
                originChainId,
                executor,
                callbackGas,
                abi.encodeCall(IExecutorCallback.refresh, (address(0), bytes32(++refreshNonce)))
            )
        );
    }

    function _suspend(uint8 reason) private {
        recoverySuspended = true;
        _cron(false);
        emit RecoveryRequired(flight.id, reason);
    }

    function _cron(bool enable) private {
        if (enable == cronEnabled) return;
        cronEnabled = enable;
        if (enable) {
            SYSTEM.subscribe(block.chainid, CRON, CRON_TOPIC, REACTIVE_IGNORE, REACTIVE_IGNORE, REACTIVE_IGNORE);
        } else {
            SYSTEM.unsubscribe(block.chainid, CRON, CRON_TOPIC, REACTIVE_IGNORE, REACTIVE_IGNORE, REACTIVE_IGNORE);
        }
    }

    function resume() external {
        require(
            activated && block.timestamp >= lastResume + 60 && _SERVICE_PROVIDER.debt(address(this)) == 0,
            "Cooldown or debt"
        );
        lastResume = block.timestamp;
        recoverySuspended = false;
        refreshes = 0;
        _cron(true);
        if (flight.active) {
            flight.retries = 0;
            flight.sentAt = uint64(block.timestamp);
            _dispatch();
        } else {
            _refresh();
        }
    }

    function coverDebt() external {
        _coverDebt();
    }
}
