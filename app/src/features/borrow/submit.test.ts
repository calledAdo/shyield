import { expect, it, vi } from "vitest";
import { submitBorrow } from "./submit.js";

const prepared = {
  amountHandle: `0x${"1".repeat(64)}`, amountProof: "0x12",
  directionHandle: `0x${"2".repeat(64)}`, directionProof: "0x34",
} as const;

it("validates before encrypting", async () => {
  const deps = { prepareAction: vi.fn(), estimateAction: vi.fn(), sendPreparedAction: vi.fn() };
  await expect(submitBorrow({ amount: 11n, available: 10n, liquidity: 20n, ethBalance: 1n, gasPrice: 1n, privacyFeeBps: 25n }, deps as never))
    .rejects.toThrow("Available credit");
  expect(deps.prepareAction).not.toHaveBeenCalled();
});

it("encrypts a false direction and returns the confirmed hash", async () => {
  const hash = `0x${"3".repeat(64)}` as `0x${string}`;
  const deps = {
    prepareAction: vi.fn(async () => prepared),
    estimateAction: vi.fn(async () => 100n),
    sendPreparedAction: vi.fn(async () => hash),
  };
  await expect(submitBorrow({ amount: 5n, available: 10n, liquidity: 20n, ethBalance: 100n, gasPrice: 1n, privacyFeeBps: 25n }, deps as never))
    .resolves.toBe(hash);
  expect(deps.prepareAction).toHaveBeenCalledWith(5n, false);
});
