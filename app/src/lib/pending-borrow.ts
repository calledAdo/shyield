import { getAddress, isAddress, type Address, type Hash } from "viem";

export type PendingBorrowStatus = "pending" | "settled-awaiting-private-refresh";

export interface PendingBorrow {
  pool: Address;
  account: Address;
  epoch: bigint;
  requestHash: Hash;
  requestedAt: number;
  status: PendingBorrowStatus;
}

type ReadStorage = Pick<Storage, "getItem">;
type WriteStorage = Pick<Storage, "getItem" | "setItem">;

function storageKey(pool: Address, account: Address): string {
  return `shielded-credit:pending-borrow:${getAddress(pool)}:${getAddress(account)}`;
}

function isBytes32(value: unknown): value is Hash {
  return typeof value === "string" && /^0x[0-9a-fA-F]{64}$/.test(value);
}

function isStatus(value: unknown): value is PendingBorrowStatus {
  return value === "pending" || value === "settled-awaiting-private-refresh";
}

function parseEpoch(value: unknown): bigint | undefined {
  if (typeof value !== "string" || !/^(0|[1-9][0-9]*)$/.test(value)) return undefined;
  try {
    return BigInt(value);
  } catch {
    return undefined;
  }
}

function parsePendingBorrow(value: unknown): PendingBorrow | undefined {
  if (!value || typeof value !== "object") return undefined;
  const raw = value as Record<string, unknown>;
  const epoch = parseEpoch(raw.epoch);
  if (
    typeof raw.pool !== "string"
    || !isAddress(raw.pool)
    || typeof raw.account !== "string"
    || !isAddress(raw.account)
    || epoch === undefined
    || !isBytes32(raw.requestHash)
    || typeof raw.requestedAt !== "number"
    || !Number.isFinite(raw.requestedAt)
    || raw.requestedAt < 0
    || !isStatus(raw.status)
  ) {
    return undefined;
  }
  return {
    pool: raw.pool,
    account: raw.account,
    epoch,
    requestHash: raw.requestHash,
    requestedAt: raw.requestedAt,
    status: raw.status,
  };
}

function serialized(pending: PendingBorrow): Record<string, unknown> {
  return {
    pool: pending.pool,
    account: pending.account,
    epoch: pending.epoch.toString(10),
    requestHash: pending.requestHash,
    requestedAt: pending.requestedAt,
    status: pending.status,
  };
}

export function loadPendingBorrow(
  storage: ReadStorage,
  pool: Address,
  account: Address,
): PendingBorrow | undefined {
  try {
    const pending = parsePendingBorrow(JSON.parse(storage.getItem(storageKey(pool, account)) ?? "null"));
    if (!pending) return undefined;
    if (getAddress(pending.pool) !== getAddress(pool) || getAddress(pending.account) !== getAddress(account)) {
      return undefined;
    }
    return pending;
  } catch {
    return undefined;
  }
}

export function savePendingBorrow(storage: WriteStorage, pending: PendingBorrow): void {
  storage.setItem(storageKey(pending.pool, pending.account), JSON.stringify(serialized(pending)));
}

export function removePendingBorrow(storage: WriteStorage, pool: Address, account: Address): void {
  storage.setItem(storageKey(pool, account), "null");
}

export class PendingBorrowStore {
  private readonly memory = new Map<string, PendingBorrow>();
  private readonly removed = new Set<string>();

  constructor(private readonly storage: () => ReadStorage & Partial<Pick<Storage, "setItem">>) {}

  load(pool: Address, account: Address): PendingBorrow | undefined {
    const key = storageKey(pool, account);
    if (this.removed.has(key)) return undefined;
    const remembered = this.memory.get(key);
    if (remembered) return remembered;
    try {
      return loadPendingBorrow(this.storage(), pool, account);
    } catch {
      return undefined;
    }
  }

  save(pending: PendingBorrow): void {
    const key = storageKey(pending.pool, pending.account);
    this.removed.delete(key);
    this.memory.set(key, pending);
    try {
      const storage = this.storage();
      if (storage.setItem) savePendingBorrow(storage as WriteStorage, pending);
    } catch {
      // Public settlement metadata remains available for this app lifetime.
    }
  }

  remove(pool: Address, account: Address): void {
    const key = storageKey(pool, account);
    this.memory.delete(key);
    this.removed.add(key);
    try {
      const storage = this.storage();
      if (storage.setItem) removePendingBorrow(storage as WriteStorage, pool, account);
    } catch {
      // The tombstone prevents stale persistent data from being restored this session.
    }
  }
}

export const pendingBorrowStore = new PendingBorrowStore(() => localStorage);
