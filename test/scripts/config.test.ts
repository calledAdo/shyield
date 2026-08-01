import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import { zeroAddress } from "viem";
import {
  parseAddress,
  parseBlockNumber,
  parsePositiveInteger,
  parseTimerMs,
  resolveKeeperHealthBinding,
  resolvePoolPolicy,
  resolvePoolLocation,
} from "../../scripts/lib/config.js";

const POOL = "0x1111111111111111111111111111111111111111";

describe("script configuration", () => {
  it("parses strict addresses and unsigned integers", () => {
    assert.equal(parseAddress(POOL, "POOL_ADDRESS"), POOL);
    assert.equal(parseBlockNumber("123", "DEPLOYMENT_BLOCK"), 123n);
    assert.equal(parsePositiveInteger("60", "EPOCH_DURATION"), 60n);
  });

  it("rejects missing, malformed, negative, fractional, and zero values", () => {
    assert.throws(() => parseAddress(undefined, "POOL_ADDRESS"));
    assert.throws(() => parseAddress("0x1234", "POOL_ADDRESS"));
    assert.throws(() => parseBlockNumber("-1", "DEPLOYMENT_BLOCK"));
    assert.throws(() => parseBlockNumber("1.5", "DEPLOYMENT_BLOCK"));
    assert.throws(() => parsePositiveInteger("0", "EPOCH_DURATION"));
  });

  it("prefers explicit pool settings and otherwise uses a manifest", () => {
    assert.deepEqual(
      resolvePoolLocation(
        { POOL_ADDRESS: POOL, DEPLOYMENT_BLOCK: "42" },
        { chainId: 11155111, address: "0x2222222222222222222222222222222222222222", deploymentBlock: "9" },
      ),
      { address: POOL, deploymentBlock: 42n },
    );
    assert.deepEqual(
      resolvePoolLocation(
        {},
        { chainId: 11155111, address: POOL, deploymentBlock: "9" },
      ),
      { address: POOL, deploymentBlock: 9n },
    );
    assert.throws(() =>
      resolvePoolLocation(
        { POOL_ADDRESS: POOL },
        { chainId: 11155111, address: POOL, deploymentBlock: "9" },
      ),
    );
    assert.throws(() =>
      resolvePoolLocation(
        {},
        { chainId: 1, address: POOL, deploymentBlock: "9" },
      ),
    );
  });

  it("rejects timer values that Node would clamp into a hot loop", () => {
    assert.equal(parseTimerMs("15000", "KEEPER_INTERVAL_MS"), 15_000);
    assert.throws(() => parseTimerMs("2147483648", "KEEPER_INTERVAL_MS"));
  });

  it("uses Render PORT while preserving explicit keeper health overrides", () => {
    assert.deepEqual(resolveKeeperHealthBinding({ PORT: "10000" }), {
      host: "127.0.0.1",
      port: 10_000,
    });
    assert.deepEqual(resolveKeeperHealthBinding({
      PORT: "10000",
      KEEPER_HEALTH_PORT: "8787",
      KEEPER_HEALTH_HOST: "0.0.0.0",
    }), { host: "0.0.0.0", port: 8_787 });
  });

  it("resolves an explicit immutable pool policy mode", () => {
    assert.deepEqual(resolvePoolPolicy({ POOL_MODE: "permissionless" }), {
      mode: "permissionless",
      riskManager: zeroAddress,
    });
    assert.deepEqual(
      resolvePoolPolicy({
        POOL_MODE: "permissionless",
        RISK_MANAGER: POOL,
      }),
      { mode: "permissionless", riskManager: zeroAddress },
    );
    assert.deepEqual(
      resolvePoolPolicy({ POOL_MODE: "managed", RISK_MANAGER: POOL }),
      { mode: "managed", riskManager: POOL },
    );
  });

  it("rejects missing, unknown, or managerless managed pool modes", () => {
    assert.throws(() => resolvePoolPolicy({}));
    assert.throws(() => resolvePoolPolicy({ POOL_MODE: "other" }));
    assert.throws(() => resolvePoolPolicy({ POOL_MODE: "managed" }));
    assert.throws(() =>
      resolvePoolPolicy({
        POOL_MODE: "managed",
        RISK_MANAGER: zeroAddress,
      }),
    );
  });
});
