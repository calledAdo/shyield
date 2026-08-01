import { expect, it, vi } from "vitest";
import type { Hash } from "viem";
import type { ActionHandle } from "../../ui/action-controller.js";
import { executeRepay } from "./actions.js";

const hash = `0x${"1".repeat(64)}` as Hash;
const action = (): ActionHandle => ({ id: "a", preparing: vi.fn(), wallet: vi.fn(), confirming: vi.fn(), complete: vi.fn(), fail: vi.fn() });

function deps(privateBalance = 0n) {
  return {
    chainId: 11155111, pool: "0x0000000000000000000000000000000000000002", account: "0x0000000000000000000000000000000000000001",
    epoch: 4n, endsAt: 100n, currentDebt: 100_000_000n, privateBalance, privacyFeeBps: 25n,
    keeperReady: vi.fn(async () => undefined),
    walletBalance: vi.fn(async () => 200_000_000n), allowance: vi.fn(async () => 0n),
    approve: vi.fn(async () => hash), fund: vi.fn(async () => hash),
    prepare: vi.fn(async () => ({ amountHandle: hash, amountProof: "0x12", directionHandle: hash, directionProof: "0x34" } as const)),
    estimate: vi.fn(async () => 1n), send: vi.fn(async () => hash), savePending: vi.fn(), refresh: vi.fn(), now: () => 1,
  };
}

it("approves and funds only the exact shortfall before encrypted repayment", async () => {
  const input = deps(20_000_000n);
  await executeRepay(100_000_000n, input as never, action());
  expect(input.approve).toHaveBeenCalledWith(80_250_000n, expect.anything());
  expect(input.fund).toHaveBeenCalledWith(80_250_000n, expect.anything());
  expect(input.prepare).toHaveBeenCalledWith(100_000_000n, true);
  expect(input.keeperReady.mock.invocationCallOrder[0]).toBeLessThan(input.walletBalance.mock.invocationCallOrder[0]);
  expect(input.savePending).toHaveBeenCalledWith(expect.objectContaining({ kind: "repay", endsAt: 100n }));
});

it("skips public funding when the private balance covers total cost", async () => {
  const input = deps(100_250_000n);
  await executeRepay(100_000_000n, input as never, action());
  expect(input.approve).not.toHaveBeenCalled();
  expect(input.fund).not.toHaveBeenCalled();
});
