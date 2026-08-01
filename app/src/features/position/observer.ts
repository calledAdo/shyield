import { getAddress, type Address } from "viem";
import { pendingActionStore, type PendingAction } from "../../lib/pending-action.js";
import type { PrivateHandleSet } from "../../lib/private-account.js";
import type { EpochStatus, PositionSnapshot, PositionState, PrivatePosition } from "../../lib/types.js";

const POLL_MS = 6_000;

export interface PositionProtocolReader {
  position(): Promise<PositionSnapshot>;
  submittedActionEpoch(hash: PendingAction["hash"]): Promise<bigint | undefined>;
  epochStatus(epoch: bigint): Promise<EpochStatus>;
  epochEndsAt(epoch: bigint): Promise<bigint>;
}

export interface PositionPrivateSession {
  readonly unlocked: boolean;
  unlock(handles: PrivateHandleSet): Promise<PrivatePosition>;
  refresh(handles: PrivateHandleSet): Promise<PrivatePosition>;
}

export interface PositionActionStore {
  load(pool: Address, account: Address): PendingAction | undefined;
  save(action: PendingAction): void;
  remove(pool: Address, account: Address): void;
}

export interface PositionVisibility {
  readonly hidden: boolean;
  addEventListener(type: "visibilitychange", listener: EventListener): void;
  removeEventListener(type: "visibilitychange", listener: EventListener): void;
}

export interface PositionTimers {
  setInterval(callback: () => void, delay: number): unknown;
  clearInterval(handle: unknown): void;
}

export interface PositionObserverOptions {
  account: Address;
  pool: Address;
  protocol: PositionProtocolReader;
  privateSession: PositionPrivateSession;
  store?: PositionActionStore;
  visibility?: PositionVisibility;
  timers?: PositionTimers;
  now?: () => number;
}

type PositionListener = (state: PositionState) => void;

const defaultTimers: PositionTimers = {
  setInterval: (callback, delay) => globalThis.setInterval(callback, delay),
  clearInterval: (handle) => globalThis.clearInterval(handle as ReturnType<typeof setInterval>),
};

function freezeState(state: PositionState): PositionState {
  return Object.freeze({
    ...state,
    publicPosition: state.publicPosition ? Object.freeze({ ...state.publicPosition, handles: Object.freeze({ ...state.publicPosition.handles }) }) : undefined,
    privatePosition: state.privatePosition ? Object.freeze({ ...state.privatePosition }) : undefined,
    pendingAction: state.pendingAction ? Object.freeze({ ...state.pendingAction }) : undefined,
  });
}

export class PositionObserver {
  private readonly account: Address;
  private readonly pool: Address;
  private readonly protocol: PositionProtocolReader;
  private readonly privateSession: PositionPrivateSession;
  private readonly store: PositionActionStore;
  private readonly visibility: PositionVisibility;
  private readonly timers: PositionTimers;
  private readonly now: () => number;
  private readonly listeners = new Set<PositionListener>();
  private state = freezeState({ loading: false, refreshDelayed: false });
  private active = false;
  private interval?: unknown;
  private inFlight?: Promise<void>;

  private readonly visibilityChanged = (): void => {
    if (!this.active) return;
    if (this.visibility.hidden) this.stopTimer();
    else { this.startTimer(); void this.refreshNow(); }
  };

  constructor(options: PositionObserverOptions) {
    this.account = options.account;
    this.pool = options.pool;
    this.protocol = options.protocol;
    this.privateSession = options.privateSession;
    this.store = options.store ?? pendingActionStore;
    this.visibility = options.visibility ?? document;
    this.timers = options.timers ?? defaultTimers;
    this.now = options.now ?? Date.now;
  }

  get snapshot(): PositionState { return this.state; }

  subscribe(listener: PositionListener): () => void {
    this.listeners.add(listener);
    listener(this.state);
    return () => this.listeners.delete(listener);
  }

