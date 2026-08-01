import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import {
  validateAaveSnapshot,
  type AaveSnapshot,
} from "../../scripts/lib/aave-preflight.js";

const healthy = (overrides: Partial<AaveSnapshot> = {}): AaveSnapshot => ({
  chainId: 11155111,
  hasNoxComputeCode: true,
  hasPoolCode: true,
  hasOracleCode: true,
  hasWethCode: true,
  hasUsdcCode: true,
  wethDecimals: 18,
  usdcDecimals: 6,
  wethPrice: 4_000n * 10n ** 8n,
  usdcPrice: 1n * 10n ** 8n,
  weth: {
    ltv: 8_000n,
    liquidationThreshold: 8_250n,
    usageAsCollateralEnabled: true,
    borrowingEnabled: true,
    active: true,
    frozen: false,
  },
  usdc: {
    ltv: 7_500n,
    liquidationThreshold: 7_800n,
    usageAsCollateralEnabled: true,
    borrowingEnabled: true,
    active: true,
    frozen: false,
  },
  availableUsdc: 1_000_000n,
  variableBorrowIndex: 3n * 10n ** 27n,
  ...overrides,
});

describe("Aave deployment preflight", () => {
  it("accepts the configured healthy Sepolia market", () => {
    assert.deepEqual(validateAaveSnapshot(healthy(), 6_000n, 7_500n), []);
  });

  it("rejects the wrong chain, missing code, decimals, and prices", () => {
    const errors = validateAaveSnapshot(
      healthy({
        chainId: 1,
        hasNoxComputeCode: false,
        hasPoolCode: false,
        usdcDecimals: 18,
        wethPrice: 0n,
      }),
      6_000n,
      7_500n,
    );
    assert.ok(errors.some((error) => error.includes("Sepolia")));
    assert.ok(errors.some((error) => error.includes("NoxCompute")));
    assert.ok(errors.some((error) => error.includes("pool bytecode")));
    assert.ok(errors.some((error) => error.includes("USDC decimals")));
    assert.ok(errors.some((error) => error.includes("oracle price")));
  });

  it("rejects disabled, frozen, empty, invalid-index, and unsafe-risk markets", () => {
    const errors = validateAaveSnapshot(
      healthy({
        availableUsdc: 0n,
        variableBorrowIndex: 10n ** 27n - 1n,
        weth: { ...healthy().weth, usageAsCollateralEnabled: false },
        usdc: { ...healthy().usdc, borrowingEnabled: false, frozen: true },
      }),
      8_000n,
      8_250n,
    );
    assert.ok(errors.some((error) => error.includes("WETH collateral")));
    assert.ok(errors.some((error) => error.includes("USDC borrowing")));
    assert.ok(errors.some((error) => error.includes("frozen")));
    assert.ok(errors.some((error) => error.includes("liquidity")));
    assert.ok(errors.some((error) => error.includes("borrow index")));
    assert.ok(errors.some((error) => error.includes("max LTV")));
    assert.ok(errors.some((error) => error.includes("liquidation LTV")));
  });
});
