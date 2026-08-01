import { getAddress, isAddress, type Address, type Hash } from "viem";
import type { PendingAction } from "./pending-action.js";

const STORAGE_KEY = "shielded-credit:activity:v1";
const MAX_RECORDS = 40;

export type ActivityKind = "supply" | "borrow" | "repay" | "withdraw" | "receive";
export type ActivityStatus =
  | "preparing"
  | "wallet"
  | "confirming"
  | "submitted"
  | "waiting"
  | "processing"
  | "settling"
  | "finalizing"
  | "completed"
  | "canceled"
  | "failed";

export interface ActivityScope {
  chainId: number;
  pool: Address;
  account: Address;
}

export interface ActivityRecord extends ActivityScope {
  id: string;
  kind: ActivityKind;
  label: string;
  status: ActivityStatus;
  detail: string;
  hash: Hash;
  epoch?: bigint;
  endsAt?: bigint;
  createdAt: number;
  updatedAt: number;
  unread: boolean;
}

export type NewActivity = Pick<ActivityRecord, "kind" | "label" | "status" | "detail" | "hash" | "unread">
  & Partial<Pick<ActivityRecord, "epoch" | "endsAt">>;
export type ActivityPatch = Partial<Pick<ActivityRecord,
  "status" | "detail" | "hash" | "epoch" | "endsAt" | "unread"
>>;

interface StoredRecord extends Omit<ActivityRecord, "epoch" | "endsAt"> {
  epoch?: string;
  endsAt?: string;
}

const KINDS = new Set<ActivityKind>(["supply", "borrow", "repay", "withdraw", "receive"]);
const STATUSES = new Set<ActivityStatus>([
  "preparing", "wallet", "confirming", "submitted", "waiting", "processing", "settling",
  "finalizing", "completed", "canceled", "failed",
]);
const TERMINAL = new Set<ActivityStatus>(["completed", "canceled", "failed"]);

function sameScope(record: ActivityScope, scope: ActivityScope): boolean {
  return record.chainId === scope.chainId
    && getAddress(record.pool) === getAddress(scope.pool)
    && getAddress(record.account) === getAddress(scope.account);
}

function parseRecord(value: unknown): ActivityRecord | undefined {
  if (!value || typeof value !== "object") return undefined;
  const item = value as Record<string, unknown>;
  if (!Number.isSafeInteger(item.chainId)
    || !isAddress(String(item.pool)) || !isAddress(String(item.account))
    || typeof item.id !== "string" || !item.id
    || !KINDS.has(item.kind as ActivityKind) || !STATUSES.has(item.status as ActivityStatus)
    || typeof item.label !== "string" || typeof item.detail !== "string"
    || typeof item.createdAt !== "number" || !Number.isFinite(item.createdAt)
    || typeof item.updatedAt !== "number" || !Number.isFinite(item.updatedAt)
    || typeof item.unread !== "boolean"
    || !/^0x[0-9a-fA-F]{64}$/.test(String(item.hash))
    || (item.epoch !== undefined && !/^\d+$/.test(String(item.epoch)))
    || (item.endsAt !== undefined && !/^\d+$/.test(String(item.endsAt)))) return undefined;
  return {
    id: item.id,
    chainId: item.chainId as number,
    pool: getAddress(String(item.pool)),
    account: getAddress(String(item.account)),
    kind: item.kind as ActivityKind,
    label: item.label,
    status: item.status as ActivityStatus,
    detail: item.detail,
    hash: item.hash as Hash,
    ...(item.epoch !== undefined ? { epoch: BigInt(String(item.epoch)) } : {}),
    ...(item.endsAt !== undefined ? { endsAt: BigInt(String(item.endsAt)) } : {}),
    createdAt: item.createdAt,
    updatedAt: item.updatedAt,
    unread: item.unread,
  };
}

function pendingPresentation(pending: PendingAction): { status: ActivityStatus; detail: string } {
  const status = pending.status as PendingAction["status"] | "processing";
  switch (status) {
    case "queued": return { status: "waiting", detail: "Waiting for this private batch to end." };
    case "processing": return { status: "processing", detail: "Batch ended. Waiting for processing to begin." };
    case "settling": return { status: "settling", detail: "Private batch closed. Completing the Aave settlement." };
    case "finalizing": return { status: "finalizing", detail: "Updating your private position." };
    case "complete": return { status: "completed", detail: pending.kind === "borrow" ? "Borrow completed." : "Repayment completed." };
    case "canceled": return { status: "canceled", detail: "Batch canceled. Your position is unchanged." };
  }
}

