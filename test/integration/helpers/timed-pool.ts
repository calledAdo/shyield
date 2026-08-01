import { nox } from "@iexec-nox/nox-hardhat-plugin";
import { parseEventLogs, type Hex, type WalletClient } from "viem";
import { waitForHandleResolved } from "../../utils/handle-gateway.js";
import { handleClientForIndex } from "../../utils/handle-client.js";

export const WETH_PRICE = 4_000n * 10n ** 8n;
export const USDC_PRICE = 1n * 10n ** 8n;
export const ONE_WETH = 10n ** 18n;
export const USDC = (value: bigint) => value * 10n ** 6n;

export type Actor = { index: number; wallet: WalletClient; address: Hex };
export type DeployOverrides = Partial<{
  maxLtvBps: bigint;
  liquidationLtvBps: bigint;
  liquidationBonusBps: bigint;
  epochDuration: bigint;
  settlementTimeout: bigint;
  privacyFeeBps: bigint;
  withdrawalApprovalLifetime: bigint;
  collateralDecimals: bigint;
  borrowDecimals: bigint;
  riskManager: Hex;
}>;

export async function deployTimedPool(overrides: DeployOverrides = {}) {
  const connection = await nox.connect();
  const { viem, networkHelpers } = connection;
  const publicClient = await viem.getPublicClient();
  const wallets = await viem.getWalletClients();
  const actor = (index: number): Actor => ({
    index,
    wallet: wallets[index]!,
    address: wallets[index]!.account!.address,
  });
  const actors = wallets.map((_, index) => actor(index));
  const operator = actor(0);
  const providerA = actor(1);
  const providerB = actor(2);
  const relayer = actor(3);

  const weth = await viem.deployContract("TestToken", ["Wrapped Ether", "WETH", 18]);
  const usdc = await viem.deployContract("TestToken", ["USD Coin", "USDC", 6]);
  const aavePool = await viem.deployContract("MockAavePool", []);
  const oracle = await viem.deployContract("MockAaveOracle", []);

  await oracle.write.setAssetPrice([weth.address, WETH_PRICE]);
  await oracle.write.setAssetPrice([usdc.address, USDC_PRICE]);
  await usdc.write.mint([aavePool.address, USDC(1_000_000n)]);

  const deployWith = async (next: DeployOverrides = {}) => {
    const values = { ...overrides, ...next };
    return viem.deployContract("ShieldedCreditPool", [
      aavePool.address,
      oracle.address,
      weth.address,
      usdc.address,
      Number(values.collateralDecimals ?? 18n),
      Number(values.borrowDecimals ?? 6n),
      values.maxLtvBps ?? 6_000n,
      values.liquidationLtvBps ?? 7_500n,
      values.liquidationBonusBps ?? 500n,
      values.riskManager ?? operator.address,
      values.epochDuration ?? 10n,
      values.settlementTimeout ?? 30n,
      values.privacyFeeBps ?? 25n,
      values.withdrawalApprovalLifetime ?? 30n,
    ]);
  };

  const pool = await deployWith();

  const handleClients = new Map<number, ReturnType<typeof handleClientForIndex>>();
  const handleClient = (who: Actor) => {
    let client = handleClients.get(who.index);
    if (!client) {
      client = handleClientForIndex(who.index, who.address);
      handleClients.set(who.index, client);
    }
    return client;
  };

  const deposit = async (who: Actor, amount: bigint) => {
    await publicClient.waitForTransactionReceipt({
      hash: await weth.write.mint([who.address, amount]),
    });
    await publicClient.waitForTransactionReceipt({
      hash: await weth.write.approve([pool.address, amount], { account: who.wallet.account! }),
    });
    return publicClient.waitForTransactionReceipt({
      hash: await pool.write.depositCollateral([amount], { account: who.wallet.account! }),
    });
  };

  const setLimit = async (borrower: Hex, limit: bigint, manager: Actor = operator) => {
    const client = await handleClient(manager);
    const encrypted = await client.encryptInput(limit, "uint256", pool.address);
    return publicClient.waitForTransactionReceipt({
      hash: await pool.write.setCreditLimit(
        [encrypted.handle, encrypted.handleProof, borrower],
        { account: manager.wallet.account! },
      ),
    });
  };

  const submitAction = async (who: Actor, amount: bigint, isRepayment: boolean) => {
    const client = await handleClient(who);
    const encryptedAmount = await client.encryptInput(amount, "uint256", pool.address);
    const encryptedDirection = await client.encryptInput(isRepayment, "bool", pool.address);
    return publicClient.waitForTransactionReceipt({
      hash: await pool.write.submitAction(
        [
          encryptedAmount.handle,
          encryptedAmount.handleProof,
          encryptedDirection.handle,
          encryptedDirection.handleProof,
        ],
        { account: who.wallet.account! },
      ),
    });
  };

  const decrypt = async (who: Actor, handle: Hex) => {
    await waitForHandleResolved(handle);
    return (await (await handleClient(who)).decrypt(handle)).value as bigint;
  };

  const positionHandles = async (user: Hex) => {
    const [scaledDebt, claimable, reservedBorrow, reservedRepay] =
      (await pool.read.privatePositionHandles([user])) as [Hex, Hex, Hex, Hex];
    return { scaledDebt, claimable, reservedBorrow, reservedRepay };
  };

  const pendingHandles = async (epoch: bigint, user: Hex) => {
    const [borrowProceeds, repayPrincipal, repayCost] =
      (await pool.read.pendingActionHandles([epoch, user])) as [Hex, Hex, Hex];
    return { borrowProceeds, repayPrincipal, repayCost };
  };

  const closeEpoch = async (epoch: bigint) => {
    const end = (await pool.read.epochEndsAt([epoch])) as bigint;
    const latest = await publicClient.getBlock();
    if (latest.timestamp < end) {
      await networkHelpers.time.increase(end - latest.timestamp);
    }
    return publicClient.waitForTransactionReceipt({
      hash: await pool.write.closeEpoch([epoch]),
    });
  };

  const publicValueAndProof = async (handle: Hex) => {
    await waitForHandleResolved(handle);
    const result = await nox.publicDecrypt(handle);
    return {
      value: result.value as bigint,
      proof: result.decryptionProof,
    };
  };

  const settleEpochDetailed = async (epoch: bigint) => {
    const [positiveHandle, negativeHandle] =
      (await pool.read.epochNetHandles([epoch])) as [Hex, Hex];
    const positive = await publicValueAndProof(positiveHandle);
    const negative = await publicValueAndProof(negativeHandle);
    const receipt = await publicClient.waitForTransactionReceipt({
      hash: await pool.write.settleEpoch([
        epoch,
        positive.proof,
        negative.proof,
      ]),
    });
    return { net: positive.value - negative.value, receipt };
  };

  const settleEpoch = async (epoch: bigint) =>
    (await settleEpochDetailed(epoch)).net;

  const finalizePosition = async (epoch: bigint, user: Hex) =>
    publicClient.waitForTransactionReceipt({
      hash: await pool.write.finalizeEpochPosition([epoch, user]),
    });

  const finalizeCanceledPosition = async (epoch: bigint, user: Hex) =>
    publicClient.waitForTransactionReceipt({
      hash: await pool.write.finalizeCanceledPosition([epoch, user]),
    });

  const matureBorrow = async (who: Actor, amount: bigint) => {
    const epoch = (await pool.read.currentEpoch()) as bigint;
    await submitAction(who, amount, false);
    await closeEpoch(epoch);
    const net = await settleEpoch(epoch);
    await finalizePosition(epoch, who.address);
    return { epoch, net };
  };

  const fundBootstrap = async (who: Actor, amount: bigint) => {
    await publicClient.waitForTransactionReceipt({
      hash: await usdc.write.mint([who.address, amount]),
    });
    await publicClient.waitForTransactionReceipt({
      hash: await usdc.write.approve([pool.address, amount], {
        account: who.wallet.account!,
      }),
    });
    return publicClient.waitForTransactionReceipt({
      hash: await pool.write.fundBootstrap([amount], {
        account: who.wallet.account!,
      }),
    });
  };

  const readBootstrap = async (who: Actor) =>
    decrypt(who, (await pool.read.bootstrapBalanceHandle()) as Hex);

  const claimReward = async (epoch: bigint, who: Actor) =>
    publicClient.waitForTransactionReceipt({
      hash: await pool.write.claimEpochReward([epoch], {
        account: who.wallet.account!,
      }),
    });

  const transferClaimable = async (who: Actor, to: Hex, amount: bigint) => {
    const client = await handleClient(who);
    const encrypted = await client.encryptInput(amount, "uint256", pool.address);
    return publicClient.waitForTransactionReceipt({
      hash: await pool.write.transferClaimable(
        [to, encrypted.handle, encrypted.handleProof],
        { account: who.wallet.account! },
      ),
    });
  };

  const requestWithdrawal = async (who: Actor, amount: bigint) => {
    await publicClient.waitForTransactionReceipt({
      hash: await pool.write.requestWithdrawal([amount], {
        account: who.wallet.account!,
      }),
    });
    const pending = (await pool.read.pendingWithdrawal([who.address])) as {
      approval: Hex;
    };
    await waitForHandleResolved(pending.approval);
    const result = await nox.publicDecrypt(pending.approval);
    return {
      approved: result.value as boolean,
      proof: result.decryptionProof,
    };
  };

  const withdraw = async (who: Actor, proof: Hex) =>
    publicClient.waitForTransactionReceipt({
      hash: await pool.write.withdrawCollateral([proof], {
        account: who.wallet.account!,
      }),
    });

  const requestHealth = async (user: Hex) => {
    const receipt = await publicClient.waitForTransactionReceipt({
      hash: await pool.write.requestHealthCheck([user]),
    });
    const [event] = parseEventLogs({
      abi: pool.abi,
      eventName: "HealthCheckRequested",
      logs: receipt.logs,
    }) as unknown as Array<{ args: { flag: Hex } }>;
    const handle = event!.args.flag;
    await waitForHandleResolved(handle);
    const result = await nox.publicDecrypt(handle);
    return {
      healthy: result.value as boolean,
      proof: result.decryptionProof,
    };
  };

  const discloseDistressed = async (user: Hex, flagProof: Hex) => {
    const receipt = await publicClient.waitForTransactionReceipt({
      hash: await pool.write.discloseDistressedDebt([user, flagProof]),
    });
    const [event] = parseEventLogs({
      abi: pool.abi,
      eventName: "DebtDisclosed",
      logs: receipt.logs,
    }) as unknown as Array<{ args: { handle: Hex } }>;
    const handle = event!.args.handle;
    const result = await publicValueAndProof(handle);
    return { scaledDebt: result.value, proof: result.proof };
  };

  const liquidate = async (
    user: Hex,
    flagProof: Hex,
    debtProof: Hex,
    amount: bigint,
  ) => {
    await publicClient.waitForTransactionReceipt({
      hash: await usdc.write.mint([relayer.address, amount]),
    });
    await publicClient.waitForTransactionReceipt({
      hash: await usdc.write.approve([pool.address, amount], {
        account: relayer.wallet.account!,
      }),
    });
    return publicClient.waitForTransactionReceipt({
      hash: await pool.write.liquidate([user, flagProof, debtProof], {
        account: relayer.wallet.account!,
      }),
    });
  };

  return {
    viem,
    networkHelpers,
    publicClient,
    actors,
    operator,
    providerA,
    providerB,
    relayer,
    weth,
    usdc,
    aavePool,
    oracle,
    pool,
    deployWith,
    deposit,
    setLimit,
    submitAction,
    decrypt,
    positionHandles,
    pendingHandles,
    closeEpoch,
    settleEpoch,
    settleEpochDetailed,
    finalizePosition,
    finalizeCanceledPosition,
    matureBorrow,
    fundBootstrap,
    readBootstrap,
    claimReward,
    transferClaimable,
    publicValueAndProof,
    requestWithdrawal,
    withdraw,
    requestHealth,
    discloseDistressed,
    liquidate,
  };
}
