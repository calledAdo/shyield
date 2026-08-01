import { describe, expect, it, vi } from "vitest";
import { createWalletConnectProvider } from "./walletconnect.js";

describe("createWalletConnectProvider", () => {
  it("fails clearly when Reown is not configured", async () => {
    await expect(createWalletConnectProvider("")).rejects.toThrow(/not configured/i);
  });

  it("initializes Sepolia and opens the WalletConnect session", async () => {
    const connect = vi.fn();
    const provider = { connect, request: vi.fn() };
    const init = vi.fn(async () => provider);

    await expect(createWalletConnectProvider(
      "509abc50398651257a9b6ec1202c9922",
      init,
      "https://app.example",
    )).resolves.toBe(provider);
    expect(init).toHaveBeenCalledWith(expect.objectContaining({
      projectId: "509abc50398651257a9b6ec1202c9922",
      metadata: expect.objectContaining({
        name: "Shyield",
        description: "Confidential lending for open markets",
      }),
      optionalChains: [11155111],
      showQrModal: true,
    }));
    expect(connect).toHaveBeenCalledOnce();
  });
});
