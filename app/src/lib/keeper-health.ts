import { CONFIG } from "../config.js";

interface HealthResponse {
  ok: boolean;
  json(): Promise<unknown>;
}

interface KeeperHealthOptions {
  fetcher?(url: string, init: RequestInit): Promise<HealthResponse>;
  sleep?(delayMs: number): Promise<void>;
  setInterval?(callback: () => void, delayMs: number): unknown;
  clearInterval?(handle: unknown): void;
  maxAttempts?: number;
  retryDelayMs?: number;
  wakeIntervalMs?: number;
}

const defaultSleep = (delayMs: number) => new Promise<void>((resolve) => setTimeout(resolve, delayMs));

export class KeeperHealthClient {
  private readonly fetcher: NonNullable<KeeperHealthOptions["fetcher"]>;
  private readonly sleep: NonNullable<KeeperHealthOptions["sleep"]>;
  private readonly setInterval: NonNullable<KeeperHealthOptions["setInterval"]>;
  private readonly clearInterval: NonNullable<KeeperHealthOptions["clearInterval"]>;
  private readonly maxAttempts: number;
  private readonly retryDelayMs: number;
  private readonly wakeIntervalMs: number;
  private inFlight?: Promise<void>;
  private interval?: unknown;

  constructor(private readonly url?: string, options: KeeperHealthOptions = {}) {
    this.fetcher = options.fetcher ?? ((input, init) => fetch(input, init));
    this.sleep = options.sleep ?? defaultSleep;
    this.setInterval = options.setInterval ?? ((callback, delay) => globalThis.setInterval(callback, delay));
    this.clearInterval = options.clearInterval ?? ((handle) => globalThis.clearInterval(handle as ReturnType<typeof setInterval>));
    this.maxAttempts = options.maxAttempts ?? 20;
    this.retryDelayMs = options.retryDelayMs ?? 5_000;
    this.wakeIntervalMs = options.wakeIntervalMs ?? 10 * 60_000;
  }

  ensureReady(): Promise<void> {
    if (!this.url) return Promise.resolve();
    if (!this.inFlight) this.inFlight = this.check().finally(() => { this.inFlight = undefined; });
    return this.inFlight;
  }

  start(): () => void {
    if (!this.url) return () => {};
    this.wake();
    if (this.interval === undefined) {
      this.interval = this.setInterval(() => this.wake(), this.wakeIntervalMs);
    }
    return () => {
      if (this.interval !== undefined) this.clearInterval(this.interval);
      this.interval = undefined;
    };
  }

  private wake(): void { void this.ensureReady().catch(() => {}); }

  private async check(): Promise<void> {
    for (let attempt = 0; attempt < this.maxAttempts; attempt += 1) {
      try {
        const response = await this.fetcher(this.url!, { cache: "no-store" });
        const payload = await response.json() as { status?: unknown };
        if (response.ok && payload?.status === "ok") return;
      } catch {
        // A sleeping Render service can initially return a loading page or a CORS/network error.
      }
      if (attempt + 1 < this.maxAttempts) await this.sleep(this.retryDelayMs);
    }
    throw new Error("Settlement service is still starting. Try again in a moment.");
  }
}

export const keeperHealth = new KeeperHealthClient(CONFIG.keeperHealthUrl);
