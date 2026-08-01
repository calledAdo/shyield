import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import { zeroAddress, type Hex } from "viem";
import { deployTimedPool, ONE_WETH, USDC } from "./helpers/timed-pool.js";

describe("pool policy modes", () => {
  it("borrows, repays, and participates without a mandate in a permissionless pool", { timeout: 600_000 }, async () => {
    const ctx = await deployTimedPool({ riskManager: zeroAddress });
    assert.equal(await ctx.pool.read.managedPool(), false);

    await ctx.deposit(ctx.operator, ONE_WETH / 10n);
    assert.equal(
      await ctx.pool.read.publicBorrowCap([ctx.operator.address]),
      USDC(240n),
    );

    const borrowEpoch = (await ctx.pool.read.currentEpoch()) as bigint;
    await ctx.submitAction(ctx.operator, USDC(200n), false);
    await ctx.closeEpoch(borrowEpoch);
    assert.equal(await ctx.settleEpoch(borrowEpoch), USDC(200n) + 500_000n);
    await ctx.finalizePosition(borrowEpoch, ctx.operator.address);
    assert.equal(
      await ctx.decrypt(
        ctx.operator,
        (await ctx.positionHandles(ctx.operator.address)).claimable,
      ),
      USDC(200n),
    );

    const repayEpoch = (await ctx.pool.read.currentEpoch()) as bigint;
    await ctx.submitAction(ctx.operator, USDC(240n), false);
    assert.equal(
      await ctx.decrypt(
        ctx.operator,
        (await ctx.pendingHandles(repayEpoch, ctx.operator.address)).borrowProceeds,
      ),
      0n,
    );
    await ctx.submitAction(ctx.operator, USDC(10n), true);
    await ctx.submitAction(ctx.operator, 0n, false);
    await ctx.closeEpoch(repayEpoch);
    assert.equal(await ctx.settleEpoch(repayEpoch), -USDC(10n));
    await ctx.finalizePosition(repayEpoch, ctx.operator.address);
    assert.equal(
      await ctx.decrypt(
        ctx.operator,
        (await ctx.positionHandles(ctx.operator.address)).scaledDebt,
      ),
      USDC(190n) + 500_000n,
    );
  });

  it("keeps underwriting disabled after role grants in a permissionless pool", { timeout: 600_000 }, async () => {
    const ctx = await deployTimedPool({ riskManager: zeroAddress });
    assert.equal(await ctx.pool.read.managedPool(), false);

    await assert.rejects(ctx.setLimit(ctx.operator.address, USDC(100n)));
    await assert.rejects(
      ctx.pool.write.revokeCreditLimit([ctx.operator.address]),
    );
    await assert.rejects(ctx.pool.write.addAuditor([ctx.providerA.address]));
    await assert.rejects(ctx.pool.write.removeAuditor([ctx.providerA.address]));

    const role = (await ctx.pool.read.RISK_MANAGER_ROLE()) as Hex;
    await ctx.publicClient.waitForTransactionReceipt({
      hash: await ctx.pool.write.grantRole([role, ctx.providerA.address]),
    });
    assert.equal(
      await ctx.pool.read.hasRole([role, ctx.providerA.address]),
      true,
    );
    await assert.rejects(
      ctx.setLimit(ctx.operator.address, USDC(100n), ctx.providerA),
    );
    assert.equal(await ctx.pool.read.managedPool(), false);
  });

  it("keeps managed mode fixed while manager membership rotates", { timeout: 600_000 }, async () => {
    const ctx = await deployTimedPool();
    const role = (await ctx.pool.read.RISK_MANAGER_ROLE()) as Hex;
    assert.equal(await ctx.pool.read.managedPool(), true);

    await ctx.publicClient.waitForTransactionReceipt({
      hash: await ctx.pool.write.grantRole([role, ctx.providerA.address]),
    });
    await ctx.publicClient.waitForTransactionReceipt({
      hash: await ctx.pool.write.revokeRole([role, ctx.operator.address]),
    });
    await ctx.setLimit(ctx.operator.address, USDC(100n), ctx.providerA);
    assert.equal(await ctx.pool.read.managedPool(), true);
  });
});

