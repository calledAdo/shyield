import { formatUnits } from "viem";

export interface PortfolioInput {
  publicCap: bigint;
  creditLimit?: bigint;
  currentDebt: bigint;
  reservedBorrow: bigint;
  managed: boolean;
  maxLtvBps: bigint;
  liquidationLtvBps: bigint;
}

export interface PortfolioSummary {
  effectiveCap: bigint;
  available: bigint;
  liquidationCapacity: bigint;
  healthFactorWad?: bigint;
}

export interface BorrowQuote {
  proceeds: bigint;
  fee: bigint;
  debtIncrease: bigint;
}

export function derivePortfolio(input: PortfolioInput): PortfolioSummary {
  const effectiveCap = input.managed
    ? (input.creditLimit ?? 0n) < input.publicCap ? (input.creditLimit ?? 0n) : input.publicCap
    : input.publicCap;
  const committed = input.currentDebt + input.reservedBorrow;
  const available = effectiveCap > committed ? effectiveCap - committed : 0n;
  const liquidationCapacity = input.maxLtvBps === 0n ? 0n
    : input.publicCap * input.liquidationLtvBps / input.maxLtvBps;
  const healthFactorWad = input.currentDebt === 0n ? undefined
    : liquidationCapacity * 10n ** 18n / input.currentDebt;
  return { effectiveCap, available, liquidationCapacity, healthFactorWad };
}

export function quoteBorrow(amount: bigint, privacyFeeBps: bigint): BorrowQuote {
  const fee = amount * privacyFeeBps / 10_000n;
  return { proceeds: amount, fee, debtIncrease: amount + fee };
}

export function validateBorrowAmount(amount: bigint, available: bigint, liquidity: bigint, privacyFeeBps: bigint): void {
  if (amount <= 0n) throw new Error("Enter a positive USDC amount.");
  const quote = quoteBorrow(amount, privacyFeeBps);
  if (quote.debtIncrease > available) throw new Error(`Available credit is ${formatUnits(available, 6)} USDC.`);
  if (amount > liquidity) throw new Error("Aave does not currently have enough USDC liquidity for this request.");
}
