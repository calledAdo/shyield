import type { Hash } from "viem";
import { type ActivityScope, ActivityStore } from "./activity-store.js";
import type { PendingAction, PendingActionStatus } from "./pending-action.js";
import type { EpochStatus } from "./types.js";

export interface ActivityRecoveryReader {
  submittedActionEpoch(hash: Hash): Promise<bigint | undefined>;
  epochEndsAt(epoch: bigint): Promise<bigint>;
  epochStatus(epoch: bigint): Promise<EpochStatus>;
  actionFinalization(epoch: bigint): Promise<"completed" | "canceled" | undefined>;
}

function recoveredStatus(
  finalization: "completed" | "canceled" | undefined,
  epoch: EpochStatus,
  endsAt: bigint,
  now: number,
): PendingActionStatus {
  if (finalization === "completed") return "complete";
  if (finalization === "canceled" || epoch.canceled) return "canceled";
  if (epoch.settled) return "finalizing";
  if (epoch.closed) return "settling";
  if (BigInt(Math.floor(now / 1_000)) >= endsAt) return "processing";
  return "queued";
}

export class ActivityReconciler {
  private active = true;
  private inFlight?: Promise<void>;

  constructor(
    private readonly store: ActivityStore,
    private readonly scope: ActivityScope,
    private readonly protocol: ActivityRecoveryReader,
    private readonly now: () => number = Date.now,
  ) {}

  reconcile(): Promise<void> {
    if (!this.active) return Promise.resolve();
    if (!this.inFlight) {
      this.inFlight = this.run().finally(() => { this.inFlight = undefined; });
    }
    return this.inFlight;
  }

  stop(): void { this.active = false; }

  private async run(): Promise<void> {
    await Promise.all(this.store.unresolved(this.scope).map(async (record) => {
      try {
        const epoch = await this.protocol.submittedActionEpoch(record.hash);
        if (epoch === undefined) return;
        const [endsAt, epochState, finalization] = await Promise.all([
          this.protocol.epochEndsAt(epoch),
          this.protocol.epochStatus(epoch),
          this.protocol.actionFinalization(epoch),
        ]);
        if (!this.active) return;
        const pending: PendingAction = {
          version: 2,
          chainId: this.scope.chainId,
          pool: this.scope.pool,
          account: this.scope.account,
          kind: record.kind as "borrow" | "repay",
          epoch,
          endsAt,
          hash: record.hash,
          status: recoveredStatus(finalization, epochState, endsAt, this.now()),
          createdAt: record.createdAt,
        };
        this.store.reconcilePending(this.scope, pending);
      } catch {
        // Each record remains eligible for the next refresh if its public RPC reads fail.
      }
    }));
  }
}
