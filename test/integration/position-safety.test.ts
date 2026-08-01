import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import { deployTimedPool, ONE_WETH, USDC, WETH_PRICE } from "./helpers/timed-pool.js";

describe("scaled collateral withdrawal safety", () => {
  it("credits Aave supply yield independently to two depositors through full exits", { timeout: 600_000 }, async () => {
    const ctx = await deployTimedPool();
    await ctx.deposit(ctx.operator, ONE_WETH);
    await ctx.deposit(ctx.providerA, ONE_WETH);
    await ctx.aavePool.write.setLiquidityIndex([2n * 10n ** 27n]);
    await ctx.weth.write.mint([ctx.aavePool.address, 2n * ONE_WETH]);

    assert.equal(await ctx.pool.read.collateralOf([ctx.operator.address]), 2n * ONE_WETH);
    assert.equal(await ctx.pool.read.collateralOf([ctx.providerA.address]), 2n * ONE_WETH);

    let request = await ctx.requestWithdrawal(ctx.operator, 2n * ONE_WETH);
    assert.equal(request.approved, true);
    await ctx.withdraw(ctx.operator, request.proof);
    request = await ctx.requestWithdrawal(ctx.providerA, 2n * ONE_WETH);
    assert.equal(request.approved, true);
    await ctx.withdraw(ctx.providerA, request.proof);

    assert.equal(await ctx.pool.read.collateralOf([ctx.operator.address]), 0n);
    assert.equal(await ctx.pool.read.collateralOf([ctx.providerA.address]), 0n);
  });

  it("burns scaled collateral with ceiling division on repeated tiny withdrawals", { timeout: 600_000 }, async () => {
    const ctx = await deployTimedPool();
    await ctx.deposit(ctx.operator, 100n);
    await ctx.aavePool.write.setLiquidityIndex([2n * 10n ** 27n]);
    await ctx.weth.write.mint([ctx.aavePool.address, 100n]);
    assert.equal(await ctx.pool.read.collateralOf([ctx.operator.address]), 200n);

    for (let count = 0; count < 2; count += 1) {
      const request = await ctx.requestWithdrawal(ctx.operator, 1n);
      await ctx.withdraw(ctx.operator, request.proof);
    }

    assert.equal(await ctx.pool.read.collateralOf([ctx.operator.address]), 196n);
  });

  it("invalidates approvals after position changes and while an action is pending", { timeout: 600_000 }, async () => {
    const ctx = await deployTimedPool();
    await ctx.deposit(ctx.operator, ONE_WETH);
    let request = await ctx.requestWithdrawal(ctx.operator, ONE_WETH / 10n);
    await ctx.deposit(ctx.operator, ONE_WETH / 10n);
    await assert.rejects(ctx.withdraw(ctx.operator, request.proof));

    request = await ctx.requestWithdrawal(ctx.operator, ONE_WETH / 10n);
    await ctx.setLimit(ctx.operator.address, USDC(2_000n));
    await ctx.submitAction(ctx.operator, 0n, false);
    await assert.rejects(ctx.withdraw(ctx.operator, request.proof));
  });

  it("expires approvals and rejects a worsened oracle cap even if the position remains solvent", { timeout: 600_000 }, async () => {
    const expired = await deployTimedPool();
    await expired.deposit(expired.operator, ONE_WETH);
    let request = await expired.requestWithdrawal(expired.operator, ONE_WETH / 10n);
    await expired.networkHelpers.time.increase(
      ((await expired.pool.read.withdrawalApprovalLifetime()) as bigint) + 1n,
    );
    await assert.rejects(expired.withdraw(expired.operator, request.proof));

    const repriced = await deployTimedPool();
    await repriced.deposit(repriced.operator, ONE_WETH);
    await repriced.setLimit(repriced.operator.address, USDC(2_000n));
    await repriced.matureBorrow(repriced.operator, USDC(100n));
    request = await repriced.requestWithdrawal(repriced.operator, ONE_WETH / 2n);
    assert.equal(request.approved, true);
    await repriced.oracle.write.setAssetPrice([
      repriced.weth.address,
      WETH_PRICE / 2n,
    ]);
    await assert.rejects(repriced.withdraw(repriced.operator, request.proof));
  });
});

