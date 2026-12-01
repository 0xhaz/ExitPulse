// SPDX-License-Identifier: MIT
pragma solidity 0.8.29;
import {IReactive} from "@reactive/src/interfaces/IReactive.sol";
import {ISystemContract} from "@reactive/src/interfaces/ISystemContract.sol";

/// @notice Local accounting model for failure drills; it does not reproduce provider billing.
abstract contract LocalProvider {
    mapping(address => uint256) public debt;
    mapping(address => uint256) public reserves;
    uint256 public immutable _extraGas;
    uint256 public constant _maxChargeGas = 50_000;
    uint256 public constant _gasPriceCoeffPer1000 = 1000;

    constructor(uint256 extraGas_) { _extraGas = extraGas_; }

    function setDebt(address target, uint256 amount) external {
        debt[target] = amount;
        if (amount > 0) reserves[target] = 0;
    }
    function depositTo(address target) external payable {
        require(target != address(0), "Zero reserve target");
        _credit(target, msg.value);
    }
    receive() external payable {
        _credit(msg.sender, msg.value);
    }
    function _credit(address target, uint256 amount) private {
        uint256 payment = amount < debt[target] ? amount : debt[target];
        debt[target] -= payment;
        reserves[target] += amount - payment;
    }
}

/// @notice LOCAL TEST TRANSPORT ONLY. No network, fee, finality, or signer guarantees.
contract LocalSystem is LocalProvider {
    bytes public lastPayload;
    address public lastRecipient;
    address public lastEngine;
    uint256 public callbacks;
    uint256 public subscriptions;
    uint256 public unsubscriptions;
    bool public recordingDisabled;
    mapping(bytes32 => bool) public subscriptionActive;
    event Requested(address indexed engine, address indexed recipient, bytes payload);
    event LocalCallbackRequested(uint256 indexed chainId, address indexed engine, address indexed recipient, uint64 gasLimit, bytes payload);
    event LocalSubscription(address indexed engine, uint256 chainId, address emitter, uint256 topic0, uint256 topic1, uint256 topic2, uint256 topic3, bool enabled);
    constructor() LocalProvider(100_000) {}
    function setRecordingDisabled(bool value) external { recordingDisabled = value; }
    function subscribe(uint256 chain, address emitter, uint256 t0, uint256 t1, uint256 t2, uint256 t3) external {
        subscriptionActive[keccak256(abi.encode(msg.sender, chain, emitter, t0, t1, t2, t3))] = true;
        ++subscriptions;
        emit LocalSubscription(msg.sender, chain, emitter, t0, t1, t2, t3, true);
    }
    function unsubscribe(uint256 chain, address emitter, uint256 t0, uint256 t1, uint256 t2, uint256 t3) external {
        subscriptionActive[keccak256(abi.encode(msg.sender, chain, emitter, t0, t1, t2, t3))] = false;
        ++unsubscriptions;
        emit LocalSubscription(msg.sender, chain, emitter, t0, t1, t2, t3, false);
    }

    function requestCallbackV_1_0(ISystemContract.CallbackConfiguration_V_1_0 calldata c) external {
        require(debt[msg.sender] == 0, "Engine provider debt");
        if (!recordingDisabled) {
            lastPayload = c.payload;
            lastRecipient = c.recipient;
            lastEngine = msg.sender;
        }
        ++callbacks;
        emit Requested(msg.sender, c.recipient, c.payload);
        emit LocalCallbackRequested(c.chainId, msg.sender, c.recipient, c.gasLimit, c.payload);
    }

    function deliverLog(IReactive engine, IReactive.LogRecord calldata record) external {
        require(debt[address(engine)] == 0, "Engine provider debt");
        engine.react(record);
    }
}

contract LocalProxy is LocalProvider {
    event LocalCallbackResult(address indexed recipient, bool success, uint256 gasUsed, bytes returnData);
    constructor() LocalProvider(80_000) {}

    function deliver(address recipient, address engine, bytes memory payload) external {
        require(debt[recipient] == 0, "Executor provider debt");
        // Replace the first ABI address argument, after the selector, exactly as the real boundary requires.
        require(payload.length >= 36, "Short payload");
        assembly { mstore(add(payload, 36), engine) }
        (bool success, bytes memory data) = recipient.call(payload);
        if (!success) assembly { revert(add(data, 32), mload(data)) }
    }

    function deliverBounded(address recipient, address engine, bytes memory payload, uint256 targetGas) external returns (bool success) {
        require(debt[recipient] == 0, "Executor provider debt");
        require(payload.length >= 36 && recipient.code.length > 0, "Invalid recipient or payload");
        assembly { mstore(add(payload, 36), engine) }
        uint256 beforeGas = gasleft();
        bytes memory data;
        (success, data) = recipient.call{gas: targetGas}(payload);
        emit LocalCallbackResult(recipient, success, beforeGas - gasleft(), data);
    }
}

/// @notice Local cron emitter only; production cron is validator-operated.
contract LocalCron {
    event Cron10(uint256 number);
    function tick() external { emit Cron10(block.number); }
}
