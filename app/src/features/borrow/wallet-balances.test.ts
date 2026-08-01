import { describe, expect, it, vi } from "vitest";
import type { Address } from "viem";
import { WalletBalanceReader } from "./wallet-balances.js";

const weth = "0xC558DBdd856501FCd9aaF1E62eae57A9F0629a3c" as Address;
const usdc = "0x94a9D9AC8a22534E3FaCa9F4e7F2E2cf85d5E4C8" as Address;

describe("WalletBalanceReader", () => {
  it("reads selected-pool assets and starts both balances concurrently", async () => {
    let starts = 0;
    let release!: () => void;
    const bothStarted = new Promise<void>((resolve) => { release = resolve; });
    const assets = vi.fn(async () => ({ weth, usdc }));
    const balance = vi.fn(async (asset: Address) => {
      starts += 1;
      if (starts === 2) release();
      await bothStarted;
      return asset === weth ? 1_250_000_000_000_000_000n : 42_500_000n;
    });
    const reader = new WalletBalanceReader({ assets, balance });

    await expect(reader.refresh()).resolves.toEqual({
      status: "ready",
      weth: 1_250_000_000_000_000_000n,
      usdc: 42_500_000n,
    });
    expect(assets).toHaveBeenCalledOnce();
    expect(balance.mock.calls.map(([asset]) => asset)).toEqual([weth, usdc]);
  });

  it("deduplicates refreshes while a read is in flight", async () => {
    let release!: () => void;
    const pending = new Promise<void>((resolve) => { release = resolve; });
    const balance = vi.fn(async () => { await pending; return 1n; });
    const reader = new WalletBalanceReader({ assets: async () => ({ weth, usdc }), balance });

    const first = reader.refresh();
    const second = reader.refresh();
    expect(second).toBe(first);
    release();
    await first;
    expect(balance).toHaveBeenCalledTimes(2);
  });

  it("normalizes failures and retries on the next refresh", async () => {
    const balance = vi.fn()
      .mockRejectedValueOnce(new Error("RPC unavailable"))
      .mockResolvedValueOnce(0n)
      .mockResolvedValueOnce(3n)
      .mockResolvedValueOnce(4n);
    const reader = new WalletBalanceReader({ assets: async () => ({ weth, usdc }), balance });

    await expect(reader.refresh()).resolves.toEqual({ status: "error" });
    expect(reader.snapshot).toEqual({ status: "error" });
    await expect(reader.refresh()).resolves.toEqual({ status: "ready", weth: 3n, usdc: 4n });
  });

  it("keeps the last ready values visible during a background refresh", async () => {
    let release!: () => void;
    const background = new Promise<void>((resolve) => { release = resolve; });
    let calls = 0;
    const reader = new WalletBalanceReader({
      assets: async () => ({ weth, usdc }),
      balance: async () => {
        calls += 1;
        if (calls > 2) await background;
        return calls % 2 === 1 ? 5n : 7n;
      },
    });
    await reader.refresh();

    const pending = reader.refresh();
    expect(reader.snapshot).toEqual({ status: "ready", weth: 5n, usdc: 7n });
    release();
    await pending;
  });
});
