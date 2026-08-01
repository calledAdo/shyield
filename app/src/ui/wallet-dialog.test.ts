import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { AnnouncedWallet } from "../lib/eip1193.js";
import { openWalletDialog } from "./wallet-dialog.js";

beforeEach(() => {
  HTMLDialogElement.prototype.showModal = vi.fn(function (this: HTMLDialogElement) {
    this.open = true;
    this.querySelector<HTMLElement>("button")?.focus();
  });
  HTMLDialogElement.prototype.close = vi.fn(function (this: HTMLDialogElement) {
    this.open = false;
    this.dispatchEvent(new Event("close"));
  });
});

afterEach(() => {
  document.querySelector("dialog")?.remove();
  document.body.replaceChildren();
});

it("renders wallet names as text and resolves the selected provider", async () => {
  const wallet = {
    info: {
      uuid: "one",
      name: "Rabby <script>",
      rdns: "io.rabby",
      icon: "javascript:alert(1)",
    },
    provider: { request: vi.fn() },
  } satisfies AnnouncedWallet;

  const choice = openWalletDialog([wallet], true);
  const dialog = document.querySelector<HTMLDialogElement>("dialog")!;
  const button = dialog.querySelector<HTMLButtonElement>("[data-wallet-index='0']")!;
  expect(dialog.getAttribute("aria-modal")).toBe("true");
  expect(button.textContent).toContain("Rabby <script>");
  expect(button.querySelector("img")).toBeNull();
  button.click();
  await expect(choice).resolves.toEqual({ kind: "injected", wallet });
});

it("offers WalletConnect and restores focus after cancellation", async () => {
  const trigger = document.body.appendChild(document.createElement("button"));
  trigger.focus();
  const choice = openWalletDialog([], true, trigger);
  expect(document.querySelector("[data-walletconnect]")).not.toBeNull();
  document.querySelector<HTMLButtonElement>("[data-close-wallet-dialog]")!.click();
  await expect(choice).resolves.toBeUndefined();
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(document.activeElement).toBe(trigger);
});

it("restores focus after a disabled trigger is re-enabled by the caller", async () => {
  const trigger = document.body.appendChild(document.createElement("button"));
  trigger.focus();
  const choice = openWalletDialog([], true, trigger);
  trigger.disabled = true;
  document.querySelector<HTMLButtonElement>("[data-close-wallet-dialog]")!.click();
  await choice;
  trigger.disabled = false;
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(document.activeElement).toBe(trigger);
});

it("disables WalletConnect when Reown is not configured", () => {
  void openWalletDialog([], false);
  const option = document.querySelector<HTMLButtonElement>("[data-walletconnect]")!;
  expect(option.disabled).toBe(true);
  expect(option.title).toMatch(/not configured/i);
});

it("explains that private portfolio access uses one free signature, not a transaction", () => {
  void openWalletDialog([], true);
  const note = document.querySelector(".wallet-dialog-note")?.textContent ?? "";
  expect(note).toMatch(/one free signature/i);
  expect(note).toMatch(/not a transaction/i);
  expect(note).toMatch(/no gas/i);
});
