import { describe, expect, it } from "vitest";
import { POOL_REGISTRY } from "../lib/pools.js";
import { poolDirectoryMarkup } from "./pool-directory.js";

describe("poolDirectoryMarkup", () => {
  it("uses an unframed directory heading and live row region", () => {
    const html = poolDirectoryMarkup([{ status: "loading", ref: POOL_REGISTRY[0] }]);
    expect(html).toContain("Shyield markets");
    expect(html).not.toContain("Shielded Credit");
    expect(html).toContain("Lending pools");
    expect(html).toContain('id="pool-directory-rows"');
    expect(html).toContain('aria-live="polite"');
    expect(html).not.toContain("Search pools");
    expect(html).not.toContain("APY");
    expect(html).not.toContain("TVL");
  });
});
