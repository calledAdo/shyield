import { describe, expect, it } from "vitest";
import { getAddress } from "viem";
import { findPool, poolPath, POOL_REGISTRY } from "./pools.js";

const POOL = getAddress("0x080d6e702e8a25C5a45C478056EF93BA20c63C89");

describe("pool registry", () => {
  it("contains the confirmed permissionless Sepolia deployment", () => {
    expect(POOL_REGISTRY).toEqual([{
      chainId: 11155111,
      address: POOL,
      deploymentBlock: 11396331n,
    }]);
  });

  it("builds and resolves a canonical pool route", () => {
    expect(poolPath(POOL_REGISTRY[0]!)).toBe(`/app/pools/11155111/${POOL}`);
    expect(findPool(11155111, POOL.toLowerCase())).toBe(POOL_REGISTRY[0]);
    expect(findPool(1, POOL)).toBeUndefined();
    expect(findPool(11155111, "not-an-address")).toBeUndefined();
  });
});
