import { describe, expect, it, vi } from "vitest";
import type { Address, Hash } from "viem";
import { ActivityReconciler } from "./activity-reconciler.js";
import { ActivityStore, type ActivityScope } from "./activity-store.js";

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
const hash117 = `0x${"1".repeat(64)}` as Hash;
const hash309 = `0x${"2".repeat(64)}` as Hash;
const scope: ActivityScope = { chainId: 11155111, pool, account };

function setup() {
  const store = new ActivityStore(new MemoryStorage(), () => 1_000);
  store.add(scope, { kind: "borrow", label: "Borrow USDC", status: "processing", detail: "Waiting", hash: hash117, epoch: 117n, endsAt: 7_080n, unread: false });
  store.add(scope, { kind: "borrow", label: "Borrow USDC", status: "settling", detail: "Waiting", hash: hash309, epoch: 309n, endsAt: 18_600n, unread: false });
  const protocol = {
    submittedActionEpoch: vi.fn(async (hash: Hash): Promise<bigint | undefined> => hash === hash117 ? 118n : 310n),
    epochEndsAt: vi.fn(async (epoch: bigint) => (epoch + 1n) * 60n),
    epochStatus: vi.fn(async (epoch: bigint) => epoch === 118n
      ? { closed: false, settled: false, canceled: true, participants: 1n }
      : { closed: true, settled: true, canceled: false, participants: 1n }),
    actionFinalization: vi.fn(async (epoch: bigint): Promise<"completed" | "canceled" | undefined> => epoch === 118n ? "canceled" : "completed"),
  };
  return { store, protocol, reconciler: new ActivityReconciler(store, scope, protocol, () => 20_000_000) };
}

describe("ActivityReconciler", () => {
  it("repairs stale epochs and terminal states from confirmed chain events", async () => {
    const { store, reconciler } = setup();

    await reconciler.reconcile();

    expect(store.list(scope)).toEqual(expect.arrayContaining([
      expect.objectContaining({ hash: hash117, epoch: 118n, status: "canceled" }),
      expect.objectContaining({ hash: hash309, epoch: 310n, status: "completed" }),
    ]));
    expect(store.unresolvedCount(scope)).toBe(0);
  });

  it("maps a corrected nonterminal epoch to its current lifecycle state", async () => {
    const { store, protocol, reconciler } = setup();
    protocol.actionFinalization.mockResolvedValue(undefined);
    protocol.epochStatus.mockResolvedValue({ closed: true, settled: false, canceled: false, participants: 1n });

    await reconciler.reconcile();

    expect(store.list(scope).every((item) => item.status === "settling")).toBe(true);
  });

  it("isolates a failed receipt lookup so other records still reconcile", async () => {
    const { store, protocol, reconciler } = setup();
    protocol.submittedActionEpoch.mockImplementation(async (hash: Hash) => {
      if (hash === hash117) throw new Error("RPC unavailable");
      return 310n;
    });

    await reconciler.reconcile();

    expect(store.findByHash(scope, hash117)).toMatchObject({ epoch: 117n, status: "processing" });
    expect(store.findByHash(scope, hash309)).toMatchObject({ epoch: 310n, status: "completed" });
  });

  it("deduplicates overlapping refresh sweeps", async () => {
    const { reconciler, protocol } = setup();
    let release!: () => void;
    const gate = new Promise<bigint>((resolve) => { release = () => resolve(310n); });
    protocol.submittedActionEpoch.mockImplementation(() => gate);

    const first = reconciler.reconcile();
    const second = reconciler.reconcile();
    await vi.waitFor(() => expect(protocol.submittedActionEpoch).toHaveBeenCalledTimes(2));
    release();
    await Promise.all([first, second]);

    expect(protocol.submittedActionEpoch).toHaveBeenCalledTimes(2);
  });
});
