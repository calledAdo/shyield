import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import {
  getAddress,
  isAddress,
  zeroAddress,
  type Address,
  type Hex,
} from "viem";
import { SEPOLIA_CHAIN_ID } from "../../config/addresses.js";

export const DEFAULT_SEPOLIA_RPC_URL =
  "https://ethereum-sepolia-rpc.publicnode.com";
export const DEFAULT_DEPLOYMENT_FILE = "deployments/sepolia.json";

export type Environment = Record<string, string | undefined>;
export type PoolMode = "permissionless" | "managed";

export type DeploymentManifest = {
  chainId: number | string;
  address: string;
  deploymentBlock: number | string;
  poolMode?: PoolMode;
  riskManager?: string;
  transactionHash?: string;
  deployedAt?: string;
  config?: Record<string, string>;
  aave?: Record<string, string>;
};

export type PoolLocation = {
  address: Address;
  deploymentBlock: bigint;
};

export function parseAddress(value: string | undefined, name: string): Address {
  if (!value || !isAddress(value, { strict: true })) {
    throw new Error(`${name} must be a complete EVM address`);
  }
  return getAddress(value);
}

export function parseBlockNumber(value: string | undefined, name: string): bigint {
  if (value === undefined || !/^(0|[1-9][0-9]*)$/.test(value)) {
    throw new Error(`${name} must be an unsigned integer`);
  }
  return BigInt(value);
}

export function parsePositiveInteger(
  value: string | undefined,
  name: string,
): bigint {
  const parsed = parseBlockNumber(value, name);
  if (parsed === 0n) throw new Error(`${name} must be greater than zero`);
  return parsed;
}

export function parsePort(value: string | undefined, name = "KEEPER_HEALTH_PORT"): number {
  const parsed = Number(parsePositiveInteger(value, name));
  if (!Number.isSafeInteger(parsed) || parsed > 65_535) {
    throw new Error(`${name} must be between 1 and 65535`);
  }
  return parsed;
}

export function resolveKeeperHealthBinding(
  env: Environment,
): { host: string; port: number } {
  const explicitPort = env.KEEPER_HEALTH_PORT;
  return {
    host: env.KEEPER_HEALTH_HOST ?? "127.0.0.1",
    port: parsePort(explicitPort ?? env.PORT ?? "8787", explicitPort === undefined && env.PORT !== undefined ? "PORT" : "KEEPER_HEALTH_PORT"),
  };
}

export function parseTimerMs(value: string | undefined, name: string): number {
  const parsed = parsePositiveInteger(value, name);
  const maxTimerMs = 2_147_483_647n;
  if (parsed > maxTimerMs) {
    throw new Error(`${name} must not exceed ${maxTimerMs} milliseconds`);
  }
  return Number(parsed);
}

export function parsePrivateKey(value: string | undefined, name = "PRIVATE_KEY"): Hex {
  if (!value || !/^0x[0-9a-fA-F]{64}$/.test(value)) {
    throw new Error(`${name} must be a 32-byte 0x-prefixed private key`);
  }
  return value as Hex;
}

export function resolvePoolPolicy(
  env: Environment,
): { mode: PoolMode; riskManager: Address } {
  if (env.POOL_MODE === "permissionless") {
    return { mode: "permissionless", riskManager: zeroAddress };
  }
  if (env.POOL_MODE !== "managed") {
    throw new Error("POOL_MODE must be permissionless or managed");
  }
  const riskManager = parseAddress(env.RISK_MANAGER, "RISK_MANAGER");
  if (riskManager === zeroAddress) {
    throw new Error("RISK_MANAGER must be nonzero in managed mode");
  }
  return { mode: "managed", riskManager };
}

export function resolvePoolLocation(
  env: Environment,
  manifest?: DeploymentManifest,
): PoolLocation {
  const explicitAddress = env.POOL_ADDRESS !== undefined;
  const explicitBlock = env.DEPLOYMENT_BLOCK !== undefined;
  if (explicitAddress !== explicitBlock) {
    throw new Error(
      "POOL_ADDRESS and DEPLOYMENT_BLOCK must be supplied together",
    );
  }
  if (!explicitAddress && manifest !== undefined) {
    const chainId = parseBlockNumber(manifest.chainId.toString(), "manifest chainId");
    if (chainId !== BigInt(SEPOLIA_CHAIN_ID)) {
      throw new Error(
        `Deployment manifest must target Sepolia ${SEPOLIA_CHAIN_ID}; received ${chainId}`,
      );
    }
  }
  const address = explicitAddress ? env.POOL_ADDRESS : manifest?.address;
  const deploymentBlock = explicitBlock
    ? env.DEPLOYMENT_BLOCK
    : manifest?.deploymentBlock?.toString();
  return {
    address: parseAddress(address, "POOL_ADDRESS"),
    deploymentBlock: parseBlockNumber(deploymentBlock, "DEPLOYMENT_BLOCK"),
  };
}

export async function readDeploymentManifest(
  file = process.env.DEPLOYMENT_FILE ?? DEFAULT_DEPLOYMENT_FILE,
): Promise<DeploymentManifest | undefined> {
  try {
    const raw = await readFile(resolve(file), "utf8");
    const parsed = JSON.parse(raw) as unknown;
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      throw new Error(`Deployment manifest ${file} must contain a JSON object`);
    }
    const record = parsed as Record<string, unknown>;
    if (
      (typeof record.chainId !== "number" && typeof record.chainId !== "string") ||
      typeof record.address !== "string" ||
      (typeof record.deploymentBlock !== "number" &&
        typeof record.deploymentBlock !== "string")
    ) {
      throw new Error(
        `Deployment manifest ${file} must contain chainId, address, and deploymentBlock`,
      );
    }
    return record as DeploymentManifest;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

export async function loadPoolLocation(env: Environment = process.env) {
  return resolvePoolLocation(env, await readDeploymentManifest(env.DEPLOYMENT_FILE));
}
