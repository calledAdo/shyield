import { getAddress, parseAbiItem, parseEventLogs, type Address, type Hex, type Log } from "viem";
import { SHIELDED_CREDIT_POOL_ABI } from "./abis.js";
import { publicClient } from "./clients.js";
import type { PoolRef } from "./pools.js";

export const ACTION_SUBMITTED = parseAbiItem("event ActionSubmitted(address indexed user, uint256 indexed epoch)");
export const POSITION_FINALIZED = parseAbiItem("event PositionFinalized(address indexed user, uint256 indexed epoch)");
export const CANCELED_POSITION_FINALIZED = parseAbiItem("event CanceledPositionFinalized(address indexed user, uint256 indexed epoch)");
export const CREDIT_LIMIT_SET = parseAbiItem("event CreditLimitSet(address indexed borrower, address indexed riskManager, bytes32 handle)");
export const CREDIT_LIMIT_REVOKED = parseAbiItem("event CreditLimitRevoked(address indexed borrower, address indexed riskManager)");

export function claimHandleFromLogs(
  logs: readonly Log[],
  expectedOwner: Address,
  poolAddress: Address,
): Hex {
  const events = parseEventLogs({
    abi: SHIELDED_CREDIT_POOL_ABI,
    logs: [...logs],
    eventName: "ClaimRequested",
    strict: true,
  });
  const event = events.find((item) => item.address
    && getAddress(item.address) === getAddress(poolAddress)
    && getAddress(item.args.user) === getAddress(expectedOwner));
  const handle = event?.args.handle;
  if (!handle) throw new Error("Claim request confirmed without a payout event.");
  return handle;
}

export function actionEpochFromLogs(
  logs: readonly Log[],
  expectedUser: Address,
  poolAddress: Address,
): bigint | undefined {
  const events = parseEventLogs({
    abi: SHIELDED_CREDIT_POOL_ABI,
    logs: [...logs],
    eventName: "ActionSubmitted",
    strict: true,
  });
  return events.find((item) => item.address
    && getAddress(item.address) === getAddress(poolAddress)
    && getAddress(item.args.user) === getAddress(expectedUser))?.args.epoch;
}

export async function epochActionCount(pool: PoolRef, epoch: bigint): Promise<number> {
  const logs = await publicClient.getLogs({
    address: pool.address,
    event: ACTION_SUBMITTED,
    args: { epoch },
    fromBlock: pool.deploymentBlock,
    toBlock: "latest",
  });
  return logs.length;
}

export async function recentMandateActivity(pool: PoolRef) {
  const [issued, revoked] = await Promise.all([
    publicClient.getLogs({ address: pool.address, event: CREDIT_LIMIT_SET, fromBlock: pool.deploymentBlock, toBlock: "latest" }),
    publicClient.getLogs({ address: pool.address, event: CREDIT_LIMIT_REVOKED, fromBlock: pool.deploymentBlock, toBlock: "latest" }),
  ]);
  return [
    ...issued.map((log) => ({ kind: "Issued" as const, borrower: log.args.borrower, blockNumber: log.blockNumber })),
    ...revoked.map((log) => ({ kind: "Revoked" as const, borrower: log.args.borrower, blockNumber: log.blockNumber })),
  ].filter((item): item is { kind: "Issued" | "Revoked"; borrower: Address; blockNumber: bigint } => Boolean(item.borrower))
    .sort((a, b) => a.blockNumber < b.blockNumber ? 1 : -1)
    .slice(0, 8);
}