describe("versioned health and liquidation", () => {
  it("publishes one health bit and refuses checks while a position is pending", { timeout: 600_000 }, async () => {
    const ctx = await deployTimedPool();
    await ctx.deposit(ctx.operator, ONE_WETH);
    await ctx.setLimit(ctx.operator.address, USDC(2_000n));
    await ctx.matureBorrow(ctx.operator, USDC(100n));

    let check = await ctx.requestHealth(ctx.operator.address);
    assert.equal(check.healthy, true);
    await ctx.oracle.write.setAssetPrice([ctx.weth.address, 100n * 10n ** 8n]);
    check = await ctx.requestHealth(ctx.operator.address);
    assert.equal(check.healthy, false);

    await ctx.submitAction(ctx.operator, 0n, false);
    await assert.rejects(ctx.requestHealth(ctx.operator.address));
  });

  it("rejects distressed disclosure after risk improves but accepts further deterioration", { timeout: 600_000 }, async () => {
    const ctx = await deployTimedPool();
    await ctx.deposit(ctx.operator, ONE_WETH);
    await ctx.setLimit(ctx.operator.address, USDC(2_000n));
    await ctx.matureBorrow(ctx.operator, USDC(100n));
    await ctx.oracle.write.setAssetPrice([ctx.weth.address, 100n * 10n ** 8n]);
    const check = await ctx.requestHealth(ctx.operator.address);
    assert.equal(check.healthy, false);

    await ctx.oracle.write.setAssetPrice([ctx.weth.address, 200n * 10n ** 8n]);
    await assert.rejects(
      ctx.discloseDistressed(ctx.operator.address, check.proof),
    );
    await ctx.oracle.write.setAssetPrice([ctx.weth.address, 50n * 10n ** 8n]);
    const disclosure = await ctx.discloseDistressed(
      ctx.operator.address,
      check.proof,
    );
    assert.equal(disclosure.scaledDebt, USDC(100n) + 250_000n);
  });

  it("invalidates old health proofs after repayment, collateral, or finalized borrowing", { timeout: 600_000 }, async () => {
    const repaid = await deployTimedPool();
    await repaid.deposit(repaid.operator, ONE_WETH);
    await repaid.setLimit(repaid.operator.address, USDC(2_000n));
    await repaid.matureBorrow(repaid.operator, USDC(100n));
    await repaid.oracle.write.setAssetPrice([repaid.weth.address, 100n * 10n ** 8n]);
    let check = await repaid.requestHealth(repaid.operator.address);
    const repayEpoch = (await repaid.pool.read.currentEpoch()) as bigint;
    await repaid.submitAction(repaid.operator, USDC(10n), true);
    await repaid.closeEpoch(repayEpoch);
    await repaid.settleEpoch(repayEpoch);
    await repaid.finalizePosition(repayEpoch, repaid.operator.address);
    await assert.rejects(
      repaid.discloseDistressed(repaid.operator.address, check.proof),
    );

    const collateralized = await deployTimedPool();
    await collateralized.deposit(collateralized.operator, ONE_WETH);
    await collateralized.setLimit(collateralized.operator.address, USDC(2_000n));
    await collateralized.matureBorrow(collateralized.operator, USDC(100n));
    await collateralized.oracle.write.setAssetPrice([
      collateralized.weth.address,
      100n * 10n ** 8n,
    ]);
    check = await collateralized.requestHealth(collateralized.operator.address);
    await collateralized.deposit(collateralized.operator, ONE_WETH / 10n);
    await assert.rejects(
      collateralized.discloseDistressed(
        collateralized.operator.address,
        check.proof,
      ),
    );

    const borrowed = await deployTimedPool();
    await borrowed.deposit(borrowed.operator, ONE_WETH);
    await borrowed.setLimit(borrowed.operator.address, USDC(2_000n));
    await borrowed.matureBorrow(borrowed.operator, USDC(100n));
    await borrowed.oracle.write.setAssetPrice([borrowed.weth.address, 100n * 10n ** 8n]);
    check = await borrowed.requestHealth(borrowed.operator.address);
    await borrowed.oracle.write.setAssetPrice([borrowed.weth.address, WETH_PRICE]);
    await borrowed.matureBorrow(borrowed.operator, USDC(10n));
    await assert.rejects(
      borrowed.discloseDistressed(borrowed.operator.address, check.proof),
    );
  });

  it("liquidates the live indexed debt and cannot reuse stale proofs", { timeout: 600_000 }, async () => {
    const ctx = await deployTimedPool();
    await ctx.deposit(ctx.operator, ONE_WETH);
    await ctx.setLimit(ctx.operator.address, USDC(2_000n));
    await ctx.matureBorrow(ctx.operator, USDC(100n));
    await ctx.oracle.write.setAssetPrice([ctx.weth.address, 100n * 10n ** 8n]);
    const check = await ctx.requestHealth(ctx.operator.address);
    const disclosure = await ctx.discloseDistressed(
      ctx.operator.address,
      check.proof,
    );

    await ctx.aavePool.write.setBorrowIndex([2n * 10n ** 27n]);
    const liveDebt = USDC(200n) + 500_000n;
    await ctx.liquidate(
      ctx.operator.address,
      check.proof,
      disclosure.proof,
      liveDebt,
    );

    assert.equal(
      await ctx.aavePool.read.borrowed([ctx.pool.address, ctx.usdc.address]),
      0n,
    );
    assert.equal(
      await ctx.decrypt(
        ctx.operator,
        (await ctx.positionHandles(ctx.operator.address)).scaledDebt,
      ),
      0n,
    );
    await assert.rejects(
      ctx.liquidate(
        ctx.operator.address,
        check.proof,
        disclosure.proof,
        liveDebt,
      ),
    );
  });
});
