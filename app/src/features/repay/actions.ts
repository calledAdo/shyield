import type { Address, Hash } from "viem";
import type { PendingAction } from "../../lib/pending-action.js";
import type { PreparedAction } from "../../lib/protocol.js";
import type { WriteProgress } from "../../lib/transactions.js";
import type { ActionHandle } from "../../ui/action-controller.js";
import { quoteRepay, requiredTopUp } from "./model.js";

export interface RepayDependencies {
  chainId: number;
  pool: Address;
  account: Address;
  epoch: bigint;
  endsAt: bigint;
  currentDebt: bigint;
  privateBalance: bigint;
  privacyFeeBps: bigint;
  keeperReady(): Promise<void>;
  walletBalance(): Promise<bigint>;
  allowance(): Promise<bigint>;
  approve(amount: bigint, progress: WriteProgress): Promise<Hash>;
  fund(amount: bigint, progress: WriteProgress): Promise<Hash>;
  prepare(amount: bigint, isRepayment: true): Promise<PreparedAction>;
  estimate(input: PreparedAction): Promise<bigint>;
  send(input: PreparedAction, progress: WriteProgress): Promise<Hash>;
  savePending(action: PendingAction): void;
  refresh(): Promise<unknown>;
  now?(): number;
}

function progress(action: ActionHandle, wallet: string, confirming: string): WriteProgress {
  return { onWalletPrompt: () => action.wallet(wallet), onHash: (hash) => action.confirming(hash, confirming) };
}

export async function executeRepay(requested: bigint, deps: RepayDependencies, action: ActionHandle): Promise<Hash> {
  action.preparing("Starting private settlement service.");
  await deps.keeperReady();
  const quote = quoteRepay(requested, deps.currentDebt, deps.privacyFeeBps);
  const topUp = requiredTopUp(quote.total, deps.privateBalance);
  action.preparing("Checking your repayment balance.");
  if (topUp > 0n) {
    const [walletBalance, allowance] = await Promise.all([deps.walletBalance(), deps.allowance()]);
    if (walletBalance < topUp) throw new Error("Your wallet does not hold enough USDC for this repayment.");
    if (allowance < topUp) await deps.approve(topUp, progress(action, "Enable USDC", "USDC enabled"));
    await deps.fund(topUp, progress(action, "Add repayment funds", "Repayment funds added"));
  }
  const prepared = await deps.prepare(quote.principal, true);
  await deps.estimate(prepared);
  const hash = await deps.send(prepared, progress(action, "Confirm repayment", "Repayment queued on Sepolia"));
  deps.savePending({
    version: 2, chainId: deps.chainId, pool: deps.pool, account: deps.account, kind: "repay",
    epoch: deps.epoch, endsAt: deps.endsAt, hash, status: "queued", createdAt: (deps.now ?? Date.now)(),
  });
  await deps.refresh();
  action.complete("Repayment queued. It will complete automatically after this batch.");
  return hash;
}
