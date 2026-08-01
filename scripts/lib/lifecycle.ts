import {
  parseEventLogs,
  type Address,
  type Hex,
  type PublicClient,
  type TransactionReceipt,
} from "viem";
import { POOL_ABI, ZERO_HANDLE, poll } from "./pool.js";

export type HandleClient = {
  encryptInput(
    value: bigint | boolean,
    type: "uint256" | "bool",
    contract: Address,
  ): Promise<{ handle: Hex; handleProof: Hex }>;
  decrypt(handle: Hex): Promise<{ value: unknown }>;
  publicDecrypt(handle: Hex): Promise<{ value: unknown; decryptionProof: Hex }>;
};

export type ContractSender = (params: {
  address: Address;
  abi: typeof POOL_ABI;
  functionName: string;
  args?: readonly unknown[];
}) => Promise<TransactionReceipt>;

export async function decryptUint(client: HandleClient, handle: Hex): Promise<bigint> {
  if (handle === ZERO_HANDLE) return 0n;
  return (await poll(() => client.decrypt(handle))).value as bigint;
}

export async function submitPrivateAction(
  nox: HandleClient,
  send: ContractSender,
  pool: Address,
  amount: bigint,
  isRepayment: boolean,
): Promise<{ epoch: bigint; receipt: TransactionReceipt }> {
  const [encryptedAmount, encryptedDirection] = await Promise.all([
    nox.encryptInput(amount, "uint256", pool),
    nox.encryptInput(isRepayment, "bool", pool),
  ]);
  const receipt = await send({
    address: pool,
    abi: POOL_ABI,
    functionName: "submitAction",
    args: [
      encryptedAmount.handle,
      encryptedAmount.handleProof,
      encryptedDirection.handle,
      encryptedDirection.handleProof,
    ],
  });
  const [event] = parseEventLogs({
    abi: POOL_ABI,
    logs: receipt.logs,
    eventName: "ActionSubmitted",
    strict: true,
  }) as unknown as Array<{ args: { epoch: bigint } }>;
  if (!event) throw new Error("ActionSubmitted event missing from successful receipt");
  return { epoch: event.args.epoch, receipt };
}

export async function waitForEpochEnd(
  publicClient: PublicClient,
  pool: Address,
  epoch: bigint,
): Promise<void> {
  const endsAt = (await publicClient.readContract({
    address: pool,
    abi: POOL_ABI,
    functionName: "epochEndsAt",
    args: [epoch],
  })) as bigint;
  for (;;) {
    const now = (await publicClient.getBlock({ blockTag: "latest" })).timestamp;
    if (now >= endsAt) return;
    const remaining = endsAt - now;
    process.stdout.write(`\rWaiting for the private batch: ${remaining}s `);
    await new Promise((resolve) => setTimeout(resolve, 3_000));
  }
}

export async function settleAndFinalize(
  publicClient: PublicClient,
  nox: HandleClient,
  send: ContractSender,
  pool: Address,
  epoch: bigint,
  user: Address,
  deploymentBlock: bigint,
): Promise<{ positiveNet: bigint; negativeNet: bigint }> {
  await waitForEpochEnd(publicClient, pool, epoch);
  process.stdout.write("\rPrivate batch ended. Closing...             \n");

  let status = (await publicClient.readContract({
    address: pool,
    abi: POOL_ABI,
    functionName: "epochStatus",
    args: [epoch],
  })) as [boolean, boolean, boolean, bigint];
  if (!status[0] && !status[1] && !status[2]) {
    try {
      await send({
        address: pool,
        abi: POOL_ABI,
        functionName: "closeEpoch",
        args: [epoch],
      });
    } catch (error) {
      const raced = (await publicClient.readContract({
        address: pool,
        abi: POOL_ABI,
        functionName: "epochStatus",
        args: [epoch],
      })) as [boolean, boolean, boolean, bigint];
      if (!raced[0] && !raced[1] && !raced[2]) throw error;
    }
  }

  status = (await publicClient.readContract({
    address: pool,
    abi: POOL_ABI,
    functionName: "epochStatus",
    args: [epoch],
  })) as [boolean, boolean, boolean, bigint];
  if (status[2]) throw new Error(`Epoch ${epoch} timed out and was canceled`);
  if (!status[1]) {
    const [positiveHandle, negativeHandle] = (await publicClient.readContract({
      address: pool,
      abi: POOL_ABI,
      functionName: "epochNetHandles",
      args: [epoch],
    })) as [Hex, Hex];
    const [positive, negative] = await Promise.all([
      poll(() => nox.publicDecrypt(positiveHandle)),
      poll(() => nox.publicDecrypt(negativeHandle)),
    ]);
    try {
      await send({
        address: pool,
        abi: POOL_ABI,
        functionName: "settleEpoch",
        args: [epoch, positive.decryptionProof, negative.decryptionProof],
      });
    } catch (error) {
      const raced = (await publicClient.readContract({
        address: pool,
        abi: POOL_ABI,
        functionName: "epochStatus",
        args: [epoch],
      })) as [boolean, boolean, boolean, bigint];
      if (raced[2]) throw new Error(`Epoch ${epoch} timed out and was canceled`);
      if (!raced[1]) throw error;
    }
  }

  const settled = await publicClient.getContractEvents({
    address: pool,
    abi: POOL_ABI,
    eventName: "EpochSettled",
    args: { epoch },
    fromBlock: deploymentBlock,
    toBlock: "latest",
    strict: true,
  } as never);
  const last = settled.at(-1) as unknown as
    | { args: { positiveNet: bigint; negativeNet: bigint } }
    | undefined;
  if (!last) throw new Error(`Epoch ${epoch} has no settlement event`);

  const finalized = await publicClient.getContractEvents({
    address: pool,
    abi: POOL_ABI,
    eventName: "PositionFinalized",
    args: { epoch, user },
    fromBlock: deploymentBlock,
    toBlock: "latest",
    strict: true,
  } as never);
  if (finalized.length === 0) {
    try {
      await send({
        address: pool,
        abi: POOL_ABI,
        functionName: "finalizeEpochPosition",
        args: [epoch, user],
      });
    } catch (error) {
      const raced = await publicClient.getContractEvents({
        address: pool,
        abi: POOL_ABI,
        eventName: "PositionFinalized",
        args: { epoch, user },
        fromBlock: deploymentBlock,
        toBlock: "latest",
        strict: true,
      } as never);
      if (raced.length === 0) throw error;
    }
  }
  return last.args;
}

