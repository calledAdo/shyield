import { describe, expect, it } from "vitest";
import { claimTransferOutcome, receivingMode, validateClaimTransfer } from "./model.js";

describe("payout model", () => {
  it("rejects a transfer above the private sender balance", () => {
    expect(() => validateClaimTransfer(11n, 10n)).toThrow("Claim balance is 0.00001 USDC.");
  });

  it("rejects empty transfers", () => {
    expect(() => validateClaimTransfer(0n, 10n)).toThrow("Enter a positive USDC amount.");
  });

  it("marks the borrowing wallet as a public-link fallback", () => {
    const address = "0x0000000000000000000000000000000000000001";
    expect(receivingMode(address, address)).toEqual({
      kind: "direct",
      warning: "This payout will be publicly linked to your borrowing wallet.",
    });
  });

  it("treats another wallet as a private route", () => {
    expect(receivingMode(
      "0x0000000000000000000000000000000000000002",
      "0x0000000000000000000000000000000000000001",
    )).toEqual({ kind: "routed" });
  });

  it("does not call a successful receipt a private move when the sender balance is unchanged", () => {
    expect(claimTransferOutcome(10n, 10n, 6n)).toEqual({
      verified: false,
      message: "Transaction confirmed, but no private balance change was verified. Check the receiving wallet before retrying.",
    });
    expect(claimTransferOutcome(10n, 4n, 6n).verified).toBe(true);
    expect(claimTransferOutcome(10n, 7n, 6n).verified).toBe(false);
  });
});
