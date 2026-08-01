import { mountBorrow } from "../features/borrow/controller.js";
import { mountOperations } from "../features/operations/controller.js";
import { PositionObserver } from "../features/position/observer.js";
import { createTabMountCoordinator } from "../features/tabs/mount.js";
import { connectProvider, publicClient } from "../lib/clients.js";
import { activityStore, type ActivityRecord, type ActivityScope } from "../lib/activity-store.js";
import { ActivityReconciler } from "../lib/activity-reconciler.js";
import type { Eip1193Provider } from "../lib/eip1193.js";
import { errorMessage } from "../lib/errors.js";
import type { PoolRef } from "../lib/pools.js";
import { poolPath } from "../lib/pools.js";
import { PrivateAccountSession } from "../lib/private-account.js";
import { ProtocolService } from "../lib/protocol.js";
import type { PendingAction } from "../lib/pending-action.js";
import type { DeskTab, PositionState } from "../lib/types.js";
import { discoverInjectedWallets } from "../lib/wallet-discovery.js";
import { createWalletConnectProvider } from "../lib/walletconnect.js";
import { accountControlMarkup, bindAccountMenu } from "../ui/account-menu.js";
import { actionController, type ActionController } from "../ui/action-controller.js";
import { renderActivity } from "../ui/activity.js";
import { renderIcons } from "../ui/icons.js";
import { shell } from "../ui/shell.js";
import { openWalletDialog } from "../ui/wallet-dialog.js";
import { CONFIG } from "../config.js";

const PROVIDER_RESET_EVENTS = ["accountsChanged", "chainChanged", "disconnect"] as const;
const DESTINATIONS: DeskDestination[] = [
  { tab: "portfolio", label: "Portfolio" },
  { tab: "activity", label: "Activity" },
  { tab: "protocol", label: "Protocol", secondary: true },
];
let providerResetCleanup: (() => void) | undefined;

export interface DeskDestination { tab: DeskTab; label: string; secondary?: boolean; }
export function navigationFor(): DeskDestination[] { return DESTINATIONS.map((item) => ({ ...item })); }