export class ActivityStore extends EventTarget {
  constructor(
    private readonly storage: Storage = localStorage,
    private readonly now: () => number = Date.now,
  ) { super(); }

  list(scope: ActivityScope): ActivityRecord[] {
    return this.read().filter((record) => sameScope(record, scope))
      .sort((left, right) => right.updatedAt - left.updatedAt);
  }

  add(scope: ActivityScope, input: NewActivity): string {
    const timestamp = this.now();
    const record: ActivityRecord = {
      id: crypto.randomUUID(),
      chainId: scope.chainId,
      pool: getAddress(scope.pool),
      account: getAddress(scope.account),
      kind: input.kind,
      label: input.label,
      status: input.status,
      detail: input.detail,
      hash: input.hash,
      ...(input.epoch !== undefined ? { epoch: input.epoch } : {}),
      ...(input.endsAt !== undefined ? { endsAt: input.endsAt } : {}),
      createdAt: timestamp,
      updatedAt: timestamp,
      unread: input.unread,
    };
    this.write([record, ...this.read()]);
    return record.id;
  }

  update(scope: ActivityScope, id: string, patch: ActivityPatch): void {
    let changed = false;
    const records = this.read().map((record) => {
      if (record.id !== id || !sameScope(record, scope)) return record;
      changed = true;
      return { ...record, ...patch, updatedAt: this.now() };
    });
    if (changed) this.write(records);
  }

  findByHash(scope: ActivityScope, hash: Hash): ActivityRecord | undefined {
    return this.list(scope).find((record) => record.hash.toLowerCase() === hash.toLowerCase());
  }

  reconcilePending(scope: ActivityScope, pending: PendingAction): string {
    const presentation = pendingPresentation(pending);
    const existing = this.findByHash(scope, pending.hash);
    if (!existing) {
      return this.add(scope, {
        kind: pending.kind,
        label: pending.kind === "borrow" ? "Borrow USDC" : "Repay USDC",
        ...presentation,
        hash: pending.hash,
        epoch: pending.epoch,
        endsAt: pending.endsAt,
        unread: true,
      });
    }
    const materiallyChanged = existing.status !== presentation.status
      || existing.detail !== presentation.detail
      || existing.epoch !== pending.epoch;
    this.update(scope, existing.id, {
      ...presentation,
      epoch: pending.epoch,
      endsAt: pending.endsAt,
      unread: materiallyChanged ? true : existing.unread,
    });
    return existing.id;
  }

  markRead(scope: ActivityScope): void {
    let changed = false;
    const records = this.read().map((record) => {
      if (!sameScope(record, scope) || !record.unread) return record;
      changed = true;
      return { ...record, unread: false };
    });
    if (changed) this.write(records);
  }

  unreadCount(scope: ActivityScope): number {
    return this.list(scope).filter((record) => record.unread).length;
  }

  unresolvedCount(scope: ActivityScope): number {
    return this.list(scope).filter((record) => !TERMINAL.has(record.status)).length;
  }

  unresolved(scope: ActivityScope): ActivityRecord[] {
    return this.list(scope).filter((record) => (record.kind === "borrow" || record.kind === "repay")
      && !TERMINAL.has(record.status));
  }

  private read(): ActivityRecord[] {
    try {
      const raw = JSON.parse(this.storage.getItem(STORAGE_KEY) ?? "[]");
      return Array.isArray(raw) ? raw.flatMap((item) => {
        const parsed = parseRecord(item);
        return parsed ? [parsed] : [];
      }) : [];
    } catch { return []; }
  }

  private write(records: readonly ActivityRecord[]): void {
    const stored: StoredRecord[] = [...records]
      .sort((left, right) => right.updatedAt - left.updatedAt)
      .slice(0, MAX_RECORDS)
      .map(({ epoch, endsAt, ...record }) => ({
        ...record,
        ...(epoch !== undefined ? { epoch: epoch.toString() } : {}),
        ...(endsAt !== undefined ? { endsAt: endsAt.toString() } : {}),
      }));
    this.storage.setItem(STORAGE_KEY, JSON.stringify(stored));
    this.dispatchEvent(new Event("change"));
  }
}

export const activityStore = new ActivityStore();
