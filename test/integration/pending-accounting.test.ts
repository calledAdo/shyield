import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import { deployTimedPool, ONE_WETH, USDC } from "./helpers/timed-pool.js";

async function prepareBorrower(limit: bigint, collateral = ONE_WETH) {
  const ctx = await deployTimedPool();
  await ctx.deposit(ctx.operator, collateral);
  await ctx.setLimit(ctx.operator.address, limit);
  return ctx;
}

describe("pending encrypted borrow accounting", () => {
  it("silently rejects an encrypted amount that cannot be safely scaled", { timeout: 600_000 }, async () => {
    const ctx = await prepareBorrower(USDC(2_000n));
    const epoch = (await ctx.pool.read.currentEpoch()) as bigint;
    await ctx.submitAction(ctx.operator, (1n << 256n) - 1n, false);

    assert.equal(
      await ctx.decrypt(
        ctx.operator,
        (await ctx.positionHandles(ctx.operator.address)).reservedBorrow,
      ),
      0n,
    );
    assert.equal(
      await ctx.decrypt(
        ctx.operator,
        (await ctx.pendingHandles(epoch, ctx.operator.address)).borrowProceeds,
      ),
      0n,
    );
  });

  it("reserves fee-inclusive debt without maturing debt or proceeds", { timeout: 600_000 }, async () => {
    const ctx = await prepareBorrower(USDC(2_000n));
    const epoch = (await ctx.pool.read.currentEpoch()) as bigint;
    await ctx.submitAction(ctx.operator, USDC(1_500n), false);

    assert.equal(
      await ctx.decrypt(
        ctx.operator,
        (await ctx.positionHandles(ctx.operator.address)).reservedBorrow,
      ),
      USDC(1_503n) + 750_000n,
    );
    assert.equal(
      await ctx.decrypt(
        ctx.operator,
        (await ctx.pendingHandles(epoch, ctx.operator.address)).borrowProceeds,
      ),
      USDC(1_500n),
    );
    assert.equal(
      await ctx.decrypt(
        ctx.operator,
        (await ctx.positionHandles(ctx.operator.address)).scaledDebt,
      ),
      0n,
    );
    assert.equal(
      await ctx.decrypt(
        ctx.operator,
        (await ctx.positionHandles(ctx.operator.address)).claimable,
      ),
      0n,
    );
    assert.equal(await ctx.pool.read.pendingPositions([ctx.operator.address]), 1n);
  });

  it("privately rejects a fee-inclusive request above the collateral cap", { timeout: 600_000 }, async () => {
    const ctx = await prepareBorrower(USDC(10_000n));
    assert.equal(await ctx.pool.read.publicBorrowCap([ctx.operator.address]), USDC(2_400n));

    await ctx.submitAction(ctx.operator, USDC(2_400n), false);
    assert.equal(
      await ctx.decrypt(
        ctx.operator,
        (await ctx.positionHandles(ctx.operator.address)).reservedBorrow,
      ),
      0n,
    );
  });

  it("privately rejects a fee-inclusive request above the encrypted mandate", { timeout: 600_000 }, async () => {
    const ctx = await prepareBorrower(USDC(1_500n));
    await ctx.submitAction(ctx.operator, USDC(1_500n), false);

    assert.equal(
      await ctx.decrypt(
        ctx.operator,
        (await ctx.positionHandles(ctx.operator.address)).reservedBorrow,
      ),
      0n,
    );
  });

  it("accumulates multiple actions without a global or per-epoch ceiling", { timeout: 600_000 }, async () => {
    const ctx = await prepareBorrower(USDC(2_000n));
    await ctx.submitAction(ctx.operator, USDC(600n), false);
    await ctx.submitAction(ctx.operator, USDC(800n), false);

    assert.equal(
      await ctx.decrypt(
        ctx.operator,
        (await ctx.pendingHandles(0n, ctx.operator.address)).borrowProceeds,
      ),
      USDC(1_400n),
    );
    assert.equal(
      await ctx.decrypt(
        ctx.operator,
        (await ctx.positionHandles(ctx.operator.address)).reservedBorrow,
      ),
      USDC(1_403n) + 500_000n,
    );
    assert.equal(await ctx.pool.read.pendingPositions([ctx.operator.address]), 1n);
    assert.equal(await ctx.pool.read.positionVersion([ctx.operator.address]), 3n);

    const functionNames = new Set(
      ctx.pool.abi
        .filter((item) => item.type === "function")
        .map((item) => item.name),
    );
    assert.equal(functionNames.has("maxDrawPerEpoch"), false);
    assert.equal(functionNames.has("maxBorrowPerEpoch"), false);
    assert.equal(functionNames.has("minAnonymitySet"), false);
  });
});

