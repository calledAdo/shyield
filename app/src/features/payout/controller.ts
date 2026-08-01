import { formatUnits, getAddress, isAddress, parseUnits } from "viem";
import { serializeRelayPackage } from "../../lib/claim-authorization.js";
import { errorMessage } from "../../lib/errors.js";
import { pendingClaimStore, type PendingClaim } from "../../lib/pending-claim.js";
import type { ProtocolService } from "../../lib/protocol.js";
import type { WriteProgress } from "../../lib/transactions.js";
import { actionController, type ActionHandle } from "../../ui/action-controller.js";
import { mirrorAction } from "../../ui/activity.js";
import type { Address, Hex } from "viem";
import { claimTransferOutcome, loadReceivingPreference, receivingMode, saveReceivingPreference, validateClaimTransfer } from "./model.js";

export interface BindPayoutInput {
  root: HTMLElement;
  protocol: ProtocolService;
  claimable: bigint;
  borrowingWallet: Address;
  pendingClaim?: PendingClaim;
  refresh(): Promise<bigint | undefined>;
  isCurrent(): boolean;
}

export interface PendingClaimOperations {
  resolve(handle: Hex): Promise<{ decryptionProof: Hex }>;
  finalize(handle: Hex, proof: Hex): Promise<unknown>;
  remove(): void;
}

export async function completePendingClaim(pending: PendingClaim, operations: PendingClaimOperations): Promise<void> {
  const resolved = await operations.resolve(pending.handle);
  await operations.finalize(pending.handle, resolved.decryptionProof);
  operations.remove();
}

export function validatePayoutLiquidity(amount: bigint, available: bigint): void {
  if (available >= amount) return;
  throw new Error(`This receipt is still completing. ${formatUnits(available, 6)} USDC is currently available for this ${formatUnits(amount, 6)} USDC receipt. Try again shortly.`);
}

export function lockActionButton(button: HTMLButtonElement): boolean {
  if (button.disabled) return false;
  button.disabled = true;
  return true;
}

function preference(account: Address, pool: Address): Address | undefined {
  try {
    return loadReceivingPreference(sessionStorage, account, pool);
  } catch {
    return undefined;
  }
}

export function preferredDestination(account: Address, pool: Address): Address | undefined {
  return preference(account, pool);
}

export function pendingForOwner(account: Address, pool: Address): PendingClaim | undefined {
  return pendingClaimStore.forOwner(pool, account);
}

async function copyPackage(value: string): Promise<void> {
  if (!navigator.clipboard?.writeText) throw new Error("Clipboard access is unavailable. Select the package and copy it manually.");
  await navigator.clipboard.writeText(value);
}

function beginCurrentAction(root: HTMLElement, protocol: ProtocolService, label: string, detail: string): ActionHandle {
  const snapshot = actionController.snapshot;
  if (!snapshot || snapshot.phase !== "input") throw new Error("Open Receive before starting this action.");
  const action = mirrorAction(root, {
    scope: { chainId: protocol.pool.chainId, pool: protocol.pool.address, account: protocol.account },
    label,
    kind: "receive",
    deferred: false,
  }, actionController.begin(snapshot.id));
  action.preparing(detail);
  return action;
}

function progressFor(action: ActionHandle, wallet: string, confirming: string): WriteProgress {
  return {
    onWalletPrompt: () => action.wallet(wallet),
    onHash: (hash) => action.confirming(hash, confirming),
  };
}

