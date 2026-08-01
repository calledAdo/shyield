import { formatUnits, parseUnits } from "viem";
import { publicClient } from "../../lib/clients.js";
import { errorMessage } from "../../lib/errors.js";
import { pendingActionStore } from "../../lib/pending-action.js";
import { keeperHealth } from "../../lib/keeper-health.js";
import type { ActivityKind, ActivityScope } from "../../lib/activity-store.js";
import type { ProtocolService } from "../../lib/protocol.js";
import type { PositionSnapshot, PositionState, PrivatePosition } from "../../lib/types.js";
import type { PendingClaim } from "../../lib/pending-claim.js";
import { currentActionDialog } from "../../ui/shell.js";
import { runMirroredAction } from "../../ui/activity.js";
import { renderIcons } from "../../ui/icons.js";
import type { PositionObserver } from "../position/observer.js";
import { bindPayout, pendingForOwner, preferredDestination } from "../payout/controller.js";
import { payoutMarkup, type PayoutViewState } from "../payout/view.js";
import { executeRepay } from "../repay/actions.js";
import { quoteRepay } from "../repay/model.js";
import { executeWithdrawal } from "../withdraw/actions.js";
import { executeBorrow, executeSupply } from "./actions.js";
import { derivePortfolio, quoteBorrow, type PortfolioSummary } from "./model.js";
import { borrowMarkup } from "./view.js";
import { WalletBalanceReader, type WalletBalanceState } from "./wallet-balances.js";

type IsCurrent = () => boolean;

type WalletBalanceProtocol = Pick<
  ProtocolService,
  "collateralAsset" | "borrowAsset" | "tokenBalance"
>;

export function walletBalanceReaderFor(protocol: WalletBalanceProtocol): WalletBalanceReader {
  return new WalletBalanceReader({
    assets: async () => {
      const [weth, usdc] = await Promise.all([
        protocol.collateralAsset(),
        protocol.borrowAsset(),
      ]);
      return { weth, usdc };
    },
    balance: (asset) => protocol.tokenBalance(asset),
  });
}

