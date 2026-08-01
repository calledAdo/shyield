import { createPublicClient, createWalletClient, custom, http, type Address } from "viem";
import { sepolia } from "viem/chains";
import { createViemHandleClient } from "@iexec-nox/handle";
import { CONFIG } from "../config.js";
import type { Eip1193Provider } from "./eip1193.js";

export const publicClient = createPublicClient({ chain: sepolia, transport: http(CONFIG.rpcUrl) });

type HandleFactory = typeof createViemHandleClient;

export async function connectProvider(
  provider: Eip1193Provider,
  walletName: string,
  createHandle: HandleFactory = createViemHandleClient,
) {
  const [account] = await provider.request({ method: "eth_requestAccounts" }) as Address[];
  if (!account) throw new Error("The wallet did not return an account.");
  const chainHex = await provider.request({ method: "eth_chainId" }) as string;
  if (Number.parseInt(chainHex, 16) !== sepolia.id) {
    await provider.request({
      method: "wallet_switchEthereumChain",
      params: [{ chainId: "0xaa36a7" }],
    });
  }
  const walletClient = createWalletClient({ account, chain: sepolia, transport: custom(provider) });
  const handleClient = await createHandle(walletClient);
  return { account, walletClient, handleClient, provider, walletName };
}

export async function connectInjected() {
  if (!window.ethereum) throw new Error("No injected Ethereum wallet was found.");
  return connectProvider(window.ethereum, "Browser wallet");
}

export type ConnectedWallet = Awaited<ReturnType<typeof connectProvider>>;
