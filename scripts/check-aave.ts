import { createPublicClient, formatUnits, http } from "viem";
import { sepolia } from "viem/chains";
import { ASSETS } from "../config/addresses.js";
import {
  readAaveSnapshot,
  validateAaveSnapshot,
} from "./lib/aave-preflight.js";
import { DEFAULT_SEPOLIA_RPC_URL } from "./lib/config.js";

const MAX_LTV_BPS = BigInt(process.env.MAX_LTV_BPS ?? "6000");
const LIQUIDATION_LTV_BPS = BigInt(
  process.env.LIQUIDATION_LTV_BPS ?? "7500",
);

async function main() {
  const rpc = process.env.SEPOLIA_RPC_URL ?? DEFAULT_SEPOLIA_RPC_URL;
  const client = createPublicClient({ chain: sepolia, transport: http(rpc) });
  const snapshot = await readAaveSnapshot(client);
  const errors = validateAaveSnapshot(
    snapshot,
    MAX_LTV_BPS,
    LIQUIDATION_LTV_BPS,
  );

  console.log("\nAave v3 Sepolia preflight");
  console.log("-".repeat(60));
  console.log(`chain                       ${snapshot.chainId}`);
  console.log(`NoxCompute bytecode         ${snapshot.hasNoxComputeCode ? "present" : "missing"}`);
  console.log(
    `WETH / USDC decimals        ${snapshot.wethDecimals} / ${snapshot.usdcDecimals}`,
  );
  console.log(
    `WETH / USDC oracle prices   ${formatUnits(snapshot.wethPrice, 8)} / ` +
      `${formatUnits(snapshot.usdcPrice, 8)}`,
  );
  console.log(
    `WETH collateral             active=${snapshot.weth.active} ` +
      `enabled=${snapshot.weth.usageAsCollateralEnabled} frozen=${snapshot.weth.frozen}`,
  );
  console.log(
    `USDC borrowing              active=${snapshot.usdc.active} ` +
      `enabled=${snapshot.usdc.borrowingEnabled} frozen=${snapshot.usdc.frozen}`,
  );
  console.log(
    `USDC available              ${formatUnits(snapshot.availableUsdc, ASSETS.USDC.decimals)}`,
  );
  console.log(
    `variable borrow index       ${formatUnits(snapshot.variableBorrowIndex, 27)} RAY`,
  );
  console.log(
    `pool / Aave LTV             ${MAX_LTV_BPS} / ${snapshot.weth.ltv} bps`,
  );
  console.log(
    `pool / Aave liquidation     ${LIQUIDATION_LTV_BPS} / ` +
      `${snapshot.weth.liquidationThreshold} bps`,
  );

  if (errors.length > 0) {
    throw new Error(`Preflight failed:\n- ${errors.join("\n- ")}`);
  }
  console.log("\nPreflight passed. No transaction was sent.\n");
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
