import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import { deployTimedPool } from "./helpers/timed-pool.js";

const SEPOLIA_RPC_GAS_CAP = 16_777_216n;
const CONSTANT_GAS_TOLERANCE = 50_000n;

async function measureEpoch(participantCount: number) {
  const ctx = await deployTimedPool({ epochDuration: 600n });
  const participants = ctx.actors.slice(0, participantCount);

  for (const participant of participants) {
    await ctx.setLimit(participant.address, 0n);
    await ctx.submitAction(participant, 0n, false);
  }

  const epoch = (await ctx.pool.read.currentEpoch()) as bigint;
  const closeReceipt = await ctx.closeEpoch(epoch);
  const settlement = await ctx.settleEpochDetailed(epoch);

  assert.equal(settlement.net, 0n);
  assert.equal(
    ((await ctx.pool.read.epochStatus([epoch])) as [
      boolean,
      boolean,
      boolean,
      bigint,
    ])[3],
    BigInt(participantCount),
  );
  return {
    closeGas: closeReceipt.gasUsed,
    settleGas: settlement.receipt.gasUsed,
  };
}

describe("epoch settlement gas scaling", () => {
  it("keeps close and settle constant from one to twenty participants", { timeout: 600_000 }, async () => {
    const single = await measureEpoch(1);
    const many = await measureEpoch(20);

    assert.ok(many.closeGas <= single.closeGas + CONSTANT_GAS_TOLERANCE);
    assert.ok(many.settleGas <= single.settleGas + CONSTANT_GAS_TOLERANCE);
    assert.ok(single.closeGas < SEPOLIA_RPC_GAS_CAP);
    assert.ok(single.settleGas < SEPOLIA_RPC_GAS_CAP);
    assert.ok(many.closeGas < SEPOLIA_RPC_GAS_CAP);
    assert.ok(many.settleGas < SEPOLIA_RPC_GAS_CAP);
  });
});
