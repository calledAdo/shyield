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
  ORACLE_ABI,
  POOL_ABI,
  makeSender,
  poll,
} from "./lib/pool.js";

const showUsdc = (value: bigint) => `${formatUnits(value, 6)} USDC`;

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

  console.log("\nShielded Credit position cleanup");
  console.log("-".repeat(62));
  console.log(`wallet  ${account.address}`);
  console.log(`pool    ${pool}`);

  const pendingPositions = (await publicClient.readContract({
    address: pool,
    abi: POOL_ABI,
    functionName: "pendingPositions",
    args: [account.address],
  })) as bigint;
  if (pendingPositions > 0n) {
    throw new Error(
      `${pendingPositions} private batch position(s) still need keeper settlement/finalization. ` +
        "Run the keeper once, then retry cleanup.",
    );
  }

  const readPosition = async () => {
    const [handles, index] = await Promise.all([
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
    const [scaledDebt, claimable] = await Promise.all([
      decryptUint(nox, handles[0]),
      decryptUint(nox, handles[1]),
    ]);
    return {
      debt: (scaledDebt * index) / 10n ** 27n,
      claimable,
    };
  };

  let position = await readPosition();
  console.log(`private debt       ${showUsdc(position.debt)}`);
  console.log(`private balance    ${showUsdc(position.claimable)}`);

  if (position.debt > 0n) {
    const feeBps = (await publicClient.readContract({
      address: pool,
      abi: POOL_ABI,
      functionName: "privacyFeeBps",
    })) as bigint;
    const principal = process.env.REPAY_USDC
      ? parseUnits(process.env.REPAY_USDC, 6)
      : position.debt;
    if (principal <= 0n) throw new Error("REPAY_USDC_UNITS must be greater than zero");
    const requested = principal < position.debt ? principal : position.debt;
    const fee = (requested * feeBps) / 10_000n;
    const cost = requested + fee;
    const topUp = cost > position.claimable ? cost - position.claimable : 0n;
    if (topUp > 0n) {
      const walletUsdc = (await publicClient.readContract({
        address: ASSETS.USDC.underlying,
        abi: ERC20_ABI,
        functionName: "balanceOf",
        args: [account.address],
      })) as bigint;
      if (walletUsdc < topUp) {
        throw new Error(`Cleanup needs ${showUsdc(topUp)} more in the wallet`);
      }
      console.log(`\nAdding ${showUsdc(topUp)} to the private balance`);
      await send({
        address: ASSETS.USDC.underlying,
        abi: ERC20_ABI,
        functionName: "approve",
        args: [pool, topUp],
      });
      await send({
        address: pool,
        abi: POOL_ABI,
        functionName: "fundPrivateBalance",
        args: [account.address, topUp],
      });
    }

    console.log(`\nRepaying ${showUsdc(requested)} through the next private batch`);
    const { epoch } = await submitPrivateAction(nox, send, pool, requested, true);
    const pending = (await publicClient.readContract({
      address: pool,
      abi: POOL_ABI,
      functionName: "pendingActionHandles",
      args: [epoch, account.address],
    })) as [Hex, Hex, Hex];
    const reserved = await decryptUint(nox, pending[1]);
    if (reserved === 0n) {
      throw new Error("No repayment was reserved; check debt and private-balance funding");
    }
    await settleAndFinalize(
      publicClient,
      nox,
      send,
      pool,
      epoch,
      account.address,
      deploymentBlock,
    );
    position = await readPosition();
    console.log(`debt remaining     ${showUsdc(position.debt)}`);
  }

  const collateral = (await publicClient.readContract({
    address: pool,
    abi: POOL_ABI,
    functionName: "collateralOf",
    args: [account.address],
  })) as bigint;
  if (collateral > 0n && position.debt === 0n) {
    const [poolCollateral, poolDebt, wethPrice, usdcPrice] = await Promise.all([
      publicClient.readContract({
        address: ASSETS.WETH.aToken,
        abi: ERC20_ABI,
        functionName: "balanceOf",
        args: [pool],
      }) as Promise<bigint>,
      publicClient.readContract({
        address: ASSETS.USDC.variableDebtToken,
        abi: ERC20_ABI,
        functionName: "balanceOf",
        args: [pool],
      }) as Promise<bigint>,
      publicClient.readContract({
        address: AAVE_V3.oracle,
        abi: ORACLE_ABI,
        functionName: "getAssetPrice",
        args: [ASSETS.WETH.underlying],
      }) as Promise<bigint>,
      publicClient.readContract({
        address: AAVE_V3.oracle,
        abi: ORACLE_ABI,
        functionName: "getAssetPrice",
        args: [ASSETS.USDC.underlying],
      }) as Promise<bigint>,
    ]);
    const keepForPool =
      poolDebt === 0n
        ? 0n
        : (((poolDebt * usdcPrice * 10_000n * 10n ** 18n) /
              (10n ** 6n * wethPrice * 7_000n)) *
              12n) /
            10n;
    const poolReleasable =
      poolCollateral > keepForPool ? poolCollateral - keepForPool : 0n;
    const withdrawAmount = collateral < poolReleasable ? collateral : poolReleasable;
    if (withdrawAmount > 0n) {
      console.log(`\nWithdrawing ${formatUnits(withdrawAmount, 18)} WETH`);
      await send({
        address: pool,
        abi: POOL_ABI,
        functionName: "requestWithdrawal",
        args: [withdrawAmount],
      });
      const request = (await publicClient.readContract({
        address: pool,
        abi: POOL_ABI,
        functionName: "pendingWithdrawal",
        args: [account.address],
      })) as [Hex, bigint, bigint, bigint, bigint];
      const approval = await poll(() => nox.publicDecrypt(request[0]));
      if (approval.value !== true) {
        throw new Error("The private solvency check did not approve this withdrawal");
      }
      await send({
        address: pool,
        abi: POOL_ABI,
        functionName: "withdrawCollateral",
        args: [approval.decryptionProof],
      });
    }
    if (withdrawAmount < collateral) {
      console.log(
        `${formatUnits(collateral - withdrawAmount, 18)} WETH remains while the pooled Aave ` +
          "account carries aggregate debt.",
      );
    }
  }

  position = await readPosition();
  if (position.claimable > 0n && process.env.CLAIM_REMAINDER !== "0") {
    console.log(`\nReceiving remaining private balance (${showUsdc(position.claimable)})`);
    console.log(
      `received ${showUsdc(
        await claimAll(
          publicClient,
          nox,
          send,
          pool,
          account.address,
          deploymentBlock,
        ),
      )}`,
    );
  }
  console.log("\nCleanup complete.\n");
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
