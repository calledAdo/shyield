import { getAddress, type Address } from "viem";
import { SHIELDED_CREDIT_POOL_ABI } from "../../lib/abis.js";
import { publicClient } from "../../lib/clients.js";
import type { PoolRef } from "../../lib/pools.js";

const TOKEN_METADATA_ABI = [
  { type: "function", name: "symbol", inputs: [], outputs: [{ type: "string" }], stateMutability: "view" },
  { type: "function", name: "decimals", inputs: [], outputs: [{ type: "uint8" }], stateMutability: "view" },
] as const;

export interface PoolSummary {
  ref: PoolRef;
  collateral: { address: Address; symbol: string; decimals: number };
  borrow: { address: Address; symbol: string; decimals: number };
  managed: boolean;
  maxLtvBps: bigint;
  privacyFeeBps: bigint;
  epochDuration: bigint;
}

export async function readPoolSummary(
  client: typeof publicClient,
  ref: PoolRef,
): Promise<PoolSummary> {
  if (!(await client.getBytecode({ address: ref.address }))) {
    throw new Error(`No pool contract found at ${ref.address}`);
  }

  const [collateralAddress, borrowAddress, managed, maxLtvBps, privacyFeeBps, epochDuration] =
    await Promise.all([
      client.readContract({ address: ref.address, abi: SHIELDED_CREDIT_POOL_ABI, functionName: "collateralAsset" }),
      client.readContract({ address: ref.address, abi: SHIELDED_CREDIT_POOL_ABI, functionName: "borrowAsset" }),
      client.readContract({ address: ref.address, abi: SHIELDED_CREDIT_POOL_ABI, functionName: "managedPool" }),
      client.readContract({ address: ref.address, abi: SHIELDED_CREDIT_POOL_ABI, functionName: "maxLtvBps" }),
      client.readContract({ address: ref.address, abi: SHIELDED_CREDIT_POOL_ABI, functionName: "privacyFeeBps" }),
      client.readContract({ address: ref.address, abi: SHIELDED_CREDIT_POOL_ABI, functionName: "epochDuration" }),
    ]);

  const collateral = getAddress(collateralAddress);
  const borrow = getAddress(borrowAddress);
  const [collateralSymbol, collateralDecimals, borrowSymbol, borrowDecimals] = await Promise.all([
    client.readContract({ address: collateral, abi: TOKEN_METADATA_ABI, functionName: "symbol" }),
    client.readContract({ address: collateral, abi: TOKEN_METADATA_ABI, functionName: "decimals" }),
    client.readContract({ address: borrow, abi: TOKEN_METADATA_ABI, functionName: "symbol" }),
    client.readContract({ address: borrow, abi: TOKEN_METADATA_ABI, functionName: "decimals" }),
  ]);

  return {
    ref,
    collateral: { address: collateral, symbol: collateralSymbol, decimals: collateralDecimals },
    borrow: { address: borrow, symbol: borrowSymbol, decimals: borrowDecimals },
    managed,
    maxLtvBps,
    privacyFeeBps,
    epochDuration,
  };
}
