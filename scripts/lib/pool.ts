import {
  encodePacked,
  formatUnits,
  keccak256,
  stringToHex,
  type Abi,
  type Address,
  type Hex,
  type PublicClient,
  type WalletClient,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { sepolia } from "viem/chains";
import poolArtifact from "../../artifacts/contracts/ShieldedCreditPool.sol/ShieldedCreditPool.json" with {
  type: "json",
};
import { ASSETS } from "../../config/addresses.js";

export const POOL_ABI = poolArtifact.abi as Abi;
export const RISK_MANAGER_ROLE = keccak256(stringToHex("RISK_MANAGER_ROLE"));
export const USDC_DECIMALS = BigInt(ASSETS.USDC.decimals);
export const ONE_USDC = 10n ** USDC_DECIMALS;
export const ZERO_HANDLE = `0x${"0".repeat(64)}` as Hex;
export const INFURA_GAS_CAP = 16_777_216n;
export const GAS_CAP_MARGIN = 100_000n;

export const usdc = (value: bigint) =>
  `${formatUnits(value, ASSETS.USDC.decimals)} USDC`;
export const step = (number: string, message: string) =>
  console.log(`\n[${number}] ${message}`);
export const rule = (length = 74) => "-".repeat(length);

export class PreflightError extends Error {
  constructor(
    message: string,
    readonly remedies: string[] = [],
  ) {
    super(message);
  }
}

export function reportFailure(error: unknown): void {
  if (error instanceof PreflightError) {
    console.error("\nStopped before sending any transaction.\n");
    console.error(`  ${error.message}`);
    if (error.remedies.length > 0) {
      console.error("\n  To fix:");
      for (const remedy of error.remedies) console.error(`    ${remedy}`);
    }
    console.error();
  } else {
    console.error(error);
  }
  process.exitCode = 1;
}

export function deriveKey(operatorKey: Hex, purpose: string, index: number): Hex {
  return keccak256(
    encodePacked(["bytes32", "string", "uint32"], [operatorKey, purpose, index]),
  );
}

export function deriveAccount(operatorKey: Hex, purpose: string, index: number) {
  return privateKeyToAccount(deriveKey(operatorKey, purpose, index));
}

export function paddedGasLimit(
  estimate: bigint,
  cap = INFURA_GAS_CAP,
  margin = GAS_CAP_MARGIN,
): bigint {
  if (cap <= margin) throw new Error("RPC gas cap must exceed its safety margin");
  const safeCap = cap - margin;
  if (estimate >= safeCap) {
    throw new Error(
      `Gas estimate ${estimate} leaves no safe headroom below the RPC gas cap ${cap}`,
    );
  }
  const padded = (estimate * 125n + 99n) / 100n;
  return padded < safeCap ? padded : safeCap;
}

export function isRetryableSimulationError(error: unknown): boolean {
  const message = error instanceof Error ? error.message.toLowerCase() : String(error).toLowerCase();
  if (
    /owner mismatch|insufficient funds|accesscontrol|unauthorized|invalid address|zero amount|unknown claim request|unknownclaimrequest|epoch(not active|still open|already closed|already settled|canceled)|pending position not found|epochnotactive|epochstillopen|epochalreadyclosed|epochalreadysettled|pendingpositionnotfound/.test(
      message,
    )
  ) {
    return false;
  }
  return /429|rate limit|timeout|timed out|network|fetch|socket|econn|temporar|header not found|handle.*(missing|not exist|unresolved)|revert/.test(
    message,
  );
}

export function makeSender(
  publicClient: PublicClient,
  wallet: WalletClient,
  options: {
    gasCap?: bigint;
    simulationTimeoutMs?: number;
    confirmations?: number;
  } = {},
) {
  return async function send(params: {
    address: Address;
    abi: Abi | readonly unknown[];
    functionName: string;
    args?: readonly unknown[];
  }) {
    if (!wallet.account) throw new Error("Wallet client has no account");
    const withAccount = {
      ...params,
      args: params.args ?? [],
      account: wallet.account,
    };
    await poll(
      () => publicClient.simulateContract(withAccount as never),
      options.simulationTimeoutMs,
      isRetryableSimulationError,
    );
    const estimate = await publicClient.estimateContractGas(withAccount as never);
    const gas = paddedGasLimit(estimate, options.gasCap);
    const hash = await wallet.writeContract({
      ...withAccount,
      chain: sepolia,
      gas,
    } as never);
    const receipt = await publicClient.waitForTransactionReceipt({
      hash,
      confirmations: options.confirmations,
    });
    if (receipt.status !== "success") {
      throw new Error(
        `Transaction reverted: ${hash} (gas used ${receipt.gasUsed}, limit ${gas})`,
      );
    }
    return receipt;
  };
}

export async function poll<T>(
  fn: () => Promise<T>,
  timeoutMs = 120_000,
  shouldRetry: (error: unknown) => boolean = () => true,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  let delay = 1_000;
  let lastError: unknown;
  while (Date.now() < deadline) {
    try {
      return await fn();
    } catch (error) {
      lastError = error;
      if (!shouldRetry(error)) throw error;
      await new Promise((resolve) => setTimeout(resolve, delay));
      delay = Math.min(Math.ceil(delay * 1.4), 6_000);
    }
  }
  const cause = lastError instanceof Error ? lastError.message : String(lastError);
  throw new Error(`Timed out waiting for Nox computation: ${cause}`, {
    cause: lastError,
  });
}

export const ERC20_ABI = [
  {
    type: "function",
    name: "transfer",
    inputs: [
      { name: "to", type: "address" },
      { name: "amount", type: "uint256" },
    ],
    outputs: [{ name: "", type: "bool" }],
    stateMutability: "nonpayable",
  },
  {
    type: "function",
    name: "approve",
    inputs: [
      { name: "spender", type: "address" },
      { name: "amount", type: "uint256" },
    ],
    outputs: [{ name: "", type: "bool" }],
    stateMutability: "nonpayable",
  },
  {
    type: "function",
    name: "balanceOf",
    inputs: [{ name: "account", type: "address" }],
    outputs: [{ name: "", type: "uint256" }],
    stateMutability: "view",
  },
  {
    type: "function",
    name: "decimals",
    inputs: [],
    outputs: [{ name: "", type: "uint8" }],
    stateMutability: "view",
  },
] as const satisfies Abi;

export const ORACLE_ABI = [
  {
    type: "function",
    name: "getAssetPrice",
    inputs: [{ name: "asset", type: "address" }],
    outputs: [{ name: "", type: "uint256" }],
    stateMutability: "view",
  },
] as const satisfies Abi;

export const AAVE_INDEX_ABI = [
  {
    type: "function",
    name: "getReserveNormalizedVariableDebt",
    inputs: [{ name: "asset", type: "address" }],
    outputs: [{ name: "", type: "uint256" }],
    stateMutability: "view",
  },
] as const satisfies Abi;

export const CLAIM_TYPES = {
  Claim: [
    { name: "owner", type: "address" },
    { name: "nonce", type: "uint256" },
    { name: "deadline", type: "uint256" },
  ],
} as const;

export function claimDomain(pool: Address, chainId: number) {
  return {
    name: "ShieldedCreditPool",
    version: "1",
    chainId,
    verifyingContract: pool,
  } as const;
}
