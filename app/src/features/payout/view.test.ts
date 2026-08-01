import { expect, it } from "vitest";
import { payoutMarkup } from "./view.js";

it("puts Receive here first and keeps another wallet secondary", () => {
  const html = payoutMarkup({ claimable: 15_000_000n, locked: false, underwritten: false });
  expect(html.indexOf("Receive here")).toBeLessThan(html.indexOf("Use another wallet"));
  expect(html).not.toContain("Recommended");
  expect(html).not.toContain("Move privately");
  expect(html).not.toContain("claim-transfer-form");
});

it("opens alternate-wallet fields only after selection", () => {
  const html = payoutMarkup({ claimable: 15_000_000n, locked: false, underwritten: false, step: "route" });
  expect(html).toContain('id="claim-transfer-form"');
  expect(html).toContain("Receiving wallet");
});

it("preserves resumable claim recovery", () => {
  const html = payoutMarkup({ locked: false, underwritten: false, pendingClaim: {
    owner: "0x0000000000000000000000000000000000000001", handle: `0x${"1".repeat(64)}`, requestHash: `0x${"2".repeat(64)}`,
  } });
  expect(html).toContain("Resume receipt");
});
