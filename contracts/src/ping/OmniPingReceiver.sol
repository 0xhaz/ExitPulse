// SPDX-License-Identifier: MIT
pragma solidity 0.8.29;

import {AbstractCallback} from "@reactive/src/base/AbstractCallback.sol";
import {IPayable} from "@reactive/src/interfaces/IPayable.sol";

/// @notice Acknowledges transport only. This contract has no token or vault authority.
contract OmniPingReceiver is AbstractCallback {
    mapping(uint256 => bytes32) public challenges;
    uint256 public receivedCount;

    event PingAcknowledged(uint256 indexed nonce, bytes32 indexed challenge, bool duplicate);

    constructor(IPayable proxy, address engine) AbstractCallback(proxy, engine) {
        require(address(proxy) != address(0) && engine != address(0), "Zero identity");
    }

    function acknowledge(address reactive, uint256 nonce, bytes32 challenge)
        external
        onlyServiceProvider
        onlyCallbackSender(reactive)
    {
        require(nonce > 0 && challenge != bytes32(0), "Invalid ping");
        bytes32 existing = challenges[nonce];
        if (existing != bytes32(0)) {
            require(existing == challenge, "Challenge mismatch");
            emit PingAcknowledged(nonce, challenge, true);
            return;
        }
        challenges[nonce] = challenge;
        ++receivedCount;
        emit PingAcknowledged(nonce, challenge, false);
    }

    function coverDebt() external {
        _coverDebt();
    }
}
