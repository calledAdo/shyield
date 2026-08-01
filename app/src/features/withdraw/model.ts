export function validateWithdrawal(amount: bigint, collateral: bigint, pendingPositions: bigint): void {
  if (amount <= 0n) throw new Error("Enter a positive WETH amount.");
  if (amount > collateral) throw new Error("The amount exceeds your supplied collateral.");
  if (pendingPositions > 0n) throw new Error("Wait for your current borrow or repayment to finish.");
}
