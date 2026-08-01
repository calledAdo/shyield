import { describe, expect, it, vi } from "vitest";
import { PrivateAccountSession, type PrivateHandleSet } from "./private-account.js";

const h = (digit: string) => `0x${digit.repeat(64)}` as `0x${string}`;
const handles: PrivateHandleSet = {
  scaledDebt: h("1"), claimable: h("2"), reservedBorrow: h("3"), reservedRepay: h("4"),
};

function reader() {
  return {
    creditLimit: vi.fn(async () => 20n),
    currentDebt: vi.fn(async () => 10n),
    claimable: vi.fn(async () => 3n),
    reservedBorrow: vi.fn(async () => 2n),
    reservedRepay: vi.fn(async () => 1n),
  };
}

describe("PrivateAccountSession", () => {
  it("uses one authorization seed then reads remaining position values in parallel", async () => {
    const calls: string[] = [];
    let release!: () => void;
    const seed = new Promise<void>((resolve) => { release = resolve; });
    const reads = reader();
    reads.currentDebt.mockImplementation(async () => { calls.push("debt:start"); await seed; calls.push("debt:end"); return 10n; });
    reads.claimable.mockImplementation(async () => { calls.push("claimable"); return 3n; });
    reads.reservedBorrow.mockImplementation(async () => { calls.push("borrow"); return 2n; });
    reads.reservedRepay.mockImplementation(async () => { calls.push("repay"); return 1n; });
    const session = new PrivateAccountSession(reads, () => 1_000);
    const pending = session.unlock(handles);
    await Promise.resolve();
    expect(calls).toEqual(["debt:start"]);
    release();
    await expect(pending).resolves.toEqual({ currentDebt: 10n, claimable: 3n, reservedBorrow: 2n, reservedRepay: 1n });
    expect(calls.slice(1)).toEqual(expect.arrayContaining(["debt:end", "claimable", "borrow", "repay"]));
  });

  it("handles a permissionless all-zero position without a mandate or Nox calls", async () => {
    const reads = reader();
    const session = new PrivateAccountSession(reads);
    const zero = h("0");
    await expect(session.unlock({ scaledDebt: zero, claimable: zero, reservedBorrow: zero, reservedRepay: zero }))
      .resolves.toEqual({ currentDebt: 0n, claimable: 0n, reservedBorrow: 0n, reservedRepay: 0n });
    Object.values(reads).forEach((read) => expect(read).not.toHaveBeenCalled());
    expect(session.unlocked).toBe(true);
  });

  it("seeds authorization once when an all-zero position first gains private handles", async () => {
    const calls: string[] = [];
    let release!: () => void;
    const seed = new Promise<void>((resolve) => { release = resolve; });
    const reads = reader();
    reads.currentDebt.mockImplementation(async () => {
      calls.push("debt:start");
      await seed;
      calls.push("debt:end");
      return 10n;
    });
    reads.claimable.mockImplementation(async () => { calls.push("claimable"); return 3n; });
    reads.reservedBorrow.mockImplementation(async () => { calls.push("borrow"); return 2n; });
    reads.reservedRepay.mockImplementation(async () => { calls.push("repay"); return 1n; });
    const session = new PrivateAccountSession(reads, () => 1_000);
    const zero = h("0");

    await session.unlock({ scaledDebt: zero, claimable: zero, reservedBorrow: zero, reservedRepay: zero });
    const pending = session.refresh(handles);
    await Promise.resolve();

    expect(calls).toEqual(["debt:start"]);
    release();
    await expect(pending).resolves.toEqual({
      currentDebt: 10n,
      claimable: 3n,
      reservedBorrow: 2n,
      reservedRepay: 1n,
    });
    expect(calls.slice(1)).toEqual(expect.arrayContaining(["debt:end", "claimable", "borrow", "repay"]));
  });

  it("includes a managed credit limit when its handle exists", async () => {
    const reads = reader();
    const session = new PrivateAccountSession(reads);
    await expect(session.unlock({ ...handles, creditLimit: h("5") })).resolves.toMatchObject({ creditLimit: 20n });
  });

  it("expires after 55 minutes and can be cleared", async () => {
    let now = 1_000;
    const session = new PrivateAccountSession(reader(), () => now);
    await session.unlock(handles);
    expect(session.unlocked).toBe(true);
    now += 55 * 60 * 1_000;
    expect(session.unlocked).toBe(false);
    session.clear();
    expect(session.unlocked).toBe(false);
  });
});
