import { sepolia } from "viem/chains";
import { CONFIG } from "../config.js";
import type { Eip1193Provider } from "./eip1193.js";

interface WalletConnectProvider extends Eip1193Provider {
  connect(): Promise<void>;
}

interface WalletConnectOptions {
  projectId: string;
  metadata: {
    name: string;
    description: string;
    url: string;
    icons: string[];
  };
  optionalChains: [number];
  rpcMap: Record<number, string>;
  showQrModal: boolean;
}

type ProviderInit = (options: WalletConnectOptions) => Promise<WalletConnectProvider>;

async function defaultInit(options: WalletConnectOptions): Promise<WalletConnectProvider> {
  const { EthereumProvider } = await import("@walletconnect/ethereum-provider");
  return EthereumProvider.init(options) as unknown as Promise<WalletConnectProvider>;
}

export async function createWalletConnectProvider(
  projectId = CONFIG.reownProjectId,
  init: ProviderInit = defaultInit,
  origin = window.location.origin,
): Promise<WalletConnectProvider> {
  if (!projectId) throw new Error("WalletConnect is not configured for this deployment.");
  const provider = await init({
    projectId,
    metadata: {
      name: "Shyield",
      description: "Confidential lending for open markets",
      url: origin,
      icons: [new URL("/favicon.svg", origin).href],
    },
    optionalChains: [sepolia.id],
    rpcMap: { [sepolia.id]: CONFIG.rpcUrl },
    showQrModal: true,
  });
  await provider.connect();
  return provider;
}
