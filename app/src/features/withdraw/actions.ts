import type { Hash, Hex } from "viem";
import type { WithdrawalRequest } from "../../lib/types.js";
import type { WriteProgress } from "../../lib/transactions.js";
import type { ActionHandle } from "../../ui/action-controller.js";
import { validateWithdrawal } from "./model.js";

export interface WithdrawDependencies {
  collateral: bigint;
  pendingPositions: bigint;
  request(amount: bigint, progress: WriteProgress): Promise<Hash>;
  pending(): Promise<WithdrawalRequest>;
  prove(handle: Hex): Promise<{ value: unknown; proof: Hex }>;
  withdraw(proof: Hex, progress: WriteProgress): Promise<Hash>;
  refresh(): Promise<unknown>;
}

function progress(action: ActionHandle, wallet: string, confirming: string): WriteProgress {
  return { onWalletPrompt: () => action.wallet(wallet), onHash: (hash) => action.confirming(hash, confirming) };
}

export async function executeWithdrawal(amount: bigint, deps: WithdrawDependencies, action: ActionHandle): Promise<Hash> {
  validateWithdrawal(amount, deps.collateral, deps.pendingPositions);
  action.preparing("Checking available collateral.");
  await deps.request(amount, progress(action, "Check withdrawal", "Checking your position"));
  const pending = await deps.pending();
  const decision = await deps.prove(pending.approval);
  if (decision.value !== true) throw new Error("Reduce the amount to keep your position healthy.");
  const hash = await deps.withdraw(decision.proof, progress(action, "Confirm withdrawal", "Returning WETH"));
  await deps.refresh();
  action.complete("WETH returned to your wallet.");
  return hash;
}
