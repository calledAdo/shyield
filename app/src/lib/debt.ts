const RAY = 10n ** 27n;
const BPS = 10_000n;

export function currentDebt(scaledDebt: bigint, borrowIndex: bigint): bigint {
  return (scaledDebt * borrowIndex) / RAY;
}

export function projectedPublicCap(input: {
  collateral: bigint;
  collateralPrice: bigint;
  borrowPrice: bigint;
  maxLtvBps: bigint;
}): bigint {
  if (input.collateral === 0n || input.borrowPrice === 0n) return 0n;
  const collateralValueBase = (input.collateral * input.collateralPrice) / 10n ** 18n;
  const maxDebtBase = (collateralValueBase * input.maxLtvBps) / BPS;
  return (maxDebtBase * 10n ** 6n) / input.borrowPrice;
}
