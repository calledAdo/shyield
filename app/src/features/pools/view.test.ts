import { describe, expect, it } from "vitest";
import { POOL_REGISTRY, poolPath } from "../../lib/pools.js";
import { poolDirectoryRowsMarkup, type PoolRowState } from "./view.js";

const summary = {
  ref: POOL_REGISTRY[0],
  collateral: { address: "0xC558DBdd856501FCd9aaF1E62eae57A9F0629a3c", symbol: "WETH", decimals: 18 },
  borrow: { address: "0x94a9D9AC8a22534E3FaCa9F4e7F2E2cf85d5E4C8", symbol: "USDC", decimals: 6 },
  managed: false,
  maxLtvBps: 6_000n,
  privacyFeeBps: 25n,
  epochDuration: 60n,
} as const;

describe("poolDirectoryRowsMarkup", () => {
  it("renders accurate permissionless terms and an accessible canonical link", () => {
    const html = poolDirectoryRowsMarkup([{ status: "ready", summary }]);
    expect(html).toContain("WETH / USDC");
    expect(html).toContain("Permissionless");
    expect(html).toContain("60%");
    expect(html).toContain("0.25%");
    expect(html).toContain("60 sec");
    expect(html).toContain(`href="${poolPath(summary.ref)}"`);
    expect(html).toContain('aria-label="Open WETH / USDC pool"');
  });

  it("renders managed, loading, and isolated retry rows", () => {
    const states: PoolRowState[] = [
      { status: "loading", ref: POOL_REGISTRY[0] },
      { status: "error", ref: POOL_REGISTRY[0], message: "RPC unavailable" },
      { status: "ready", summary: { ...summary, managed: true } },
    ];
    const html = poolDirectoryRowsMarkup(states);
    expect(html).toContain("Loading market");
    expect(html).toContain("RPC unavailable");
    expect(html).toContain("data-retry-pool=");
    expect(html).toContain("Managed");
  });
});
