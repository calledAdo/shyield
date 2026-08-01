import { formatUnits, type Address } from "viem";
import type { PendingClaim } from "../../lib/pending-claim.js";

export interface PayoutViewState {
  claimable?: bigint;
  locked: boolean;
  underwritten: boolean;
  destination?: Address;
  pendingClaim?: PendingClaim;
  step?: "choose" | "route" | "receive-here" | "gasless" | "direct";
}

const back = (step: PayoutViewState["step"] = "choose") => `<button class="button text-button payout-back" type="button" data-payout-step="${step}"><i data-lucide="arrow-left"></i> Back</button>`;

export function payoutMarkup(input: PayoutViewState): string {
  const balance = input.claimable ?? 0n;
  if (input.pendingClaim) return `<section class="receive-panel payout-panel pending-payout"><p class="eyebrow">Receipt in progress</p><h2>Resume receipt</h2><p>Your request is safely recorded on Sepolia.</p><button id="resume-payout" class="button primary">Resume receipt</button><button id="dismiss-payout-recovery" class="button text-button" type="button">Remove saved recovery</button><p class="field-error" role="alert"></p></section>`;
  if (input.locked) return `<section class="receive-panel payout-panel"><h2>Receive USDC</h2><p>Your private balance is still loading.</p></section>`;
  if (balance === 0n) return "";
  const step = input.step ?? "choose";
  if (step === "route") return `<section class="receive-panel payout-panel">${back()}<p class="eyebrow">Another wallet</p><h2>Use another wallet</h2><p>Choose another EVM wallet as the destination.</p><form id="claim-transfer-form"><label for="payout-recipient">Receiving wallet</label><input id="payout-recipient" autocomplete="off" value="${input.destination ?? ""}" placeholder="0x..."><label for="payout-amount">Amount</label><div class="asset-input"><input id="payout-amount" inputmode="decimal" autocomplete="off" value="${formatUnits(balance, 6)}"><strong>USDC</strong></div><button class="button primary">Continue</button><p class="field-error" role="alert"></p></form></section>`;
  if (step === "receive-here") return `<section class="receive-panel payout-panel">${back()}<p class="eyebrow">Connected wallet</p><h2>Receive here</h2><p>Receive in the wallet you are using now.</p><div class="payout-choices"><button class="payout-choice" type="button" data-payout-step="direct"><i data-lucide="wallet"></i><span><strong>Receive USDC</strong><small>Confirm with this wallet</small></span><i data-lucide="chevron-right"></i></button><button class="payout-choice" type="button" data-payout-step="gasless"><i data-lucide="fuel"></i><span><strong>Receive without ETH</strong><small>Sign for a relayer</small></span><i data-lucide="chevron-right"></i></button></div></section>`;
  if (step === "gasless") return `<section class="receive-panel payout-panel">${back("receive-here")}<p class="eyebrow">No ETH required</p><h2>Receive without ETH</h2><p>Sign a one-hour claim package for a relayer.</p><button id="create-gasless-claim" class="button primary"><i data-lucide="signature"></i> Create claim</button><div id="claim-package-output" class="claim-package-output" hidden><label for="claim-package">Claim package</label><div class="copy-field"><textarea id="claim-package" readonly rows="3"></textarea><button id="copy-claim-package" class="icon-button" type="button" aria-label="Copy claim package"><i data-lucide="copy"></i></button></div><p aria-live="polite"></p></div></section>`;
  if (step === "direct") return `<section class="receive-panel payout-panel">${back("receive-here")}<p class="eyebrow">Connected wallet</p><h2>Receive USDC</h2><button id="claim-funds" class="button primary">Receive USDC</button><p class="field-error" role="alert"></p></section>`;
  return `<section class="receive-panel payout-panel"><p class="eyebrow">Funds ready</p><h2>Where should the USDC arrive?</h2><div class="payout-choices"><button id="choose-this-wallet" class="payout-choice" type="button" data-payout-step="receive-here"><i data-lucide="wallet"></i><span><strong>Receive here</strong><small>Use the connected wallet</small></span><i data-lucide="chevron-right"></i></button><button id="choose-another-wallet" class="payout-choice" type="button" data-payout-step="route"><i data-lucide="wallet-cards"></i><span><strong>Use another wallet</strong><small>Choose a separate destination</small></span><i data-lucide="chevron-right"></i></button></div></section>`;
}

export function relayMarkup(): string {
  return `<section class="relay-panel"><p class="eyebrow">Receipt relay</p><h3>Relay claim</h3><form id="relay-form"><label for="relay-package">Claim package</label><textarea id="relay-package" rows="4" autocomplete="off"></textarea><button class="button primary">Relay claim</button><p id="relay-result" class="field-error" role="alert"></p></form></section>`;
}