describe("private repayment and epoch settlement", () => {
  it("funds a private balance from outside USDC before an encrypted repayment", { timeout: 600_000 }, async () => {
    const ctx = await prepareBorrower(USDC(2_000n));
    await ctx.matureBorrow(ctx.operator, USDC(100n));

    const funding = USDC(10n) + 25_000n;
    await ctx.usdc.write.mint([ctx.providerA.address, funding]);
    await ctx.usdc.write.approve([ctx.pool.address, funding], {
      account: ctx.providerA.wallet.account!,
    });
    await ctx.publicClient.waitForTransactionReceipt({
      hash: await ctx.pool.write.fundPrivateBalance(
        [ctx.operator.address, funding],
        { account: ctx.providerA.wallet.account! },
      ),
    });
    assert.equal(
      await ctx.decrypt(
        ctx.operator,
        (await ctx.positionHandles(ctx.operator.address)).claimable,
      ),
      USDC(110n) + 25_000n,
    );

    const epoch = (await ctx.pool.read.currentEpoch()) as bigint;
    await ctx.submitAction(ctx.operator, USDC(10n), true);
    await ctx.closeEpoch(epoch);
    assert.equal(await ctx.settleEpoch(epoch), -USDC(10n));
    await ctx.finalizePosition(epoch, ctx.operator.address);

    const position = await ctx.positionHandles(ctx.operator.address);
    assert.equal(await ctx.decrypt(ctx.operator, position.claimable), USDC(100n));
    assert.equal(
      await ctx.decrypt(ctx.operator, position.scaledDebt),
      USDC(90n) + 250_000n,
    );
    assert.equal(
      await ctx.aavePool.read.borrowed([ctx.pool.address, ctx.usdc.address]),
      USDC(90n) + 250_000n,
    );
  });

  it("matures debt and proceeds only after settlement and one-time finalization", { timeout: 600_000 }, async () => {
    const ctx = await prepareBorrower(USDC(2_000n));
    const epoch = (await ctx.pool.read.currentEpoch()) as bigint;
    await ctx.submitAction(ctx.operator, USDC(100n), false);
    await ctx.closeEpoch(epoch);
    assert.equal(await ctx.settleEpoch(epoch), USDC(100n) + 250_000n);

    assert.equal(
      await ctx.decrypt(
        ctx.operator,
        (await ctx.positionHandles(ctx.operator.address)).scaledDebt,
      ),
      0n,
    );
    assert.equal(
      await ctx.decrypt(
        ctx.operator,
        (await ctx.positionHandles(ctx.operator.address)).claimable,
      ),
      0n,
    );

    await ctx.finalizePosition(epoch, ctx.operator.address);
    assert.equal(
      await ctx.decrypt(
        ctx.operator,
        (await ctx.positionHandles(ctx.operator.address)).scaledDebt,
      ),
      USDC(100n) + 250_000n,
    );
    assert.equal(
      await ctx.decrypt(
        ctx.operator,
        (await ctx.positionHandles(ctx.operator.address)).claimable,
      ),
      USDC(100n),
    );
    assert.equal(await ctx.pool.read.pendingPositions([ctx.operator.address]), 0n);
    await assert.rejects(ctx.finalizePosition(epoch, ctx.operator.address));
    assert.equal(
      await ctx.decrypt(
        ctx.operator,
        (await ctx.positionHandles(ctx.operator.address)).scaledDebt,
      ),
      USDC(100n) + 250_000n,
    );
    assert.equal(
      await ctx.decrypt(
        ctx.operator,
        (await ctx.positionHandles(ctx.operator.address)).claimable,
      ),
      USDC(100n),
    );
    await assert.rejects(ctx.pool.write.cancelEpoch([epoch]));
  });

  it("settles positive, negative, and zero mixed nets with repayment fees paid on top", { timeout: 600_000 }, async () => {
    const positive = await prepareBorrower(USDC(3_000n));
    await positive.matureBorrow(positive.operator, USDC(200n));
    let epoch = (await positive.pool.read.currentEpoch()) as bigint;
    await positive.submitAction(positive.operator, USDC(100n), false);
    await positive.submitAction(positive.operator, USDC(60n), true);
    assert.equal(
      await positive.decrypt(
        positive.operator,
        (await positive.pendingHandles(epoch, positive.operator.address)).repayPrincipal,
      ),
      USDC(60n),
    );
    assert.equal(
      await positive.decrypt(
        positive.operator,
        (await positive.pendingHandles(epoch, positive.operator.address)).repayCost,
      ),
      USDC(60n) + 150_000n,
    );
    await positive.closeEpoch(epoch);
    assert.equal(await positive.settleEpoch(epoch), USDC(40n) + 250_000n);
    await positive.finalizePosition(epoch, positive.operator.address);

    const negative = await prepareBorrower(USDC(3_000n));
    await negative.matureBorrow(negative.operator, USDC(200n));
    epoch = (await negative.pool.read.currentEpoch()) as bigint;
    await negative.submitAction(negative.operator, USDC(40n), false);
    await negative.submitAction(negative.operator, USDC(100n), true);
    await negative.closeEpoch(epoch);
    assert.equal(await negative.settleEpoch(epoch), -(USDC(59n) + 900_000n));
    await negative.finalizePosition(epoch, negative.operator.address);

    const flat = await prepareBorrower(USDC(3_000n));
    await flat.matureBorrow(flat.operator, USDC(300n));
    epoch = (await flat.pool.read.currentEpoch()) as bigint;
    await flat.submitAction(flat.operator, USDC(100n), false);
    await flat.submitAction(flat.operator, USDC(100n) + 250_000n, true);
    await flat.closeEpoch(epoch);
    assert.equal(await flat.settleEpoch(epoch), 0n);
    await flat.finalizePosition(epoch, flat.operator.address);
  });

  it("clamps an oversized private repayment to debt and affordable mature balance", { timeout: 600_000 }, async () => {
    const ctx = await prepareBorrower(USDC(3_000n));
    await ctx.matureBorrow(ctx.operator, USDC(200n));
    const epoch = (await ctx.pool.read.currentEpoch()) as bigint;
    await ctx.submitAction(ctx.operator, USDC(10_000n), true);

    assert.equal(
      await ctx.decrypt(
        ctx.operator,
        (await ctx.pendingHandles(epoch, ctx.operator.address)).repayPrincipal,
      ),
      199_501_247n,
    );
    assert.equal(
      await ctx.decrypt(
        ctx.operator,
        (await ctx.pendingHandles(epoch, ctx.operator.address)).repayCost,
      ),
      200_000_000n,
    );
  });

  it("rolls back failed Aave settlement and retries without duplicate movement", { timeout: 600_000 }, async () => {
    const ctx = await prepareBorrower(USDC(2_000n));
    const epoch = (await ctx.pool.read.currentEpoch()) as bigint;
    await ctx.submitAction(ctx.operator, USDC(100n), false);
    await ctx.closeEpoch(epoch);
    await ctx.aavePool.write.setFailBorrow([true]);
    await assert.rejects(ctx.settleEpoch(epoch));
    assert.equal(
      ((await ctx.pool.read.epochStatus([epoch])) as [boolean, boolean, boolean, bigint])[1],
      false,
    );

    await ctx.aavePool.write.setFailBorrow([false]);
    assert.equal(await ctx.settleEpoch(epoch), USDC(100n) + 250_000n);
    const debtAfterSettlement = await ctx.aavePool.read.borrowed([
      ctx.pool.address,
      ctx.usdc.address,
    ]);
    const poolBalanceAfterSettlement = await ctx.usdc.read.balanceOf([
      ctx.pool.address,
    ]);
    await assert.rejects(ctx.settleEpoch(epoch));
    assert.equal(
      await ctx.aavePool.read.borrowed([ctx.pool.address, ctx.usdc.address]),
      debtAfterSettlement,
    );
    assert.equal(
      await ctx.usdc.read.balanceOf([ctx.pool.address]),
      poolBalanceAfterSettlement,
    );
  });

  it("rolls back a failed Aave repayment and remains exactly retryable", { timeout: 600_000 }, async () => {
    const ctx = await prepareBorrower(USDC(3_000n));
    await ctx.matureBorrow(ctx.operator, USDC(200n));
    const epoch = (await ctx.pool.read.currentEpoch()) as bigint;
    await ctx.submitAction(ctx.operator, USDC(60n), true);
    await ctx.closeEpoch(epoch);

    await ctx.aavePool.write.setFailRepay([true]);
    await assert.rejects(ctx.settleEpoch(epoch));
    assert.equal(
      ((await ctx.pool.read.epochStatus([epoch])) as [boolean, boolean, boolean, bigint])[1],
      false,
    );
    assert.equal(
      await ctx.aavePool.read.borrowed([ctx.pool.address, ctx.usdc.address]),
      USDC(200n) + 500_000n,
    );

    await ctx.aavePool.write.setFailRepay([false]);
    assert.equal(await ctx.settleEpoch(epoch), -USDC(60n));
    assert.equal(
      await ctx.aavePool.read.borrowed([ctx.pool.address, ctx.usdc.address]),
      USDC(140n) + 500_000n,
    );
  });
});

