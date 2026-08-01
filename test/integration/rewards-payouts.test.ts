import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import { parseEventLogs, type Hex } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { deployTimedPool, ONE_WETH, USDC } from "./helpers/timed-pool.js";

describe("capital-time privacy rewards", () => {
  it("matches fees one-for-one and distributes them by first-action capital-time weight", { timeout: 600_000 }, async () => {
    const ctx = await deployTimedPool({ epochDuration: 30n });
    await ctx.deposit(ctx.operator, ONE_WETH);
    await ctx.deposit(ctx.providerA, ONE_WETH);
    await ctx.deposit(ctx.providerB, 2n * ONE_WETH);
    await ctx.setLimit(ctx.operator.address, USDC(3_000n));
    await ctx.setLimit(ctx.providerA.address, 0n);
    await ctx.setLimit(ctx.providerB.address, 0n);
    await ctx.fundBootstrap(ctx.operator, USDC(100n));

    const epoch = (await ctx.pool.read.currentEpoch()) as bigint;
    await ctx.submitAction(ctx.operator, USDC(400n), false); // exactly 1 USDC fee
    await ctx.submitAction(ctx.providerA, 0n, false);
    const weightBeforeRepeat = await ctx.pool.read.participantWeight([
      epoch,
      ctx.providerA.address,
    ]);
    await ctx.submitAction(ctx.providerA, 0n, false);
    await ctx.submitAction(ctx.providerB, 0n, false);
    assert.equal(
      await ctx.pool.read.participantWeight([epoch, ctx.providerA.address]),
      weightBeforeRepeat,
    );

    await ctx.closeEpoch(epoch);
    assert.equal(await ctx.settleEpoch(epoch), USDC(401n));
    await ctx.finalizePosition(epoch, ctx.operator.address);
    await ctx.finalizePosition(epoch, ctx.providerA.address);
    await ctx.finalizePosition(epoch, ctx.providerB.address);

    const actors = [ctx.operator, ctx.providerA, ctx.providerB];
    const weights = await Promise.all(
      actors.map((actor) =>
        ctx.pool.read.participantWeight([epoch, actor.address]) as Promise<bigint>,
      ),
    );
    const totalWeight = weights.reduce((sum, weight) => sum + weight, 0n);

    for (let index = 0; index < actors.length; index += 1) {
      const actor = actors[index]!;
      const before = await ctx.decrypt(
        actor,
        (await ctx.positionHandles(actor.address)).claimable,
      );
      await ctx.claimReward(epoch, actor);
      const after = await ctx.decrypt(
        actor,
        (await ctx.positionHandles(actor.address)).claimable,
      );
      assert.equal(after - before, (USDC(2n) * weights[index]!) / totalWeight);
      await assert.rejects(ctx.claimReward(epoch, actor));
      assert.equal(
        await ctx.decrypt(
          actor,
          (await ctx.positionHandles(actor.address)).claimable,
        ),
        after,
      );
    }

    assert.equal(await ctx.readBootstrap(ctx.operator), USDC(99n));
  });

  it("does not spend bootstrap in a zero-fee epoch and gives zero-weight addresses no reward", { timeout: 600_000 }, async () => {
    const ctx = await deployTimedPool({ epochDuration: 30n });
    await ctx.deposit(ctx.providerA, ONE_WETH);
    await ctx.setLimit(ctx.providerA.address, 0n);
    await ctx.setLimit(ctx.providerB.address, 0n);
    await ctx.fundBootstrap(ctx.operator, USDC(100n));

    const epoch = (await ctx.pool.read.currentEpoch()) as bigint;
    await ctx.submitAction(ctx.providerA, 0n, false);
    await ctx.submitAction(ctx.providerB, 0n, false);
    await ctx.closeEpoch(epoch);
    assert.equal(await ctx.settleEpoch(epoch), 0n);
    await ctx.finalizePosition(epoch, ctx.providerA.address);
    await ctx.finalizePosition(epoch, ctx.providerB.address);

    assert.equal(await ctx.readBootstrap(ctx.operator), USDC(100n));
    const before = await ctx.decrypt(
      ctx.providerA,
      (await ctx.positionHandles(ctx.providerA.address)).claimable,
    );
    await ctx.claimReward(epoch, ctx.providerA);
    const after = await ctx.decrypt(
      ctx.providerA,
      (await ctx.positionHandles(ctx.providerA.address)).claimable,
    );
    assert.equal(after, before);
    await assert.rejects(ctx.claimReward(epoch, ctx.providerB));
  });
});

