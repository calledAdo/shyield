import { describe, expect, it } from "vitest";
import type { Address, Hash } from "viem";
import {
  PendingBorrowStore,
  loadPendingBorrow,
  removePendingBorrow,
  savePendingBorrow,
  type PendingBorrow,
} from "./pending-borrow.js";

const pool = "0x07ac64a1e15d98f4395bcbb85e53af2d21150215" as Address;
const otherPool = "0x0000000000000000000000000000000000000002" as Address;
const account = "0x0000000000000000000000000000000000000001" as Address;
const otherAccount = "0x0000000000000000000000000000000000000003" as Address;
const requestHash = `0x${"4".repeat(64)}` as Hash;

const pending: PendingBorrow = {
  pool,
  account,
  epoch: 7n,
  requestHash,
  requestedAt: 1_722_400_000_000,
  status: "pending",
};

function memoryStorage() {
  const values = new Map<string, string>();
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
  };
}

describe("pending borrow storage", () => {
  it("saves, loads, and removes a pending record with bigint serialized as decimal", () => {
    const storage = memoryStorage();
    savePendingBorrow(storage, pending);

    expect(loadPendingBorrow(storage, pool, account)).toEqual(pending);

    removePendingBorrow(storage, pool, account);
    expect(loadPendingBorrow(storage, pool, account)).toBeUndefined();
  });

  it("isolates records by both pool and account", () => {
    const storage = memoryStorage();
    savePendingBorrow(storage, pending);
    savePendingBorrow(storage, { ...pending, pool: otherPool, requestHash: `0x${"5".repeat(64)}` });
    savePendingBorrow(storage, { ...pending, account: otherAccount, requestHash: `0x${"6".repeat(64)}` });

    expect(loadPendingBorrow(storage, pool, account)?.requestHash).toBe(requestHash);
    expect(loadPendingBorrow(storage, otherPool, account)?.pool).toBe(otherPool);
    expect(loadPendingBorrow(storage, pool, otherAccount)?.account).toBe(otherAccount);
  });

  it("recovers from malformed and invalid stored values", () => {
    const malformed = { getItem: () => "not-json" };
    expect(loadPendingBorrow(malformed, pool, account)).toBeUndefined();

    const invalid = {
      getItem: () => JSON.stringify({
        ...pending,
        epoch: "7.5",
        requestHash: "0x1234",
      }),
    };
    expect(loadPendingBorrow(invalid, pool, account)).toBeUndefined();
  });

  it.each(["pending", "settled-awaiting-private-refresh"] as const)(
    "round-trips the %s status without private fields",
    (status) => {
      const values = new Map<string, string>();
      const storage = {
        getItem: (key: string) => values.get(key) ?? null,
        setItem: (key: string, value: string) => values.set(key, value),
      };
      savePendingBorrow(storage, { ...pending, status });

      expect(loadPendingBorrow(storage, pool, account)?.status).toBe(status);
      const serialized = [...values.values()].join("");
      expect(serialized).not.toMatch(/amount|debt|creditLimit|claimable|handle/i);
      expect(serialized).toContain('"epoch":"7"');
    },
  );

  it("retains save and removal decisions in memory when storage is blocked", () => {
    const blocked = {
      getItem: () => { throw new Error("blocked"); },
      setItem: () => { throw new Error("blocked"); },
    };
    const store = new PendingBorrowStore(() => blocked);

    store.save(pending);
    expect(store.load(pool, account)).toEqual(pending);
    store.remove(pool, account);
    expect(store.load(pool, account)).toBeUndefined();
  });
});
