import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import {
  applyKeeperEvents,
  confirmedBlockNumber,
  createKeeperIndex,
  decideEpochAction,
  pendingUsers,
  runKeeperCycle,
  type EpochSnapshot,
  type KeeperAdapter,
} from "../../scripts/lib/keeper.js";

const USER_A = "0x1111111111111111111111111111111111111111" as const;
const USER_B = "0x2222222222222222222222222222222222222222" as const;

const open = (overrides: Partial<EpochSnapshot> = {}): EpochSnapshot => ({
  closed: false,
  settled: false,
  canceled: false,
  participants: 1n,
  endsAt: 100n,
  ...overrides,
});

describe("keeper epoch decisions", () => {
  it("waits before the deadline and closes at the deadline", () => {
    assert.equal(decideEpochAction(open(), 99n, 30n), "none");
    assert.equal(decideEpochAction(open(), 100n, 30n), "close");
  });

  it("settles a closed epoch before timeout and cancels at timeout", () => {
    assert.equal(
      decideEpochAction(open({ closed: true }), 129n, 30n),
      "settle",
    );
    assert.equal(decideEpochAction(open({ closed: true }), 130n, 30n), "cancel");
    assert.equal(decideEpochAction(open(), 130n, 30n), "cancel");
  });

  it("finalizes terminal epochs and ignores empty epochs", () => {
    assert.equal(decideEpochAction(open({ settled: true }), 101n, 30n), "finalize");
    assert.equal(decideEpochAction(open({ canceled: true }), 101n, 30n), "finalize");
    assert.equal(
      decideEpochAction(open({ participants: 0n }), 101n, 30n),
      "none",
    );
  });
});

describe("keeper confirmation depth", () => {
  it("never scans the unconfirmed chain tip", () => {
    assert.equal(confirmedBlockNumber(100n, 1n), 100n);
    assert.equal(confirmedBlockNumber(100n, 3n), 98n);
    assert.equal(confirmedBlockNumber(1n, 3n), undefined);
  });
});

describe("keeper event index", () => {
  it("deduplicates actions and excludes both finalization event kinds", () => {
    const index = createKeeperIndex(10n);
    applyKeeperEvents(index, [
      { kind: "action", epoch: 2n, user: USER_A },
      { kind: "action", epoch: 2n, user: USER_A },
      { kind: "action", epoch: 2n, user: USER_B },
      { kind: "finalized", epoch: 2n, user: USER_A },
      { kind: "canceledFinalized", epoch: 2n, user: USER_B },
    ]);
    assert.deepEqual(pendingUsers(index, 2n), []);
  });
});

describe("keeper cycle", () => {
  it("closes, settles, and finalizes in one restart-safe cycle", async () => {
    let snapshot = open();
    const calls: string[] = [];
    const adapter: KeeperAdapter = {
      scan: async () => ({
        toBlock: 20n,
        events: [{ kind: "action", epoch: 1n, user: USER_A }],
      }),
      now: async () => 110n,
      settlementTimeout: async () => 30n,
      readEpoch: async () => snapshot,
      close: async () => {
        calls.push("close");
        snapshot = open({ closed: true });
        return "applied";
      },
      settle: async () => {
        calls.push("settle");
        snapshot = open({ closed: true, settled: true });
        return "applied";
      },
      cancel: async () => "applied",
      finalize: async () => {
        calls.push("finalize");
        return "applied";
      },
    };
    const result = await runKeeperCycle(adapter, createKeeperIndex(10n));
    assert.deepEqual(calls, ["close", "settle", "finalize"]);
    assert.equal(result.errors.length, 0);
    assert.equal(result.writes, 3);
    assert.equal(result.actionableEpochs, 0);
  });

  it("cancels after timeout and treats a competing keeper as convergence", async () => {
    let snapshot = open({ closed: true });
    const calls: string[] = [];
    const adapter: KeeperAdapter = {
      scan: async () => ({
        toBlock: 20n,
        events: [{ kind: "action", epoch: 1n, user: USER_A }],
      }),
      now: async () => 130n,
      settlementTimeout: async () => 30n,
      readEpoch: async () => snapshot,
      close: async () => "converged",
      settle: async () => "converged",
      cancel: async () => {
        calls.push("cancel");
        snapshot = open({ closed: true, canceled: true });
        return "converged";
      },
      finalize: async () => {
        calls.push("finalize");
        return "converged";
      },
    };
    const result = await runKeeperCycle(adapter, createKeeperIndex(10n));
    assert.deepEqual(calls, ["cancel", "finalize"]);
    assert.equal(result.errors.length, 0);
    assert.equal(result.writes, 0);
    assert.equal(result.converged, 2);
    assert.equal(result.actionableEpochs, 0);
  });

  it("continues finalizing later users when one participant fails", async () => {
    const finalized: string[] = [];
    const adapter: KeeperAdapter = {
      scan: async () => ({
        toBlock: 20n,
        events: [
          { kind: "action", epoch: 1n, user: USER_A },
          { kind: "action", epoch: 1n, user: USER_B },
        ],
      }),
      now: async () => 110n,
      settlementTimeout: async () => 30n,
      readEpoch: async () => open({ closed: true, settled: true, participants: 2n }),
      close: async () => "applied",
      settle: async () => "applied",
      cancel: async () => "applied",
      finalize: async (_epoch, user) => {
        if (user === USER_A) throw new Error("unresolved handle");
        finalized.push(user);
        return "applied";
      },
    };
    const result = await runKeeperCycle(adapter, createKeeperIndex(10n));
    assert.deepEqual(finalized, [USER_B]);
    assert.equal(result.errors.length, 1);
    assert.equal(result.writes, 1);
    assert.equal(result.actionableEpochs, 1);
  });
});
