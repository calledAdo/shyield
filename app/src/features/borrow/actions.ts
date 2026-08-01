import type { Address, Hash } from "viem";
import type { PendingAction } from "../../lib/pending-action.js";
import type { PreparedAction } from "../../lib/protocol.js";
import type { WriteProgress } from "../../lib/transactions.js";
import type { ActionHandle } from "../../ui/action-controller.js";
import { submitBorrow } from "./submit.js";

interface SupplyDependencies {
  balance(): Promise<bigint>;
  allowance(): Promise<bigint>;
  approve(amount: bigint, progress: WriteProgress): Promise<Hash>;
  deposit(amount: bigint, progress: WriteProgress): Promise<Hash>;
  refresh(): Promise<unknown>;
}

export interface BorrowDependencies {
  chainId: number;
  available: bigint;
  privacyFeeBps: bigint;
  epoch: bigint;
  endsAt: bigint;
  pool: Address;
  account: Address;
  keeperReady(): Promise<void>;
  liquidity(): Promise<bigint>;
  ethBalance(): Promise<bigint>;
  gasPrice(): Promise<bigint>;
  prepare(amount: bigint, isRepayment: false): Promise<PreparedAction>;
  estimate(prepared: PreparedAction): Promise<bigint>;
  send(prepared: PreparedAction, progress: WriteProgress): Promise<Hash>;
  savePending(pending: PendingAction): void;
  refresh(): Promise<unknown>;
  now?(): number;
}

function progressFor(action: ActionHandle, walletDetail: string, confirmationDetail: string): WriteProgress {
  return { onWalletPrompt: () => action.wallet(walletDetail), onHash: (hash) => action.confirming(hash, confirmationDetail) };
}

export async function executeSupply(amount: bigint, dependencies: SupplyDependencies, action: ActionHandle): Promise<void> {
  if (amount <= 0n) throw new Error("Enter a positive WETH amount.");
  action.preparing("Checking your WETH balance and allowance.");
  const [balance, allowance] = await Promise.all([dependencies.balance(), dependencies.allowance()]);
  if (amount > balance) throw new Error("Your wallet does not hold enough WETH for this supply.");
  if (allowance < amount) await dependencies.approve(amount, progressFor(action, "1 of 2 · Enable WETH", "1 of 2 · WETH enabled"));
  await dependencies.deposit(amount, progressFor(action, allowance < amount ? "2 of 2 · Supply WETH" : "Supply WETH", "Confirming collateral on Sepolia"));
  await dependencies.refresh();
  action.complete("Collateral supplied. Your position is up to date.");
}

export async function executeBorrow(amount: bigint, dependencies: BorrowDependencies, action: ActionHandle): Promise<Hash> {
  action.preparing("Starting private settlement service.");
  await dependencies.keeperReady();
  action.preparing("Checking liquidity and the Sepolia network fee.");
  const [liquidity, ethBalance, gasPrice] = await Promise.all([dependencies.liquidity(), dependencies.ethBalance(), dependencies.gasPrice()]);
  const hash = await submitBorrow({ amount, available: dependencies.available, liquidity, ethBalance, gasPrice, privacyFeeBps: dependencies.privacyFeeBps }, {
    prepareAction: (value, direction) => {
      action.preparing("Encrypting your borrow request privately.");
      return dependencies.prepare(value, direction);
    },
    estimateAction: dependencies.estimate,
    sendPreparedAction: (prepared) => dependencies.send(prepared, progressFor(action, "Confirm borrow in your wallet", "Borrow queued on Sepolia")),
  });
  dependencies.savePending({
    version: 2, chainId: dependencies.chainId, pool: dependencies.pool, account: dependencies.account,
    kind: "borrow", epoch: dependencies.epoch, endsAt: dependencies.endsAt, hash,
    status: "queued", createdAt: (dependencies.now ?? Date.now)(),
  });
  await dependencies.refresh();
  action.complete("Borrow queued. It will complete automatically after this batch.");
  return hash;
}