describe("position finalization and timeout cancellation", () => {
  it("accepts the next epoch before an earlier settled position is finalized", { timeout: 600_000 }, async () => {
    const ctx = await prepareBorrower(USDC(2_000n));
    const firstEpoch = (await ctx.pool.read.currentEpoch()) as bigint;
    await ctx.submitAction(ctx.operator, USDC(100n), false);
    await ctx.closeEpoch(firstEpoch);
    await ctx.settleEpoch(firstEpoch);

    const nextEpoch = (await ctx.pool.read.currentEpoch()) as bigint;
    assert.ok(nextEpoch > 0n);
    await ctx.submitAction(ctx.operator, USDC(100n), false);
    assert.equal(await ctx.pool.read.pendingPositions([ctx.operator.address]), 2n);
    assert.equal(
      await ctx.decrypt(
        ctx.operator,
        (await ctx.positionHandles(ctx.operator.address)).reservedBorrow,
      ),
      USDC(200n) + 500_000n,
    );
  });

  it("uses the settlement index and accrues debt only after finalization", { timeout: 600_000 }, async () => {
    const ctx = await prepareBorrower(USDC(2_000n));
    const epoch = (await ctx.pool.read.currentEpoch()) as bigint;
    await ctx.submitAction(ctx.operator, USDC(100n), false);
    await ctx.aavePool.write.setBorrowIndex([2n * 10n ** 27n]);
    await ctx.closeEpoch(epoch);
    await ctx.settleEpoch(epoch);

    assert.equal(
      await ctx.decrypt(
        ctx.operator,
        (await ctx.positionHandles(ctx.operator.address)).scaledDebt,
      ),
      0n,
    );
    await ctx.finalizePosition(epoch, ctx.operator.address);
    assert.equal(
      await ctx.decrypt(
        ctx.operator,
        (await ctx.positionHandles(ctx.operator.address)).scaledDebt,
      ),
      50_125_000n,
    );

    await ctx.aavePool.write.setBorrowIndex([3n * 10n ** 27n]);
    assert.equal(
      await ctx.aavePool.read.borrowed([ctx.pool.address, ctx.usdc.address]),
      150_375_000n,
    );
  });

  it("clears a full private repayment at the live-style Aave borrow index", { timeout: 600_000 }, async () => {
    const ctx = await prepareBorrower(USDC(2_000n));
    const liveStyleIndex = 317n * 10n ** 25n;
    await ctx.aavePool.write.setBorrowIndex([liveStyleIndex]);
    await ctx.matureBorrow(ctx.operator, USDC(100n));

    const handlesAfterBorrow = await ctx.positionHandles(ctx.operator.address);
    const internalScaledDebt = await ctx.decrypt(
      ctx.operator,
      handlesAfterBorrow.scaledDebt,
    );
    assert.equal(internalScaledDebt, 31_624_605n);
    assert.equal(
      await ctx.aavePool.read.borrowed([ctx.pool.address, ctx.usdc.address]),
      100_250_001n,
    );

    const currentInternalDebt = 100_249_997n;
    const repaymentFee = 250_624n;
    const topUp = currentInternalDebt + repaymentFee - USDC(100n);
    await ctx.usdc.write.mint([ctx.operator.address, topUp]);
    await ctx.usdc.write.approve([ctx.pool.address, topUp], {
      account: ctx.operator.wallet.account!,
    });
    await ctx.publicClient.waitForTransactionReceipt({
      hash: await ctx.pool.write.fundPrivateBalance(
        [ctx.operator.address, topUp],
        { account: ctx.operator.wallet.account! },
      ),
    });

    const repayEpoch = (await ctx.pool.read.currentEpoch()) as bigint;
    await ctx.submitAction(ctx.operator, currentInternalDebt, true);
    await ctx.closeEpoch(repayEpoch);
    assert.equal(await ctx.settleEpoch(repayEpoch), -currentInternalDebt);
    await ctx.finalizePosition(repayEpoch, ctx.operator.address);

    assert.equal(
      await ctx.decrypt(
        ctx.operator,
        (await ctx.positionHandles(ctx.operator.address)).scaledDebt,
      ),
      0n,
    );
    assert.ok(
      ((await ctx.aavePool.read.borrowed([
        ctx.pool.address,
        ctx.usdc.address,
      ])) as bigint) <= 4n,
    );
  });

  it("cancels deterministically after timeout, restores escrow, and releases collateral", { timeout: 600_000 }, async () => {
    const ctx = await prepareBorrower(USDC(3_000n));
    await ctx.matureBorrow(ctx.operator, USDC(200n));
    const epoch = (await ctx.pool.read.currentEpoch()) as bigint;
    await ctx.submitAction(ctx.operator, USDC(60n), true);
    await assert.rejects(
      ctx.pool.write.requestWithdrawal([1n], { account: ctx.operator.wallet.account! }),
    );
    const timeoutAt =
      ((await ctx.pool.read.epochEndsAt([epoch])) as bigint) +
      ((await ctx.pool.read.settlementTimeout()) as bigint);
    await ctx.networkHelpers.time.setNextBlockTimestamp(timeoutAt - 1n);
    await assert.rejects(ctx.pool.write.cancelEpoch([epoch]));
    await ctx.networkHelpers.time.setNextBlockTimestamp(timeoutAt);
    await ctx.publicClient.waitForTransactionReceipt({
      hash: await ctx.pool.write.cancelEpoch([epoch]),
    });
    const balanceAfterCancellation = await ctx.usdc.read.balanceOf([
      ctx.pool.address,
    ]);
    await assert.rejects(ctx.pool.write.cancelEpoch([epoch]));
    assert.equal(
      await ctx.usdc.read.balanceOf([ctx.pool.address]),
      balanceAfterCancellation,
    );
    await ctx.finalizeCanceledPosition(epoch, ctx.operator.address);

    assert.equal(await ctx.pool.read.pendingPositions([ctx.operator.address]), 0n);
    assert.equal(
      await ctx.decrypt(
        ctx.operator,
        (await ctx.positionHandles(ctx.operator.address)).claimable,
      ),
      USDC(200n),
    );
    assert.equal(
      await ctx.decrypt(
        ctx.operator,
        (await ctx.positionHandles(ctx.operator.address)).reservedRepay,
      ),
      0n,
    );
    await assert.rejects(ctx.finalizeCanceledPosition(epoch, ctx.operator.address));
    assert.equal(
      await ctx.decrypt(
        ctx.operator,
        (await ctx.positionHandles(ctx.operator.address)).claimable,
      ),
      USDC(200n),
    );
    await assert.rejects(ctx.settleEpoch(epoch));

    await ctx.publicClient.waitForTransactionReceipt({
      hash: await ctx.pool.write.requestWithdrawal([1n], {
        account: ctx.operator.wallet.account!,
      }),
    });
  });
});

