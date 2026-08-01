import { getAddress, isAddress, type Address, type Hash, type Hex } from "viem";

export interface PendingClaim {
  owner: Address;
  handle: Hex;
  requestHash: Hash;
}

type ReadStorage = Pick<Storage, "getItem">;
type WriteStorage = Pick<Storage, "getItem" | "setItem">;

function storageKey(pool: Address): string {
  return `shielded-credit:pending-claims:${getAddress(pool)}`;
}

function isBytes32(value: unknown): value is Hex {
  return typeof value === "string" && /^0x[0-9a-fA-F]{64}$/.test(value);
}

function parsePending(value: unknown): PendingClaim | undefined {
  if (!value || typeof value !== "object") return undefined;
  const raw = value as Record<string, unknown>;
  if (typeof raw.owner !== "string" || !isAddress(raw.owner) || !isBytes32(raw.handle) || !isBytes32(raw.requestHash)) return undefined;
  return {
    owner: getAddress(raw.owner),
    handle: raw.handle,
    requestHash: raw.requestHash,
  };
}

export function loadPendingClaims(storage: ReadStorage, pool: Address): PendingClaim[] {
  try {
    const raw = JSON.parse(storage.getItem(storageKey(pool)) ?? "[]") as unknown;
    if (!Array.isArray(raw)) return [];
    return raw.map(parsePending).filter((value): value is PendingClaim => Boolean(value));
  } catch {
    return [];
  }
}

export function savePendingClaim(storage: WriteStorage, pool: Address, pending: PendingClaim): void {
  const existing = loadPendingClaims(storage, pool).filter((item) => item.handle !== pending.handle);
  storage.setItem(storageKey(pool), JSON.stringify([...existing, pending].slice(-10)));
}

export function removePendingClaim(storage: WriteStorage, pool: Address, handle: Hex): void {
  const remaining = loadPendingClaims(storage, pool).filter((item) => item.handle !== handle);
  storage.setItem(storageKey(pool), JSON.stringify(remaining));
}

export function pendingClaimForOwner(storage: ReadStorage, pool: Address, owner: Address): PendingClaim | undefined {
  const claims = loadPendingClaims(storage, pool);
  for (let index = claims.length - 1; index >= 0; index -= 1) {
    if (getAddress(claims[index]!.owner) === getAddress(owner)) return claims[index];
  }
  return undefined;
}

export class PendingClaimStore {
  private readonly memory = new Map<string, PendingClaim[]>();
  private readonly removed = new Map<string, Set<Hex>>();

  constructor(private readonly storage: () => ReadStorage & Partial<Pick<Storage, "setItem">>) {}

  load(pool: Address): PendingClaim[] {
    const key = storageKey(pool);
    let persisted: PendingClaim[] = [];
    try { persisted = loadPendingClaims(this.storage(), pool); } catch { /* in-memory fallback below */ }
    const merged = [...persisted, ...(this.memory.get(key) ?? [])];
    const tombstones = this.removed.get(key) ?? new Set<Hex>();
    return merged.filter((item, index) => !tombstones.has(item.handle)
      && merged.findIndex((candidate) => candidate.handle === item.handle) === index);
  }

  save(pool: Address, pending: PendingClaim): void {
    const key = storageKey(pool);
    this.removed.get(key)?.delete(pending.handle);
    const next = [...this.load(pool).filter((item) => item.handle !== pending.handle), pending].slice(-10);
    this.memory.set(key, next);
    try {
      const storage = this.storage();
      if (storage.setItem) savePendingClaim(storage as WriteStorage, pool, pending);
    } catch {
      // The exact receipt handle remains available in memory for this app lifetime.
    }
  }

  remove(pool: Address, handle: Hex): void {
    const key = storageKey(pool);
    const tombstones = this.removed.get(key) ?? new Set<Hex>();
    tombstones.add(handle);
    this.removed.set(key, tombstones);
    this.memory.set(key, this.load(pool).filter((item) => item.handle !== handle));
    try {
      const storage = this.storage();
      if (storage.setItem) removePendingClaim(storage as WriteStorage, pool, handle);
    } catch {
      // Removal from memory is sufficient when browser storage is unavailable.
    }
  }

  forOwner(pool: Address, owner: Address): PendingClaim | undefined {
    const claims = this.load(pool);
    for (let index = claims.length - 1; index >= 0; index -= 1) {
      if (getAddress(claims[index]!.owner) === getAddress(owner)) return claims[index];
    }
    return undefined;
  }
}

export const pendingClaimStore = new PendingClaimStore(() => localStorage);