export function bindPayout(container: HTMLElement, input: BindPayoutInput): void {
  const { root, protocol } = input;
  const finishPending = async (pending: PendingClaim, action: ActionHandle) => completePendingClaim(pending, {
    resolve: async (handle) => {
      action.preparing("Preparing the final USDC amount privately.");
      const result = await protocol.pollNox(() => protocol.nox.publicDecrypt(handle));
      if (!input.isCurrent()) throw new Error("Payout is ready to resume.");
      validatePayoutLiquidity(result.value as bigint, await protocol.payoutLiquidity());
      return { decryptionProof: result.decryptionProof as Hex };
    },
    finalize: (handle, proof) => protocol.finalizeClaim(handle, proof, progressFor(
      action,
      "Confirm the final payout in your wallet",
      "Confirming the USDC payout on Sepolia",
    )),
    remove: () => pendingClaimStore.remove(protocol.pool.address, pending.handle),
  });

  container.querySelector<HTMLFormElement>("#claim-transfer-form")?.addEventListener("submit", async (event) => {
    event.preventDefault();
    const form = event.currentTarget as HTMLFormElement;
    const error = form.querySelector<HTMLElement>(".field-error")!;
    const submit = form.querySelector<HTMLButtonElement>('button[type="submit"], button:not([type])')!;
    const destinationRaw = form.querySelector<HTMLInputElement>("#payout-recipient")!.value.trim();
    if (!lockActionButton(submit)) return;
    let action: ActionHandle | undefined;
    try {
      if (!isAddress(destinationRaw)) throw new Error("Enter a valid receiving wallet.");
      const destination = getAddress(destinationRaw);
      const mode = receivingMode(destination, input.borrowingWallet);
      if (mode.kind === "direct") throw new Error(mode.warning);
      const amount = parseUnits(form.querySelector<HTMLInputElement>("#payout-amount")!.value, 6);
      validateClaimTransfer(amount, input.claimable);
      action = beginCurrentAction(root, protocol, "Move funds to receiving wallet", "Preparing the private move.");
      await protocol.transferClaim(destination, amount, progressFor(
        action,
        "Confirm the receiving wallet in your wallet",
        "Confirming the private move on Sepolia",
      ));
      try {
        saveReceivingPreference(sessionStorage, protocol.account, protocol.pool.address, destination);
      } catch {
        // Storage is a convenience only; a successful transfer must not be reported as failed.
      }
      if (!input.isCurrent()) return;
      const refreshed = await input.refresh();
      const currentStatus = container.querySelector<HTMLElement>(".payout-panel .field-error") ?? error;
      const outcome = claimTransferOutcome(input.claimable, refreshed ?? input.claimable, amount);
      if (outcome.verified) action.complete(outcome.message);
      else action.fail(new Error(outcome.message));
      currentStatus.className = outcome.verified ? "verified" : "field-error";
      currentStatus.textContent = outcome.message;
    } catch (reason) {
      action?.fail(reason);
      if (!input.isCurrent()) return;
      error.className = "field-error";
      error.textContent = errorMessage(reason);
    } finally {
      if (input.isCurrent() && submit.isConnected) submit.disabled = false;
    }
  });

  container.querySelector<HTMLButtonElement>("#create-gasless-claim")?.addEventListener("click", async (event) => {
    const button = event.currentTarget as HTMLButtonElement;
    const output = container.querySelector<HTMLElement>("#claim-package-output")!;
    const textarea = container.querySelector<HTMLTextAreaElement>("#claim-package")!;
    const status = output.querySelector<HTMLElement>("p")!;
    if (!lockActionButton(button)) return;
    try {
      const deadline = BigInt(Math.floor(Date.now() / 1_000) + 3_600);
      const pkg = await protocol.createClaimAuthorization(deadline);
      if (!input.isCurrent()) return;
      textarea.value = serializeRelayPackage(pkg);
      output.hidden = false;
      status.className = "verified";
      status.textContent = "Share this package with any relayer. It expires in one hour.";
      textarea.focus();
    } catch (reason) {
      if (!input.isCurrent()) return;
      output.hidden = false;
      status.className = "field-error";
      status.textContent = errorMessage(reason);
    } finally {
      if (input.isCurrent()) button.disabled = false;
    }
  });

  container.querySelector<HTMLButtonElement>("#copy-claim-package")?.addEventListener("click", async () => {
    const textarea = container.querySelector<HTMLTextAreaElement>("#claim-package")!;
    const status = container.querySelector<HTMLElement>("#claim-package-output p")!;
    try {
      await copyPackage(textarea.value);
      status.className = "verified";
      status.textContent = "Claim package copied. It expires in one hour.";
    } catch (reason) {
      textarea.select();
      status.className = "field-error";
      status.textContent = errorMessage(reason);
    }
  });

  container.querySelector<HTMLButtonElement>("#claim-funds")?.addEventListener("click", async (event) => {
    const button = event.currentTarget as HTMLButtonElement;
    const error = button.parentElement!.querySelector<HTMLElement>(".field-error")!;
    if (!lockActionButton(button)) return;
    let action: ActionHandle | undefined;
    try {
      action = beginCurrentAction(root, protocol, "Prepare USDC payout", "Preparing your USDC payout.");
      const requested = await protocol.requestClaim(progressFor(
        action,
        "Confirm the payout request in your wallet",
        "Confirming the payout request on Sepolia",
      ));
      const pending: PendingClaim = { owner: protocol.account, handle: requested.handle, requestHash: requested.hash };
      pendingClaimStore.save(protocol.pool.address, pending);
      await finishPending(pending, action);
      action.complete("USDC received. Your live position is updating.");
      if (input.isCurrent()) await input.refresh();
    } catch (reason) {
      action?.fail(reason);
      const message = errorMessage(reason);
      if (input.isCurrent()) error.textContent = message;
      button.disabled = false;
      if (input.isCurrent() && pendingForOwner(protocol.account, protocol.pool.address)) {
        await input.refresh();
        const currentStatus = container.querySelector<HTMLElement>(".pending-payout .field-error");
        if (currentStatus) currentStatus.textContent = `The payout is prepared and can be resumed. ${message}`;
      }
    }
  });

  container.querySelector<HTMLButtonElement>("#resume-payout")?.addEventListener("click", async (event) => {
    const button = event.currentTarget as HTMLButtonElement;
    const error = button.parentElement!.querySelector<HTMLElement>(".field-error")!;
    const pending = input.pendingClaim ?? pendingForOwner(protocol.account, protocol.pool.address);
    if (!pending) return;
    if (!lockActionButton(button)) return;
    let action: ActionHandle | undefined;
    try {
      action = beginCurrentAction(root, protocol, "Resume USDC payout", "Resuming the protected payout.");
      await finishPending(pending, action);
      action.complete("USDC received. Your live position is updating.");
      if (input.isCurrent()) await input.refresh();
    } catch (reason) {
      action?.fail(reason);
      if (input.isCurrent()) error.textContent = errorMessage(reason);
      button.disabled = false;
    }
  });

  container.querySelector<HTMLButtonElement>("#dismiss-payout-recovery")?.addEventListener("click", () => {
    const pending = input.pendingClaim ?? pendingForOwner(protocol.account, protocol.pool.address);
    if (!pending) return;
    pendingClaimStore.remove(protocol.pool.address, pending.handle);
    actionController.dismiss();
    void input.refresh();
  });
}
