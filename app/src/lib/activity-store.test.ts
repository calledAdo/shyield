import { describe, expect, it } from "vitest";
import type { Address, Hash } from "viem";
import { ActivityStore, type ActivityScope } from "./activity-store.js";
import type { PendingAction } from "./pending-action.js";

class MemoryStorage implements Storage {
  private data = new Map<string, string>();
  get length() { return this.data.size; }
  clear() { this.data.clear(); }
  getItem(key: string) { return this.data.get(key) ?? null; }
  key(index: number) { return [...this.data.keys()][index] ?? null; }
  removeItem(key: string) { this.data.delete(key); }
  setItem(key: string, value: string) { this.data.set(key, value); }
  dump() { return [...this.data.values()].join(""); }
}

const pool = "0x080d6e702e8a25C5a45C478056EF93BA20c63C89" as Address;
const account = "0x0000000000000000000000000000000000000001" as Address;
const hash = `0x${"1".repeat(64)}` as Hash;
const scope: ActivityScope = { chainId: 11155111, pool, account };

describe("ActivityStore", () => {
  it("discards legacy draft rows that have no transaction hash", () => {
    const storage = new MemoryStorage();
    storage.setItem("shielded-credit:activity:v1", JSON.stringify([{
      id: "legacy-draft",
      ...scope,
      kind: "borrow",
      label: "Borrow USDC",
      status: "preparing",
      detail: "Preparing this action.",
      createdAt: 1,
      updatedAt: 1,
      unread: true,
    }]));

    expect(new ActivityStore(storage).list(scope)).toEqual([]);
  });

  it("persists public action state within one chain, pool, and account scope", () => {
    const storage = new MemoryStorage();
    const store = new ActivityStore(storage, () => 100);
    const id = store.add(scope, {
      kind: "borrow",
      label: "Borrow USDC",
      status: "confirming",
      detail: "Confirming this action.",
      hash,
      unread: true,
    });

    expect(new ActivityStore(storage).list(scope)[0]).toMatchObject({ id, hash, status: "confirming" });
    expect(store.list({ ...scope, account: "0x0000000000000000000000000000000000000002" })).toEqual([]);
    expect(store.unreadCount(scope)).toBe(1);
    expect(store.unresolvedCount(scope)).toBe(1);
    store.markRead(scope);
    expect(store.unreadCount(scope)).toBe(0);
    expect(storage.dump()).not.toMatch(/"(?:amount|debt|claimable|handle|proof)"/i);
  });

  it("excludes terminal records from the unresolved count", () => {
    const store = new ActivityStore(new MemoryStorage());
    for (const status of ["completed", "canceled", "failed"] as const) {
      store.add(scope, { kind: "borrow", label: "Borrow USDC", status, detail: status, hash, unread: false });
    }
    expect(store.unresolvedCount(scope)).toBe(0);
  });

  it("returns only unresolved deferred actions for chain reconciliation", () => {
    const store = new ActivityStore(new MemoryStorage());
    const borrow = store.add(scope, { kind: "borrow", label: "Borrow USDC", status: "waiting", detail: "Waiting", hash, unread: false });
    store.add(scope, { kind: "supply", label: "Supply WETH", status: "confirming", detail: "Confirming", hash: `0x${"2".repeat(64)}`, unread: false });
    store.add(scope, { kind: "repay", label: "Repay USDC", status: "completed", detail: "Done", hash: `0x${"3".repeat(64)}`, unread: false });

    expect(store.unresolved(scope).map((item) => item.id)).toEqual([borrow]);
  });

  it("reconciles a recovered private batch by transaction hash without duplication", () => {
    const store = new ActivityStore(new MemoryStorage(), () => 200);
    const id = store.add(scope, {
      kind: "borrow", label: "Borrow USDC", status: "submitted",
      detail: "Borrow request submitted.", hash, unread: false,
    });
    const pending: PendingAction = {
      version: 2, chainId: scope.chainId, pool, account, kind: "borrow", epoch: 7n,
      endsAt: 300n, hash, status: "processing", createdAt: 1,
    };

    expect(store.reconcilePending(scope, pending)).toBe(id);
    expect(store.list(scope)).toHaveLength(1);
    expect(store.list(scope)[0]).toMatchObject({
      id, status: "processing", epoch: 7n, endsAt: 300n, unread: true,
      detail: "Batch ended. Waiting for processing to begin.",
    });
  });

  it.each([
    ["queued", "waiting"],
    ["processing", "processing"],
    ["settling", "settling"],
    ["finalizing", "finalizing"],
    ["complete", "completed"],
    ["canceled", "canceled"],
  ] as const)("maps pending status %s to activity status %s", (pendingStatus, expected) => {
    const store = new ActivityStore(new MemoryStorage());
    store.reconcilePending(scope, {
      version: 2, chainId: scope.chainId, pool, account, kind: "borrow", epoch: 7n,
      endsAt: 300n, hash, status: pendingStatus, createdAt: 1,
    });
    expect(store.list(scope)[0]?.status).toBe(expected);
  });
});
