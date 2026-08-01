import { expect, it, vi } from "vitest";
import { accountControlMarkup, bindAccountMenu } from "./account-menu.js";

const address = "0x23e4584d1b0b27d97c7a4f43a18636e5e12a673f";

it("shows a short address and exposes the full address accessibly", () => {
  const root = document.createElement("div");
  root.innerHTML = accountControlMarkup(address, "Rabby");
  expect(root.textContent).toContain("0x23e4...673f");
  expect(root.querySelector("button")?.getAttribute("aria-label")).toContain(address);
  expect(root.querySelector("#account-menu")?.textContent).toContain(address);
});

it("toggles the menu and restores focus on Escape", () => {
  const root = document.createElement("div");
  root.innerHTML = accountControlMarkup(address, "Rabby");
  document.body.append(root);
  bindAccountMenu(root, vi.fn());
  const trigger = root.querySelector<HTMLButtonElement>("#account-menu-trigger")!;
  const menu = root.querySelector<HTMLElement>("#account-menu")!;
  trigger.click();
  expect(menu.hidden).toBe(false);
  expect(document.activeElement).toBe(menu.querySelector('[role="menuitem"]'));
  expect(root.querySelector('[data-copy-status][aria-live="polite"]')).not.toBeNull();
  expect(root.querySelector('[data-copy-address][role="menuitem"]')).not.toBeNull();
  const items = [...menu.querySelectorAll<HTMLElement>('[role="menuitem"]')];
  document.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown" }));
  expect(document.activeElement).toBe(items[1]);
  document.dispatchEvent(new KeyboardEvent("keydown", { key: "Home" }));
  expect(document.activeElement).toBe(items[0]);
  document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
  expect(menu.hidden).toBe(true);
  expect(document.activeElement).toBe(trigger);
  root.remove();
});
