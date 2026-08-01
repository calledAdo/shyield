import type { Hash, PublicClient, TransactionReceipt } from "viem";
import { publicClient } from "./clients.js";

type ReceiptClient = Pick<PublicClient, "waitForTransactionReceipt">;

export async function waitForSuccess(client: ReceiptClient, hash: Hash): Promise<TransactionReceipt> {
  const receipt = await client.waitForTransactionReceipt({ hash });
  if (receipt.status !== "success") throw new Error(`Transaction reverted: ${hash}`);
  return receipt;
}

export interface WriteProgress {
  onWalletPrompt?(): void;
  onHash?(hash: Hash): void;
}

export async function sendAndConfirm(
  send: () => Promise<Hash>,
  progress: WriteProgress = {},
): Promise<{ hash: Hash; receipt: TransactionReceipt }> {
  progress.onWalletPrompt?.();
  const hash = await send();
  progress.onHash?.(hash);
  try {
    return { hash, receipt: await waitForSuccess(publicClient, hash) };
  } catch (error) {
    if (error instanceof Error && error.message.startsWith("Transaction reverted:")) throw error;
    throw new Error(`Transaction ${hash} was submitted, but confirmation could not be verified. Check Sepolia before trying again.`);
  }
}
