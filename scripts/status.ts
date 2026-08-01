import {
  createPublicClient,
  createWalletClient,
  formatUnits,
  getAddress,
  http,
  isAddress,
  type Address,
  type Hex,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { sepolia } from "viem/chains";
import { createViemHandleClient } from "@iexec-nox/handle";
import { AAVE_V3, ASSETS } from "../config/addresses.js";
import {
  DEFAULT_SEPOLIA_RPC_URL,
  loadPoolLocation,
  parsePrivateKey,
} from "./lib/config.js";
import { decryptUint } from "./lib/lifecycle.js";
import { AAVE_INDEX_ABI, ERC20_ABI, POOL_ABI } from "./lib/pool.js";

const format = (value: bigint, decimals: number, symbol: string) =>
  `${formatUnits(value, decimals)} ${symbol}`;

async function main() {
  const rpc = process.env.SEPOLIA_RPC_URL ?? DEFAULT_SEPOLIA_RPC_URL;
  const { address: pool, deploymentBlock } = await loadPoolLocation();
  const publicClient = createPublicClient({ chain: sepolia, transport: http(rpc) });
  const [epoch, duration, timeout, feeBps, managedPool, latest, exposure] =
    await Promise.all([
      publicClient.readContract({
        address: pool,
        abi: POOL_ABI,
        functionName: "currentEpoch",
      }) as Promise<bigint>,
      publicClient.readContract({
        address: pool,
        abi: POOL_ABI,
        functionName: "epochDuration",
      }) as Promise<bigint>,
      publicClient.readContract({
        address: pool,
        abi: POOL_ABI,
        functionName: "settlementTimeout",
      }) as Promise<bigint>,
      publicClient.readContract({
        address: pool,
        abi: POOL_ABI,
        functionName: "privacyFeeBps",
      }) as Promise<bigint>,
      publicClient.readContract({
        address: pool,
        abi: POOL_ABI,
        functionName: "managedPool",
      }) as Promise<boolean>,
      publicClient.getBlock({ blockTag: "latest" }),
      Promise.all([
        publicClient.readContract({
          address: ASSETS.WETH.aToken,
          abi: ERC20_ABI,
          functionName: "balanceOf",
          args: [pool],
        }),
        publicClient.readContract({
          address: ASSETS.USDC.variableDebtToken,
          abi: ERC20_ABI,
          functionName: "balanceOf",
          args: [pool],
        }),
        publicClient.readContract({
          address: ASSETS.USDC.underlying,
          abi: ERC20_ABI,
          functionName: "balanceOf",
          args: [pool],
        }),
      ]) as Promise<[bigint, bigint, bigint]>,
    ]);
  const [status, endsAt] = await Promise.all([
    publicClient.readContract({
      address: pool,
      abi: POOL_ABI,
      functionName: "epochStatus",
      args: [epoch],
    }) as Promise<[boolean, boolean, boolean, bigint]>,
    publicClient.readContract({
      address: pool,
      abi: POOL_ABI,
      functionName: "epochEndsAt",
      args: [epoch],
    }) as Promise<bigint>,
  ]);

  console.log("\nShielded Credit status");
  console.log("-".repeat(64));
  console.log(`pool                         ${pool}`);
  console.log(`pool mode                    ${managedPool ? "managed" : "permissionless"}`);
  console.log(`deployment block             ${deploymentBlock}`);
  console.log(`latest block                 ${latest.number}`);
  console.log(`current epoch                ${epoch}`);
  console.log(`epoch duration / timeout     ${duration}s / ${timeout}s`);
  console.log(`privacy fee                  ${feeBps} bps`);
  console.log(
    `epoch state                  closed=${status[0]} settled=${status[1]} ` +
      `canceled=${status[2]} participants=${status[3]}`,
  );
  console.log(
    `epoch timing                 ${latest.timestamp >= endsAt ? "ended" : `${endsAt - latest.timestamp}s remaining`}`,
  );
  console.log(`Aave collateral              ${format(exposure[0], 18, "WETH")}`);
  console.log(`Aave aggregate debt          ${format(exposure[1], 6, "USDC")}`);
  console.log(`pool liquid USDC             ${format(exposure[2], 6, "USDC")}`);

  let target: Address | undefined;
  if (process.env.ACCOUNT) {
    if (!isAddress(process.env.ACCOUNT, { strict: true })) {
      throw new Error("ACCOUNT must be a complete EVM address");
    }
    target = getAddress(process.env.ACCOUNT);
  }
  const privateKey = process.env.PRIVATE_KEY
    ? parsePrivateKey(process.env.PRIVATE_KEY)
    : undefined;
  const owner = privateKey ? privateKeyToAccount(privateKey) : undefined;
  target ??= owner?.address;
  if (!target) {
    console.log("\nSet ACCOUNT for public position data; add PRIVATE_KEY for owner-only values.\n");
    return;
  }

  const [collateral, cap, pendingPositions, handles, borrowIndex] = await Promise.all([
    publicClient.readContract({
      address: pool,
      abi: POOL_ABI,
      functionName: "collateralOf",
      args: [target],
    }) as Promise<bigint>,
    publicClient.readContract({
      address: pool,
      abi: POOL_ABI,
      functionName: "publicBorrowCap",
      args: [target],
    }) as Promise<bigint>,
    publicClient.readContract({
      address: pool,
      abi: POOL_ABI,
      functionName: "pendingPositions",
      args: [target],
    }) as Promise<bigint>,
    publicClient.readContract({
      address: pool,
      abi: POOL_ABI,
      functionName: "privatePositionHandles",
      args: [target],
    }) as Promise<[Hex, Hex, Hex, Hex]>,
    publicClient.readContract({
      address: AAVE_V3.pool,
      abi: AAVE_INDEX_ABI,
      functionName: "getReserveNormalizedVariableDebt",
      args: [ASSETS.USDC.underlying],
    }) as Promise<bigint>,
  ]);
  console.log("\nPosition");
  console.log(`wallet                       ${target}`);
  console.log(`collateral                   ${format(collateral, 18, "WETH")}`);
  console.log(`public borrow capacity       ${format(cap, 6, "USDC")}`);
  console.log(`pending private batches      ${pendingPositions}`);

  if (!owner || owner.address.toLowerCase() !== target.toLowerCase()) {
    console.log("private values               owner authorization not provided\n");
    return;
  }
  const walletClient = createWalletClient({
    account: owner,
    chain: sepolia,
    transport: http(rpc),
  });
  const nox = await createViemHandleClient(walletClient);
  const [scaledDebt, claimable, reservedBorrow, reservedRepay] = await Promise.all(
    handles.map((handle) => decryptUint(nox, handle)),
  );
  console.log(`current debt                 ${format((scaledDebt * borrowIndex) / 10n ** 27n, 6, "USDC")}`);
  console.log(`available private balance    ${format(claimable, 6, "USDC")}`);
  console.log(`queued borrow                ${format(reservedBorrow, 6, "USDC")}`);
  console.log(`queued repayment             ${format(reservedRepay, 6, "USDC")}\n`);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
