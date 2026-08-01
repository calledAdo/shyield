import { poolPath, type PoolRef } from "../../lib/pools.js";
import type { PoolSummary } from "./model.js";

export type PoolRowState =
  | { status: "loading"; ref: PoolRef }
  | { status: "error"; ref: PoolRef; message: string }
  | { status: "ready"; summary: PoolSummary };

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[character]!);
}

function percentFromBps(value: bigint): string {
  const whole = value / 100n;
  const fraction = value % 100n;
  return `${whole}${fraction === 0n ? "" : `.${fraction.toString().padStart(2, "0").replace(/0+$/, "")}`}%`;
}

function loadingRow(ref: PoolRef): string {
  return `<div class="pool-row pool-row-loading" data-pool="${ref.address}" aria-busy="true">
    <span class="pool-market"><span class="pool-token-pair" aria-hidden="true"><b>W</b><b>$</b></span><span><strong>Loading market</strong><small>Ethereum Sepolia</small></span></span>
    <span class="pool-row-skeleton"></span><span class="pool-row-skeleton"></span><span class="pool-row-skeleton"></span><span class="pool-row-skeleton"></span><span></span>
  </div>`;
}

function errorRow(ref: PoolRef, message: string): string {
  return `<div class="pool-row pool-row-error" data-pool="${ref.address}">
    <span class="pool-market"><i data-lucide="triangle-alert"></i><span><strong>Pool unavailable</strong><small>${escapeHtml(message)}</small></span></span>
    <span class="pool-error-action"><button type="button" class="button quiet" data-retry-pool="${ref.address}"><i data-lucide="refresh-cw"></i> Retry</button></span>
  </div>`;
}

function readyRow(summary: PoolSummary): string {
  const market = `${summary.collateral.symbol} / ${summary.borrow.symbol}`;
  return `<a class="pool-row pool-row-ready" href="${poolPath(summary.ref)}" data-route aria-label="Open ${escapeHtml(market)} pool">
    <span class="pool-market"><span class="pool-token-pair" aria-hidden="true"><b>${escapeHtml(summary.collateral.symbol.slice(0, 1))}</b><b>$</b></span><span><strong>${escapeHtml(market)}</strong><small>Ethereum Sepolia</small></span></span>
    <span data-label="Mode"><strong>${summary.managed ? "Managed" : "Permissionless"}</strong></span>
    <span data-label="Max LTV">${percentFromBps(summary.maxLtvBps)}</span>
    <span data-label="Privacy fee">${percentFromBps(summary.privacyFeeBps)}</span>
    <span data-label="Batch">${summary.epochDuration} sec</span>
    <i data-lucide="chevron-right" aria-hidden="true"></i>
  </a>`;
}

export function poolDirectoryRowsMarkup(states: readonly PoolRowState[]): string {
  return states.map((state) => {
    if (state.status === "loading") return loadingRow(state.ref);
    if (state.status === "error") return errorRow(state.ref, state.message);
    return readyRow(state.summary);
  }).join("");
}
