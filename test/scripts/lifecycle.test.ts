import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import { claimRecoveryCandidates } from "../../scripts/lib/lifecycle.js";

describe("claim recovery", () => {
  it("rechecks every handle when permissionless finalization may be out of order", () => {
    const handles = [
      `0x${"1".repeat(64)}`,
      `0x${"2".repeat(64)}`,
      `0x${"3".repeat(64)}`,
    ] as const;
    assert.deepEqual(claimRecoveryCandidates(handles, 2), handles);
    assert.deepEqual(claimRecoveryCandidates(handles, 3), []);
  });
});