  start(): void {
    if (this.active) return;
    this.active = true;
    this.visibility.addEventListener("visibilitychange", this.visibilityChanged);
    this.publish({ pendingAction: this.store.load(this.pool, this.account) });
    if (!this.visibility.hidden) {
      this.startTimer();
      void this.refreshNow();
    }
  }

  stop(): void {
    if (!this.active) return;
    this.active = false;
    this.stopTimer();
    this.visibility.removeEventListener("visibilitychange", this.visibilityChanged);
    this.publish({ loading: false });
  }

  refreshNow(): Promise<void> {
    if (!this.active || this.visibility.hidden) return Promise.resolve();
    if (!this.inFlight) {
      this.inFlight = this.refresh().finally(() => { this.inFlight = undefined; });
    }
    return this.inFlight;
  }

  async refreshPrivateNow(): Promise<void> {
    const position = this.state.publicPosition;
    if (!position) return this.refreshNow();
    this.publish({ privateAccess: "loading" });
    try {
      const values = this.privateSession.unlocked
        ? await this.privateSession.refresh(position.handles)
        : await this.privateSession.unlock(position.handles);
      this.publish({ privatePosition: values, privateAccess: "ready", refreshDelayed: false });
    } catch {
      this.publish({ privateAccess: "failed" });
    }
  }

  acceptUnlockedPrivate(values: PrivatePosition): void {
    this.publish({ privatePosition: values, privateAccess: "ready" });
  }

  private async refresh(): Promise<void> {
    this.publish({ loading: true });
    try {
      const position = await this.protocol.position();
      if (!this.active || getAddress(position.account) !== getAddress(this.account)) return;
      this.publish({ publicPosition: position, refreshDelayed: false, lastRefreshedAt: this.now() });
      await this.advanceAction(position);
      if (this.state.privateAccess === "failed") {
        // A rejected authorization must stay quiet until the user explicitly retries it.
      } else if (!this.privateSession.unlocked) {
        await this.refreshPrivateNow();
      } else {
        try {
          const values = await this.privateSession.refresh(position.handles);
          this.publish({ privatePosition: values, privateAccess: "ready" });
        } catch { this.publish({ privateAccess: "failed" }); }
      }
      this.publish({ loading: false });
    } catch {
      if (this.active) this.publish({ loading: false, refreshDelayed: true });
    }
  }

  private async advanceAction(position: PositionSnapshot): Promise<void> {
    let pending = this.store.load(this.pool, this.account);
    if (!pending) {
      if (this.state.pendingAction) this.publish({ pendingAction: undefined });
      return;
    }
    try {
      const actualEpoch = await this.protocol.submittedActionEpoch(pending.hash);
      if (actualEpoch !== undefined && actualEpoch !== pending.epoch) {
        pending = { ...pending, epoch: actualEpoch, endsAt: await this.protocol.epochEndsAt(actualEpoch) };
      }
    } catch {
      // Receipt recovery is retried on the next poll; the stored action remains usable meanwhile.
    }
    const status = await this.protocol.epochStatus(pending.epoch);
    let nextStatus = pending.status;
    if (status.canceled) nextStatus = "canceled";
    else if (status.settled && position.pendingPositions === 0n) nextStatus = "complete";
    else if (status.settled) nextStatus = "finalizing";
    else if (status.closed) nextStatus = "settling";
    else if (BigInt(Math.floor(this.now() / 1_000)) >= pending.endsAt) nextStatus = "processing";
    else nextStatus = "queued";
    const next = { ...pending, status: nextStatus };
    this.store.save(next);
    this.publish({ pendingAction: next });
    if (nextStatus === "complete" || nextStatus === "canceled") this.store.remove(this.pool, this.account);
  }

  private startTimer(): void {
    if (this.interval !== undefined) return;
    this.interval = this.timers.setInterval(() => void this.refreshNow(), POLL_MS);
  }

  private stopTimer(): void {
    if (this.interval !== undefined) this.timers.clearInterval(this.interval);
    this.interval = undefined;
  }

  private publish(patch: Partial<PositionState>): void {
    this.state = freezeState({ ...this.state, ...patch });
    this.listeners.forEach((listener) => listener(this.state));
  }
}
