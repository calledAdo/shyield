import { expect, it, vi } from "vitest";
import type { Address } from "viem";
import { walletBalanceReaderFor, walletRequestPreview } from "./controller.js";
import { quoteBorrow } from "./model.js";

it("keeps borrow proceeds separate from fee-backed debt", () => {
  expect(quoteBorrow(1_000_000n, 25n)).toEqual({ proceeds: 1_000_000n, fee: 2_500n, debtIncrease: 1_002_500n });
});

it("reads both wallet assets through the selected pool service", async () => {
  const weth = "0xC558DBdd856501FCd9aaF1E62eae57A9F0629a3c" as Address;
  const usdc = "0x94a9D9AC8a22534E3FaCa9F4e7F2E2cf85d5E4C8" as Address;
  const protocol = {
    collateralAsset: vi.fn(async () => weth),
    borrowAsset: vi.fn(async () => usdc),
    tokenBalance: vi.fn(async (asset: Address) => asset === weth ? 5n : 7n),
  };

  await expect(walletBalanceReaderFor(protocol).refresh()).resolves.toEqual({
    status: "ready",
    weth: 5n,
    usdc: 7n,
  });
  expect(protocol.tokenBalance.mock.calls.map(([asset]) => asset)).toEqual([weth, usdc]);
});

it("previews named wallet requests before opening MetaMask", () => {
  expect(walletRequestPreview(["1 transaction · Submit private borrow request"]))
    .toContain("1 transaction · Submit private borrow request");
  expect(walletRequestPreview([
    "1 of 2 · Enable WETH if needed",
    "2 of 2 · Supply WETH",
  ])).toContain("Wallet requests");
});
