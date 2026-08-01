import { describe, expect, it, vi } from "vitest";
import type { Hash } from "viem";
import { ActionController } from "./action-controller.js";

const hash = `0x${"1".repeat(64)}` as Hash;

function open(controller: ActionController) {
  const id = controller.openForm({ title: "Supply collateral", detail: "Choose an amount." });
  return { id, handle: controller.begin(id) };
}

describe("ActionController", () => {
  it("opens an immutable input snapshot and publishes updates", () => {
    const controller = new ActionController();
    const listener = vi.fn();
    controller.subscribe(listener);

    const id = controller.openForm({ title: "Borrow USDC", detail: "Choose an amount." });

    expect(controller.snapshot).toEqual({
      id,
      title: "Borrow USDC",
      detail: "Choose an amount.",
      phase: "input",
      minimized: false,
      dismissible: true,
    });
    expect(Object.isFrozen(controller.snapshot)).toBe(true);
    expect(listener).toHaveBeenCalledWith(controller.snapshot);
  });

  it("advances a submitted action through every transaction phase", () => {
    const controller = new ActionController();
    const { handle } = open(controller);

    handle.preparing("Preparing encrypted input");
    expect(controller.snapshot?.phase).toBe("preparing");
    handle.wallet("Confirm in your wallet");
    expect(controller.snapshot?.phase).toBe("wallet");
    handle.confirming(hash, "Confirming on Sepolia");
    expect(controller.snapshot).toMatchObject({ phase: "confirming", hash, dismissible: false });
    handle.complete("Collateral supplied");
    expect(controller.snapshot).toMatchObject({ phase: "complete", hash, dismissible: true });
  });

  it("requires a transaction hash for confirmation and retains it", () => {
    const controller = new ActionController();
    const { handle } = open(controller);
    handle.preparing("Preparing");
    handle.wallet("Wallet");

    expect(() => handle.confirming(undefined as unknown as Hash, "Confirming")).toThrow(/hash/i);
    handle.confirming(hash, "Confirming");
    handle.complete("Complete");
    expect(controller.snapshot?.hash).toBe(hash);
  });

  it("retains ordered transaction steps across a multi-write action", () => {
    const controller = new ActionController();
    const { handle } = open(controller);
    const secondHash = `0x${"2".repeat(64)}` as Hash;
    handle.wallet("Enable WETH");
    handle.confirming(hash, "WETH enabled");
    handle.wallet("Supply WETH");
    handle.confirming(secondHash, "Collateral confirming");
    handle.complete("Collateral supplied");

    expect(controller.snapshot?.steps).toEqual([
      { id: "step-1", label: "Enable WETH", state: "complete", hash },
      { id: "step-2", label: "Supply WETH", state: "complete", hash: secondHash },
    ]);
  });

  it("retains readable failures and permits retry or dismissal", () => {
    const controller = new ActionController();
    const { handle } = open(controller);
    handle.preparing("Preparing");
    handle.fail(new Error("User rejected the request"));

    expect(controller.snapshot).toMatchObject({
      phase: "failed",
      detail: "User rejected the request",
      dismissible: true,
    });
    handle.preparing("Trying again");
    expect(controller.snapshot).toMatchObject({ phase: "preparing", detail: "Trying again" });
    handle.fail("Still unavailable");
    controller.dismiss();
    expect(controller.snapshot).toBeUndefined();
  });

  it("does not return a hashed failure to editable resubmission", () => {
    const controller = new ActionController();
    const { id, handle } = open(controller);
    handle.confirming(hash, "Confirming");
    handle.fail(new Error("Receipt check was interrupted"));

    expect(controller.edit(id, "Edit amount")).toBe(false);
    expect(controller.snapshot).toMatchObject({ phase: "failed", hash });
  });

  it("minimizes only after a transaction hash exists", () => {
    const controller = new ActionController();
    const { handle } = open(controller);
    handle.wallet("Confirm in wallet");
    expect(controller.minimize()).toBe(false);
    expect(controller.snapshot?.minimized).toBe(false);

    handle.confirming(hash, "Confirming");
    expect(controller.minimize()).toBe(true);
    expect(controller.snapshot?.minimized).toBe(true);
    controller.restore();
    expect(controller.snapshot?.minimized).toBe(false);
  });

  it("keeps later phases minimized after the user minimizes a hashed action", () => {
    const controller = new ActionController();
    const { handle } = open(controller);
    handle.confirming(hash, "Confirming");
    controller.minimize();

    handle.preparing("Preparing the final private result");
    handle.complete("Complete");

    expect(controller.snapshot).toMatchObject({ phase: "complete", minimized: true, hash });
  });

  it("ignores stale handles after a newer action opens", () => {
    const controller = new ActionController();
    const first = open(controller);
    controller.reset();
    const second = open(controller);

    first.handle.fail("stale failure");
    expect(controller.snapshot?.id).toBe(second.id);
    expect(controller.snapshot?.phase).toBe("input");
  });

  it("blocks another state-changing action while one is pending", () => {
    const controller = new ActionController();
    const { handle } = open(controller);
    handle.wallet("Confirm in wallet");

    expect(() => controller.openForm({ title: "Borrow", detail: "Second write" })).toThrow(/in progress/i);
  });
});
