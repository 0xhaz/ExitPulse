// SPDX-License-Identifier: MIT
pragma solidity 0.8.29;

/// @notice Documented provider accounting API. Verify deployed code/configuration before funding.
/// @dev Source: https://dev.reactive.network/economy (18 November 2026).
interface IProviderAccounting {
    function depositTo(address target) external payable;
    function debt(address target) external view returns (uint256);
    function reserves(address target) external view returns (uint256);
    function _extraGas() external view returns (uint256);
    function _maxChargeGas() external view returns (uint256);
    function _gasPriceCoeffPer1000() external view returns (uint256);
}
