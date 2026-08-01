import { describe, expect, it } from "vitest";
import { derivePortfolio, quoteBorrow, validateBorrowAmount } from "./model.js";

describe("derivePortfolio", () => {
  it("uses collateral capacity and subtracts debt plus reserved borrow in permissionless mode", () => {
    expect(derivePortfolio({
      publicCap: 20_000_000n, currentDebt: 2_000_000n, reservedBorrow: 3_000_000n,
      managed: false, maxLtvBps: 6_000n, liquidationLtvBps: 7_500n,
    })).toMatchObject({ effectiveCap: 20_000_000n, available: 15_000_000n });
  });

  it("applies the private mandate only for managed pools and clamps at zero", () => {
    expect(derivePortfolio({
      publicCap: 20n, creditLimit: 12n, currentDebt: 10n, reservedBorrow: 4n,
      managed: true, maxLtvBps: 6_000n, liquidationLtvBps: 7_500n,
    }).available).toBe(0n);
  });
});

it("quotes the fee as additional debt while preserving requested proceeds", () => {
  expect(quoteBorrow(100_000_000n, 25n)).toEqual({
    proceeds: 100_000_000n, fee: 250_000n, debtIncrease: 100_250_000n,
  });
});

it("validates positive capacity and live liquidity", () => {
  expect(() => validateBorrowAmount(11n, 10n, 20n, 25n)).toThrow("Available credit");
  expect(() => validateBorrowAmount(11n, 20n, 10n, 25n)).toThrow("Aave does not currently");
  expect(() => validateBorrowAmount(10_000n, 10_000n, 20_000n, 25n)).toThrow("Available credit");
});
