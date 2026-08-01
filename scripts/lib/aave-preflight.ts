import type { Abi, PublicClient } from "viem";
import {
  AAVE_V3,
  ASSETS,
  NOX,
  SEPOLIA_CHAIN_ID,
} from "../../config/addresses.js";
import { AAVE_INDEX_ABI, ERC20_ABI, ORACLE_ABI } from "./pool.js";

const RAY = 10n ** 27n;

export type ReserveSnapshot = {
  ltv: bigint;
  liquidationThreshold: bigint;
  usageAsCollateralEnabled: boolean;
  borrowingEnabled: boolean;
  active: boolean;
  frozen: boolean;
};

export type AaveSnapshot = {
  chainId: number;
  hasNoxComputeCode: boolean;
  hasPoolCode: boolean;
  hasOracleCode: boolean;
  hasWethCode: boolean;
  hasUsdcCode: boolean;
  wethDecimals: number;
  usdcDecimals: number;
  wethPrice: bigint;
  usdcPrice: bigint;
  weth: ReserveSnapshot;
  usdc: ReserveSnapshot;
  availableUsdc: bigint;
  variableBorrowIndex: bigint;
};

const DATA_PROVIDER_ABI = [
  {
    type: "function",
    name: "getReserveConfigurationData",
    inputs: [{ name: "asset", type: "address" }],
    outputs: [
      { name: "decimals", type: "uint256" },
      { name: "ltv", type: "uint256" },
      { name: "liquidationThreshold", type: "uint256" },
      { name: "liquidationBonus", type: "uint256" },
      { name: "reserveFactor", type: "uint256" },
      { name: "usageAsCollateralEnabled", type: "bool" },
      { name: "borrowingEnabled", type: "bool" },
      { name: "stableBorrowRateEnabled", type: "bool" },
      { name: "isActive", type: "bool" },
      { name: "isFrozen", type: "bool" },
    ],
    stateMutability: "view",
  },
] as const satisfies Abi;

export function validateAaveSnapshot(
  snapshot: AaveSnapshot,
  maxLtvBps: bigint,
  liquidationLtvBps: bigint,
): string[] {
  const errors: string[] = [];
  if (snapshot.chainId !== SEPOLIA_CHAIN_ID) {
    errors.push(`RPC must be Ethereum Sepolia (${SEPOLIA_CHAIN_ID})`);
  }
  if (!snapshot.hasNoxComputeCode) errors.push("NoxCompute bytecode is missing");
  if (!snapshot.hasPoolCode) errors.push("Aave pool bytecode is missing");
  if (!snapshot.hasOracleCode) errors.push("Aave oracle bytecode is missing");
  if (!snapshot.hasWethCode) errors.push("WETH bytecode is missing");
  if (!snapshot.hasUsdcCode) errors.push("USDC bytecode is missing");
  if (snapshot.wethDecimals !== ASSETS.WETH.decimals) {
    errors.push(`WETH decimals must be ${ASSETS.WETH.decimals}`);
  }
  if (snapshot.usdcDecimals !== ASSETS.USDC.decimals) {
    errors.push(`USDC decimals must be ${ASSETS.USDC.decimals}`);
  }
  if (snapshot.wethPrice === 0n || snapshot.usdcPrice === 0n) {
    errors.push("Aave oracle price must be non-zero for both assets");
  }
  if (!snapshot.weth.active) errors.push("WETH reserve is inactive");
  if (snapshot.weth.frozen) errors.push("WETH reserve is frozen");
  if (!snapshot.weth.usageAsCollateralEnabled) {
    errors.push("WETH collateral usage is disabled");
  }
  if (!snapshot.usdc.active) errors.push("USDC reserve is inactive");
  if (snapshot.usdc.frozen) errors.push("USDC reserve is frozen");
  if (!snapshot.usdc.borrowingEnabled) errors.push("USDC borrowing is disabled");
  if (snapshot.availableUsdc === 0n) errors.push("Aave USDC liquidity is zero");
  if (snapshot.variableBorrowIndex < RAY) {
    errors.push("Aave variable borrow index is below one RAY");
  }
  if (maxLtvBps >= snapshot.weth.ltv) {
    errors.push("Pool max LTV must remain below Aave's WETH LTV");
  }
  if (liquidationLtvBps >= snapshot.weth.liquidationThreshold) {
    errors.push(
      "Pool liquidation LTV must remain below Aave's WETH liquidation threshold",
    );
  }
  return errors;
}

