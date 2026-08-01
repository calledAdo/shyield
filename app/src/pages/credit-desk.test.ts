import { describe, expect, it, vi } from "vitest";
import type { Eip1193Provider } from "../lib/eip1193.js";
import { POOL_REGISTRY } from "../lib/pools.js";
import type { PositionState } from "../lib/types.js";
import { routeFor } from "../ui/dom.js";
import { ActionController } from "../ui/action-controller.js";
import { bindActivityRecovery, bindCompletedActionRefresh, bindProviderReset, deskMarkup, navigationFor, navigationMarkup, activityNoticeMarkup } from "./credit-desk.js";

describe("pool workspace", () => {
  it("routes only registered pools and renders pool-scoped navigation", () => {
    expect(routeFor("/app")).toEqual({ page: "directory" });
    expect(routeFor(`/app/pools/11155111/${POOL_REGISTRY[0].address}`)).toMatchObject({ page: "pool", pool: POOL_REGISTRY[0] });
    const html = deskMarkup(POOL_REGISTRY[0]);
    expect(html).toContain("Lending pools"); expect(html).toContain(POOL_REGISTRY[0].address);
    expect(navigationFor().map(({ label }) => label)).toEqual(["Portfolio", "Activity", "Protocol"]);
    expect(html).not.toMatch(/Manage credit|Audit mandates|Operations/);
  });
});

it("shows unread Activity count and a nonblocking tracking notice without changing tabs", () => {
  const tabs = navigationMarkup("portfolio", 2);
  expect(tabs).toContain('data-tab="activity"');
  expect(tabs).toContain('data-activity-count="2"');
  expect(tabs).toContain('aria-selected="false" data-tab="activity"');
  const notice = activityNoticeMarkup({ label: "Borrow USDC", detail: "Waiting for this private batch to end." });
  expect(notice).toContain("Track in Activity");
  expect(notice).toContain("Borrow USDC");
  expect(notice).toContain("data-open-activity");
});

it("attaches and detaches wallet reset listeners", () => {
  const provider = { request: vi.fn(), on: vi.fn(), removeListener: vi.fn() } satisfies Eip1193Provider;
  const detach = bindProviderReset(provider, vi.fn()); detach();
  expect(provider.on).toHaveBeenCalledTimes(3); expect(provider.removeListener).toHaveBeenCalledTimes(3);
});

it("refreshes the observer once when an action completes", () => {
  const controller = new ActionController(); const refresh = vi.fn(); const unbind = bindCompletedActionRefresh(controller, refresh);
  const action = controller.begin(controller.openForm({ title: "Supply", detail: "Preparing" })); action.complete("Done");
  expect(refresh).toHaveBeenCalledOnce(); unbind();
});

it("reconciles current and historical Activity from observer updates", () => {
  let listener!: (state: PositionState) => void;
  const cleanup = vi.fn();
  const observer = { subscribe: vi.fn((next: typeof listener) => { listener = next; return cleanup; }) };
  const store = { reconcilePending: vi.fn() };
  const recovery = { reconcile: vi.fn().mockResolvedValue(undefined) };
  const scope = { chainId: 11155111, pool: POOL_REGISTRY[0].address, account: "0x0000000000000000000000000000000000000001" as const };

  const unbind = bindActivityRecovery(observer, scope, store, recovery);
  listener({ loading: false, refreshDelayed: false, publicPosition: {} as never });

  expect(recovery.reconcile).toHaveBeenCalledOnce();
  expect(store.reconcilePending).not.toHaveBeenCalled();
  unbind();
  expect(cleanup).toHaveBeenCalledOnce();
});
