import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Hash } from "viem";
import { ActionController } from "./action-controller.js";
import { ActionDialog } from "./action-dialog.js";
import { shell } from "./shell.js";

const hash = `0x${"2".repeat(64)}` as Hash;

beforeEach(() => {
  HTMLDialogElement.prototype.showModal = vi.fn(function (this: HTMLDialogElement) {
    this.setAttribute("open", "");
  });
  HTMLDialogElement.prototype.close = vi.fn(function (this: HTMLDialogElement) {
    this.removeAttribute("open");
  });
  document.body.innerHTML = shell(`<button id="origin">Supply</button>`);
});

afterEach(() => {
  document.body.replaceChildren();
});

function setup(onSubmit: (handle: ReturnType<ActionController["begin"]>) => void | Promise<void> = () => {}) {
  const controller = new ActionController();
  const surface = new ActionDialog(document.body, controller);
  const trigger = document.querySelector<HTMLButtonElement>("#origin")!;
  const input = document.createElement("input");
  input.name = "amount";
  surface.openForm({
    title: "Supply collateral",
    description: "Enter a WETH amount.",
    content: input,
    submitLabel: "Continue",
    trigger,
    onSubmit,
  });
  return { controller, surface, trigger };
}

describe("ActionDialog", () => {
  it("adds exactly one native action dialog and one compact status bar to the shell", () => {
    expect(document.querySelectorAll("dialog#action-dialog")).toHaveLength(1);
    expect(document.querySelectorAll("#action-status-bar")).toHaveLength(1);
  });

  it("opens progressive content without wrapping it in a submit form", () => {
    const controller = new ActionController();
    const surface = new ActionDialog(document.body, controller);
    const trigger = document.querySelector<HTMLButtonElement>("#origin")!;
    const content = document.createElement("section");
    content.textContent = "Where should the USDC arrive?";
    surface.openPanel({
      title: "Receive USDC",
      description: "Choose a destination.",
      content,
      trigger,
    });

    expect(document.querySelector("#action-form")).toBeNull();
    expect(document.querySelector("#action-dialog-body")?.textContent).toContain("Where should the USDC arrive?");
    surface.destroy();
  });

  it("moves focus to the first progressive panel control", async () => {
    const controller = new ActionController();
    const surface = new ActionDialog(document.body, controller);
    const trigger = document.querySelector<HTMLButtonElement>("#origin")!;
    const content = document.createElement("section");
    const first = document.createElement("button");
    first.textContent = "Another wallet";
    content.append(first);
    surface.openPanel({ title: "Receive", description: "Choose", content, trigger });

    await Promise.resolve();
    expect(document.activeElement).toBe(first);
    surface.destroy();
  });

  it("returns focus to the originating trigger after dismissal", () => {
    const { trigger, surface } = setup();
    document.querySelector<HTMLButtonElement>("[data-action-dismiss]")!.click();

    expect(document.activeElement).toBe(trigger);
    surface.destroy();
  });

  it("announces phase changes and shows the Sepolia link as soon as a hash exists", async () => {
    const { surface } = setup((handle) => {
      handle.wallet("Confirm this transaction in your wallet.");
      handle.confirming(hash, "Waiting for Sepolia confirmation.");
    });

    document.querySelector<HTMLFormElement>("#action-form")!.requestSubmit();
    await Promise.resolve();

    const live = document.querySelector<HTMLElement>("#action-dialog-status")!;
    expect(live.getAttribute("aria-live")).toBe("polite");
    expect(live.textContent).toContain("Waiting for Sepolia confirmation");
    expect(document.querySelector<HTMLAnchorElement>("[data-action-explorer]")?.href).toContain(`/tx/${hash}`);
    surface.destroy();
  });

  it.each(["complete", "failed"] as const)("keeps the %s result open until dismissal", async (phase) => {
    const { controller, surface } = setup((handle) => {
      if (phase === "complete") handle.complete("Collateral supplied.");
      else handle.fail(new Error("Wallet rejected the request."));
    });

    document.querySelector<HTMLFormElement>("#action-form")!.requestSubmit();
    await Promise.resolve();

    expect(controller.snapshot?.phase).toBe(phase);
    expect(document.querySelector("#action-dialog")?.hasAttribute("open")).toBe(true);
    document.querySelector<HTMLButtonElement>("[data-action-dismiss]")!.click();
    expect(controller.snapshot).toBeUndefined();
    surface.destroy();
  });

  it("returns failed form actions to editable fields", async () => {
    const { controller, surface } = setup((handle) => handle.fail(new Error("Enter a valid amount.")));
    document.querySelector<HTMLFormElement>("#action-form")!.requestSubmit();
    await Promise.resolve();

    document.querySelector<HTMLButtonElement>("[data-action-edit]")!.click();

    expect(controller.snapshot?.phase).toBe("input");
    expect(document.querySelector<HTMLInputElement>('#action-form input[name="amount"]')).not.toBeNull();
    surface.destroy();
  });

  it("does not offer resubmission when a failed action already has a hash", async () => {
    const { surface } = setup((handle) => {
      handle.confirming(hash, "Confirming");
      handle.fail(new Error("Receipt check was interrupted"));
    });
    document.querySelector<HTMLFormElement>("#action-form")!.requestSubmit();
    await Promise.resolve();

    expect(document.querySelector("[data-action-edit]")).toBeNull();
    expect(document.querySelector<HTMLAnchorElement>("[data-action-explorer]")?.href).toContain(`/tx/${hash}`);
    surface.destroy();
  });

  it("restores a minimized confirmation from the compact status bar", async () => {
    const { controller, surface } = setup((handle) => handle.confirming(hash, "Confirming on Sepolia."));
    document.querySelector<HTMLFormElement>("#action-form")!.requestSubmit();
    await Promise.resolve();
    document.querySelector<HTMLButtonElement>("[data-action-minimize]")!.click();

    expect(document.querySelector<HTMLElement>("#action-status-bar")!.hidden).toBe(false);
    expect(document.querySelector("#action-dialog")?.hasAttribute("open")).toBe(false);
    document.querySelector<HTMLButtonElement>("[data-action-restore]")!.click();
    expect(controller.snapshot?.minimized).toBe(false);
    expect(document.querySelector("#action-dialog")?.hasAttribute("open")).toBe(true);
    surface.destroy();
  });

  it.each(["wallet", "confirming"] as const)("prevents Escape dismissal during %s", async (phase) => {
    const { controller, surface } = setup((handle) => {
      if (phase === "wallet") handle.wallet("Confirm in wallet.");
      else handle.confirming(hash, "Confirming on Sepolia.");
    });
    document.querySelector<HTMLFormElement>("#action-form")!.requestSubmit();
    await Promise.resolve();

    const cancel = new Event("cancel", { cancelable: true });
    document.querySelector<HTMLDialogElement>("#action-dialog")!.dispatchEvent(cancel);
    expect(cancel.defaultPrevented).toBe(true);
    expect(controller.snapshot?.phase).toBe(phase);
    expect(document.querySelector("#action-dialog")?.hasAttribute("open")).toBe(true);
    surface.destroy();
  });
});
