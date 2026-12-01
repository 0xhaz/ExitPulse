// SPDX-License-Identifier: MIT
pragma solidity 0.8.29;

/// @notice Operator-only testnet signal used to prove the real Omni transport boundary.
contract OmniPingSource {
    address public immutable operator;
    uint256 public nonce;

    event PingRequested(uint256 indexed nonce, bytes32 indexed challenge);

    constructor(address operator_) {
        require(operator_ != address(0), "Zero operator");
        operator = operator_;
    }

    function requestPing(bytes32 challenge) external returns (uint256 next) {
        require(msg.sender == operator, "Unauthorized operator");
        require(challenge != bytes32(0), "Zero challenge");
        next = ++nonce;
        emit PingRequested(next, challenge);
    }
}
