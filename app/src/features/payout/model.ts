import { formatUnits, getAddress, type Address } from "viem";

export type ReceivingMode =
  | { kind: "routed" }
  | { kind: "direct"; warning: string };

export function validateClaimTransfer(amount: bigint, balance: bigint): void {
  if (amount <= 0n) throw new Error("Enter a positive USDC amount.");
  if (amount > balance) {
    throw new Error(`Claim balance is ${formatUnits(balance, 6)} USDC.`);
  }
}

export function claimTransferOutcome(before: bigint, after: bigint, requested: bigint): { verified: boolean; message: string } {
  if (before - after === requested) {
    return {
      verified: true,
      message: "Private balance updated. Connect the receiving wallet to continue.",
    };
  }
  return {
    verified: false,
    message: "Transaction confirmed, but no private balance change was verified. Check the receiving wallet before retrying.",
  };
}

export function receivingMode(destination: Address | string, borrowingWallet: Address | string): ReceivingMode {
  if (getAddress(destination) === getAddress(borrowingWallet)) {
    return {
      kind: "direct",
      warning: "This payout will be publicly linked to your borrowing wallet.",
    };
  }
  return { kind: "routed" };
}

export function receivingPreferenceKey(account: Address, pool: Address): string {
  return `shielded-credit:receiving:${getAddress(pool)}:${getAddress(account)}`;
}

export function loadReceivingPreference(storage: Pick<Storage, "getItem">, account: Address, pool: Address): Address | undefined {
  const value = storage.getItem(receivingPreferenceKey(account, pool));
  if (!value) return undefined;
  try {
    return getAddress(value);
  } catch {
    return undefined;
  }
}

export function saveReceivingPreference(storage: Pick<Storage, "setItem">, account: Address, pool: Address, destination: Address): void {
  storage.setItem(receivingPreferenceKey(account, pool), getAddress(destination));
}
