import { formatUnits } from "viem";
import type { PendingClaim } from "../../lib/pending-claim.js";
import type { PositionSnapshot, PrivatePosition } from "../../lib/types.js";
import type { PortfolioSummary } from "./model.js";
import type { WalletBalanceState } from "./wallet-balances.js";

export interface BorrowViewState {
  position: PositionSnapshot;
  privatePosition?: PrivatePosition;
  portfolio?: PortfolioSummary;
  privateAccess?: "loading" | "ready" | "failed";
  pendingClaim?: PendingClaim;
  refreshDelayed?: boolean;
  walletBalances?: WalletBalanceState;
}

function privateAmount(value: bigint | undefined, access: BorrowViewState["privateAccess"]): string {
  if (access === "failed") return "Private values unavailable";
  if (access !== "ready" || value === undefined) return "Loading privately...";
  return `${formatUnits(value, 6)} USDC`;
}

function walletAmount(
  state: WalletBalanceState,
  asset: "WETH" | "USDC",
): string {
  if (state.status === "loading") return "Loading...";
  if (state.status === "error") return "Unavailable";
  return `${formatUnits(asset === "WETH" ? state.weth : state.usdc, asset === "WETH" ? 18 : 6)} ${asset}`;
}

export function borrowMarkup(state: BorrowViewState): string {
  const { position, privatePosition, portfolio } = state;
  const privateReady = state.privateAccess === "ready";
  const pending = position.pendingPositions > 0n;
  const managedBlocked = position.managed && !position.underwritten;
  const borrowDisabled = !privateReady || pending || managedBlocked || !portfolio?.available;
  const repayDisabled = !privateReady || pending || !privatePosition?.currentDebt;
  const withdrawDisabled = !privateReady || pending || position.collateral === 0n;
  const receiveVisible = Boolean(state.pendingClaim || (privateReady && privatePosition?.claimable));
  const walletBalances = state.walletBalances ?? { status: "loading" };

  return `<section class="borrow-view portfolio-view" aria-labelledby="portfolio-heading">
    <header class="portfolio-heading"><div><p class="eyebrow">Ethereum Sepolia · Aave v3</p><h2 id="portfolio-heading">Portfolio</h2><p>Supply collateral, borrow USDC, and manage your position.</p></div>
      <span class="protection-status"><i data-lucide="shield-check"></i> Privacy active</span></header>
    <section class="wallet-balance-band" aria-labelledby="wallet-balances-title">
      <div class="wallet-balance-heading"><span id="wallet-balances-title">Wallet balances</span><small><i data-lucide="radio"></i> Live on Sepolia</small></div>
      <div class="wallet-balance-item" data-wallet-balance="WETH"><span class="asset-mark weth-mark">W</span><span><small>WETH · In wallet</small><strong>${walletAmount(walletBalances, "WETH")}</strong></span></div>
      <div class="wallet-balance-item" data-wallet-balance="USDC"><span class="asset-mark usdc-mark">$</span><span><small>USDC · In wallet</small><strong>${walletAmount(walletBalances, "USDC")}</strong></span></div>
    </section>
    <div class="metric-strip portfolio-metrics">
      <div><span>Available to borrow</span><strong data-private-value>${privateAmount(portfolio?.available, state.privateAccess)}</strong></div>
      <div><span>Supplied collateral · Public</span><strong>${formatUnits(position.collateral, 18)} WETH</strong></div>
      <div><span>Borrowed</span><strong data-private-value>${privateAmount(privatePosition?.currentDebt, state.privateAccess)}</strong></div>
      <div><span>Ready to receive</span><strong data-private-value>${privateAmount(privatePosition?.claimable, state.privateAccess)}</strong></div>
    </div>
    ${state.privateAccess === "failed" ? `<section class="private-retry" role="status"><span>Your public position is available, but private values could not be loaded.</span><button id="retry-private-access" class="button quiet" type="button"><i data-lucide="refresh-cw"></i> Retry private access</button></section>` : ""}
    ${state.refreshDelayed ? `<p class="refresh-delayed" role="status"><i data-lucide="cloud-off"></i> Live refresh delayed. Showing your last confirmed position.</p>` : ""}
    <section class="position-section" aria-labelledby="positions-heading"><header><div><p class="eyebrow">Account positions</p><h2 id="positions-heading">Supply and borrow</h2></div>${pending ? '<button class="pending-activity-link" type="button" data-open-activity><i data-lucide="clock-3"></i> Action pending</button>' : '<span class="live-label"><i data-lucide="radio"></i> Live on Sepolia</span>'}</header>
      <div class="position-table" role="table" aria-label="Your supplied and borrowed assets">
        <div class="position-table-head" role="row"><span>Asset</span><span>Your balance</span><span>Available</span><span class="sr-only">Actions</span></div>
        <div class="asset-row" role="row" data-asset="WETH">
          <div class="asset-identity"><span class="asset-mark weth-mark">W</span><div><strong>WETH</strong><span>Collateral</span></div></div>
          <div class="asset-value"><span>Supplied</span><strong>${formatUnits(position.collateral, 18)} WETH</strong></div>
          <div class="asset-value"><span>Visibility</span><strong>Public</strong></div>
          <div class="asset-actions"><button id="open-supply" class="button primary" type="button">Supply</button><button id="open-withdraw" class="button quiet" type="button" ${withdrawDisabled ? "disabled" : ""}>Withdraw</button></div>
        </div>
        <div class="asset-row" role="row" data-asset="USDC">
          <div class="asset-identity"><span class="asset-mark usdc-mark">$</span><div><strong>USDC</strong><span>Private position</span></div></div>
          <div class="asset-value"><span>Borrowed</span><strong data-private-value>${privateAmount(privatePosition?.currentDebt, state.privateAccess)}</strong></div>
          <div class="asset-value"><span>Available</span><strong data-private-value>${privateAmount(portfolio?.available, state.privateAccess)}</strong></div>
          <div class="asset-actions"><button id="open-borrow" class="button primary" type="button" ${borrowDisabled ? "disabled" : ""}>Borrow</button><button id="open-repay" class="button quiet" type="button" ${repayDisabled ? "disabled" : ""}>Repay</button></div>
        </div>
        ${receiveVisible ? `<div class="asset-row receive-row" role="row" data-asset="USDC payout"><div class="asset-identity"><span class="asset-mark receive-mark"><i data-lucide="wallet-cards"></i></span><div><strong>USDC</strong><span>Ready to receive</span></div></div><div class="asset-value"><span>Ready</span><strong data-private-value>${privateAmount(privatePosition?.claimable, state.privateAccess)}</strong></div><div class="asset-value"><span>Destination</span><strong>Choose at receipt</strong></div><button id="open-receive" class="button quiet" type="button">${state.pendingClaim ? "Resume" : "Receive"}</button></div>` : ""}
      </div>
    </section>
    <aside class="position-summary"><dl><div><dt>Pool mode</dt><dd>${position.managed ? "Managed" : "Permissionless"}</dd></div><div><dt>Privacy fee</dt><dd>${Number(position.privacyFeeBps) / 100}%</dd></div></dl><details><summary>Privacy details</summary><p>Your borrow, repayment, debt, and available balance stay private. Collateral and batch timing are public.</p></details></aside>
  </section>`;
}
