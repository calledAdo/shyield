import {
  createPublicClient,
  createWalletClient,
  formatUnits,
  http,
  parseUnits,
  type Hex,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { sepolia } from "viem/chains";
import { createViemHandleClient } from "@iexec-nox/handle";
import { AAVE_V3, ASSETS } from "../config/addresses.js";
import { assertAavePreflight } from "./lib/aave-preflight.js";
import {
  DEFAULT_SEPOLIA_RPC_URL,
  loadPoolLocation,
  parsePrivateKey,
} from "./lib/config.js";
import {
  claimAll,
  decryptUint,
  settleAndFinalize,
  submitPrivateAction,
} from "./lib/lifecycle.js";
import {
  AAVE_INDEX_ABI,
  ERC20_ABI,
  POOL_ABI,
  RISK_MANAGER_ROLE,
  makeSender,
} from "./lib/pool.js";

const usdc = (value: bigint) => `${formatUnits(value, 6)} USDC`;

async function main() {
  const privateKey = parsePrivateKey(process.env.PRIVATE_KEY);
  const account = privateKeyToAccount(privateKey);
  const { address: pool, deploymentBlock } = await loadPoolLocation();
  const rpc = process.env.SEPOLIA_RPC_URL ?? DEFAULT_SEPOLIA_RPC_URL;
  const publicClient = createPublicClient({ chain: sepolia, transport: http(rpc) });
  const walletClient = createWalletClient({
    account,
    chain: sepolia,
    transport: http(rpc),
  });
  const nox = await createViemHandleClient(walletClient);
  const send = makeSender(publicClient, walletClient);
  const [maxLtvBps, liquidationLtvBps, managedPool, hasRiskRole, underwritten] =
    await Promise.all([
      publicClient.readContract({
        address: pool,
        abi: POOL_ABI,
        functionName: "maxLtvBps",
      }) as Promise<bigint>,
      publicClient.readContract({
        address: pool,
        abi: POOL_ABI,
        functionName: "liquidationLtvBps",
      }) as Promise<bigint>,
      publicClient.readContract({
        address: pool,
        abi: POOL_ABI,
        functionName: "managedPool",
      }) as Promise<boolean>,
      publicClient.readContract({
        address: pool,
        abi: POOL_ABI,
        functionName: "hasRole",
        args: [RISK_MANAGER_ROLE, account.address],
      }) as Promise<boolean>,
      publicClient.readContract({
        address: pool,
        abi: POOL_ABI,
        functionName: "isUnderwritten",
        args: [account.address],
      }) as Promise<boolean>,
    ]);
  const market = await assertAavePreflight(
    publicClient,
    maxLtvBps,
    liquidationLtvBps,
  );
  const borrowAmount = parseUnits(process.env.BORROW_USDC ?? "10", 6);
  const depositAmount = parseUnits(process.env.DEPOSIT_WETH ?? "0", 18);
  if (borrowAmount === 0n) throw new Error("BORROW_USDC must be greater than zero");

  console.log("\nShielded Credit live flow");
  console.log("-".repeat(60));
  console.log(`wallet       ${account.address}`);
  console.log(`pool         ${pool}`);
  console.log(`mode         ${managedPool ? "managed" : "permissionless"}`);
  let step = 1;

  if (depositAmount > 0n) {
    const balance = (await publicClient.readContract({
      address: ASSETS.WETH.underlying,
      abi: ERC20_ABI,
      functionName: "balanceOf",
      args: [account.address],
    })) as bigint;
    if (balance < depositAmount) {
      throw new Error(
        `Wallet has ${formatUnits(balance, 18)} WETH; DEPOSIT_WETH requests ` +
          `${formatUnits(depositAmount, 18)} WETH`,
      );
    }
    console.log(
      `\n${step++}. Supplying ${formatUnits(depositAmount, 18)} WETH collateral`,
    );
    await send({
      address: ASSETS.WETH.underlying,
      abi: ERC20_ABI,
      functionName: "approve",
      args: [pool, depositAmount],
    });
    await send({
      address: pool,
      abi: POOL_ABI,
      functionName: "depositCollateral",
      args: [depositAmount],
    });
  }

  const [publicCap, feeBps, handles, borrowIndex] = await Promise.all([
    publicClient.readContract({
      address: pool,
      abi: POOL_ABI,
      functionName: "publicBorrowCap",
      args: [account.address],
    }) as Promise<bigint>,
    publicClient.readContract({
      address: pool,
      abi: POOL_ABI,
      functionName: "privacyFeeBps",
    }) as Promise<bigint>,
    publicClient.readContract({
      address: pool,
      abi: POOL_ABI,
      functionName: "privatePositionHandles",
      args: [account.address],
    }) as Promise<[Hex, Hex, Hex, Hex]>,
    publicClient.readContract({
      address: AAVE_V3.pool,
      abi: AAVE_INDEX_ABI,
      functionName: "getReserveNormalizedVariableDebt",
      args: [ASSETS.USDC.underlying],
    }) as Promise<bigint>,
  ]);
  const existingScaledDebt = await decryptUint(nox, handles[0]);
  const existingDebt = (existingScaledDebt * borrowIndex) / 10n ** 27n;
  const fee = (borrowAmount * feeBps) / 10_000n;
  const gross = borrowAmount + fee;
  if (existingDebt + gross > publicCap) {
    const headroom = publicCap > existingDebt ? publicCap - existingDebt : 0n;
    throw new Error(
      `The position can borrow ${usdc(headroom)} more, but this draw plus fee ` +
        `needs ${usdc(gross)}. Supply more collateral or lower BORROW_USDC.`,
    );
  }
  if (gross > market.availableUsdc) {
    throw new Error(`Aave currently has only ${usdc(market.availableUsdc)} available`);
  }

  if (managedPool && !underwritten) {
    if (!hasRiskRole) {
      throw new Error(
        "This managed pool requires a private credit policy before this wallet can borrow.",
      );
    }
    const suggestedCreditLine = existingDebt + gross * 2n;
    const creditLine = process.env.CREDIT_LINE_USDC
      ? parseUnits(process.env.CREDIT_LINE_USDC, 6)
      : suggestedCreditLine < publicCap
        ? suggestedCreditLine
        : publicCap;
    if (creditLine < existingDebt + gross || creditLine > publicCap) {
      throw new Error(
        `CREDIT_LINE_USDC must be between ${usdc(existingDebt + gross)} and ${usdc(publicCap)}`,
      );
    }

    console.log(
      `\n${step++}. Setting a private ${usdc(creditLine)} credit line`,
    );
    const encryptedLimit = await nox.encryptInput(creditLine, "uint256", pool);
    await send({
      address: pool,
      abi: POOL_ABI,
      functionName: "setCreditLimit",
      args: [encryptedLimit.handle, encryptedLimit.handleProof, account.address],
    });
  }

  console.log(`\n${step++}. Borrowing ${usdc(borrowAmount)}`);
  const { epoch } = await submitPrivateAction(
    nox,
    send,
    pool,
    borrowAmount,
    false,
  );
  const pending = (await publicClient.readContract({
    address: pool,
    abi: POOL_ABI,
    functionName: "pendingActionHandles",
    args: [epoch, account.address],
  })) as [Hex, Hex, Hex];
  const accepted = await decryptUint(nox, pending[0]);
  if (accepted !== borrowAmount) {
    throw new Error(
      "The pool did not accept this draw; check collateral capacity and any private policy.",
    );
  }
  console.log("   Accepted. It will complete when the short private batch ends.");

  const net = await settleAndFinalize(
    publicClient,
    nox,
    send,
    pool,
    epoch,
    account.address,
    deploymentBlock,
  );
  console.log(`   Settled through Aave: ${usdc(net.positiveNet - net.negativeNet)}`);

  const finalHandles = (await publicClient.readContract({
    address: pool,
    abi: POOL_ABI,
    functionName: "privatePositionHandles",
    args: [account.address],
  })) as [Hex, Hex, Hex, Hex];
  const [scaledDebt, claimable] = await Promise.all([
    decryptUint(nox, finalHandles[0]),
    decryptUint(nox, finalHandles[1]),
  ]);
  const finalBorrowIndex = (await publicClient.readContract({
    address: AAVE_V3.pool,
    abi: AAVE_INDEX_ABI,
    functionName: "getReserveNormalizedVariableDebt",
    args: [ASSETS.USDC.underlying],
  })) as bigint;
  console.log(`   Available privately: ${usdc(claimable)}`);
  console.log(`   Current debt:        ${usdc((scaledDebt * finalBorrowIndex) / 10n ** 27n)}`);

  if (process.env.DEMO_CLAIM !== "0" && claimable > 0n) {
    console.log(`\n${step++}. Receiving the available USDC`);
    const claimed = await claimAll(
      publicClient,
      nox,
      send,
      pool,
      account.address,
      deploymentBlock,
    );
    console.log(`   Received ${usdc(claimed)} in ${account.address}`);
  }
  console.log("\nFlow complete.\n");
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
