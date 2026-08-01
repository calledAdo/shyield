import { expect, it } from "vitest";
import { quoteRepay, requiredTopUp } from "./model.js";

it("quotes repayment fee and clamps principal to current debt", () => {
  expect(quoteRepay(200_000_000n, 100_000_000n, 25n)).toEqual({
    principal: 100_000_000n, fee: 250_000n, total: 100_250_000n,
  });
});

it("tops up exactly the private-balance shortfall", () => {
  expect(requiredTopUp(100_250_000n, 20_000_000n)).toBe(80_250_000n);
  expect(requiredTopUp(100n, 100n)).toBe(0n);
});
