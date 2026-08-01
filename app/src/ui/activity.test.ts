import { beforeEach, expect, it } from "vitest";
import type { Address, Hash } from "viem";
import { ActivityStore, type ActivityScope } from "../lib/activity-store.js";
import { actionController } from "./action-controller.js";
import { mirrorAction, renderActivity, runMirroredAction } from "./activity.js";

class MemoryStorage implements Storage {
  private data = new Map<string, string>();
  get length() { return this.data.size; }
  clear() { this.data.clear(); }
  getItem(key: string) { return this.data.get(key) ?? null; }
  key(index: number) { return [...this.data.keys()][index] ?? null; }
  removeItem(key: string) { this.data.delete(key); }
  setItem(key: string, value: string) { this.data.set(key, value); }
}

const scope: ActivityScope = {
  chainId: 11155111,
  pool: "0x080d6e702e8a25C5a45C478056EF93BA20c63C89" as Address,
  account: "0x0000000000000000000000000000000000000001" as Address,
};

beforeEach(() => actionController.reset());

it("keeps a confirmed deferred borrow submitted until batch reconciliation completes it", () => {
  const store = new ActivityStore(new MemoryStorage());
  const root = document.createElement("div");
  const id = actionController.openForm({ title: "Borrow USDC", detail: "Enter an amount." });
  const action = mirrorAction(root, {
    scope, label: "Borrow USDC", kind: "borrow", deferred: true,
  }, actionController.begin(id), store);
  const hash = `0x${"8".repeat(64)}` as Hash;

  action.preparing("Encrypting your borrow request privately.");
  action.confirming(hash, "Borrow queued on Sepolia.");
  action.complete("Borrow request submitted.");

  expect(actionController.snapshot).toMatchObject({ phase: "complete", hash });
  expect(store.list(scope)[0]).toMatchObject({
    label: "Borrow USDC", status: "submitted", detail: "Borrow request submitted.", hash,
  });
});

it("does not downgrade observer-reconciled batch progress when the submission dialog completes", () => {
  const store = new ActivityStore(new MemoryStorage());
  const root = document.createElement("div");
  const id = actionController.openForm({ title: "Borrow USDC", detail: "Enter an amount." });
  const action = mirrorAction(root, {
    scope, label: "Borrow USDC", kind: "borrow", deferred: true,
  }, actionController.begin(id), store);
  const hash = `0x${"6".repeat(64)}` as Hash;
  action.confirming(hash, "Borrow queued on Sepolia.");
  store.reconcilePending(scope, {
    version: 2, chainId: scope.chainId, pool: scope.pool, account: scope.account,
    kind: "borrow", epoch: 9n, endsAt: 500n, hash, status: "queued", createdAt: 1,
  });

  action.complete("Borrow request submitted.");

  expect(store.list(scope)[0]).toMatchObject({ status: "waiting", epoch: 9n });
});

it("marks an immediate supply complete and renders scoped status text", async () => {
  const store = new ActivityStore(new MemoryStorage());
  const root = document.createElement("div");
  root.innerHTML = '<section id="activity-panel"></section>';
  const id = actionController.openForm({ title: "Supply WETH", detail: "Amount" });
  const hash = `0x${"7".repeat(64)}` as Hash;

  await runMirroredAction(root, {
    scope, label: "Supply WETH", kind: "supply", deferred: false,
  }, actionController.begin(id), async (action) => {
    action.confirming(hash, "Confirming collateral on Sepolia.");
    action.complete("Collateral supplied.");
  }, store);
  renderActivity(root, scope, store);

  expect(store.list(scope)[0]?.status).toBe("completed");
  expect(root.querySelector(".activity-list")?.textContent).toContain("Completed");
  expect(root.querySelector<HTMLAnchorElement>("[data-activity-explorer]")?.href).toContain(hash);
});

it("does not persist preparation, wallet prompts, or failures before a transaction hash", async () => {
  const store = new ActivityStore(new MemoryStorage());
  const root = document.createElement("div");
  const id = actionController.openForm({ title: "Borrow USDC", detail: "Amount" });

  await expect(runMirroredAction(root, {
    scope, label: "Borrow USDC", kind: "borrow", deferred: true,
  }, actionController.begin(id), async (action) => {
    action.preparing("Encrypting request.");
    action.wallet("Confirm borrow.");
    throw new Error("User rejected the request");
  }, store)).rejects.toThrow("rejected");

  expect(store.list(scope)).toEqual([]);
  expect(actionController.snapshot?.phase).toBe("failed");
});

it("retains a failed action after its first transaction was submitted", () => {
  const store = new ActivityStore(new MemoryStorage());
  const root = document.createElement("div");
  const id = actionController.openForm({ title: "Supply WETH", detail: "Amount" });
  const action = mirrorAction(root, {
    scope, label: "Supply WETH", kind: "supply", deferred: false,
  }, actionController.begin(id), store);
  const hash = `0x${"5".repeat(64)}` as Hash;

  action.confirming(hash, "Confirming approval on Sepolia.");
  action.fail(new Error("Supply transaction rejected"));

  expect(store.list(scope)).toHaveLength(1);
  expect(store.list(scope)[0]).toMatchObject({
    status: "failed", detail: "Supply transaction rejected", hash, unread: true,
  });
  expect(actionController.snapshot?.phase).toBe("failed");
});
