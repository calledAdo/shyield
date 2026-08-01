import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Hash, TransactionReceipt } from "viem";

const mocks = vi.hoisted(() => ({ waitForTransactionReceipt: vi.fn() }));
vi.mock("./clients.js", () => ({
  publicClient: { waitForTransactionReceipt: mocks.waitForTransactionReceipt },
}));

import { sendAndConfirm } from "./transactions.js";

const hash = `0x${"3".repeat(64)}` as Hash;
const receipt = { status: "success", transactionHash: hash, logs: [] } as unknown as TransactionReceipt;

beforeEach(() => {
  mocks.waitForTransactionReceipt.mockReset();
});

describe("sendAndConfirm", () => {
  it("reports wallet and hash progress before awaiting the receipt", async () => {
    const order: string[] = [];
    mocks.waitForTransactionReceipt.mockImplementation(async () => {
      order.push("receipt");
      return receipt;
    });

    const result = await sendAndConfirm(
      async () => { order.push("send"); return hash; },
      {
        onWalletPrompt: () => order.push("wallet"),
        onHash: (reported) => order.push(`hash:${reported}`),
      },
    );

    expect(order).toEqual(["wallet", "send", `hash:${hash}`, "receipt"]);
    expect(result).toEqual({ hash, receipt });
  });

  it("throws when the confirmed receipt reverted", async () => {
    mocks.waitForTransactionReceipt.mockResolvedValue({ ...receipt, status: "reverted" });

    await expect(sendAndConfirm(async () => hash)).rejects.toThrow(`Transaction reverted: ${hash}`);
  });

  it("describes an interrupted receipt check as uncertain after submission", async () => {
    mocks.waitForTransactionReceipt.mockRejectedValue(new Error("rpc timeout"));

    await expect(sendAndConfirm(async () => hash)).rejects.toThrow(
      "was submitted, but confirmation could not be verified",
    );
  });
});
