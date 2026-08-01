export interface RepayQuote {
  principal: bigint;
  fee: bigint;
  total: bigint;
}

export function quoteRepay(requested: bigint, currentDebt: bigint, privacyFeeBps: bigint): RepayQuote {
  if (requested <= 0n) throw new Error("Enter a positive USDC amount.");
  if (currentDebt <= 0n) throw new Error("There is no debt to repay.");
  const principal = requested > currentDebt ? currentDebt : requested;
  const fee = principal * privacyFeeBps / 10_000n;
  return { principal, fee, total: principal + fee };
}

export function requiredTopUp(total: bigint, privateBalance: bigint): bigint {
  return total > privateBalance ? total - privateBalance : 0n;
}
