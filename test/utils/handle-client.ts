import { createWalletClient, http, type Hex } from "viem";
import { mnemonicToAccount } from "viem/accounts";
import { hardhat } from "viem/chains";
import { createViemHandleClient } from "@iexec-nox/handle";
import { NOX_COMPUTE_ADDRESS, handleGatewayUrl, RPC_URL } from "@iexec-nox/nox-hardhat-plugin";

/** The mnemonic Hardhat's in-process node funds its accounts from. */
const HARDHAT_MNEMONIC = "test test test test test test test test test test test junk";

/**
 * A Nox handle client that really is bound to account `index`, rather than to account 0.
 *
 * `nox.encryptInput` binds the EIP-712 input proof to the plugin's first signer, and on-chain
 * `fromExternal` rejects any proof whose owner is not `msg.sender`. That makes the plugin helper
 * single-account by construction — but the unlinkability properties only appear across SEVERAL
 * addresses: cover traffic, the k-anonymity floor, and paying a claim to an address that never
 * borrowed.
 *
 * Passing a Hardhat wallet client straight to `createViemHandleClient` does NOT work, and fails in
 * a way worth recording: the SDK resolves its identity with `walletClient.getAddresses()[0]`, and
 * a Hardhat client answers that over RPC with EVERY node account. So a client built for account 1
 * still signs and decrypts as account 0 — encryption then reverts with "Owner mismatch", and
 * decryption reports the handle as non-existent. Building on a local HD account fixes it:
 * `getAddresses()` returns exactly one address.
 *
 * This is the same factory the plugin itself uses, with a different signer — not a bypass. The
 * subgraph URL is the plugin's own placeholder; the SDK validates the field but nothing here
 * queries it.
 *
 * @param index Account index, matching the order of `viem.getWalletClients()`.
 * @param expectedAddress The address that index must resolve to. Checked, because a silent
 *   mismatch here would produce confusing ACL failures far from the cause.
 */
export async function handleClientForIndex(index: number, expectedAddress: Hex) {
  const account = mnemonicToAccount(HARDHAT_MNEMONIC, { addressIndex: index });
  if (account.address.toLowerCase() !== expectedAddress.toLowerCase()) {
    throw new Error(
      `Account ${index} derives to ${account.address} but Hardhat reports ${expectedAddress}. ` +
        `The local node is not using the standard test mnemonic.`,
    );
  }

  const wallet = createWalletClient({ account, chain: hardhat, transport: http(RPC_URL) });
  return createViemHandleClient(wallet, {
    smartContractAddress: NOX_COMPUTE_ADDRESS,
    gatewayUrl: handleGatewayUrl(),
    subgraphUrl: "https://example.com/subgraphs/id/none",
  });
}
