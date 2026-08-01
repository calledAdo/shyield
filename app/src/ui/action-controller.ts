import type { Hash } from "viem";

export type ActionPhase = "input" | "preparing" | "wallet" | "confirming" | "complete" | "failed";

export interface ActionStep {
  id: string;
  label: string;
  state: "active" | "complete" | "failed";
  hash?: Hash;
}

export interface ActionSnapshot {
  id: string;
  title: string;
  detail: string;
  phase: ActionPhase;
  hash?: Hash;
  minimized: boolean;
  dismissible: boolean;
  steps?: readonly ActionStep[];
}

export interface ActionHandle {
  readonly id: string;
  preparing(detail: string): void;
  wallet(detail: string): void;
  confirming(hash: Hash, detail: string): void;
  complete(detail: string): void;
  fail(reason: unknown): void;
}

export interface OpenAction {
  title: string;
  detail: string;
}

export type ActionSubscriber = (snapshot: Readonly<ActionSnapshot> | undefined) => void;

const IN_FLIGHT = new Set<ActionPhase>(["preparing", "wallet", "confirming"]);

function errorDetail(reason: unknown): string {
  if (reason instanceof Error && reason.message.trim()) return reason.message;
  if (typeof reason === "string" && reason.trim()) return reason;
  return "The action could not be completed.";
}

export class ActionController extends EventTarget {
  private current: Readonly<ActionSnapshot> | undefined;
  private nextId = 1;

  get snapshot(): Readonly<ActionSnapshot> | undefined {
    return this.current;
  }

  subscribe(subscriber: ActionSubscriber): () => void {
    const listener = () => subscriber(this.current);
    this.addEventListener("change", listener);
    return () => this.removeEventListener("change", listener);
  }

  openForm(input: OpenAction): string {
    if (this.current && this.current.phase !== "input") {
      const message = IN_FLIGHT.has(this.current.phase)
        ? "Another action is already in progress."
        : "Dismiss the current action before starting another.";
      throw new Error(message);
    }
    const id = `action-${this.nextId++}`;
    this.publish({
      id,
      title: input.title,
      detail: input.detail,
      phase: "input",
      minimized: false,
      dismissible: true,
    });
    return id;
  }

  begin(id: string): ActionHandle {
    const mutate = (change: Partial<ActionSnapshot> & Pick<ActionSnapshot, "phase" | "detail">) => {
      if (this.current?.id !== id) return;
      this.publish({ ...this.current, ...change });
    };
    return {
      id,
      preparing: (detail) => mutate({ phase: "preparing", detail, dismissible: false }),
      wallet: (detail) => {
        const previous = (this.current?.steps ?? []).map((step) => step.state === "active" ? { ...step, state: "complete" as const } : step);
        mutate({
          phase: "wallet",
          detail,
          dismissible: false,
          steps: [...previous, { id: `step-${previous.length + 1}`, label: detail, state: "active" }],
        });
      },
      confirming: (hash, detail) => {
        if (!hash) throw new Error("A transaction hash is required before confirmation.");
        const steps = [...(this.current?.steps ?? [])];
        if (steps.length === 0) steps.push({ id: "step-1", label: detail, state: "active", hash });
        else steps[steps.length - 1] = { ...steps[steps.length - 1], hash, state: "active" };
        mutate({ phase: "confirming", detail, hash, dismissible: false, steps });
      },
      complete: (detail) => mutate({
        phase: "complete", detail, dismissible: true,
        steps: this.current?.steps?.map((step) => ({ ...step, state: "complete" })),
      }),
      fail: (reason) => mutate({
        phase: "failed", detail: errorDetail(reason), dismissible: true,
        steps: this.current?.steps?.map((step) => step.state === "active" ? { ...step, state: "failed" } : step),
      }),
    };
  }

  minimize(): boolean {
    if (!this.current?.hash) return false;
    this.publish({ ...this.current, minimized: true });
    return true;
  }

  restore(): void {
    if (!this.current?.minimized) return;
    this.publish({ ...this.current, minimized: false });
  }

  edit(id: string, detail: string): boolean {
    if (this.current?.id !== id || this.current.phase !== "failed" || this.current.hash) return false;
    this.publish({
      id,
      title: this.current.title,
      detail,
      phase: "input",
      minimized: false,
      dismissible: true,
    });
    return true;
  }

  dismiss(): boolean {
    if (!this.current?.dismissible) return false;
    this.clear();
    return true;
  }

  reset(): void {
    this.clear();
  }

  private clear(): void {
    if (!this.current) return;
    this.current = undefined;
    this.dispatchEvent(new Event("change"));
  }

  private publish(snapshot: ActionSnapshot): void {
    this.current = Object.freeze({
      ...snapshot,
      ...(snapshot.steps ? { steps: Object.freeze(snapshot.steps.map((step) => Object.freeze({ ...step }))) } : {}),
    });
    this.dispatchEvent(new Event("change"));
  }
}

export const actionController = new ActionController();
