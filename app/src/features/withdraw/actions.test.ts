import { expect, it, vi } from "vitest";
import type { Hash, Hex } from "viem";
import type { ActionHandle } from "../../ui/action-controller.js";
import { executeWithdrawal } from "./actions.js";

const hash = `0x${"1".repeat(64)}` as Hash;
const approval = `0x${"2".repeat(64)}` as Hex;
const action = (): ActionHandle => ({ id: "a", preparing: vi.fn(), wallet: vi.fn(), confirming: vi.fn(), complete: vi.fn(), fail: vi.fn() });

it("uses the exact pending approval handle and proof", async () => {
  const deps = {
    collateral: 10n, pendingPositions: 0n, request: vi.fn(async () => hash),
    pending: vi.fn(async () => ({ approval, amount: 5n, version: 1n, capAtRequest: 5n, expiresAt: 100n })),
    prove: vi.fn(async () => ({ value: true, proof: "0xabcd" as Hex })),
    withdraw: vi.fn(async () => hash), refresh: vi.fn(),
  };
  await executeWithdrawal(5n, deps, action());
  expect(deps.prove).toHaveBeenCalledWith(approval);
  expect(deps.withdraw).toHaveBeenCalledWith("0xabcd", expect.anything());
});

it("does not submit a denied withdrawal", async () => {
  const deps = {
    collateral: 10n, pendingPositions: 0n, request: vi.fn(async () => hash),
    pending: vi.fn(async () => ({ approval, amount: 9n, version: 1n, capAtRequest: 1n, expiresAt: 100n })),
    prove: vi.fn(async () => ({ value: false, proof: "0xabcd" as Hex })),
    withdraw: vi.fn(), refresh: vi.fn(),
  };
  await expect(executeWithdrawal(9n, deps, action())).rejects.toThrow("Reduce the amount");
  expect(deps.withdraw).not.toHaveBeenCalled();
});