describe("mature confidential payouts", () => {
  it("cannot spend pending proceeds and preserves exact partial-transfer balances and ACLs", { timeout: 600_000 }, async () => {
    const ctx = await deployTimedPool();
    await ctx.deposit(ctx.operator, ONE_WETH);
    await ctx.setLimit(ctx.operator.address, USDC(2_000n));
    const epoch = (await ctx.pool.read.currentEpoch()) as bigint;
    await ctx.submitAction(ctx.operator, USDC(400n), false);

    await ctx.transferClaimable(ctx.operator, ctx.providerA.address, USDC(150n));
    assert.equal(
      await ctx.decrypt(
        ctx.providerA,
        (await ctx.positionHandles(ctx.providerA.address)).claimable,
      ),
      0n,
    );

    await ctx.closeEpoch(epoch);
    await ctx.settleEpoch(epoch);
    await ctx.finalizePosition(epoch, ctx.operator.address);
    await ctx.transferClaimable(ctx.operator, ctx.providerA.address, USDC(150n));
    assert.equal(
      await ctx.decrypt(
        ctx.operator,
        (await ctx.positionHandles(ctx.operator.address)).claimable,
      ),
      USDC(250n),
    );
    const recipientHandle =
      (await ctx.positionHandles(ctx.providerA.address)).claimable;
    assert.equal(await ctx.decrypt(ctx.providerA, recipientHandle), USDC(150n));
    await assert.rejects(ctx.decrypt(ctx.operator, recipientHandle));

    await ctx.transferClaimable(ctx.operator, ctx.providerB.address, USDC(10_000n));
    assert.equal(
      await ctx.decrypt(
        ctx.operator,
        (await ctx.positionHandles(ctx.operator.address)).claimable,
      ),
      USDC(250n),
    );
    assert.equal(
      await ctx.decrypt(
        ctx.providerB,
        (await ctx.positionHandles(ctx.providerB.address)).claimable,
      ),
      0n,
    );
  });

  it("pays an owner-bound fresh receiving wallet through a relayer without ETH", { timeout: 600_000 }, async () => {
    const ctx = await deployTimedPool();
    await ctx.deposit(ctx.operator, ONE_WETH);
    await ctx.setLimit(ctx.operator.address, USDC(2_000n));
    await ctx.matureBorrow(ctx.operator, USDC(400n));

    const fresh = privateKeyToAccount(generatePrivateKey());
    const impostor = privateKeyToAccount(generatePrivateKey());
    assert.equal(await ctx.publicClient.getBalance({ address: fresh.address }), 0n);
    await ctx.transferClaimable(ctx.operator, fresh.address, USDC(150n));

    const latest = await ctx.publicClient.getBlock();
    const deadline = latest.timestamp + 3_600n;
    const domain = {
      name: "ShieldedCreditPool",
      version: "1",
      chainId: await ctx.publicClient.getChainId(),
      verifyingContract: ctx.pool.address,
    } as const;
    const types = {
      Claim: [
        { name: "owner", type: "address" },
        { name: "nonce", type: "uint256" },
        { name: "deadline", type: "uint256" },
      ],
    } as const;
    const message = {
      owner: fresh.address,
      nonce: (await ctx.pool.read.claimNonces([fresh.address])) as bigint,
      deadline,
    };
    const expiredDeadline = latest.timestamp - 1n;
    const expiredSignature = await fresh.signTypedData({
      domain,
      types,
      primaryType: "Claim",
      message: { ...message, deadline: expiredDeadline },
    });
    await assert.rejects(
      ctx.pool.write.requestClaimFor(
        [fresh.address, expiredDeadline, expiredSignature],
        { account: ctx.relayer.wallet.account! },
      ),
    );
    assert.equal(await ctx.pool.read.claimNonces([fresh.address]), 0n);

    const forged = await impostor.signTypedData({
      domain,
      types,
      primaryType: "Claim",
      message,
    });
    await assert.rejects(
      ctx.pool.write.requestClaimFor([fresh.address, deadline, forged], {
        account: ctx.relayer.wallet.account!,
      }),
    );

    const signature = await fresh.signTypedData({
      domain,
      types,
      primaryType: "Claim",
      message,
    });
    const receipt = await ctx.publicClient.waitForTransactionReceipt({
      hash: await ctx.pool.write.requestClaimFor(
        [fresh.address, deadline, signature],
        { account: ctx.relayer.wallet.account! },
      ),
    });
    const [claimLog] = parseEventLogs({
      abi: ctx.pool.abi,
      eventName: "ClaimRequested",
      logs: receipt.logs,
    }) as unknown as Array<{ args: { handle: Hex } }>;
    const handle = claimLog!.args.handle;
    const disclosed = await ctx.publicValueAndProof(handle);
    await ctx.publicClient.waitForTransactionReceipt({
      hash: await ctx.pool.write.finalizeClaim(
        [handle, disclosed.proof],
        { account: ctx.relayer.wallet.account! },
      ),
    });

    assert.equal(await ctx.usdc.read.balanceOf([fresh.address]), USDC(150n));
    assert.equal(await ctx.publicClient.getBalance({ address: fresh.address }), 0n);
    await assert.rejects(
      ctx.pool.write.requestClaimFor([fresh.address, deadline, signature], {
        account: ctx.relayer.wallet.account!,
      }),
    );
    assert.equal(await ctx.pool.read.claimNonces([fresh.address]), 1n);
    const recipientBalance = await ctx.usdc.read.balanceOf([fresh.address]);
    await assert.rejects(
      ctx.pool.write.finalizeClaim([handle, disclosed.proof], {
        account: ctx.relayer.wallet.account!,
      }),
    );
    assert.equal(await ctx.usdc.read.balanceOf([fresh.address]), recipientBalance);
  });
});
