import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import {
  detectUnexpectedDebtReduction,
  evaluateHealth,
  KEEPER_HEALTH_HEADERS,
} from "../../scripts/lib/keeper.js";

const base = {
  nowMs: 100_000,
  lastCycleCompletedAtMs: 95_000,
  intervalMs: 10_000,
  lastError: undefined,
  rpcHealthy: true,
};

describe("keeper health", () => {
  it("is publicly readable without browser caching", () => {
    assert.deepEqual(KEEPER_HEALTH_HEADERS, {
      "access-control-allow-origin": "*",
      "cache-control": "no-store",
      "content-type": "application/json",
    });
  });

  it("is healthy after a recent successful cycle", () => {
    assert.deepEqual(evaluateHealth(base), { healthy: true, reason: "ok" });
  });

  it("is degraded after an RPC error", () => {
    assert.deepEqual(evaluateHealth({ ...base, rpcHealthy: false }), {
      healthy: false,
      reason: "rpc unavailable",
    });
  });

  it("is stale after more than three intervals", () => {
    assert.deepEqual(
      evaluateHealth({ ...base, nowMs: 130_001 }),
      { healthy: false, reason: "keeper cycle stale" },
    );
  });
});

describe("aggregate debt monitoring", () => {
  it("ignores interest growth and explained repayment events", () => {
    assert.equal(detectUnexpectedDebtReduction(100n, 101n, 0n), undefined);
    assert.equal(detectUnexpectedDebtReduction(100n, 80n, 20n), undefined);
  });

  it("alerts when aggregate Aave debt falls without a pool event", () => {
    assert.match(
      detectUnexpectedDebtReduction(100n, 70n, 5n) ?? "",
      /unexplained.*25/i,
    );
  });
});