function reserveSnapshot(value: readonly unknown[]): ReserveSnapshot {
  return {
    ltv: value[1] as bigint,
    liquidationThreshold: value[2] as bigint,
    usageAsCollateralEnabled: value[5] as boolean,
    borrowingEnabled: value[6] as boolean,
    active: value[8] as boolean,
    frozen: value[9] as boolean,
  };
}

const hasCode = (code: string | undefined) => code !== undefined && code !== "0x";

export async function readAaveSnapshot(
  client: PublicClient,
): Promise<AaveSnapshot> {
  const [
    chainId,
    noxComputeCode,
    poolCode,
    oracleCode,
    wethCode,
    usdcCode,
    wethDecimals,
    usdcDecimals,
    wethPrice,
    usdcPrice,
    wethConfig,
    usdcConfig,
    availableUsdc,
    variableBorrowIndex,
  ] = await Promise.all([
    client.getChainId(),
    client.getCode({ address: NOX.noxCompute }),
    client.getCode({ address: AAVE_V3.pool }),
    client.getCode({ address: AAVE_V3.oracle }),
    client.getCode({ address: ASSETS.WETH.underlying }),
    client.getCode({ address: ASSETS.USDC.underlying }),
    client.readContract({
      address: ASSETS.WETH.underlying,
      abi: ERC20_ABI,
      functionName: "decimals",
    }),
    client.readContract({
      address: ASSETS.USDC.underlying,
      abi: ERC20_ABI,
      functionName: "decimals",
    }),
    client.readContract({
      address: AAVE_V3.oracle,
      abi: ORACLE_ABI,
      functionName: "getAssetPrice",
      args: [ASSETS.WETH.underlying],
    }),
    client.readContract({
      address: AAVE_V3.oracle,
      abi: ORACLE_ABI,
      functionName: "getAssetPrice",
      args: [ASSETS.USDC.underlying],
    }),
    client.readContract({
      address: AAVE_V3.dataProvider,
      abi: DATA_PROVIDER_ABI,
      functionName: "getReserveConfigurationData",
      args: [ASSETS.WETH.underlying],
    }),
    client.readContract({
      address: AAVE_V3.dataProvider,
      abi: DATA_PROVIDER_ABI,
      functionName: "getReserveConfigurationData",
      args: [ASSETS.USDC.underlying],
    }),
    client.readContract({
      address: ASSETS.USDC.underlying,
      abi: ERC20_ABI,
      functionName: "balanceOf",
      args: [ASSETS.USDC.aToken],
    }),
    client.readContract({
      address: AAVE_V3.pool,
      abi: AAVE_INDEX_ABI,
      functionName: "getReserveNormalizedVariableDebt",
      args: [ASSETS.USDC.underlying],
    }),
  ]);
  return {
    chainId,
    hasNoxComputeCode: hasCode(noxComputeCode),
    hasPoolCode: hasCode(poolCode),
    hasOracleCode: hasCode(oracleCode),
    hasWethCode: hasCode(wethCode),
    hasUsdcCode: hasCode(usdcCode),
    wethDecimals,
    usdcDecimals,
    wethPrice,
    usdcPrice,
    weth: reserveSnapshot(wethConfig),
    usdc: reserveSnapshot(usdcConfig),
    availableUsdc,
    variableBorrowIndex,
  };
}

export async function assertAavePreflight(
  client: PublicClient,
  maxLtvBps: bigint,
  liquidationLtvBps: bigint,
): Promise<AaveSnapshot> {
  const snapshot = await readAaveSnapshot(client);
  const errors = validateAaveSnapshot(snapshot, maxLtvBps, liquidationLtvBps);
  if (errors.length > 0) {
    throw new Error(`Aave preflight failed:\n- ${errors.join("\n- ")}`);
  }
  return snapshot;
}
