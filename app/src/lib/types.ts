import type { Address, Hex } from "viem";
import type { PendingAction } from "./pending-action.js";
import type { PoolRef } from "./pools.js";

export type DeskTab = "portfolio" | "activity" | "protocol";
export type ActivityPhase = "pending" | "success" | "error";

export interface Capabilities {
  borrower: true;
  underwritten: boolean;
  riskManager: boolean;
  currentAuditor: boolean;
}

export interface PositionSnapshot {
  pool: PoolRef;
  account: Address;
  managed: boolean;
  underwritten: boolean;
  collateral: bigint;
  publicCap: bigint;
  maxLtvBps: bigint;
  liquidationLtvBps: bigint;
  privacyFeeBps: bigint;
  currentEpoch: bigint;
  epochEndsAt: bigint;
  pendingPositions: bigint;
  handles: {
    scaledDebt: Hex;
    claimable: Hex;
    reservedBorrow: Hex;
    reservedRepay: Hex;
    creditLimit?: Hex;
  };
}

export interface EpochStatus {
  closed: boolean;
  settled: boolean;
  canceled: boolean;
  participants: bigint;
}

export interface WithdrawalRequest {
  approval: Hex;
  amount: bigint;
  version: bigint;
  capAtRequest: bigint;
  expiresAt: bigint;
}

export interface PrivatePosition {
  creditLimit?: bigint;
  currentDebt: bigint;
  claimable: bigint;
  reservedBorrow: bigint;
  reservedRepay: bigint;
}

export interface PositionState {
  publicPosition?: PositionSnapshot;
  privatePosition?: PrivatePosition;
  pendingAction?: PendingAction;
  privateAccess?: "loading" | "ready" | "failed";
  loading: boolean;
  refreshDelayed: boolean;
  lastRefreshedAt?: number;
  settlementOutcome?: {
    epoch: bigint;
    result: "funds-available" | "no-new-funds" | "position-updated";
    completedAt: number;
  };
}

export interface ClaimRelayPackage {
  chainId: number;
  verifyingContract: Address;
  owner: Address;
  nonce: bigint;
  deadline: bigint;
  signature: Hex;
}

export interface ActivityItem {
  id: string;
  label: string;
  phase: ActivityPhase;
  detail: string;
  hash?: Hex;
  createdAt: number;
}
