// SPDX-License-Identifier: MIT
pragma solidity 0.8.29;

import {AbstractReactive} from "@reactive/src/base/AbstractReactive.sol";
import {IReactive} from "@reactive/src/interfaces/IReactive.sol";
import {ISystemContract} from "@reactive/src/interfaces/ISystemContract.sol";

interface IOmniPingReceiver {
    function acknowledge(address reactive, uint256 nonce, bytes32 challenge) external;
}

contract OmniPingReactive is AbstractReactive {
    uint256 public constant ORIGIN_CHAIN_ID = 84532;
    uint256 public constant PING_TOPIC = uint256(keccak256("PingRequested(uint256,bytes32)"));
    address public immutable source;
    address public immutable operator;
    uint64 public immutable callbackGas;
    address public receiver;
    uint256 public lastDispatchedNonce;

    event PingDispatched(uint256 indexed nonce, bytes32 indexed challenge, address indexed receiver);

    constructor(address source_, address operator_, uint64 callbackGas_) {
        require(source_ != address(0) && operator_ != address(0) && callbackGas_ >= 100_000, "Invalid config");
        source = source_;
        operator = operator_;
        callbackGas = callbackGas_;
    }

    function activate(address receiver_) external {
        require(msg.sender == operator, "Unauthorized operator");
        require(receiver == address(0) && receiver_ != address(0), "Configuration frozen");
        receiver = receiver_;
        SYSTEM.subscribe(ORIGIN_CHAIN_ID, source, PING_TOPIC, REACTIVE_IGNORE, REACTIVE_IGNORE, REACTIVE_IGNORE);
    }

    function react(IReactive.LogRecord calldata record) external override onlySystem {
        if (
            receiver == address(0) || record.chainId != ORIGIN_CHAIN_ID || record.contractAddress != source
                || record.topic0 != PING_TOPIC || record.opCode != 3 || record.data.length != 0
                || record.topic1 <= lastDispatchedNonce || record.topic2 == 0
        ) {
            return;
        }
        lastDispatchedNonce = record.topic1;
        bytes32 challenge = bytes32(record.topic2);
        SYSTEM.requestCallbackV_1_0(
            ISystemContract.CallbackConfiguration_V_1_0({
                chainId: ORIGIN_CHAIN_ID,
                recipient: receiver,
                gasLimit: callbackGas,
                payload: abi.encodeCall(IOmniPingReceiver.acknowledge, (address(0), record.topic1, challenge))
            })
        );
        emit PingDispatched(record.topic1, challenge, receiver);
    }

    function coverDebt() external {
        _coverDebt();
    }
}
