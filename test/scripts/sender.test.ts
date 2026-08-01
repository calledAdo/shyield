import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import {
  INFURA_GAS_CAP,
  isRetryableSimulationError,
  paddedGasLimit,
} from "../../scripts/lib/pool.js";

describe("transaction gas padding", () => {
  it("adds 25 percent for ordinary estimates", () => {
    assert.equal(paddedGasLimit(1_000_000n), 1_250_000n);
  });

  it("caps padding below Infura's transaction ceiling", () => {
    assert.equal(
      paddedGasLimit(15_000_000n),
      INFURA_GAS_CAP - 100_000n,
    );
  });

  it("fails before sending when the estimate itself has no safe headroom", () => {
    assert.throws(
      () => paddedGasLimit(INFURA_GAS_CAP - 99_999n),
      /gas estimate/i,
    );
  });
});

describe("simulation retry classification", () => {
  it("retries transient RPC and unresolved-handle failures", () => {
    assert.equal(isRetryableSimulationError(new Error("HTTP 429 rate limit")), true);
    assert.equal(isRetryableSimulationError(new Error("fetch failed: ECONNRESET")), true);
    assert.equal(
      isRetryableSimulationError(new Error("Handle does not exist yet")),
      true,
    );
    assert.equal(isRetryableSimulationError(new Error("execution reverted")), true);
  });

  it("fails immediately for permanent signer and balance mistakes", () => {
    assert.equal(isRetryableSimulationError(new Error("Owner mismatch")), false);
    assert.equal(isRetryableSimulationError(new Error("insufficient funds")), false);
    assert.equal(isRetryableSimulationError(new Error("AccessControlUnauthorizedAccount")), false);
    assert.equal(isRetryableSimulationError(new Error("EpochAlreadyClosed")), false);
  });
});
