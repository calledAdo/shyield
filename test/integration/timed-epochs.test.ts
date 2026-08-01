import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import { deployTimedPool, ONE_WETH, USDC } from "./helpers/timed-pool.js";

describe("timed epoch configuration", () => {
  it("stores immutable timing and fee terms", { timeout: 600_000 }, async () => {
    const ctx = await deployTimedPool({
      epochDuration: 60n,
      settlementTimeout: 1_800n,
      withdrawalApprovalLifetime: 900n,
    });
    assert.equal(await ctx.pool.read.epochDuration(), 60n);
    assert.equal(await ctx.pool.read.settlementTimeout(), 1_800n);
    assert.equal(await ctx.pool.read.privacyFeeBps(), 25n);
    assert.equal(await ctx.pool.read.withdrawalApprovalLifetime(), 900n);
    assert.ok(((await ctx.pool.read.epochZero()) as bigint) > 0n);
  });

  it("rejects unsafe immutable parameters", { timeout: 600_000 }, async () => {
    const ctx = await deployTimedPool();
    await assert.rejects(ctx.deployWith({ epochDuration: 0n }));
    await assert.rejects(ctx.deployWith({ settlementTimeout: 0n }));
    await assert.rejects(ctx.deployWith({ privacyFeeBps: 10_001n }));
    await assert.rejects(ctx.deployWith({ collateralDecimals: 17n }));
    await assert.rejects(ctx.deployWith({ borrowDecimals: 7n }));
    await assert.rejects(
      ctx.deployWith({ maxLtvBps: 7_500n, liquidationLtvBps: 7_500n }),
    );
  });
});

describe("timed epoch lifecycle", () => {
  it(
    "derives epoch boundaries from time and never closes an active epoch early",
    { timeout: 600_000 },
    async () => {
      const ctx = await deployTimedPool({ epochDuration: 60n });
      const epochEnd = (await ctx.pool.read.epochEndsAt([0n])) as bigint;
      assert.equal(await ctx.pool.read.currentEpoch(), 0n);
      assert.equal(epochEnd, ((await ctx.pool.read.epochZero()) as bigint) + 60n);

      await ctx.deposit(ctx.operator, ONE_WETH);
      await ctx.setLimit(ctx.operator.address, USDC(2_000n));
      await ctx.submitAction(ctx.operator, USDC(100n), false);

      await ctx.networkHelpers.time.setNextBlockTimestamp(epochEnd - 1n);
      await assert.rejects(ctx.pool.write.closeEpoch([0n]));
      await ctx.networkHelpers.time.setNextBlockTimestamp(epochEnd);
      const closeReceipt = await ctx.publicClient.waitForTransactionReceipt({
        hash: await ctx.pool.write.closeEpoch([0n]),
      });
      assert.equal(
        (await ctx.publicClient.getBlock({ blockNumber: closeReceipt.blockNumber }))
          .timestamp,
        epochEnd,
      );

      const status = (await ctx.pool.read.epochStatus([0n])) as [
        boolean,
        boolean,
        boolean,
        bigint,
      ];
      assert.deepEqual(status.slice(0, 3), [true, false, false]);
      assert.equal(await ctx.pool.read.currentEpoch(), 1n);
      const latest = await ctx.publicClient.getBlock();
      if (latest.timestamp < epochEnd + 1n) {
        await ctx.networkHelpers.time.increaseTo(epochEnd + 1n);
      }
      const handlesBeforeDuplicate = await ctx.pool.read.epochNetHandles([0n]);
      await assert.rejects(ctx.pool.write.closeEpoch([0n]));
      assert.deepEqual(
        await ctx.pool.read.epochNetHandles([0n]),
        handlesBeforeDuplicate,
      );
    },
  );

  it("rejects inactive epochs even after their deadline", { timeout: 600_000 }, async () => {
    const ctx = await deployTimedPool();
    await ctx.networkHelpers.time.increaseTo(
      (await ctx.pool.read.epochEndsAt([0n])) as bigint,
    );
    await assert.rejects(ctx.pool.write.closeEpoch([0n]));
  });

  it("closes a one-participant epoch without a floor", { timeout: 600_000 }, async () => {
    const ctx = await deployTimedPool();
    await ctx.deposit(ctx.operator, ONE_WETH);
    await ctx.setLimit(ctx.operator.address, USDC(2_000n));
    await ctx.submitAction(ctx.operator, USDC(100n), false);
    await ctx.networkHelpers.time.increaseTo(
      (await ctx.pool.read.epochEndsAt([0n])) as bigint,
    );
    await ctx.publicClient.waitForTransactionReceipt({
      hash: await ctx.pool.write.closeEpoch([0n]),
    });
    assert.equal(((await ctx.pool.read.epochStatus([0n])) as [boolean, boolean, boolean, bigint])[3], 1n);
  });

  it("weights first participation once by public collateral and remaining time", { timeout: 600_000 }, async () => {
    const ctx = await deployTimedPool();
    await ctx.deposit(ctx.operator, ONE_WETH);
    await ctx.setLimit(ctx.operator.address, USDC(2_000n));

    const first = await ctx.submitAction(ctx.operator, USDC(100n), false);
    const firstBlock = await ctx.publicClient.getBlock({ blockNumber: first.blockNumber });
    const expectedWeight =
      ((await ctx.pool.read.collateralOf([ctx.operator.address])) as bigint) *
      (((await ctx.pool.read.epochEndsAt([0n])) as bigint) - firstBlock.timestamp);

    assert.equal(((await ctx.pool.read.epochStatus([0n])) as [boolean, boolean, boolean, bigint])[3], 1n);
    assert.equal(
      await ctx.pool.read.participantWeight([0n, ctx.operator.address]),
      expectedWeight,
    );
    assert.equal(await ctx.pool.read.hasParticipated([0n, ctx.operator.address]), true);

    await ctx.submitAction(ctx.operator, USDC(100n), false);
    assert.equal(((await ctx.pool.read.epochStatus([0n])) as [boolean, boolean, boolean, bigint])[3], 1n);
    assert.equal(
      await ctx.pool.read.participantWeight([0n, ctx.operator.address]),
      expectedWeight,
    );
  });
});
