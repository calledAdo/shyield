import { expect, it, vi } from "vitest";
import { publicClient } from "../lib/clients.js";
import { POOL_REGISTRY } from "../lib/pools.js";
import { ProtocolScene } from "../ui/protocol-scene.js";
import { landingMarkup, renderLanding } from "./landing.js";

it("positions Shyield as confidential lending with one qualified live market", () => {
  const html = landingMarkup();
  expect(html).toContain("Shyield");
  expect(html).toContain("Private positions. Public liquidity.");
  expect(html).toContain("Lending feels familiar. What you reveal changes.");
  expect(html).toContain("Privacy where it matters. Verifiability where it counts.");
  ["Supply", "Choose", "Combine", "Settle"].forEach((step) => expect(html).toContain(step));
  expect(html).toContain("One market live. Built to expand.");
  expect(html).toContain("WETH/USDC market");
  expect(html).toContain("unmodified Aave v3");
  expect(html).toContain(POOL_REGISTRY[0].address);
  expect(html).not.toContain("Shielded Credit");
  expect(html).not.toContain("Supply WETH and borrow USDC");
  expect(html).toContain('id="protocol-scene"');
});

it("starts the hero scene before live deployment verification completes", async () => {
  const root = document.createElement("div");
  const getBytecode = vi.spyOn(publicClient, "getBytecode").mockResolvedValue("0x01");
  const start = vi.spyOn(ProtocolScene.prototype, "start").mockImplementation(() => undefined);
  vi.stubGlobal("matchMedia", vi.fn(() => ({ matches: false })));

  const rendering = renderLanding(root);
  try {
    expect(start).toHaveBeenCalledOnce();
    await rendering;
  } finally {
    await rendering;
    getBytecode.mockRestore();
    start.mockRestore();
    vi.unstubAllGlobals();
  }
});
