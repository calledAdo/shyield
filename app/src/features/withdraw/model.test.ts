import { expect, it } from "vitest";
import { validateWithdrawal } from "./model.js";

it("enforces collateral bounds and no pending economic position", () => {
  expect(() => validateWithdrawal(0n, 10n, 0n)).toThrow("positive WETH");
  expect(() => validateWithdrawal(11n, 10n, 0n)).toThrow("exceeds");
  expect(() => validateWithdrawal(1n, 10n, 1n)).toThrow("Wait for");
});
