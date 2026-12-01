// SPDX-License-Identifier: MIT
pragma solidity 0.8.29;

library CohortMath {
    function gcd(uint256 a, uint256 b) internal pure returns (uint256) {
        while (b != 0) (a, b) = (b, a % b);
        return a;
    }
}