describe("token and debt conservation", () => {
  it("backs private balances across positive, negative, and zero-net epochs", { timeout: 600_000 }, async () => {
    const ctx = await deployTimedPool({ epochDuration: 10n });
    await ctx.deposit(ctx.operator, ONE_WETH);
    await ctx.setLimit(ctx.operator.address, USDC(3_000n));
    await ctx.fundBootstrap(ctx.operator, USDC(100n));

    const assertFinalizedBacking = async () => {
      const handles = await ctx.positionHandles(ctx.operator.address);
      const claimable = await ctx.decrypt(ctx.operator, handles.claimable);
      const scaledDebt = await ctx.decrypt(ctx.operator, handles.scaledDebt);
      const bootstrap = await ctx.readBootstrap(ctx.operator);
      assert.equal(
        await ctx.usdc.read.balanceOf([ctx.pool.address]),
        claimable + bootstrap,
      );
      assert.equal(
        await ctx.aavePool.read.borrowed([ctx.pool.address, ctx.usdc.address]),
        scaledDebt,
      );
    };

    let epoch = (await ctx.pool.read.currentEpoch()) as bigint;
    await ctx.submitAction(ctx.operator, USDC(200n), false);
    await ctx.closeEpoch(epoch);
    assert.equal(await ctx.settleEpoch(epoch), USDC(200n) + 500_000n);
    await ctx.finalizePosition(epoch, ctx.operator.address);
    await ctx.claimReward(epoch, ctx.operator);
    await assertFinalizedBacking();

    epoch = (await ctx.pool.read.currentEpoch()) as bigint;
    await ctx.submitAction(ctx.operator, USDC(100n), false);
    await ctx.submitAction(ctx.operator, USDC(60n), true);
    const pending = await ctx.pendingHandles(epoch, ctx.operator.address);
    const position = await ctx.positionHandles(ctx.operator.address);
    assert.equal(
      await ctx.usdc.read.balanceOf([ctx.pool.address]),
      (await ctx.decrypt(ctx.operator, position.claimable)) +
        (await ctx.decrypt(ctx.operator, pending.repayCost)) +
        (await ctx.readBootstrap(ctx.operator)),
    );
    await ctx.closeEpoch(epoch);
    assert.equal(await ctx.settleEpoch(epoch), USDC(40n) + 250_000n);
    await ctx.finalizePosition(epoch, ctx.operator.address);
    await ctx.claimReward(epoch, ctx.operator);
    await assertFinalizedBacking();

    epoch = (await ctx.pool.read.currentEpoch()) as bigint;
    await ctx.submitAction(ctx.operator, USDC(40n), false);
    await ctx.submitAction(ctx.operator, USDC(100n), true);
    await ctx.closeEpoch(epoch);
    assert.equal(await ctx.settleEpoch(epoch), -(USDC(59n) + 900_000n));
    await ctx.finalizePosition(epoch, ctx.operator.address);
    await ctx.claimReward(epoch, ctx.operator);
    await assertFinalizedBacking();

    epoch = (await ctx.pool.read.currentEpoch()) as bigint;
    await ctx.submitAction(ctx.operator, USDC(100n), false);
    await ctx.submitAction(ctx.operator, USDC(100n) + 250_000n, true);
    await ctx.closeEpoch(epoch);
    assert.equal(await ctx.settleEpoch(epoch), 0n);
    await ctx.finalizePosition(epoch, ctx.operator.address);
    await ctx.claimReward(epoch, ctx.operator);
    await assertFinalizedBacking();
  });
});

