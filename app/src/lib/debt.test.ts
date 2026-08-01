import { describe, expect, it } from "vitest";
import { currentDebt, projectedPublicCap } from "./debt.js";

describe("debt math", () => {
  it("converts scaled debt with the public Aave index", () => {
    expect(currentDebt(10_000_000n, 3n * 10n ** 27n)).toBe(30_000_000n);
  });

  it("projects the public cap", () => {
    expect(projectedPublicCap({
      collateral: 5n * 10n ** 16n,
      collateralPrice: 4_000n * 10n ** 8n,
      borrowPrice: 1n * 10n ** 8n,
      maxLtvBps: 6_000n,
    })).toBe(120n * 10n ** 6n);
  });
});
