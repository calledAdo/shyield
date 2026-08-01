import { mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { formatUnits } from "viem";
import { network } from "hardhat";
import poolArtifact from "../artifacts/contracts/ShieldedCreditPool.sol/ShieldedCreditPool.json" with {
  type: "json",
};
import { AAVE_V3, ASSETS, SEPOLIA_CHAIN_ID } from "../config/addresses.js";
import { assertAavePreflight } from "./lib/aave-preflight.js";
import {
  DEFAULT_DEPLOYMENT_FILE,
  resolvePoolPolicy,
} from "./lib/config.js";

const parseUint = (name: string, fallback: string) => {
  const value = process.env[name] ?? fallback;
  if (!/^(0|[1-9][0-9]*)$/.test(value)) {
    throw new Error(`${name} must be an unsigned integer`);
  }
  return BigInt(value);
};

async function main() {
  const { viem } = await network.connect();
  const publicClient = await viem.getPublicClient();
  const [deployer] = await viem.getWalletClients();
  if (!deployer?.account) throw new Error("No Sepolia deployer account is configured");
  const chainId = await publicClient.getChainId();
  if (chainId !== SEPOLIA_CHAIN_ID) {
    throw new Error(`Deployment requires Sepolia ${SEPOLIA_CHAIN_ID}; RPC returned ${chainId}`);
  }

  const policy = resolvePoolPolicy(process.env);
  const config = {
    maxLtvBps: parseUint("MAX_LTV_BPS", "6000"),
    liquidationLtvBps: parseUint("LIQUIDATION_LTV_BPS", "7500"),
    liquidationBonusBps: parseUint("LIQUIDATION_BONUS_BPS", "500"),
    epochDuration: parseUint("EPOCH_DURATION", "60"),
    settlementTimeout: parseUint("SETTLEMENT_TIMEOUT", "1800"),
    privacyFeeBps: parseUint("PRIVACY_FEE_BPS", "25"),
    withdrawalApprovalLifetime: parseUint(
      "WITHDRAWAL_APPROVAL_LIFETIME",
      "900",
    ),
  };
  if (
    config.epochDuration === 0n ||
    config.settlementTimeout === 0n ||
    config.withdrawalApprovalLifetime === 0n ||
    config.maxLtvBps >= config.liquidationLtvBps ||
    config.liquidationLtvBps > 10_000n ||
    config.liquidationBonusBps > 10_000n ||
    config.privacyFeeBps > 10_000n
  ) {
    throw new Error("Deployment risk, timing, or fee configuration is invalid");
  }

  const runtimeBytes = (poolArtifact.deployedBytecode.length - 2) / 2;
  if (runtimeBytes > 24_576) {
    throw new Error(`Runtime bytecode is ${runtimeBytes} bytes, above Ethereum's 24,576-byte limit`);
  }
  const market = await assertAavePreflight(
    publicClient,
    config.maxLtvBps,
    config.liquidationLtvBps,
  );

  console.log("\nShieldedCreditPool deployment preflight");
  console.log("-".repeat(62));
  console.log(`deployer                     ${deployer.account.address}`);
  console.log(`pool mode                    ${policy.mode}`);
  console.log(
    `risk manager                 ${policy.mode === "managed" ? policy.riskManager : "none"}`,
  );
  console.log(`runtime size                 ${runtimeBytes} / 24576 bytes`);
  console.log(`Aave USDC liquidity          ${formatUnits(market.availableUsdc, 6)} USDC`);
  console.log(`max / liquidation LTV        ${config.maxLtvBps} / ${config.liquidationLtvBps} bps`);
  console.log(`liquidation bonus            ${config.liquidationBonusBps} bps`);
  console.log(`epoch / timeout              ${config.epochDuration}s / ${config.settlementTimeout}s`);
  console.log(`privacy fee                  ${config.privacyFeeBps} bps`);
  console.log(`withdrawal approval          ${config.withdrawalApprovalLifetime}s`);

  if (process.env.CONFIRM_DEPLOY !== "1") {
    console.log(
      "\nDry run complete. No transaction was sent. Set CONFIRM_DEPLOY=1 to deploy these exact terms.\n",
    );
    return;
  }

  const args = [
    AAVE_V3.pool,
    AAVE_V3.oracle,
    ASSETS.WETH.underlying,
    ASSETS.USDC.underlying,
    ASSETS.WETH.decimals,
    ASSETS.USDC.decimals,
    config.maxLtvBps,
    config.liquidationLtvBps,
    config.liquidationBonusBps,
    policy.riskManager,
    config.epochDuration,
    config.settlementTimeout,
    config.privacyFeeBps,
    config.withdrawalApprovalLifetime,
  ] as const;
  const { contract, deploymentTransaction } =
    await viem.sendDeploymentTransaction("ShieldedCreditPool", [...args]);
  const receipt = await publicClient.waitForTransactionReceipt({
    hash: deploymentTransaction.hash,
  });
  if (receipt.status !== "success") {
    throw new Error(`Deployment reverted: ${deploymentTransaction.hash}`);
  }

  const file = resolve(process.env.DEPLOYMENT_FILE ?? DEFAULT_DEPLOYMENT_FILE);
  const manifest = {
    chainId,
    address: contract.address,
    deploymentBlock: receipt.blockNumber.toString(),
    transactionHash: deploymentTransaction.hash,
    deployedAt: new Date().toISOString(),
    poolMode: policy.mode,
    riskManager: policy.riskManager,
    config: Object.fromEntries(
      Object.entries(config).map(([key, value]) => [key, value.toString()]),
    ),
    aave: {
      pool: AAVE_V3.pool,
      oracle: AAVE_V3.oracle,
      collateralAsset: ASSETS.WETH.underlying,
      borrowAsset: ASSETS.USDC.underlying,
    },
  };
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");

  console.log(`\nDeployed ShieldedCreditPool at ${contract.address}`);
  console.log(`creation block ${receipt.blockNumber}`);
  console.log(`manifest ${file}\n`);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
