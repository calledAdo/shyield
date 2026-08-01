import { describe, expect, it, vi } from "vitest";
import { discoverInjectedWallets } from "./wallet-discovery.js";
import type { Eip1193Provider } from "./eip1193.js";

const provider = { request: vi.fn() } satisfies Eip1193Provider;

describe("discoverInjectedWallets", () => {
  it("collects EIP-6963 announcements and deduplicates wallet identities", async () => {
    const target = new EventTarget();
    target.addEventListener("eip6963:requestProvider", () => {
      const detail = {
        info: {
          uuid: "wallet-1",
          name: "Rabby",
          icon: "data:image/svg+xml;base64,PHN2Zy8+",
          rdns: "io.rabby",
        },
        provider,
      };
      target.dispatchEvent(new CustomEvent("eip6963:announceProvider", { detail }));
      target.dispatchEvent(new CustomEvent("eip6963:announceProvider", {
        detail: { ...detail, info: { ...detail.info, uuid: "wallet-2" } },
      }));
    });

    const wallets = await discoverInjectedWallets(target, undefined, 0);
    expect(wallets).toHaveLength(1);
    expect(wallets[0].info.name).toBe("Rabby");
  });

  it("uses a legacy browser provider only when nothing was announced", async () => {
    const wallets = await discoverInjectedWallets(new EventTarget(), provider, 0);
    expect(wallets[0].info.name).toBe("Browser wallet");
    expect(wallets[0].provider).toBe(provider);
  });
});