function escapeText(value: string): string {
  return value.replace(/[&<>"']/g, (character) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[character]!);
}

export function walletRequestPreview(requests: readonly string[]): string {
  return `<section class="wallet-request-preview"><strong>Wallet requests</strong><ol>${requests.map((request) => `<li>${escapeText(request)}</li>`).join("")}</ol></section>`;
}

function portfolioFor(state: PositionState): PortfolioSummary | undefined {
  const position = state.publicPosition;
  const privatePosition = state.privatePosition;
  if (!position || !privatePosition || state.privateAccess !== "ready") return undefined;
  return derivePortfolio({
    publicCap: position.publicCap, creditLimit: privatePosition.creditLimit,
    currentDebt: privatePosition.currentDebt, reservedBorrow: privatePosition.reservedBorrow,
    managed: position.managed, maxLtvBps: position.maxLtvBps, liquidationLtvBps: position.liquidationLtvBps,
  });
}

function amountField(id: string, asset: string, helper: string): { nodes: Node[]; input: HTMLInputElement } {
  const label = document.createElement("label"); label.htmlFor = id; label.innerHTML = `Amount <span>${helper}</span>`;
  const field = document.createElement("div"); field.className = "asset-input";
  const input = document.createElement("input"); input.id = id; input.inputMode = "decimal"; input.placeholder = "0.00"; input.autocomplete = "off";
  const symbol = document.createElement("strong"); symbol.textContent = asset; field.append(input, symbol);
  return { nodes: [label, field], input };
}

function quoteRows(rows: readonly [string, () => string][]): HTMLElement {
  const output = document.createElement("dl"); output.className = "action-quote";
  const render = () => { output.innerHTML = rows.map(([label, value]) => `<div><dt>${label}</dt><dd>${value()}</dd></div>`).join(""); };
  output.dataset.render = "quote";
  (output as HTMLElement & { renderQuote?: () => void }).renderQuote = render;
  render(); return output;
}

function report(root: HTMLElement, error: unknown): void {
  const output = root.querySelector<HTMLElement>("#connection-error");
  if (output) output.textContent = errorMessage(error);
}

export function mountBorrow(root: HTMLElement, protocol: ProtocolService, observer: PositionObserver, isCurrent: IsCurrent = () => true): () => void {
  const panel = root.querySelector<HTMLElement>("#desk-panel")!;
  const activityScope: ActivityScope = {
    chainId: protocol.pool.chainId,
    pool: protocol.pool.address,
    account: protocol.account,
  };
  const walletBalanceReader = walletBalanceReaderFor(protocol);
  let walletBalances: WalletBalanceState = walletBalanceReader.snapshot;
  let latestState: PositionState | undefined;
  let lastBalanceRefreshAt: number | undefined;
  let balanceRefreshStarted = false;
  let disposed = false;

  const openAmountAction = (input: {
    title: string; description: string; asset: string; helper: string; trigger: HTMLButtonElement;
    kind: ActivityKind; deferred: boolean; walletRequests: readonly string[];
    quote?: (amount: bigint) => readonly [string, string][];
    run(amount: bigint, action: Parameters<Parameters<typeof runMirroredAction>[3]>[0]): Promise<unknown>;
  }) => {
    const field = amountField("action-amount", input.asset, input.helper);
    const walletRequests = document.createElement("div");
    walletRequests.innerHTML = walletRequestPreview(input.walletRequests);
    let amount = 0n;
    const quote = input.quote ? quoteRows(input.quote(0n).map(([label]) => [label, () => input.quote!(amount).find(([next]) => next === label)?.[1] ?? "-"])) : undefined;
    field.input.addEventListener("input", () => {
      try { amount = parseUnits(field.input.value || "0", input.asset === "WETH" ? 18 : 6); }
      catch { amount = 0n; }
      (quote as HTMLElement & { renderQuote?: () => void })?.renderQuote?.();
    });
    try {
      currentActionDialog().openForm({
        title: input.title, description: input.description,
        content: [...field.nodes, ...(quote ? [quote] : []), walletRequests], submitLabel: input.title, trigger: input.trigger,
        onSubmit: async (action) => { await runMirroredAction(root, {
          scope: activityScope, label: input.title, kind: input.kind, deferred: input.deferred,
        }, action, (tracked) => input.run(parseUnits(field.input.value, input.asset === "WETH" ? 18 : 6), tracked)); },
      });
      field.input.focus();
    } catch (error) { report(root, error); }
  };

  const bind = (state: PositionState, portfolio?: PortfolioSummary, pendingClaim?: PendingClaim) => {
    const position = state.publicPosition!;
    const privatePosition = state.privatePosition;
    panel.querySelector<HTMLButtonElement>("#retry-private-access")?.addEventListener("click", () => void observer.refreshPrivateNow());
    panel.querySelector<HTMLButtonElement>("#open-supply")?.addEventListener("click", async (event) => {
      const trigger = event.currentTarget as HTMLButtonElement;
      const asset = await protocol.collateralAsset();
      openAmountAction({ title: "Supply WETH", description: "Add collateral to increase your borrowing capacity.", asset: "WETH", helper: "From your wallet", trigger,
        kind: "supply", deferred: false, walletRequests: ["1 of 2 · Enable WETH if needed", "2 of 2 · Supply WETH"],
        run: (amount, action) => executeSupply(amount, {
          balance: () => protocol.tokenBalance(asset), allowance: () => protocol.tokenAllowance(asset),
          approve: (value, progress) => protocol.approveCollateral(value, progress), deposit: (value, progress) => protocol.deposit(value, progress), refresh: () => observer.refreshNow(),
        }, action),
      });
    });
    panel.querySelector<HTMLButtonElement>("#open-borrow")?.addEventListener("click", (event) => {
      if (!portfolio) return;
      openAmountAction({ title: "Borrow USDC", description: "Your request joins the current private batch.", asset: "USDC", helper: `${formatUnits(portfolio.available, 6)} available`, trigger: event.currentTarget as HTMLButtonElement,
        kind: "borrow", deferred: true, walletRequests: ["1 transaction · Submit private borrow request"],
        quote: (amount) => { const q = quoteBorrow(amount, position.privacyFeeBps); return [["You receive", `${formatUnits(q.proceeds, 6)} USDC`], ["Privacy fee", `${formatUnits(q.fee, 6)} USDC`], ["Debt increase", `${formatUnits(q.debtIncrease, 6)} USDC`]]; },
        run: (amount, action) => executeBorrow(amount, {
          chainId: protocol.pool.chainId, available: portfolio.available, privacyFeeBps: position.privacyFeeBps, epoch: position.currentEpoch, endsAt: position.epochEndsAt,
          pool: protocol.pool.address, account: protocol.account, liquidity: () => protocol.usdcLiquidity(),
          keeperReady: () => keeperHealth.ensureReady(),
          ethBalance: () => publicClient.getBalance({ address: protocol.account }), gasPrice: () => publicClient.getGasPrice(),
          prepare: (value, direction) => protocol.prepareAction(value, direction), estimate: (prepared) => protocol.estimateAction(prepared),
          send: (prepared, progress) => protocol.sendPreparedAction(prepared, progress), savePending: (pending) => pendingActionStore.save(pending), refresh: () => observer.refreshNow(),
        }, action),
      });
    });
    panel.querySelector<HTMLButtonElement>("#open-repay")?.addEventListener("click", async (event) => {
      if (!privatePosition) return;
      const trigger = event.currentTarget as HTMLButtonElement;
      const asset = await protocol.borrowAsset();
      openAmountAction({ title: "Repay USDC", description: "Repayment joins the same private batch as borrowing.", asset: "USDC", helper: `${formatUnits(privatePosition.currentDebt, 6)} borrowed`, trigger,
        kind: "repay", deferred: true, walletRequests: ["Enable USDC if needed", "Fund private balance if needed", "Submit private repayment"],
        quote: (amount) => { try { const q = quoteRepay(amount, privatePosition.currentDebt, position.privacyFeeBps); return [["Debt reduction", `${formatUnits(q.principal, 6)} USDC`], ["Privacy fee", `${formatUnits(q.fee, 6)} USDC`], ["Total required", `${formatUnits(q.total, 6)} USDC`]]; } catch { return [["Debt reduction", "0 USDC"], ["Privacy fee", "0 USDC"], ["Total required", "0 USDC"]]; } },
        run: (amount, action) => executeRepay(amount, {
          chainId: protocol.pool.chainId, pool: protocol.pool.address, account: protocol.account, epoch: position.currentEpoch, endsAt: position.epochEndsAt,
          currentDebt: privatePosition.currentDebt, privateBalance: privatePosition.claimable, privacyFeeBps: position.privacyFeeBps,
          keeperReady: () => keeperHealth.ensureReady(),
          walletBalance: () => protocol.tokenBalance(asset), allowance: () => protocol.tokenAllowance(asset),
          approve: (value, progress) => protocol.approveBorrowAsset(value, progress), fund: (value, progress) => protocol.fundPrivateBalance(value, protocol.account, progress),
          prepare: (value, direction) => protocol.prepareAction(value, direction), estimate: (prepared) => protocol.estimateAction(prepared),
          send: (prepared, progress) => protocol.sendPreparedAction(prepared, progress), savePending: (pending) => pendingActionStore.save(pending), refresh: () => observer.refreshNow(),
        }, action),
      });
    });
    panel.querySelector<HTMLButtonElement>("#open-withdraw")?.addEventListener("click", (event) => openAmountAction({
      title: "Withdraw WETH", description: "The protocol checks privately that your position remains healthy.", asset: "WETH", helper: `${formatUnits(position.collateral, 18)} supplied`, trigger: event.currentTarget as HTMLButtonElement,
      kind: "withdraw", deferred: false, walletRequests: ["Request private health check", "Withdraw approved WETH"],
      run: (amount, action) => executeWithdrawal(amount, {
        collateral: position.collateral, pendingPositions: position.pendingPositions,
        request: (value, progress) => protocol.requestWithdrawal(value, progress), pending: () => protocol.pendingWithdrawal(),
        prove: async (handle) => {
          const result = await protocol.pollNox(() => protocol.nox.publicDecrypt(handle));
          return { value: result.value, proof: result.decryptionProof };
        },
        withdraw: (proof, progress) => protocol.withdrawCollateral(proof, progress), refresh: () => observer.refreshNow(),
      }, action),
    }));
    panel.querySelector<HTMLButtonElement>("#open-receive")?.addEventListener("click", (event) => {
      const content = document.createElement("div");
      const renderStep = (step: PayoutViewState["step"] = "choose") => {
        content.innerHTML = payoutMarkup({ claimable: privatePosition?.claimable, locked: !privatePosition, underwritten: position.underwritten,
          destination: preferredDestination(protocol.account, protocol.pool.address), pendingClaim, step });
        renderIcons(content);
        content.querySelectorAll<HTMLButtonElement>("[data-payout-step]").forEach((button) => button.addEventListener("click", () => renderStep(button.dataset.payoutStep as PayoutViewState["step"])));
        bindPayout(content, { root, protocol, claimable: privatePosition?.claimable ?? 0n, borrowingWallet: position.account, pendingClaim,
          refresh: async () => { await observer.refreshNow(); return observer.snapshot.privatePosition?.claimable; }, isCurrent: () => true });
      };
      renderStep();
      currentActionDialog().openPanel({ title: pendingClaim ? "Resume receipt" : "Receive USDC", description: "Choose where your funds arrive.", content, trigger: event.currentTarget as HTMLButtonElement });
    });
  };

  const paint = (state: PositionState) => {
    if (!isCurrent() || !state.publicPosition) return;
    const portfolio = portfolioFor(state);
    const pendingClaim = pendingForOwner(protocol.account, protocol.pool.address);
    panel.innerHTML = borrowMarkup({ position: state.publicPosition, privatePosition: state.privatePosition, portfolio,
      privateAccess: state.privateAccess, pendingClaim,
      refreshDelayed: state.refreshDelayed, walletBalances });
    renderIcons(panel); bind(state, portfolio, pendingClaim);
  };

  const refreshWalletBalances = () => {
    const pending = walletBalanceReader.refresh();
    walletBalances = walletBalanceReader.snapshot;
    if (latestState) paint(latestState);
    void pending.then((next) => {
      if (disposed || !isCurrent()) return;
      walletBalances = next;
      if (latestState) paint(latestState);
    });
  };

  const unsubscribe = observer.subscribe((state) => {
    latestState = state;
    paint(state);
    const hasNewRefresh = state.lastRefreshedAt !== undefined
      && state.lastRefreshedAt !== lastBalanceRefreshAt;
    if (!balanceRefreshStarted || hasNewRefresh) {
      balanceRefreshStarted = true;
      lastBalanceRefreshAt = state.lastRefreshedAt;
      refreshWalletBalances();
    }
  });

  return () => {
    disposed = true;
    unsubscribe();
  };
}
