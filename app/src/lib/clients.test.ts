import { describe, expect, it, vi } from "vitest";
import { connectInjected, connectProvider } from "./clients.js";
import type { Eip1193Provider } from "./eip1193.js";

describe("connectProvider", () => {
  it("uses the selected provider for account and Sepolia requests", async () => {
    const selected = {
      request: vi.fn(async ({ method }: { method: string }) => {
        if (method === "eth_requestAccounts") return ["0x0000000000000000000000000000000000000001"];
        if (method === "eth_chainId") return "0xaa36a7";
        throw new Error(`Unexpected ${method}`);
      }),
    } satisfies Eip1193Provider;

    const connected = await connectProvider(selected, "Rabby", async () => ({ decrypt: vi.fn() } as never));
    expect(connected.provider).toBe(selected);
    expect(connected.walletName).toBe("Rabby");
    expect(selected.request).toHaveBeenCalledWith({ method: "eth_requestAccounts" });
  });

  it("explains when no injected wallet exists", async () => {
    delete window.ethereum;
    await expect(connectInjected()).rejects.toThrow(/No injected Ethereum wallet/);
  });
});
