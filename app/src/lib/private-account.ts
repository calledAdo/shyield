import type { Hex } from "viem";
import type { PrivatePosition } from "./types.js";

const ZERO = `0x${"0".repeat(64)}` as Hex;
const UI_AUTH_MS = 55 * 60 * 1_000;

export interface PrivateHandleSet {
  creditLimit?: Hex;
  scaledDebt: Hex;
  claimable: Hex;
  reservedBorrow: Hex;
  reservedRepay: Hex;
}

export interface PrivateReader {
  creditLimit(handle: Hex): Promise<bigint>;
  currentDebt(handle: Hex): Promise<bigint>;
  claimable(handle: Hex): Promise<bigint>;
  reservedBorrow(handle: Hex): Promise<bigint>;
  reservedRepay(handle: Hex): Promise<bigint>;
}

type PrivateJobKey = keyof PrivatePosition;

export class PrivateAccountSession {
  private validUntil = 0;
  private decryptionSeeded = false;

  constructor(
    private readonly reader: PrivateReader,
    private readonly now: () => number = Date.now,
  ) {}

  get unlocked(): boolean { return this.now() < this.validUntil; }
  clear(): void {
    this.validUntil = 0;
    this.decryptionSeeded = false;
  }

  async unlock(handles: PrivateHandleSet): Promise<PrivatePosition> {
    const values = await this.read(handles);
    this.validUntil = this.now() + UI_AUTH_MS;
    return values;
  }

  async refresh(handles: PrivateHandleSet): Promise<PrivatePosition> {
    if (!this.unlocked) throw new Error("Private account access expired.");
    return this.read(handles);
  }

  async readOne(handle: Hex, read: (handle: Hex) => Promise<bigint>): Promise<bigint> {
    if (handle === ZERO) return 0n;
    const value = await read(handle);
    this.decryptionSeeded = true;
    if (!this.unlocked) this.validUntil = this.now() + UI_AUTH_MS;
    return value;
  }

  private async read(handles: PrivateHandleSet): Promise<PrivatePosition> {
    const jobs = this.jobs(handles);
    const active = jobs.filter((job) => job.handle !== ZERO);
    const values = new Map<PrivateJobKey, bigint>(
      jobs.filter((job) => job.handle === ZERO).map((job) => [job.key, 0n]),
    );
    if (!this.decryptionSeeded && active.length > 0) {
      const [seed, ...rest] = active;
      values.set(seed.key, await seed.read());
      this.decryptionSeeded = true;
      const remaining = await Promise.all(rest.map(async (job) => [job.key, await job.read()] as const));
      remaining.forEach(([key, value]) => values.set(key, value));
    } else {
      const remaining = await Promise.all(active.map(async (job) => [job.key, await job.read()] as const));
      remaining.forEach(([key, value]) => values.set(key, value));
    }
    return this.result(values);
  }

  private jobs(handles: PrivateHandleSet) {
    return [
      ...(handles.creditLimit ? [{ key: "creditLimit" as const, handle: handles.creditLimit, read: () => this.reader.creditLimit(handles.creditLimit!) }] : []),
      { key: "currentDebt" as const, handle: handles.scaledDebt, read: () => this.reader.currentDebt(handles.scaledDebt) },
      { key: "claimable" as const, handle: handles.claimable, read: () => this.reader.claimable(handles.claimable) },
      { key: "reservedBorrow" as const, handle: handles.reservedBorrow, read: () => this.reader.reservedBorrow(handles.reservedBorrow) },
      { key: "reservedRepay" as const, handle: handles.reservedRepay, read: () => this.reader.reservedRepay(handles.reservedRepay) },
    ];
  }

  private result(values: Map<PrivateJobKey, bigint>): PrivatePosition {
    return {
      ...(values.has("creditLimit") ? { creditLimit: values.get("creditLimit") } : {}),
      currentDebt: values.get("currentDebt") ?? 0n,
      claimable: values.get("claimable") ?? 0n,
      reservedBorrow: values.get("reservedBorrow") ?? 0n,
      reservedRepay: values.get("reservedRepay") ?? 0n,
    };
  }
}
