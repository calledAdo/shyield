import type { Hash } from "viem";
import type { PreparedAction } from "../../lib/protocol.js";
import { validateBorrowAmount } from "./model.js";

export interface BorrowSubmissionInput {
  amount: bigint;
  available: bigint;
  liquidity: bigint;
  ethBalance: bigint;
  gasPrice: bigint;
  privacyFeeBps: bigint;
}

export interface BorrowSubmissionDeps {
  prepareAction(amount: bigint, isRepayment: false): Promise<PreparedAction>;
  estimateAction(input: PreparedAction): Promise<bigint>;
  sendPreparedAction(input: PreparedAction): Promise<Hash>;
}

export async function submitBorrow(input: BorrowSubmissionInput, deps: BorrowSubmissionDeps): Promise<Hash> {
  validateBorrowAmount(input.amount, input.available, input.liquidity, input.privacyFeeBps);
  const prepared = await deps.prepareAction(input.amount, false);
  const gas = await deps.estimateAction(prepared);
  if (input.ethBalance < gas * input.gasPrice) throw new Error("Not enough Sepolia ETH for this request.");
  return deps.sendPreparedAction(prepared);
}
