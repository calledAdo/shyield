import { getAddress, isAddress, type Address } from "viem";
import { sepolia } from "viem/chains";

export interface PoolRef {
  chainId: number;
  address: Address;
  deploymentBlock: bigint;
}

export const POOL_REGISTRY: readonly PoolRef[] = Object.freeze([
  Object.freeze({
    chainId: sepolia.id,
    address: getAddress("0x080d6e702e8a25C5a45C478056EF93BA20c63C89"),
    deploymentBlock: 11396331n,
  }),
]);

export function poolPath(pool: PoolRef): string {
  return `/app/pools/${pool.chainId}/${pool.address}`;
}

export function findPool(chainId: number, address: string): PoolRef | undefined {
  if (!isAddress(address, { strict: true })) return undefined;
  const canonical = getAddress(address);
  return POOL_REGISTRY.find(
    (pool) => pool.chainId === chainId && pool.address === canonical,
  );
}