describe("amount and fee boundaries", () => {
  it("rounds sub-fee-unit borrow and repayment amounts down without losing value", { timeout: 600_000 }, async () => {
    const ctx = await prepareBorrower(USDC(2_000n));

    let epoch = (await ctx.pool.read.currentEpoch()) as bigint;
    await ctx.submitAction(ctx.operator, 0n, false);
    await ctx.submitAction(ctx.operator, 1n, false);
    let pending = await ctx.pendingHandles(epoch, ctx.operator.address);
    assert.equal(await ctx.decrypt(ctx.operator, pending.borrowProceeds), 1n);
    assert.equal(
      await ctx.decrypt(
        ctx.operator,
        (await ctx.positionHandles(ctx.operator.address)).reservedBorrow,
      ),
      1n,
    );
    await ctx.closeEpoch(epoch);
    assert.equal(await ctx.settleEpoch(epoch), 1n);
    await ctx.finalizePosition(epoch, ctx.operator.address);

    epoch = (await ctx.pool.read.currentEpoch()) as bigint;
    await ctx.submitAction(ctx.operator, 1n, true);
    pending = await ctx.pendingHandles(epoch, ctx.operator.address);
    assert.equal(await ctx.decrypt(ctx.operator, pending.repayPrincipal), 1n);
    assert.equal(await ctx.decrypt(ctx.operator, pending.repayCost), 1n);
    await ctx.closeEpoch(epoch);
    assert.equal(await ctx.settleEpoch(epoch), -1n);
    await ctx.finalizePosition(epoch, ctx.operator.address);

    const position = await ctx.positionHandles(ctx.operator.address);
    assert.equal(await ctx.decrypt(ctx.operator, position.scaledDebt), 0n);
    assert.equal(await ctx.decrypt(ctx.operator, position.claimable), 0n);
  });

  it("charges the exact floor-divided fee at the BPS boundary", { timeout: 600_000 }, async () => {
    const ctx = await prepareBorrower(USDC(2_000n));
    const epoch = (await ctx.pool.read.currentEpoch()) as bigint;

    await ctx.submitAction(ctx.operator, 399n, false);
    await ctx.submitAction(ctx.operator, 400n, false);

    const pending = await ctx.pendingHandles(epoch, ctx.operator.address);
    assert.equal(await ctx.decrypt(ctx.operator, pending.borrowProceeds), 799n);
    assert.equal(
      await ctx.decrypt(
        ctx.operator,
        (await ctx.positionHandles(ctx.operator.address)).reservedBorrow,
      ),
      800n,
    );
  });

  it("supports a 100% configured fee and a practical one-million USDC draw", { timeout: 600_000 }, async () => {
    const fullFee = await deployTimedPool({ privacyFeeBps: 10_000n });
    await fullFee.deposit(fullFee.operator, ONE_WETH);
    await fullFee.setLimit(fullFee.operator.address, USDC(2_000n));
    let epoch = (await fullFee.pool.read.currentEpoch()) as bigint;
    await fullFee.submitAction(fullFee.operator, USDC(1n), false);
    assert.equal(
      await fullFee.decrypt(
        fullFee.operator,
        (await fullFee.positionHandles(fullFee.operator.address)).reservedBorrow,
      ),
      USDC(2n),
    );
    await fullFee.closeEpoch(epoch);
    assert.equal(await fullFee.settleEpoch(epoch), USDC(2n));

    const large = await deployTimedPool();
    await large.deposit(large.operator, 500n * ONE_WETH);
    await large.setLimit(large.operator.address, USDC(2_000_000n));
    await large.usdc.write.mint([large.aavePool.address, USDC(10_000n)]);
    epoch = (await large.pool.read.currentEpoch()) as bigint;
    await large.submitAction(large.operator, USDC(1_000_000n), false);
    assert.equal(
      await large.decrypt(
        large.operator,
        (await large.positionHandles(large.operator.address)).reservedBorrow,
      ),
      USDC(1_002_500n),
    );
    await large.closeEpoch(epoch);
    assert.equal(await large.settleEpoch(epoch), USDC(1_002_500n));
    await large.finalizePosition(epoch, large.operator.address);
    assert.equal(
      await large.aavePool.read.borrowed([
        large.pool.address,
        large.usdc.address,
      ]),
      USDC(1_002_500n),
    );
  });
});
