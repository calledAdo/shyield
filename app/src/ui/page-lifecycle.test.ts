import { expect, it, vi } from "vitest";
import { PageLifecycle } from "./page-lifecycle.js";

it("cleans the previous page before accepting the next page", () => {
  const lifecycle = new PageLifecycle();
  const first = vi.fn();
  const second = vi.fn();
  lifecycle.replace(first);
  lifecycle.replace(second);
  expect(first).toHaveBeenCalledOnce();
  expect(second).not.toHaveBeenCalled();
  lifecycle.clear();
  expect(second).toHaveBeenCalledOnce();
});