function escapeText(value: string): string {
  return value.replace(/[&<>"']/g, (character) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[character]!);
}

export function navigationMarkup(active: DeskTab, activityCount = 0): string {
  return DESTINATIONS.map(({ tab, label, secondary }) => {
    const badge = tab === "activity" && activityCount > 0
      ? `<span class="activity-tab-count" data-activity-count="${activityCount}">${activityCount > 9 ? "9+" : activityCount}</span>`
      : "";
    return `<button role="tab" aria-selected="${tab === active}" data-tab="${tab}"${secondary ? ' class="secondary-tab"' : ""}>${label}${badge}</button>`;
  }).join("");
}

export function activityNoticeMarkup(item: Pick<ActivityRecord, "label" | "detail">): string {
  return `<div class="activity-notice-content"><span class="activity-notice-mark"><i data-lucide="clock-3"></i></span><span><strong>${escapeText(item.label)}</strong><small>${escapeText(item.detail)}</small></span><button class="button quiet" type="button" data-open-activity>Track in Activity</button></div>`;
}

export function bindProviderReset(provider: Eip1193Provider, handler: (...args: unknown[]) => void): () => void {
  PROVIDER_RESET_EVENTS.forEach((event) => provider.on?.(event, handler));
  return () => PROVIDER_RESET_EVENTS.forEach((event) => provider.removeListener?.(event, handler));
}

export function bindCompletedActionRefresh(controller: ActionController, refresh: () => void): () => void {
  let lastCompleted: string | undefined;
  return controller.subscribe((snapshot) => {
    if (snapshot?.phase !== "complete" || snapshot.id === lastCompleted) return;
    lastCompleted = snapshot.id; refresh();
  });
}

interface ActivityObserverSource {
  subscribe(listener: (state: PositionState) => void): () => void;
}

interface ActivityRecoveryStore {
  reconcilePending(scope: ActivityScope, pending: PendingAction): string;
}

interface HistoricalActivityRecovery {
  reconcile(): Promise<void>;
}

export function bindActivityRecovery(
  observer: ActivityObserverSource,
  scope: ActivityScope,
  store: ActivityRecoveryStore,
  history: HistoricalActivityRecovery,
): () => void {
  return observer.subscribe((state) => {
    if (state.pendingAction) store.reconcilePending(scope, state.pendingAction);
    if (state.publicPosition) void history.reconcile();
  });
}

function detachProviderReset(): void { providerResetCleanup?.(); providerResetCleanup = undefined; }

export function deskMarkup(pool: PoolRef): string {
  return shell(`<section class="desk" aria-labelledby="desk-title">
    <a class="pool-breadcrumb" href="/app" data-route><i data-lucide="arrow-left"></i> Lending pools</a>
    <div class="desk-heading"><div><p class="eyebrow">WETH / USDC · Permissionless</p><h1 id="desk-title">Shyield pool</h1><code>${pool.address}</code></div><div id="wallet-control"><button id="connect-wallet" class="button primary"><i data-lucide="wallet"></i> Connect wallet</button></div></div>
    <p id="connection-error" class="field-error" role="alert"></p>
    <div class="desk-tabs" role="tablist" aria-label="Pool workspace">${navigationMarkup("portfolio")}</div>
    <aside id="activity-notification" class="activity-notification" aria-live="polite" hidden></aside>
    <div class="desk-layout"><section id="desk-panel" role="tabpanel"><p class="empty-state">Connect a Sepolia wallet to load your portfolio.</p></section></div>
  </section>`);
}

export async function renderCreditDesk(root: HTMLElement, pool: PoolRef): Promise<() => void> {
  detachProviderReset();
  root.innerHTML = deskMarkup(pool);
  const connect = root.querySelector<HTMLButtonElement>("#connect-wallet")!;
  const walletControl = root.querySelector<HTMLElement>("#wallet-control")!;
  const connectionError = root.querySelector<HTMLElement>("#connection-error")!;
  const panel = root.querySelector<HTMLElement>("#desk-panel")!;
  const tabs = root.querySelector<HTMLElement>(".desk-tabs")!;
  const activityNotification = root.querySelector<HTMLElement>("#activity-notification")!;
  let protocol: ProtocolService | undefined;
  let privateSession: PrivateAccountSession | undefined;
  let observer: PositionObserver | undefined;
  let accountMenuCleanup: (() => void) | undefined;
  let observerActivityCleanup: (() => void) | undefined;
  let activityReconciler: ActivityReconciler | undefined;
  let activityScope: ActivityScope | undefined;
  let activeTab: DeskTab = "portfolio";
  let generation = 0;
  const mounts = createTabMountCoordinator(panel, (error) => { connectionError.textContent = errorMessage(error); });
  const unsubscribeActions = bindCompletedActionRefresh(actionController, () => void observer?.refreshNow());

  const reset = () => {
    generation += 1; actionController.reset(); mounts.invalidate(); observer?.stop(); privateSession?.clear();
    observerActivityCleanup?.(); activityReconciler?.stop(); activityReconciler = undefined; activityScope = undefined;
    accountMenuCleanup?.(); detachProviderReset(); window.dispatchEvent(new PopStateEvent("popstate"));
  };

  const paintTabs = () => {
    tabs.innerHTML = navigationMarkup(activeTab, activityScope ? activityStore.unreadCount(activityScope) : 0);
  };
  const paintActivityNotification = () => {
    const latest = activityScope ? activityStore.list(activityScope).find((item) => item.unread) : undefined;
    activityNotification.hidden = !latest || activeTab === "activity";
    activityNotification.innerHTML = latest ? activityNoticeMarkup(latest) : "";
    renderIcons(activityNotification);
  };
  const paintActivityChrome = () => {
    paintTabs();
    paintActivityNotification();
    if (activeTab === "activity" && activityScope) renderActivity(root, activityScope);
  };
  const activityChanged = () => paintActivityChrome();
  activityStore.addEventListener("change", activityChanged);
  const mountActive = async () => {
    connectionError.textContent = "";
    if (activeTab === "activity") {
      mounts.invalidate();
      if (!activityScope) { panel.innerHTML = '<p class="empty-state">Connect a Sepolia wallet to load Activity.</p>'; return; }
      activityStore.markRead(activityScope);
      panel.innerHTML = `<section id="activity-panel" class="activity-panel" aria-live="polite"></section>`;
      renderActivity(root, activityScope);
      paintActivityChrome();
      return;
    }
    if (!protocol || !observer) { mounts.invalidate(); panel.innerHTML = `<p class="empty-state">Connect a Sepolia wallet to load ${activeTab}.</p>`; return; }
    const lease = mounts.begin(activeTab, activeTab);
    try {
      if (activeTab === "portfolio") lease.onInvalidate(mountBorrow(root, protocol, observer, lease.isCurrent));
      else await mountOperations(root, protocol, lease.isCurrent);
      lease.finish(); renderIcons(panel);
    } catch (error) { lease.fail(error, () => void mountActive()); }
  };

  tabs.addEventListener("click", (event) => {
    const button = (event.target as Element).closest<HTMLButtonElement>("[data-tab]");
    if (!button) return; activeTab = button.dataset.tab as DeskTab; paintActivityChrome(); void mountActive();
  });
  tabs.addEventListener("keydown", (event) => {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    const buttons = [...tabs.querySelectorAll<HTMLButtonElement>("[data-tab]")];
    const selected = buttons.findIndex((button) => button.dataset.tab === activeTab);
    buttons[(selected + (event.key === "ArrowRight" ? 1 : -1) + buttons.length) % buttons.length]?.click();
  });
  const openActivityFromControl = (event: Event) => {
    const trigger = (event.target as Element).closest<HTMLElement>("[data-open-activity]");
    if (!trigger) return;
    activeTab = "activity";
    paintActivityChrome();
    void mountActive();
  };
  root.addEventListener("click", openActivityFromControl);

  connect.disabled = true; connect.innerHTML = `<i data-lucide="loader-circle"></i> Checking Sepolia`; renderIcons(connect);
  try {
    if (!(await publicClient.getBytecode({ address: pool.address }))) throw new Error(`No pool bytecode at ${pool.address}`);
  } catch (error) { connectionError.textContent = `Sepolia check is delayed. You can still connect. ${errorMessage(error)}`; }
  connect.innerHTML = `<i data-lucide="wallet"></i> Connect wallet`; connect.disabled = false; renderIcons(connect);

  connect.addEventListener("click", async () => {
    connect.disabled = true; connectionError.textContent = "";
    const ownGeneration = ++generation;
    const current = () => ownGeneration === generation;
    try {
      const wallets = await discoverInjectedWallets();
      const choice = await openWalletDialog(wallets, Boolean(CONFIG.reownProjectId), connect);
      if (!choice || !current()) return;
      const provider = choice.kind === "injected" ? choice.wallet.provider : await createWalletConnectProvider();
      const connected = await connectProvider(provider, choice.kind === "injected" ? choice.wallet.info.name : "WalletConnect");
      if (!current()) return;
      protocol = new ProtocolService(pool, connected.account, connected.walletClient, connected.handleClient);
      await protocol.verifyDeployment();
      privateSession = new PrivateAccountSession({
        creditLimit: (handle) => protocol!.decryptHandle(handle), currentDebt: (handle) => protocol!.decryptCurrentDebt(handle),
        claimable: (handle) => protocol!.decryptHandle(handle), reservedBorrow: (handle) => protocol!.decryptHandle(handle), reservedRepay: (handle) => protocol!.decryptHandle(handle),
      });
      observer?.stop();
      observer = new PositionObserver({ account: connected.account, pool: pool.address, protocol, privateSession });
      activityScope = { chainId: pool.chainId, pool: pool.address, account: connected.account };
      observerActivityCleanup?.(); activityReconciler?.stop();
      activityReconciler = new ActivityReconciler(activityStore, activityScope, protocol);
      observerActivityCleanup = bindActivityRecovery(observer, activityScope, activityStore, activityReconciler);
      observer.start();
      activeTab = "portfolio"; paintActivityChrome();
      walletControl.innerHTML = accountControlMarkup(connected.account, connected.walletName);
      accountMenuCleanup = bindAccountMenu(walletControl, reset);
      detachProviderReset(); providerResetCleanup = bindProviderReset(connected.provider, reset);
      await mountActive();
    } catch (error) { if (current()) connectionError.textContent = errorMessage(error); }
    finally { if (current() && connect.isConnected) connect.disabled = false; }
  });

  return () => {
    generation += 1; mounts.invalidate(); observer?.stop(); privateSession?.clear(); accountMenuCleanup?.();
    observerActivityCleanup?.(); activityReconciler?.stop(); activityStore.removeEventListener("change", activityChanged);
    root.removeEventListener("click", openActivityFromControl);
    unsubscribeActions(); detachProviderReset();
  };
}
