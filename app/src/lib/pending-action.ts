import { getAddress, isAddress, type Address, type Hash } from "viem";

const STORAGE_KEY = "shielded-credit:pending-actions:v2";

export type PendingActionKind = "borrow" | "repay";
export type PendingActionStatus = "queued" | "processing" | "settling" | "finalizing" | "complete" | "canceled";

export interface PendingAction {
  version: 2;
  chainId: number;
  pool: Address;
  account: Address;
  kind: PendingActionKind;
  epoch: bigint;
  endsAt: bigint;
  hash: Hash;
  status: PendingActionStatus;
  createdAt: number;
}

interface StoredAction extends Omit<PendingAction, "epoch" | "endsAt"> {
  epoch: string;
  endsAt: string;
}

function parseAction(value: unknown): PendingAction | undefined {
  if (!value || typeof value !== "object") return undefined;
  const item = value as Record<string, unknown>;
  if (item.version !== 2 || !Number.isSafeInteger(item.chainId) || !isAddress(String(item.pool))
    || !isAddress(String(item.account)) || (item.kind !== "borrow" && item.kind !== "repay")
    || !["queued", "processing", "settling", "finalizing", "complete", "canceled"].includes(String(item.status))
    || typeof item.epoch !== "string" || !/^\d+$/.test(item.epoch)
    || typeof item.endsAt !== "string" || !/^\d+$/.test(item.endsAt)
    || typeof item.hash !== "string" || !/^0x[0-9a-fA-F]{64}$/.test(item.hash)
    || typeof item.createdAt !== "number" || !Number.isFinite(item.createdAt)) return undefined;
  return {
    version: 2,
    chainId: item.chainId as number,
    pool: getAddress(String(item.pool)),
    account: getAddress(String(item.account)),
    kind: item.kind as PendingActionKind,
    epoch: BigInt(item.epoch),
    endsAt: BigInt(item.endsAt),
    hash: item.hash as Hash,
    status: item.status as PendingActionStatus,
    createdAt: item.createdAt,
  };
}

export class PendingActionStore {
  constructor(private readonly storage: Storage = localStorage) {}

  list(): PendingAction[] {
    try {
      const raw = JSON.parse(this.storage.getItem(STORAGE_KEY) ?? "[]");
      return Array.isArray(raw) ? raw.flatMap((item) => {
        const parsed = parseAction(item);
        return parsed ? [parsed] : [];
      }) : [];
    } catch { return []; }
  }

  load(pool: Address, account: Address): PendingAction | undefined {
    return this.list().find((item) => getAddress(item.pool) === getAddress(pool)
      && getAddress(item.account) === getAddress(account));
  }

  save(action: PendingAction): void {
    const items = this.list().filter((item) => !(getAddress(item.pool) === getAddress(action.pool)
      && getAddress(item.account) === getAddress(action.account)));
    this.write([...items, action]);
  }

  remove(pool: Address, account: Address): void {
    this.write(this.list().filter((item) => !(getAddress(item.pool) === getAddress(pool)
      && getAddress(item.account) === getAddress(account))));
  }

  private write(actions: readonly PendingAction[]): void {
    const stored: StoredAction[] = actions.map((item) => ({
      ...item, epoch: item.epoch.toString(), endsAt: item.endsAt.toString(),
    }));
    this.storage.setItem(STORAGE_KEY, JSON.stringify(stored));
  }
}

export const pendingActionStore = new PendingActionStore();
