import { CONFIG } from "../config.js";
import {
  activityStore,
  type ActivityKind,
  type ActivityScope,
  type ActivityStatus,
  type ActivityStore,
} from "../lib/activity-store.js";
import { errorMessage } from "../lib/errors.js";
import type { ActionHandle } from "./action-controller.js";
import { renderIcons } from "./icons.js";

export interface MirroredActionOptions {
  scope: ActivityScope;
  label: string;
  kind: ActivityKind;
  deferred: boolean;
}

const STATUS_LABELS: Record<ActivityStatus, string> = {
  preparing: "Preparing",
  wallet: "Check wallet",
  confirming: "Confirming",
  submitted: "Submitted",
  waiting: "Waiting",
  processing: "Processing",
  settling: "Settling",
  finalizing: "Finalizing",
  completed: "Completed",
  canceled: "Canceled",
  failed: "Failed",
};

const TERMINAL = new Set<ActivityStatus>(["completed", "canceled", "failed"]);

export function activityStatusLabel(status: ActivityStatus): string {
  return STATUS_LABELS[status];
}

export function mirrorAction(
  root: HTMLElement,
  options: MirroredActionOptions,
  action: ActionHandle,
  store: ActivityStore = activityStore,
): ActionHandle {
  let id: string | undefined;
  const update = (patch: Parameters<ActivityStore["update"]>[2]) => {
    if (!id) return;
    store.update(options.scope, id, { ...patch, unread: true });
    renderActivity(root, options.scope, store);
  };
  return {
    id: action.id,
    preparing(detail) {
      update({ status: "preparing", detail });
      action.preparing(detail);
    },
    wallet(detail) {
      update({ status: "wallet", detail });
      action.wallet(detail);
    },
    confirming(hash, detail) {
      if (!id) {
        id = store.add(options.scope, {
          kind: options.kind,
          label: options.label,
          status: "confirming",
          detail,
          hash,
          unread: true,
        });
        renderActivity(root, options.scope, store);
      } else {
        update({ status: "confirming", detail, hash });
      }
      action.confirming(hash, detail);
    },
    complete(detail) {
      const current = id ? store.list(options.scope).find((item) => item.id === id) : undefined;
      const observerAdvanced = current && [
        "waiting", "processing", "settling", "finalizing", "completed", "canceled",
      ].includes(current.status);
      if (id && (!options.deferred || !observerAdvanced)) {
        update({ status: options.deferred ? "submitted" : "completed", detail });
      }
      action.complete(detail);
    },
    fail(reason) {
      update({ status: "failed", detail: errorMessage(reason) });
      action.fail(reason);
    },
  };
}

export async function runMirroredAction<T>(
  root: HTMLElement,
  options: MirroredActionOptions,
  action: ActionHandle,
  operation: (action: ActionHandle) => Promise<T>,
  store: ActivityStore = activityStore,
): Promise<T> {
  const mirrored = mirrorAction(root, options, action, store);
  try {
    return await operation(mirrored);
  } catch (error) {
    mirrored.fail(error);
    throw error;
  }
}

export function renderActivity(
  root: HTMLElement,
  scope: ActivityScope,
  store: ActivityStore = activityStore,
): void {
  const panel = root.querySelector<HTMLElement>("#activity-panel");
  if (!panel) return;
  const items = store.list(scope);
  const unresolved = store.unresolvedCount(scope);
  panel.innerHTML = `<header class="activity-heading"><div><p class="eyebrow">Wallet and protocol</p><h2>Activity</h2></div><span>${unresolved ? `${unresolved} in progress` : "Up to date"}</span></header>`;
  if (items.length === 0) {
    panel.insertAdjacentHTML("beforeend", '<p class="activity-empty">Your wallet and private batch actions will appear here.</p>');
    return;
  }
  const list = document.createElement("ol");
  list.className = "activity-list";
  items.forEach((item) => {
    const row = document.createElement("li");
    row.dataset.status = item.status;
    const mark = document.createElement("span");
    mark.className = "activity-state-mark";
    mark.dataset.active = String(!TERMINAL.has(item.status));
    mark.innerHTML = `<i data-lucide="${item.status === "completed" ? "check" : item.status === "failed" ? "x" : item.status === "canceled" ? "minus" : "loader-circle"}"></i>`;
    const content = document.createElement("div");
    content.className = "activity-content";
    const title = document.createElement("strong");
    title.textContent = item.label;
    const detail = document.createElement("span");
    detail.textContent = item.detail;
    const meta = document.createElement("small");
    meta.textContent = `${activityStatusLabel(item.status)}${item.epoch !== undefined ? ` · Batch ${item.epoch}` : ""}`;
    content.append(title, detail, meta);
    row.append(mark, content);
    if (item.hash) {
      const link = document.createElement("a");
      link.href = `${CONFIG.explorerBaseUrl}/tx/${item.hash}`;
      link.target = "_blank";
      link.rel = "noreferrer";
      link.dataset.activityExplorer = "";
      link.innerHTML = '<span>View transaction</span><i data-lucide="external-link"></i>';
      row.append(link);
    }
    list.append(row);
  });
  panel.append(list);
  renderIcons(panel);
}
