import { describe, expect, it } from "vitest";
import type { Address, Hash } from "viem";
import { PendingActionStore, type PendingAction } from "./pending-action.js";

class MemoryStorage implements Storage {
  private data = new Map<string, string>();
  get length() { return this.data.size; }
  clear() { this.data.clear(); }
  getItem(key: string) { return this.data.get(key) ?? null; }
  key(index: number) { return [...this.data.keys()][index] ?? null; }
  removeItem(key: string) { this.data.delete(key); }
  setItem(key: string, value: string) { this.data.set(key, value); }
}

const pool = "0x080d6e702e8a25C5a45C478056EF93BA20c63C89" as Address;
const account = "0x0000000000000000000000000000000000000001" as Address;
const action: PendingAction = {
  version: 2, chainId: 11155111, pool, account, kind: "borrow", epoch: 4n,
  endsAt: 100n, hash: `0x${"1".repeat(64)}` as Hash, status: "queued", createdAt: 1,
};

describe("PendingActionStore", () => {
  it("round-trips bigint records and isolates pool/account pairs", () => {
    const store = new PendingActionStore(new MemoryStorage());
    store.save(action);
    expect(store.load(pool, account)).toEqual(action);
    expect(store.load(pool, "0x0000000000000000000000000000000000000002")).toBeUndefined();
    store.remove(pool, account);
    expect(store.load(pool, account)).toBeUndefined();
  });

  it("discards legacy, malformed, and wrong-version records", () => {
    const storage = new MemoryStorage();
    storage.setItem("shielded-credit:pending-actions:v2", JSON.stringify([
      { ...action, version: 1, epoch: "4", endsAt: "100" },
      { ...action, version: 2, epoch: "bad", endsAt: "100" },
      { ...action, version: 2, epoch: "4", endsAt: "100", hash: "0x12" },
    ]));
    expect(new PendingActionStore(storage).list()).toEqual([]);
  });

  it("updates status without duplicating the same economic action", () => {
    const store = new PendingActionStore(new MemoryStorage());
    store.save(action);
    store.save({ ...action, status: "settling" });
    expect(store.list()).toEqual([{ ...action, status: "settling" }]);
  });
});
