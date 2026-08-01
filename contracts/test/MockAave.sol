// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

/**
 * Test doubles for the local Nox stack, which runs its own chain and therefore has no Aave
 * deployment. The Sepolia deployment and the demo run against the real Aave v3 market —
 * see scripts/deploy.ts and config/addresses.ts.
 */

contract TestToken is ERC20 {
    uint8 private immutable _decimals;

    constructor(string memory name_, string memory symbol_, uint8 decimals_) ERC20(name_, symbol_) {
        _decimals = decimals_;
    }

    function decimals() public view override returns (uint8) {
        return _decimals;
    }

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }
}

contract MockAavePool {
    error MockAaveFailure();

    uint256 private constant RAY = 1e27;

    mapping(address => mapping(address => uint256)) public supplied;
    mapping(address => mapping(address => uint256)) private _scaledBorrowed;

    bool public failBorrow;
    bool public failRepay;

    /// @dev Starts at 1 RAY; bump it to simulate interest accrual.
    uint256 public borrowIndex = 1e27;
    /// @dev Supply-side counterpart. Bumping it is how a depositor earns yield.
    uint256 public liquidityIndex = 1e27;

    function setBorrowIndex(uint256 newIndex) external {
        borrowIndex = newIndex;
    }

    function setLiquidityIndex(uint256 newIndex) external {
        liquidityIndex = newIndex;
    }

    function setFailBorrow(bool shouldFail) external {
        failBorrow = shouldFail;
    }

    function setFailRepay(bool shouldFail) external {
        failRepay = shouldFail;
    }

    function supply(address asset, uint256 amount, address onBehalfOf, uint16) external {
        IERC20(asset).transferFrom(msg.sender, address(this), amount);
        supplied[onBehalfOf][asset] += amount;
    }

    function withdraw(address asset, uint256 amount, address to) external returns (uint256) {
        uint256 held = supplied[msg.sender][asset];
        supplied[msg.sender][asset] = amount >= held ? 0 : held - amount;
        IERC20(asset).transfer(to, amount);
        return amount;
    }

    function borrow(address asset, uint256 amount, uint256, uint16, address onBehalfOf) external {
        if (failBorrow) revert MockAaveFailure();
        _scaledBorrowed[onBehalfOf][asset] += _rayDiv(amount, borrowIndex);
        IERC20(asset).transfer(msg.sender, amount);
    }

    /**
     * @dev Real Aave v3 pulls only what the position actually owes, never the full `amount` —
     * which is why overpaying to force a clean exit strands the surplus in the caller unless the
     * caller refunds it. Modelling that faithfully matters: an earlier version of this mock took
     * the whole `amount` while returning `repaid`, which hid the stranded-dust bug entirely.
     */
    function repay(address asset, uint256 amount, uint256, address onBehalfOf) external returns (uint256) {
        if (failRepay) revert MockAaveFailure();
        uint256 debt = borrowed(onBehalfOf, asset);
        uint256 repaid = amount > debt ? debt : amount;
        IERC20(asset).transferFrom(msg.sender, address(this), repaid);
        if (repaid >= debt) {
            _scaledBorrowed[onBehalfOf][asset] = 0;
        } else {
            uint256 scaledReduction = _rayDiv(repaid, borrowIndex);
            _scaledBorrowed[onBehalfOf][asset] -= scaledReduction;
        }
        return repaid;
    }

    function borrowed(address user, address asset) public view returns (uint256) {
        return _rayMul(_scaledBorrowed[user][asset], borrowIndex);
    }

    function getReserveNormalizedVariableDebt(address) external view returns (uint256) {
        return borrowIndex;
    }

    function getReserveNormalizedIncome(address) external view returns (uint256) {
        return liquidityIndex;
    }

    function _rayMul(uint256 value, uint256 index) private pure returns (uint256) {
        return (value * index + RAY / 2) / RAY;
    }

    function _rayDiv(uint256 value, uint256 index) private pure returns (uint256) {
        return (value * RAY + index / 2) / index;
    }
}

contract MockAaveOracle {
    mapping(address => uint256) public prices;

    /// @param price Asset price in USD with 8 decimals, matching Aave v3.
    function setAssetPrice(address asset, uint256 price) external {
        prices[asset] = price;
    }

    function getAssetPrice(address asset) external view returns (uint256) {
        return prices[asset];
    }
}
