import type { Address } from "viem";
import type { EpochStatus } from "../../lib/types.js";

export interface ProtocolViewState {
  pool: Address;
  managed: boolean;
  maxLtvBps: bigint;
  privacyFeeBps: bigint;
  epochDuration: bigint;
  currentEpoch: bigint;
  endsAt: bigint;
  epochStatus: EpochStatus;
  aavePool: Address;
  explorerBaseUrl: string;
  now: bigint;
}

export function operationsMarkup(input: ProtocolViewState): string {
  const remaining = input.endsAt > input.now ? input.endsAt - input.now : 0n;
  return `<section class="operations-view protocol-view" aria-labelledby="protocol-title"><header><p class="eyebrow">Live protocol</p><h2 id="protocol-title">How this pool works</h2><p>Read directly from Ethereum Sepolia.</p></header>
    <dl class="protocol-facts"><div><dt>Pool</dt><dd><a href="${input.explorerBaseUrl}/address/${input.pool}" target="_blank" rel="noreferrer"><code>${input.pool}</code></a></dd></div><div><dt>Mode</dt><dd>${input.managed ? "Managed" : "Permissionless"}</dd></div><div><dt>Maximum LTV</dt><dd>${Number(input.maxLtvBps) / 100}%</dd></div><div><dt>Privacy fee</dt><dd>${Number(input.privacyFeeBps) / 100}%</dd></div><div><dt>Private batch</dt><dd>${input.epochDuration} sec</dd></div><div><dt>Current batch</dt><dd>${input.currentEpoch} · ${remaining}s remaining</dd></div><div><dt>Batch state</dt><dd>${input.epochStatus.settled ? "Settled" : input.epochStatus.canceled ? "Canceled" : input.epochStatus.closed ? "Completing" : "Open"}</dd></div><div><dt>Aave v3 pool</dt><dd><a href="${input.explorerBaseUrl}/address/${input.aavePool}" target="_blank" rel="noreferrer"><code>${input.aavePool}</code></a></dd></div></dl>
    <p class="protocol-note"><i data-lucide="shield-check"></i> Nox processes private position changes; one batch net settles against unmodified Aave v3.</p></section>`;
}
