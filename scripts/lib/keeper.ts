import type { Address } from "viem";

export const KEEPER_HEALTH_HEADERS = Object.freeze({
  "access-control-allow-origin": "*",
  "cache-control": "no-store",
  "content-type": "application/json",
});

export type KeeperEvent =
  | { kind: "action"; epoch: bigint; user: Address }
  | { kind: "finalized"; epoch: bigint; user: Address }
  | { kind: "canceledFinalized"; epoch: bigint; user: Address };

export type IndexedEpoch = {
  users: Set<Address>;
  finalized: Set<Address>;
};

export type KeeperIndex = {
  nextBlock: bigint;
  epochs: Map<bigint, IndexedEpoch>;
};

export type EpochSnapshot = {
  closed: boolean;
  settled: boolean;
  canceled: boolean;
  participants: bigint;
  endsAt: bigint;
};

export type EpochAction = "none" | "close" | "settle" | "cancel" | "finalize";
export type TransitionResult = "applied" | "converged";

export type KeeperAdapter = {
  scan(fromBlock: bigint): Promise<{ toBlock: bigint; events: KeeperEvent[] }>;
  now(): Promise<bigint>;
  settlementTimeout(): Promise<bigint>;
  readEpoch(epoch: bigint): Promise<EpochSnapshot>;
  close(epoch: bigint): Promise<TransitionResult>;
  settle(epoch: bigint): Promise<TransitionResult>;
  cancel(epoch: bigint): Promise<TransitionResult>;
  finalize(
    epoch: bigint,
    user: Address,
    canceled: boolean,
  ): Promise<TransitionResult>;
};

export type KeeperCycleResult = {
  scannedTo: bigint;
  trackedEpochs: number;
  actionableEpochs: number;
  writes: number;
  converged: number;
  errors: string[];
};

export function createKeeperIndex(deploymentBlock: bigint): KeeperIndex {
  return { nextBlock: deploymentBlock, epochs: new Map() };
}

export function confirmedBlockNumber(
  latestBlock: bigint,
  confirmations: bigint,
): bigint | undefined {
  if (confirmations === 0n) throw new Error("confirmations must be greater than zero");
  if (latestBlock + 1n < confirmations) return undefined;
  return latestBlock - (confirmations - 1n);
}

function epochEntry(index: KeeperIndex, epoch: bigint): IndexedEpoch {
  let entry = index.epochs.get(epoch);
  if (!entry) {
    entry = { users: new Set(), finalized: new Set() };
    index.epochs.set(epoch, entry);
  }
  return entry;
}

export function applyKeeperEvents(index: KeeperIndex, events: KeeperEvent[]): void {
  for (const event of events) {
    const entry = epochEntry(index, event.epoch);
    if (event.kind === "action") entry.users.add(event.user);
    else entry.finalized.add(event.user);
  }
}

export function pendingUsers(index: KeeperIndex, epoch: bigint): Address[] {
  const entry = index.epochs.get(epoch);
  if (!entry) return [];
  return [...entry.users]
    .filter((user) => !entry.finalized.has(user))
    .sort((left, right) => left.localeCompare(right));
}

export function decideEpochAction(
  state: EpochSnapshot,
  now: bigint,
  timeout: bigint,
): EpochAction {
  if (state.participants === 0n) return "none";
  if (state.settled || state.canceled) return "finalize";
  if (now >= state.endsAt + timeout) return "cancel";
  if (now < state.endsAt) return "none";
  return state.closed ? "settle" : "close";
}

export async function runKeeperCycle(
  adapter: KeeperAdapter,
  index: KeeperIndex,
): Promise<KeeperCycleResult> {
  const scan = await adapter.scan(index.nextBlock);
  applyKeeperEvents(index, scan.events);
  index.nextBlock = scan.toBlock + 1n;

  const [now, timeout] = await Promise.all([
    adapter.now(),
    adapter.settlementTimeout(),
  ]);
  const result: KeeperCycleResult = {
    scannedTo: scan.toBlock,
    trackedEpochs: index.epochs.size,
    actionableEpochs: 0,
    writes: 0,
    converged: 0,
    errors: [],
  };

  const epochs = [...index.epochs.keys()].sort((left, right) =>
    left < right ? -1 : left > right ? 1 : 0,
  );
  for (const epoch of epochs) {
    try {
      let state = await adapter.readEpoch(epoch);
      for (let transitions = 0; transitions < 3; transitions += 1) {
        const action = decideEpochAction(state, now, timeout);
        if (action === "none") break;
        if (action === "finalize") {
          for (const user of pendingUsers(index, epoch)) {
            try {
              const applied = await adapter.finalize(
                epoch,
                user,
                state.canceled,
              );
              if (applied === "applied") result.writes += 1;
              else result.converged += 1;
              epochEntry(index, epoch).finalized.add(user);
            } catch (error) {
              const message = error instanceof Error ? error.message : String(error);
              result.errors.push(`epoch ${epoch}, user ${user}: ${message}`);
            }
          }
          break;
        }

        const applied = await adapter[action](epoch);
        if (applied === "applied") result.writes += 1;
        else result.converged += 1;
        state = await adapter.readEpoch(epoch);
      }
      const remaining = decideEpochAction(
        await adapter.readEpoch(epoch),
        now,
        timeout,
      );
      if (
        remaining !== "none" &&
        (remaining !== "finalize" || pendingUsers(index, epoch).length > 0)
      ) {
        result.actionableEpochs += 1;
      } else if (
        remaining === "finalize" &&
        pendingUsers(index, epoch).length === 0
      ) {
        index.epochs.delete(epoch);
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      result.errors.push(`epoch ${epoch}: ${message}`);
    }
  }
  result.trackedEpochs = index.epochs.size;
  return result;
}

export function evaluateHealth(input: {
  nowMs: number;
  lastCycleCompletedAtMs?: number;
  intervalMs: number;
  lastError?: string;
  rpcHealthy: boolean;
}): { healthy: boolean; reason: string } {
  if (!input.rpcHealthy) return { healthy: false, reason: "rpc unavailable" };
  if (input.lastError) return { healthy: false, reason: input.lastError };
  if (
    input.lastCycleCompletedAtMs === undefined ||
    input.nowMs - input.lastCycleCompletedAtMs > input.intervalMs * 3
  ) {
    return { healthy: false, reason: "keeper cycle stale" };
  }
  return { healthy: true, reason: "ok" };
}

export function detectUnexpectedDebtReduction(
  previousDebt: bigint,
  currentDebt: bigint,
  explainedReduction: bigint,
  tolerance = 10n,
): string | undefined {
  if (currentDebt >= previousDebt) return undefined;
  const observedReduction = previousDebt - currentDebt;
  const unexplained =
    observedReduction > explainedReduction
      ? observedReduction - explainedReduction
      : 0n;
  if (unexplained <= tolerance) return undefined;
  return (
    `unexplained aggregate Aave debt reduction: ${unexplained} base units ` +
    `(observed ${observedReduction}, explained ${explainedReduction})`
  );
}
