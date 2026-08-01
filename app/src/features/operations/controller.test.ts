import { expect, it } from "vitest";
import { operationsMarkup } from "./view.js";

it("labels an ended open batch as awaiting automatic completion", () => {
  const html = operationsMarkup({ pool: "0x0000000000000000000000000000000000000001", managed: false,
    maxLtvBps: 6_000n, privacyFeeBps: 25n, epochDuration: 60n, currentEpoch: 4n, endsAt: 90n,
    epochStatus: { closed: false, settled: false, canceled: false, participants: 1n }, aavePool: "0x0000000000000000000000000000000000000002",
    explorerBaseUrl: "https://sepolia.etherscan.io", now: 100n });
  expect(html).toContain("0s remaining");
});
