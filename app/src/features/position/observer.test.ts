import { describe, expect, it, vi } from "vitest";
import type { Address, Hex } from "viem";
import { POOL_REGISTRY } from "../../lib/pools.js";
import type { PendingAction } from "../../lib/pending-action.js";
import type { PositionSnapshot } from "../../lib/types.js";
import { PositionObserver } from "./observer.js";

const zero = `0x${"0".repeat(64)}` as Hex;
const account = "0x0000000000000000000000000000000000000001" as Address;
const position: PositionSnapshot = {
  pool: POOL_REGISTRY[0], account, managed: false, underwritten: false, collateral: 10n,
  publicCap: 6n, maxLtvBps: 6_000n, liquidationLtvBps: 7_500n, privacyFeeBps: 25n,
  currentEpoch: 4n, epochEndsAt: 100n, pendingPositions: 1n,
  handles: { scaledDebt: zero, claimable: zero, reservedBorrow: zero, reservedRepay: zero },
};
const pending: PendingAction = {
  version: 2, chainId: 11155111, pool: POOL_REGISTRY[0].address, account,
  kind: "borrow", epoch: 4n, endsAt: 100n, hash: `0x${"1".repeat(64)}`,
  status: "queued", createdAt: 1,
};

function setup(now = 50_000) {
  const protocol = {
    position: vi.fn().mockResolvedValue(position),
    epochStatus: vi.fn().mockResolvedValue({ closed: false, settled: false, canceled: false, participants: 1n }),
    submittedActionEpoch: vi.fn().mockResolvedValue(pending.epoch),
    epochEndsAt: vi.fn().mockResolvedValue(pending.endsAt),
  };
  const privateSession = {
    unlocked: false,
    unlock: vi.fn().mockResolvedValue({ currentDebt: 0n, claimable: 0n, reservedBorrow: 0n, reservedRepay: 0n }),
    refresh: vi.fn(),
  };
  let saved: PendingAction | undefined = pending;
  const store = {
    load: vi.fn(() => saved),
    save: vi.fn((next: PendingAction) => { saved = next; }),
    remove: vi.fn(() => { saved = undefined; }),
  };
  const visibility = { hidden: false, addEventListener: vi.fn(), removeEventListener: vi.fn() };
  const timers = { setInterval: vi.fn(() => 1), clearInterval: vi.fn() };
  const observer = new PositionObserver({
    account, pool: POOL_REGISTRY[0].address, protocol, privateSession, store,
    visibility, timers, now: () => now,
  });
  return { observer, protocol, privateSession, store };
}

describe("PositionObserver", () => {
  it("loads public position and requests owner-private access automatically", async () => {
    const { observer, privateSession } = setup();
    observer.start();
    await observer.refreshNow();
    expect(privateSession.unlock).toHaveBeenCalledWith(position.handles);
    expect(observer.snapshot.privateAccess).toBe("ready");
    expect(observer.snapshot.publicPosition).toEqual(position);
    observer.stop();
  });

  it("preserves public values when private access is rejected", async () => {
    const { observer, privateSession } = setup();
    privateSession.unlock.mockRejectedValue(new Error("Rejected"));
    observer.start();
    await observer.refreshNow();
    expect(observer.snapshot.publicPosition).toEqual(position);
    expect(observer.snapshot.privateAccess).toBe("failed");
    await observer.refreshNow();
    expect(privateSession.unlock).toHaveBeenCalledOnce();
    observer.stop();
  });

  it("distinguishes an ended batch waiting for processing from an Aave settlement", async () => {
    const { observer, protocol } = setup(120_000);
    observer.start();
    await observer.refreshNow();
    expect(observer.snapshot.pendingAction?.status).toBe("processing");

    protocol.epochStatus.mockResolvedValue({ closed: true, settled: false, canceled: false, participants: 1n });
    await observer.refreshNow();
    expect(observer.snapshot.pendingAction?.status).toBe("settling");
    observer.stop();
  });

  it("advances settled actions through finalizing and complete", async () => {
    const { observer, protocol, store } = setup(120_000);
    protocol.epochStatus.mockResolvedValue({ closed: true, settled: true, canceled: false, participants: 1n });
    observer.start();
    await observer.refreshNow();
    expect(observer.snapshot.pendingAction?.status).toBe("finalizing");
    protocol.position.mockResolvedValue({ ...position, pendingPositions: 0n });
    await observer.refreshNow();
    expect(observer.snapshot.pendingAction?.status).toBe("complete");
    expect(store.remove).toHaveBeenCalled();
    await observer.refreshNow();
    expect(observer.snapshot.pendingAction).toBeUndefined();
    observer.stop();
  });

  it("publishes cancellation as a terminal state", async () => {
    const { observer, protocol } = setup(120_000);
    protocol.epochStatus.mockResolvedValue({ closed: false, settled: false, canceled: true, participants: 1n });
    observer.start();
    await observer.refreshNow();
    expect(observer.snapshot.pendingAction?.status).toBe("canceled");
    observer.stop();
  });

  it("clears stale in-memory pending state when recovery storage is empty", async () => {
    const { observer, store } = setup();
    observer.start();
    await observer.refreshNow();
    expect(observer.snapshot.pendingAction).toBeDefined();

    store.remove();
    await observer.refreshNow();
    expect(observer.snapshot.pendingAction).toBeUndefined();
    observer.stop();
  });

  it("corrects a saved epoch from the transaction receipt before polling its lifecycle", async () => {
    const { observer, protocol, store } = setup(120_000);
    protocol.submittedActionEpoch.mockResolvedValue(310n);
    protocol.epochEndsAt.mockResolvedValue(18_000n);
    protocol.epochStatus.mockResolvedValue({ closed: true, settled: true, canceled: false, participants: 1n });

    observer.start();
    await observer.refreshNow();

    expect(protocol.epochStatus).toHaveBeenCalledWith(310n);
    expect(store.save).toHaveBeenCalledWith(expect.objectContaining({ epoch: 310n, endsAt: 18_000n }));
    expect(observer.snapshot.pendingAction).toMatchObject({ epoch: 310n, endsAt: 18_000n, status: "finalizing" });
    observer.stop();
  });

  it("retains the stored epoch when receipt recovery is temporarily unavailable", async () => {
    const { observer, protocol, store } = setup(120_000);
    protocol.submittedActionEpoch.mockRejectedValue(new Error("RPC unavailable"));

    observer.start();
    await observer.refreshNow();

    expect(protocol.epochStatus).toHaveBeenCalledWith(pending.epoch);
    expect(store.remove).not.toHaveBeenCalled();
    expect(observer.snapshot.pendingAction).toMatchObject({ epoch: pending.epoch, status: "processing" });
    observer.stop();
  });
});
