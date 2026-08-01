import { describe, expect, it } from "vitest";
import { capabilitiesFor } from "./roles.js";

describe("capabilitiesFor", () => {
  it("keeps permissionless operations separate from role badges", () => {
    expect(capabilitiesFor({ underwritten: true, riskManager: false, currentAuditor: true })).toEqual({
      borrower: true,
      underwritten: true,
      riskManager: false,
      currentAuditor: true,
    });
  });
});
