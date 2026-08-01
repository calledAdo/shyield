import { createPublicClient, createWalletClient, http, formatEther, formatUnits, parseEther } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { sepolia } from "viem/chains";
import { AAVE_V3, ASSETS } from "../config/addresses.js";

/**
 * Funds the deployer with test assets by calling contracts directly — no Aave UI required.
 *
 *  - WETH: the Aave faucet reports "not mintable" because this is a real WETH9, so we wrap
 *    Sepolia ETH via `deposit()` instead.
 *  - USDC / DAI: minted straight from the Aave faucet, which is unpermissioned
 *    (`isPermissioned() == false`), so anyone may call it.
 *
 * Only Sepolia ETH must come from an external faucet — it pays for gas and backs the WETH.
 *
 *   npx hardhat run scripts/fund.ts --network sepolia
 */

const RPC = process.env.SEPOLIA_RPC_URL ?? "https://ethereum-sepolia-rpc.publicnode.com";
const PRIVATE_KEY = process.env.PRIVATE_KEY as `0x${string}` | undefined;

/** How much ETH to wrap into WETH for collateral. */
const WRAP_ETH = parseEther(process.env.WRAP_ETH ?? "0.05");

const FAUCET_ABI = [
  {
    type: "function",
    name: "mint",
    inputs: [
      { name: "token", type: "address" },
      { name: "to", type: "address" },
      { name: "amount", type: "uint256" },
    ],
    outputs: [{ name: "", type: "uint256" }],
    stateMutability: "nonpayable",
  },
] as const;

const WETH9_ABI = [
  { type: "function", name: "deposit", inputs: [], outputs: [], stateMutability: "payable" },
] as const;

const ERC20_ABI = [
  {
    type: "function",
    name: "balanceOf",
    inputs: [{ name: "account", type: "address" }],
    outputs: [{ name: "", type: "uint256" }],
    stateMutability: "view",
  },
] as const;

async function main() {
  if (!PRIVATE_KEY) throw new Error("PRIVATE_KEY is not set (see .env)");

  const account = privateKeyToAccount(PRIVATE_KEY);
  const publicClient = createPublicClient({ chain: sepolia, transport: http(RPC) });
  const wallet = createWalletClient({ account, chain: sepolia, transport: http(RPC) });

  console.log(`\nFunding ${account.address}\n${"─".repeat(60)}`);

  const eth = await publicClient.getBalance({ address: account.address });
  console.log(`ETH balance: ${formatEther(eth)}`);

  if (eth === 0n) {
    console.log("\nNo Sepolia ETH — this is the one thing a faucet must provide. Try:");
    console.log("  https://cloud.google.com/application/web3/faucet/ethereum/sepolia  (no account)");
    console.log("  https://sepolia-faucet.pk910.de                                    (mines in browser, no account)");
    console.log("  https://www.infura.io/faucet/sepolia");
    return;
  }

  // 1. Wrap ETH into WETH for collateral.
  if (eth > WRAP_ETH) {
    console.log(`\nWrapping ${formatEther(WRAP_ETH)} ETH into WETH…`);
    const hash = await wallet.writeContract({
      address: ASSETS.WETH.underlying,
      abi: WETH9_ABI,
      functionName: "deposit",
      value: WRAP_ETH,
    });
    await publicClient.waitForTransactionReceipt({ hash });
    console.log(`  done: ${hash}`);
  } else {
    console.log(`\nSkipping wrap — balance is below the ${formatEther(WRAP_ETH)} ETH target.`);
  }

  // 2. Mint borrowable/alternative assets from the unpermissioned Aave faucet.
  for (const symbol of ["USDC", "DAI"] as const) {
    const asset = ASSETS[symbol];
    const amount = 10_000n * 10n ** BigInt(asset.decimals);
    console.log(`\nMinting ${formatUnits(amount, asset.decimals)} ${symbol} from the Aave faucet…`);
    try {
      const hash = await wallet.writeContract({
        address: AAVE_V3.faucet,
        abi: FAUCET_ABI,
        functionName: "mint",
        args: [asset.underlying, account.address, amount],
      });
      await publicClient.waitForTransactionReceipt({ hash });
      console.log(`  done: ${hash}`);
    } catch (e) {
      console.log(`  failed: ${e instanceof Error ? e.message.split("\n")[0] : e}`);
    }
  }

  // 3. Report final balances.
  console.log(`\n${"─".repeat(60)}\nFinal balances:`);
  console.log(`  ETH   ${formatEther(await publicClient.getBalance({ address: account.address }))}`);
  for (const symbol of ["WETH", "USDC", "DAI"] as const) {
    const asset = ASSETS[symbol];
    const balance = (await publicClient.readContract({
      address: asset.underlying,
      abi: ERC20_ABI,
      functionName: "balanceOf",
      args: [account.address],
    })) as bigint;
    console.log(`  ${symbol.padEnd(5)} ${formatUnits(balance, asset.decimals)}`);
  }
  console.log();
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
