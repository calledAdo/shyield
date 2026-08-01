import type { Address } from "viem";

export type WalletBalanceState =
  | { status: "loading" }
  | { status: "ready"; weth: bigint; usdc: bigint }
  | { status: "error" };

export interface WalletBalanceDependencies {
  assets(): Promise<{ weth: Address; usdc: Address }>;
  balance(asset: Address): Promise<bigint>;
}

export class WalletBalanceReader {
  private state: WalletBalanceState = { status: "loading" };
  private assetAddresses?: { weth: Address; usdc: Address };
  private inFlight?: Promise<WalletBalanceState>;

  constructor(private readonly dependencies: WalletBalanceDependencies) {}

  get snapshot(): WalletBalanceState { return this.state; }

  refresh(): Promise<WalletBalanceState> {
    if (this.inFlight) return this.inFlight;
    if (this.state.status !== "ready") this.state = { status: "loading" };
    const operation = this.load();
    this.inFlight = operation;
    void operation.finally(() => {
      if (this.inFlight === operation) this.inFlight = undefined;
    });
    return operation;
  }

  private async load(): Promise<WalletBalanceState> {
    try {
      this.assetAddresses ??= await this.dependencies.assets();
      const [weth, usdc] = await Promise.all([
        this.dependencies.balance(this.assetAddresses.weth),
        this.dependencies.balance(this.assetAddresses.usdc),
      ]);
      this.state = { status: "ready", weth, usdc };
    } catch {
      this.state = { status: "error" };
    }
    return this.state;
  }
}
