import { expect, it } from "vitest";
import { operationsMarkup } from "./view.js";

it("renders judge-verifiable live facts without manual protocol controls", () => {
  const html = operationsMarkup({
    pool: "0x0000000000000000000000000000000000000001", managed: false, maxLtvBps: 6_000n,
    privacyFeeBps: 25n, epochDuration: 60n, currentEpoch: 4n, endsAt: 110n,
    epochStatus: { closed: false, settled: false, canceled: false, participants: 1n },
    aavePool: "0x0000000000000000000000000000000000000002", explorerBaseUrl: "https://sepolia.etherscan.io", now: 100n,
  });
  expect(html).toContain("Permissionless");
  expect(html).toContain("60%"); expect(html).toContain("0.25%"); expect(html).toContain("10s remaining");
  expect(html).not.toMatch(/Contribute|Close epoch|Settle epoch|Anonymity floor|Mandate/);
  expect(html).not.toContain("<button");
});
