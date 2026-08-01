import { createServer } from "node:http";
import {
  createPublicClient,
  createWalletClient,
  http,
  type Address,
  type Hex,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { sepolia } from "viem/chains";
import { createViemHandleClient } from "@iexec-nox/handle";
import { ASSETS } from "../config/addresses.js";
import {
  loadPoolLocation,
  parsePort,
  parsePositiveInteger,
  parsePrivateKey,
  parseTimerMs,
  DEFAULT_SEPOLIA_RPC_URL,
} from "./lib/config.js";
import {
  createKeeperIndex,
  confirmedBlockNumber,
  detectUnexpectedDebtReduction,
  evaluateHealth,
  runKeeperCycle,
  type EpochSnapshot,
  type KeeperAdapter,
  type KeeperEvent,
  type TransitionResult,
} from "./lib/keeper.js";
import { ERC20_ABI, POOL_ABI, makeSender, poll } from "./lib/pool.js";

const EXPECTED_CHAIN_ID = 11155111;

type RuntimeState = {
  startedAtMs: number;
  lastCycleStartedAtMs?: number;
  lastCycleCompletedAtMs?: number;
  lastSuccessfulWriteAtMs?: number;
  lastError?: string;
  rpcHealthy: boolean;
  latestBlock?: bigint;
  scannedTo?: bigint;
  trackedEpochs: number;
  actionableEpochs: number;
  writes: number;
  converged: number;
  publicExposure?: {
    aaveCollateralWeth: bigint;
    aaveVariableDebtUsdc: bigint;
    looseUsdc: bigint;
  };
  debtAlert?: string;
  explainedDebtReduction?: bigint;
};

const toJson = (value: unknown) =>
  JSON.stringify(
    value,
    (_key, item) => (typeof item === "bigint" ? item.toString() : item),
    2,
  );

async function main() {
  const rpcUrl = process.env.SEPOLIA_RPC_URL ?? DEFAULT_SEPOLIA_RPC_URL;
  const privateKey = parsePrivateKey(process.env.PRIVATE_KEY);
  const { address: pool, deploymentBlock } = await loadPoolLocation();
  const intervalMs = parseTimerMs(
    process.env.KEEPER_INTERVAL_MS ?? "15000",
    "KEEPER_INTERVAL_MS",
  );
  const scanChunk = parsePositiveInteger(
    process.env.KEEPER_SCAN_CHUNK ?? "5000",
    "KEEPER_SCAN_CHUNK",
  );
  const confirmations = parsePositiveInteger(
    process.env.KEEPER_CONFIRMATIONS ?? "3",
    "KEEPER_CONFIRMATIONS",
  );
  if (confirmations > 64n) {
    throw new Error("KEEPER_CONFIRMATIONS must not exceed 64");
  }
  const once = process.env.KEEPER_ONCE === "1";
  const account = privateKeyToAccount(privateKey);
  const publicClient = createPublicClient({ chain: sepolia, transport: http(rpcUrl) });
  const walletClient = createWalletClient({
    account,
    chain: sepolia,
    transport: http(rpcUrl),
  });
  const nox = await createViemHandleClient(walletClient);
  const send = makeSender(publicClient, walletClient, {
    confirmations: Number(confirmations),
  });
  const chainId = await publicClient.getChainId();
  if (chainId !== EXPECTED_CHAIN_ID) {
    throw new Error(`Keeper requires Sepolia chain ${EXPECTED_CHAIN_ID}; RPC returned ${chainId}`);
  }
  const poolCode = await publicClient.getCode({ address: pool });
  if (poolCode === undefined || poolCode === "0x") {
    throw new Error(`No contract bytecode found at POOL_ADDRESS ${pool}`);
  }

  const index = createKeeperIndex(deploymentBlock);
  let cycleExplainedDebtReduction = 0n;
  let confirmedDebt: bigint | undefined;
  const runtime: RuntimeState = {
    startedAtMs: Date.now(),
    rpcHealthy: true,
    trackedEpochs: 0,
    actionableEpochs: 0,
    writes: 0,
    converged: 0,
  };

  const readEpoch = async (epoch: bigint): Promise<EpochSnapshot> => {
    const [status, endsAt] = await Promise.all([
      publicClient.readContract({
        address: pool,
        abi: POOL_ABI,
        functionName: "epochStatus",
        args: [epoch],
      }),
      publicClient.readContract({
        address: pool,
        abi: POOL_ABI,
        functionName: "epochEndsAt",
        args: [epoch],
      }),
    ]);
    const [closed, settled, canceled, participants] = status as [
      boolean,
      boolean,
      boolean,
      bigint,
    ];
    return { closed, settled, canceled, participants, endsAt: endsAt as bigint };
  };

  const transition = async (
    label: string,
    epoch: bigint,
    write: () => Promise<unknown>,
    converged: (state: EpochSnapshot) => boolean,
  ): Promise<TransitionResult> => {
    try {
      await write();
      runtime.lastSuccessfulWriteAtMs = Date.now();
      console.log(`[keeper] ${label} epoch ${epoch}`);
      return "applied";
    } catch (error) {
      const state = await readEpoch(epoch);
      if (converged(state)) {
        console.log(`[keeper] ${label} epoch ${epoch} completed by another keeper`);
        return "converged";
      }
      throw error;
    }
  };

  const wasFinalized = async (
    epoch: bigint,
    user: Address,
    canceled: boolean,
  ) => {
    const eventName = canceled
      ? "CanceledPositionFinalized"
      : "PositionFinalized";
    const latest = await publicClient.getBlockNumber();
    const confirmed = confirmedBlockNumber(latest, confirmations);
    if (confirmed === undefined) return false;
    const logs = await publicClient.getContractEvents({
      address: pool,
      abi: POOL_ABI,
      eventName,
      args: { user, epoch },
      fromBlock: runtime.scannedTo ?? deploymentBlock,
      toBlock: confirmed,
      strict: true,
    } as never);
    return logs.length > 0;
  };

  const scan = async (fromBlock: bigint) => {
    const latest = await publicClient.getBlockNumber();
    runtime.latestBlock = latest;
    const confirmed = confirmedBlockNumber(latest, confirmations);
    if (confirmed === undefined || fromBlock > confirmed) {
      return { toBlock: fromBlock - 1n, events: [] };
    }

    const events: KeeperEvent[] = [];
    for (let start = fromBlock; start <= confirmed; start += scanChunk) {
      const end =
        start + scanChunk - 1n < confirmed
          ? start + scanChunk - 1n
          : confirmed;
      const [actions, finalized, canceledFinalized, settlements, liquidations] = await Promise.all([
        publicClient.getContractEvents({
          address: pool,
          abi: POOL_ABI,
          eventName: "ActionSubmitted",
          fromBlock: start,
          toBlock: end,
          strict: true,
        } as never),
        publicClient.getContractEvents({
          address: pool,
          abi: POOL_ABI,
          eventName: "PositionFinalized",
          fromBlock: start,
          toBlock: end,
          strict: true,
        } as never),
        publicClient.getContractEvents({
          address: pool,
          abi: POOL_ABI,
          eventName: "CanceledPositionFinalized",
          fromBlock: start,
          toBlock: end,
          strict: true,
        } as never),
        publicClient.getContractEvents({
          address: pool,
          abi: POOL_ABI,
          eventName: "EpochSettled",
          fromBlock: start,
          toBlock: end,
          strict: true,
        } as never),
        publicClient.getContractEvents({
          address: pool,
          abi: POOL_ABI,
          eventName: "Liquidated",
          fromBlock: start,
          toBlock: end,
          strict: true,
        } as never),
      ]);
      for (const log of actions) {
        const { args } = log as unknown as {
          args: { user: Address; epoch: bigint };
        };
        events.push({ kind: "action", ...args });
      }
      for (const log of finalized) {
        const { args } = log as unknown as {
          args: { user: Address; epoch: bigint };
        };
        events.push({ kind: "finalized", ...args });
      }
      for (const log of canceledFinalized) {
        const { args } = log as unknown as {
          args: { user: Address; epoch: bigint };
        };
        events.push({ kind: "canceledFinalized", ...args });
      }
      for (const log of settlements) {
        const { args } = log as unknown as {
          args: { negativeNet: bigint };
        };
        cycleExplainedDebtReduction += args.negativeNet;
      }
      for (const log of liquidations) {
        const { args } = log as unknown as {
          args: { debtRepaid: bigint };
        };
        cycleExplainedDebtReduction += args.debtRepaid;
      }
    }
    return { toBlock: confirmed, events };
  };

  const adapter: KeeperAdapter = {
    scan,
    now: async () => (await publicClient.getBlock({ blockTag: "latest" })).timestamp,
    settlementTimeout: async () =>
      (await publicClient.readContract({
        address: pool,
        abi: POOL_ABI,
        functionName: "settlementTimeout",
      })) as bigint,
    readEpoch,
    close: (epoch) =>
      transition(
        "closed",
        epoch,
        () =>
          send({
            address: pool,
            abi: POOL_ABI,
            functionName: "closeEpoch",
            args: [epoch],
          }),
        (state) => state.closed || state.settled || state.canceled,
      ),
    settle: async (epoch) => {
      const [state, timeout, latest] = await Promise.all([
        readEpoch(epoch),
        publicClient.readContract({
          address: pool,
          abi: POOL_ABI,
          functionName: "settlementTimeout",
        }) as Promise<bigint>,
        publicClient.getBlock({ blockTag: "latest" }),
      ]);
      const deadline = state.endsAt + timeout;
      if (latest.timestamp >= deadline) {
        throw new Error(`settlement timeout reached for epoch ${epoch}`);
      }
      const remainingMs = (deadline - latest.timestamp) * 1_000n;
      const decryptionTimeoutMs = Number(
        remainingMs < 120_000n ? remainingMs : 120_000n,
      );
      const [positiveHandle, negativeHandle] = (await publicClient.readContract({
        address: pool,
        abi: POOL_ABI,
        functionName: "epochNetHandles",
        args: [epoch],
      })) as [Hex, Hex];
      const [positive, negative] = await Promise.all([
        poll(() => nox.publicDecrypt(positiveHandle), decryptionTimeoutMs),
        poll(() => nox.publicDecrypt(negativeHandle), decryptionTimeoutMs),
      ]);
      if ((await publicClient.getBlock({ blockTag: "latest" })).timestamp >= deadline) {
        throw new Error(`settlement timeout reached while decrypting epoch ${epoch}`);
      }
      return transition(
        "settled",
        epoch,
        () =>
          send({
            address: pool,
            abi: POOL_ABI,
            functionName: "settleEpoch",
            args: [epoch, positive.decryptionProof, negative.decryptionProof],
          }),
        (state) => state.settled || state.canceled,
      );
    },
    cancel: (epoch) =>
      transition(
        "canceled",
        epoch,
        () =>
          send({
            address: pool,
            abi: POOL_ABI,
            functionName: "cancelEpoch",
            args: [epoch],
          }),
        (state) => state.canceled || state.settled,
      ),
    finalize: async (epoch, user, canceled) => {
      const functionName = canceled
        ? "finalizeCanceledPosition"
        : "finalizeEpochPosition";
      try {
        await send({
          address: pool,
          abi: POOL_ABI,
          functionName,
          args: [epoch, user],
        });
        runtime.lastSuccessfulWriteAtMs = Date.now();
        console.log(`[keeper] finalized ${user} in epoch ${epoch}`);
        return "applied";
      } catch (error) {
        if (await wasFinalized(epoch, user, canceled)) return "converged";
        throw error;
      }
    },
  };

  const readExposure = async (blockNumber?: bigint) => {
    const block = blockNumber === undefined ? {} : { blockNumber };
    const [aaveCollateralWeth, aaveVariableDebtUsdc, looseUsdc] = await Promise.all([
      publicClient.readContract({
        address: ASSETS.WETH.aToken,
        abi: ERC20_ABI,
        functionName: "balanceOf",
        args: [pool],
        ...block,
      }),
      publicClient.readContract({
        address: ASSETS.USDC.variableDebtToken,
        abi: ERC20_ABI,
        functionName: "balanceOf",
        args: [pool],
        ...block,
      }),
      publicClient.readContract({
        address: ASSETS.USDC.underlying,
        abi: ERC20_ABI,
        functionName: "balanceOf",
        args: [pool],
        ...block,
      }),
    ]);
    return {
      aaveCollateralWeth,
      aaveVariableDebtUsdc,
      looseUsdc,
    };
  };

  const cycle = async () => {
    runtime.lastCycleStartedAtMs = Date.now();
    cycleExplainedDebtReduction = 0n;
    try {
      const result = await runKeeperCycle(adapter, index);
      const confirmedExposure = await readExposure(result.scannedTo);
      if (confirmedDebt !== undefined) {
        runtime.debtAlert ??= detectUnexpectedDebtReduction(
          confirmedDebt,
          confirmedExposure.aaveVariableDebtUsdc,
          cycleExplainedDebtReduction,
        );
      }
      confirmedDebt = confirmedExposure.aaveVariableDebtUsdc;
      runtime.explainedDebtReduction = cycleExplainedDebtReduction;
      runtime.publicExposure = await readExposure();
      runtime.scannedTo = result.scannedTo;
      runtime.trackedEpochs = result.trackedEpochs;
      runtime.actionableEpochs = result.actionableEpochs;
      runtime.writes += result.writes;
      runtime.converged += result.converged;
      runtime.lastError = result.errors.length > 0 ? result.errors.join("; ") : undefined;
      runtime.rpcHealthy = true;
      runtime.lastCycleCompletedAtMs = Date.now();
      console.log(
        `[keeper] scanned through ${result.scannedTo}; ${result.trackedEpochs} epoch(s), ` +
          `${result.writes} write(s), ${result.converged} race(s)`,
      );
    } catch (error) {
      runtime.rpcHealthy = false;
      runtime.lastError = error instanceof Error ? error.message : String(error);
      runtime.lastCycleCompletedAtMs = Date.now();
      console.error(`[keeper] cycle failed: ${runtime.lastError}`);
    }
  };

  let server: ReturnType<typeof createServer> | undefined;
  if (!once) {
    const port = parsePort(process.env.KEEPER_HEALTH_PORT ?? "8787");
    const host = process.env.KEEPER_HEALTH_HOST ?? "127.0.0.1";
    server = createServer((request, response) => {
      if (request.url !== "/healthz") {
        response.writeHead(404).end("not found\n");
        return;
      }
      const health = evaluateHealth({
        nowMs: Date.now(),
        lastCycleCompletedAtMs: runtime.lastCycleCompletedAtMs,
        intervalMs,
        lastError: runtime.lastError ?? runtime.debtAlert,
        rpcHealthy: runtime.rpcHealthy,
      });
      response.writeHead(health.healthy ? 200 : 503, {
        "content-type": "application/json",
      });
      response.end(
        `${toJson({
          status: health.healthy ? "ok" : "degraded",
          reason: health.reason,
          chainId,
          pool,
          keeper: account.address,
          deploymentBlock,
          uptimeSeconds: Math.floor((Date.now() - runtime.startedAtMs) / 1_000),
          ...runtime,
        })}\n`,
      );
    });
    await new Promise<void>((resolve, reject) => {
      server!.once("error", reject);
      server!.listen(port, host, () => resolve());
    });
    console.log(`[keeper] health endpoint http://${host}:${port}/healthz`);
  }

  console.log(
    `[keeper] ${account.address} watching ${pool} from block ${deploymentBlock}`,
  );
  await cycle();
  if (once) {
    if (runtime.lastError) process.exitCode = 1;
    return;
  }

  const stop = () => {
    server?.close();
    process.exit(0);
  };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  for (;;) {
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
    await cycle();
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
