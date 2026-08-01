import { describe, expect, it, vi } from "vitest";
import type { Hash } from "viem";
import type { ActionHandle } from "../../ui/action-controller.js";
import { executeBorrow, executeSupply } from "./actions.js";

const hash = `0x${"1".repeat(64)}` as Hash;
const action = (): ActionHandle => ({ id: "a", preparing: vi.fn(), wallet: vi.fn(), confirming: vi.fn(), complete: vi.fn(), fail: vi.fn() });

describe("executeSupply", () => {
  it("approves only when allowance is insufficient", async () => {
    const approve = vi.fn(async () => hash);
    const deposit = vi.fn(async () => hash);
    await executeSupply(5n, { balance: async () => 10n, allowance: async () => 0n, approve, deposit, refresh: async () => undefined }, action());
    expect(approve).toHaveBeenCalledOnce();
    expect(deposit).toHaveBeenCalledOnce();
  });
});

describe("executeBorrow", () => {
  it("stores the routed epoch deadline and encrypted false-direction submission", async () => {
    const savePending = vi.fn();
    const keeperReady = vi.fn(async () => undefined);
    const prepare = vi.fn(async () => ({ amountHandle: hash, amountProof: "0x12", directionHandle: hash, directionProof: "0x34" } as const));
    const progress = action();
    await executeBorrow(5n, {
      chainId: 11155111, available: 10n, privacyFeeBps: 25n, epoch: 7n, endsAt: 99n,
      pool: "0x0000000000000000000000000000000000000002", account: "0x0000000000000000000000000000000000000001",
      keeperReady,
      liquidity: async () => 20n, ethBalance: async () => 100n, gasPrice: async () => 1n,
      prepare, estimate: async () => 10n, send: async () => hash, savePending,
      refresh: async () => undefined, now: () => 123,
    }, progress);
    expect(prepare).toHaveBeenCalledWith(5n, false);
    expect(keeperReady.mock.invocationCallOrder[0]).toBeLessThan(prepare.mock.invocationCallOrder[0]);
    expect(progress.preparing).toHaveBeenCalledWith("Starting private settlement service.");
    expect(progress.preparing).toHaveBeenCalledWith("Checking liquidity and the Sepolia network fee.");
    expect(progress.preparing).toHaveBeenCalledWith("Encrypting your borrow request privately.");
    expect(savePending).toHaveBeenCalledWith(expect.objectContaining({ version: 2, kind: "borrow", epoch: 7n, endsAt: 99n, hash }));
  });
});