describe("private credit mandates", () => {
  it("enforces the private fee-inclusive limit inside one indistinguishable epoch", { timeout: 600_000 }, async () => {
    const ctx = await deployTimedPool();
    await ctx.deposit(ctx.operator, ONE_WETH);
    await ctx.setLimit(ctx.operator.address, USDC(500n));

    const epoch = (await ctx.pool.read.currentEpoch()) as bigint;
    await ctx.submitAction(ctx.operator, USDC(499n), false); // 500.2475 gross: rejected
    await ctx.submitAction(ctx.operator, USDC(400n), false); // 401 gross: accepted
    await ctx.closeEpoch(epoch);
    assert.equal(await ctx.settleEpoch(epoch), USDC(401n));
  });

  it("keeps the public collateral cap as the hard backstop", { timeout: 600_000 }, async () => {
    const ctx = await deployTimedPool();
    await ctx.deposit(ctx.operator, ONE_WETH / 10n);
    await ctx.setLimit(ctx.operator.address, USDC(5_000n));
    assert.equal(
      await ctx.pool.read.publicBorrowCap([ctx.operator.address]),
      USDC(240n),
    );

    const epoch = (await ctx.pool.read.currentEpoch()) as bigint;
    await ctx.submitAction(ctx.operator, USDC(240n), false); // fee pushes gross over cap
    await ctx.submitAction(ctx.operator, USDC(200n), false);
    await ctx.closeEpoch(epoch);
    assert.equal(await ctx.settleEpoch(epoch), USDC(200n) + 500_000n);
  });

  it("silently denies draws without a mandate and keeps repayment access after revocation", { timeout: 600_000 }, async () => {
    const ctx = await deployTimedPool();
    await ctx.deposit(ctx.operator, ONE_WETH);
    assert.equal(await ctx.pool.read.isUnderwritten([ctx.operator.address]), false);
    const epoch = (await ctx.pool.read.currentEpoch()) as bigint;
    await ctx.submitAction(ctx.operator, USDC(100n), false);
    assert.equal(
      await ctx.decrypt(
        ctx.operator,
        (await ctx.pendingHandles(epoch, ctx.operator.address)).borrowProceeds,
      ),
      0n,
    );

    await ctx.setLimit(ctx.operator.address, USDC(500n));
    assert.equal(await ctx.pool.read.isUnderwritten([ctx.operator.address]), true);
    await ctx.submitAction(ctx.operator, USDC(100n), false);
    await ctx.closeEpoch(epoch);
    assert.equal(await ctx.settleEpoch(epoch), USDC(100n) + 250_000n);
    await ctx.finalizePosition(epoch, ctx.operator.address);

    await ctx.publicClient.waitForTransactionReceipt({
      hash: await ctx.pool.write.revokeCreditLimit([ctx.operator.address]),
    });
    assert.equal(await ctx.pool.read.isUnderwritten([ctx.operator.address]), false);

    const repaymentEpoch = (await ctx.pool.read.currentEpoch()) as bigint;
    await ctx.submitAction(ctx.operator, USDC(50n), false);
    await ctx.submitAction(ctx.operator, USDC(10n), true);
    assert.equal(
      await ctx.decrypt(
        ctx.operator,
        (await ctx.pendingHandles(repaymentEpoch, ctx.operator.address))
          .borrowProceeds,
      ),
      0n,
    );
    assert.equal(
      await ctx.decrypt(
        ctx.operator,
        (await ctx.pendingHandles(repaymentEpoch, ctx.operator.address))
          .repayPrincipal,
      ),
      USDC(10n),
    );
    await ctx.closeEpoch(repaymentEpoch);
    assert.equal(await ctx.settleEpoch(repaymentEpoch), -USDC(10n));
    await ctx.finalizePosition(repaymentEpoch, ctx.operator.address);
    assert.equal(
      await ctx.decrypt(
        ctx.operator,
        (await ctx.positionHandles(ctx.operator.address)).scaledDebt,
      ),
      USDC(90n) + 250_000n,
    );
  });

  it("restricts underwriting to the risk manager and grants borrower ACL access", { timeout: 600_000 }, async () => {
    const ctx = await deployTimedPool();
    await assert.rejects(
      ctx.setLimit(ctx.operator.address, USDC(999n), ctx.providerA),
    );

    await ctx.setLimit(ctx.operator.address, USDC(750n));
    const handle = (await ctx.pool.read.creditLimitHandle([ctx.operator.address])) as Hex;
    assert.equal(await ctx.decrypt(ctx.operator, handle), USDC(750n));
  });

  it("grants mandate auditors only the handles issued while they are listed", { timeout: 600_000 }, async () => {
    const ctx = await deployTimedPool();
    await ctx.publicClient.waitForTransactionReceipt({
      hash: await ctx.pool.write.addAuditor([ctx.providerA.address]),
    });
    await ctx.setLimit(ctx.operator.address, USDC(700n));
    let handle = (await ctx.pool.read.creditLimitHandle([ctx.operator.address])) as Hex;
    assert.equal(await ctx.decrypt(ctx.providerA, handle), USDC(700n));

    await ctx.publicClient.waitForTransactionReceipt({
      hash: await ctx.pool.write.removeAuditor([ctx.providerA.address]),
    });
    await ctx.setLimit(ctx.operator.address, USDC(600n));
    handle = (await ctx.pool.read.creditLimitHandle([ctx.operator.address])) as Hex;
    await assert.rejects(ctx.decrypt(ctx.providerA, handle));
  });

  it("exposes only the unified repayment surface", { timeout: 600_000 }, async () => {
    const ctx = await deployTimedPool();
    const names = new Set(
      ctx.pool.abi
        .filter((item) => item.type === "function")
        .map((item) => item.name),
    );

    assert.equal(names.has("fundPrivateBalance"), true);
    for (const removed of [
      "repay",
      "repayFor",
      "requestBorrow",
      "minAnonymitySet",
      "maxDrawPerEpoch",
      "canCloseEpoch",
      "closeRepayBatch",
      "settleRepayBatch",
      "canCloseRepayBatch",
      "currentCoverFeeBps",
    ]) {
      assert.equal(names.has(removed), false, removed);
    }
  });
});
