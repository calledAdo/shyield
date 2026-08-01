import { describe, expect, it, vi } from "vitest";
import type { PendingClaim } from "../../lib/pending-claim.js";
import { completePendingClaim, lockActionButton, validatePayoutLiquidity } from "./controller.js";

const pending: PendingClaim = {
  owner: "0x0000000000000000000000000000000000000001",
  handle: `0x${"4".repeat(64)}`,
  requestHash: `0x${"5".repeat(64)}`,
};

describe("completePendingClaim", () => {
  it("clears recovery state only after finalization succeeds", async () => {
    const remove = vi.fn();
    const resolve = vi.fn(async () => ({ decryptionProof: "0x1234" as `0x${string}` }));
    const finalize = vi.fn(async () => undefined);
    await completePendingClaim(pending, { resolve, finalize, remove });
    expect(finalize).toHaveBeenCalledWith(pending.handle, "0x1234");
    expect(remove).toHaveBeenCalledOnce();
  });

  it("retains recovery state when finalization is interrupted", async () => {
    const remove = vi.fn();
    await expect(completePendingClaim(pending, {
      resolve: vi.fn(async () => ({ decryptionProof: "0x1234" as `0x${string}` })),
      finalize: vi.fn(async () => { throw new Error("Wallet rejected"); }),
      remove,
    })).rejects.toThrow("Wallet rejected");
    expect(remove).not.toHaveBeenCalled();
  });
});

describe("payout preflight", () => {
  it("blocks finalization before the wallet when the protected batch has not funded the pool", () => {
    expect(() => validatePayoutLiquidity(1_000_000n, 0n)).toThrow("still completing");
    expect(() => validatePayoutLiquidity(1_000_000n, 999_999n)).toThrow("Try again shortly");
    expect(() => validatePayoutLiquidity(1_000_000n, 1_000_000n)).not.toThrow();
  });

  it("rejects a second action entry while the same control is in flight", () => {
    const button = document.createElement("button");
    expect(lockActionButton(button)).toBe(true);
    expect(button.disabled).toBe(true);
    expect(lockActionButton(button)).toBe(false);
  });
});
