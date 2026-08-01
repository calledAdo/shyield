import { describe, expect, it } from "vitest";
import type { Address, Hash, Hex } from "viem";
import { PendingClaimStore, loadPendingClaims, removePendingClaim, savePendingClaim } from "./pending-claim.js";

const pool = "0x07ac64a1e15d98f4395bcbb85e53af2d21150215" as Address;
const pending = {
  owner: "0x0000000000000000000000000000000000000001" as Address,
  handle: `0x${"4".repeat(64)}` as Hex,
  requestHash: `0x${"5".repeat(64)}` as Hash,
};

describe("pending claim storage", () => {
  it("survives a page-level controller remount", () => {
    const storage = new Map<string, string>();
    const api = {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
    };
    savePendingClaim(api, pool, pending);
    expect(loadPendingClaims(api, pool)).toEqual([pending]);
  });

  it("removes only the finalized handle", () => {
    sessionStorage.clear();
    savePendingClaim(sessionStorage, pool, pending);
    const other = { ...pending, handle: `0x${"6".repeat(64)}` as Hex };
    savePendingClaim(sessionStorage, pool, other);
    removePendingClaim(sessionStorage, pool, pending.handle);
    expect(loadPendingClaims(sessionStorage, pool)).toEqual([other]);
  });

  it("ignores corrupted browser state", () => {
    const storage = { getItem: () => "not-json" };
    expect(loadPendingClaims(storage, pool)).toEqual([]);
  });

  it("retains an in-memory recovery record when browser storage is blocked", () => {
    const blocked = {
      getItem: () => { throw new Error("blocked"); },
      setItem: () => { throw new Error("blocked"); },
    };
    const store = new PendingClaimStore(() => blocked);
    store.save(pool, pending);
    expect(store.load(pool)).toEqual([pending]);
    store.remove(pool, pending.handle);
    expect(store.load(pool)).toEqual([]);
  });

  it("does not resurrect a removed record when persistent storage is read-only", () => {
    const readonly = {
      getItem: () => JSON.stringify([pending]),
      setItem: () => { throw new Error("quota"); },
    };
    const store = new PendingClaimStore(() => readonly);
    expect(store.load(pool)).toEqual([pending]);
    store.remove(pool, pending.handle);
    expect(store.load(pool)).toEqual([]);
  });
});
