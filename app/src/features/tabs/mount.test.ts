import { expect, it, vi } from "vitest";
import { createTabMountCoordinator } from "./mount.js";

it("paints the selected destination synchronously", () => {
  const panel = document.createElement("section");
  const coordinator = createTabMountCoordinator(panel);
  coordinator.begin("activity");
  expect(panel.textContent).toContain("Loading activity");
  expect(panel.getAttribute("aria-busy")).toBe("true");
});

it("prevents an older tab lease from committing or reporting errors", () => {
  const panel = document.createElement("section");
  const error = vi.fn();
  const coordinator = createTabMountCoordinator(panel, error);
  const borrow = coordinator.begin("portfolio");
  const mandates = coordinator.begin("activity");

  expect(borrow.commit(() => { panel.textContent = "Borrow content"; })).toBe(false);
  expect(borrow.fail(new Error("stale failure"), vi.fn())).toBe(false);
  expect(mandates.commit(() => { panel.textContent = "Mandates content"; })).toBe(true);
  expect(panel.textContent).toBe("Mandates content");
  expect(error).not.toHaveBeenCalled();
});

it("renders an actionable error only for the current lease", () => {
  const panel = document.createElement("section");
  const retry = vi.fn();
  const coordinator = createTabMountCoordinator(panel);
  const operations = coordinator.begin("protocol");
  expect(operations.fail(new Error("RPC failed"), retry)).toBe(true);
  panel.querySelector<HTMLButtonElement>("[data-retry-tab]")!.click();
  expect(retry).toHaveBeenCalledOnce();
  expect(panel.getAttribute("aria-busy")).toBe("false");
});

it("runs registered cleanup when a tab lease is invalidated", () => {
  const panel = document.createElement("section");
  const coordinator = createTabMountCoordinator(panel);
  const borrow = coordinator.begin("portfolio");
  const cleanup = vi.fn();
  borrow.onInvalidate(cleanup);
  coordinator.begin("activity");
  expect(cleanup).toHaveBeenCalledOnce();
});

it("runs late cleanup registration immediately for a stale lease", () => {
  const panel = document.createElement("section");
  const coordinator = createTabMountCoordinator(panel);
  const borrow = coordinator.begin("portfolio");
  coordinator.invalidate();
  const cleanup = vi.fn();
  borrow.onInvalidate(cleanup);
  expect(cleanup).toHaveBeenCalledOnce();
});
