// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

/// @dev Minimal subset of the Aave v3 interfaces this project depends on.
/// Aave itself is used completely unmodified — the pool contract is just another user.

interface IAavePool {
    function supply(address asset, uint256 amount, address onBehalfOf, uint16 referralCode) external;

    function withdraw(address asset, uint256 amount, address to) external returns (uint256);

    function borrow(
        address asset,
        uint256 amount,
        uint256 interestRateMode,
        uint16 referralCode,
        address onBehalfOf
    ) external;

    function repay(
        address asset,
        uint256 amount,
        uint256 interestRateMode,
        address onBehalfOf
    ) external returns (uint256);

    /// @notice Ray-scaled (1e27) cumulative variable borrow index for `asset`.
    function getReserveNormalizedVariableDebt(address asset) external view returns (uint256);

    /// @notice Ray-scaled (1e27) cumulative SUPPLY index for `asset`. Grows with supply yield.
    function getReserveNormalizedIncome(address asset) external view returns (uint256);

    function getUserAccountData(address user)
        external
        view
        returns (
            uint256 totalCollateralBase,
            uint256 totalDebtBase,
            uint256 availableBorrowsBase,
            uint256 currentLiquidationThreshold,
            uint256 ltv,
            uint256 healthFactor
        );
}

interface IAaveOracle {
    /// @notice Asset price in the oracle base currency (USD, 8 decimals on Aave v3).
    function getAssetPrice(address asset) external view returns (uint256);
}