export async function claimAll(
  publicClient: PublicClient,
  nox: HandleClient,
  send: ContractSender,
  pool: Address,
  user: Address,
  deploymentBlock: bigint,
): Promise<bigint> {
  const [requests, finalized] = await Promise.all([
    publicClient.getContractEvents({
      address: pool,
      abi: POOL_ABI,
      eventName: "ClaimRequested",
      args: { user },
      fromBlock: deploymentBlock,
      toBlock: "latest",
      strict: true,
    } as never),
    publicClient.getContractEvents({
      address: pool,
      abi: POOL_ABI,
      eventName: "ClaimFinalized",
      args: { user },
      fromBlock: deploymentBlock,
      toBlock: "latest",
      strict: true,
    } as never),
  ]);
  const requestHandles = requests.map(
    (event) =>
      (event as unknown as { args: { handle: Hex } }).args.handle,
  );
  let claimed = 0n;
  for (const handle of claimRecoveryCandidates(requestHandles, finalized.length)) {
    const pending = await poll(() => nox.publicDecrypt(handle));
    try {
      await send({
        address: pool,
        abi: POOL_ABI,
        functionName: "finalizeClaim",
        args: [handle, pending.decryptionProof],
      });
      claimed += pending.value as bigint;
    } catch (error) {
      if (!isUnknownClaimRequest(error)) throw error;
    }
  }

  const positionHandles = (await publicClient.readContract({
    address: pool,
    abi: POOL_ABI,
    functionName: "privatePositionHandles",
    args: [user],
  })) as [Hex, Hex, Hex, Hex];
  if ((await decryptUint(nox, positionHandles[1])) === 0n) return claimed;

  const receipt = await send({
    address: pool,
    abi: POOL_ABI,
    functionName: "requestClaim",
  });
  const [event] = parseEventLogs({
    abi: POOL_ABI,
    logs: receipt.logs,
    eventName: "ClaimRequested",
    strict: true,
  }) as unknown as Array<{ args: { handle: Hex } }>;
  if (!event) throw new Error("ClaimRequested event missing from successful receipt");
  const result = await poll(() => nox.publicDecrypt(event.args.handle));
  await send({
    address: pool,
    abi: POOL_ABI,
    functionName: "finalizeClaim",
    args: [event.args.handle, result.decryptionProof],
  });
  return claimed + (result.value as bigint);
}

export function claimRecoveryCandidates(
  requestHandles: readonly Hex[],
  finalizedCount: number,
): Hex[] {
  return finalizedCount >= requestHandles.length ? [] : [...requestHandles];
}

function isUnknownClaimRequest(error: unknown): boolean {
  let current: unknown = error;
  for (let depth = 0; depth < 6 && current; depth += 1) {
    const message =
      current instanceof Error ? current.message : String(current);
    if (/unknown\s*claim\s*request/i.test(message)) return true;
    current =
      typeof current === "object" && current !== null && "cause" in current
        ? (current as { cause?: unknown }).cause
        : undefined;
  }
  return false;
}
