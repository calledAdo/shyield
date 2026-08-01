import { describe, expect, it, vi } from "vitest";
import { POOL_REGISTRY } from "../../lib/pools.js";
import { readPoolSummary } from "./model.js";

describe("readPoolSummary", () => {
  it("reads the market identity, mode, and terms from the registered contract", async () => {
    const pool = POOL_REGISTRY[0];
    const collateral = "0xC558DBdd856501FCd9aaF1E62eae57A9F0629a3c";
    const borrow = "0x94a9D9AC8a22534E3FaCa9F4e7F2E2cf85d5E4C8";
    const values = new Map<string, unknown>([
      ["collateralAsset", collateral], ["borrowAsset", borrow],
      [`symbol:${collateral}`, "WETH"], [`decimals:${collateral}`, 18],
      [`symbol:${borrow}`, "USDC"], [`decimals:${borrow}`, 6],
      ["managedPool", false], ["maxLtvBps", 6_000n],
      ["privacyFeeBps", 25n], ["epochDuration", 60n],
    ]);
    const client = {
      getBytecode: vi.fn().mockResolvedValue("0x6000"),
      readContract: vi.fn(async ({ address, functionName }: { address: string; functionName: string }) =>
        values.get(functionName === "symbol" || functionName === "decimals"
          ? `${functionName}:${address}`
          : functionName)),
    };

    await expect(readPoolSummary(client as never, pool)).resolves.toEqual({
      ref: pool,
      collateral: { address: collateral, symbol: "WETH", decimals: 18 },
      borrow: { address: borrow, symbol: "USDC", decimals: 6 },
      managed: false,
      maxLtvBps: 6_000n,
      privacyFeeBps: 25n,
      epochDuration: 60n,
    });
    expect(client.getBytecode).toHaveBeenCalledWith({ address: pool.address });
    expect(client.readContract).toHaveBeenCalledTimes(10);
  });

  it("rejects a registry entry with no deployed bytecode", async () => {
    const client = { getBytecode: vi.fn().mockResolvedValue(undefined), readContract: vi.fn() };
    await expect(readPoolSummary(client as never, POOL_REGISTRY[0]))
      .rejects.toThrow("No pool contract found");
    expect(client.readContract).not.toHaveBeenCalled();
  });
});
