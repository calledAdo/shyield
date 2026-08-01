import { describe, expect, it } from "vitest";
import { SHIELDED_CREDIT_POOL_ABI } from "./abis.js";

describe("SHIELDED_CREDIT_POOL_ABI", () => {
  it("contains the deployed timed unified-credit surface", () => {
    const names = SHIELDED_CREDIT_POOL_ABI.flatMap((item) => "name" in item ? [item.name] : []);
    expect(names).toEqual(expect.arrayContaining([
      "managedPool", "privatePositionHandles", "pendingActionHandles",
      "pendingPositions", "submitAction", "epochStatus", "epochEndsAt",
      "fundPrivateBalance", "requestWithdrawal", "pendingWithdrawal",
      "withdrawCollateral", "transferClaimable", "requestClaimFor",
      "finalizeClaim", "ActionSubmitted", "EpochSettled", "PositionFinalized",
    ]));
  });

  it("excludes the replaced anonymity-floor and manual repay-batch surface", () => {
    const names = SHIELDED_CREDIT_POOL_ABI.flatMap((item) => "name" in item ? [item.name] : []);
    expect(names).not.toEqual(expect.arrayContaining([
      "requestBorrow", "minAnonymitySet", "epochSubmitters", "canCloseEpoch",
      "hasSubmitted", "epochBorrowTotalHandle", "closeRepayBatch",
      "settleRepayBatch", "currentCoverFeeBps",
    ]));
  });

  it("has no versioned export name in the source", async () => {
    const source = await import("./abis.js");
    expect("V2_ABI" in source).toBe(false);
  });
});
