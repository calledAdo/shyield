import { describe, expect, it } from "vitest";
import type { Hex } from "viem";
import { POOL_REGISTRY } from "../../lib/pools.js";
import type { PositionSnapshot, PrivatePosition } from "../../lib/types.js";
import { derivePortfolio } from "./model.js";
import { borrowMarkup } from "./view.js";

const zero = `0x${"0".repeat(64)}` as Hex;
const position: PositionSnapshot = {
  pool: POOL_REGISTRY[0], account: "0x0000000000000000000000000000000000000001",
  managed: false, underwritten: false, collateral: 1n, publicCap: 10_000_000n,
  maxLtvBps: 6_000n, liquidationLtvBps: 7_500n, privacyFeeBps: 25n,
  currentEpoch: 3n, epochEndsAt: 100n, pendingPositions: 0n,
  handles: { scaledDebt: zero, claimable: zero, reservedBorrow: zero, reservedRepay: zero },
};
const privatePosition: PrivatePosition = { currentDebt: 0n, claimable: 0n, reservedBorrow: 0n, reservedRepay: 0n };
const portfolio = derivePortfolio({ publicCap: position.publicCap, currentDebt: 0n, reservedBorrow: 0n, managed: false, maxLtvBps: 6_000n, liquidationLtvBps: 7_500n });

describe("borrowMarkup", () => {
  it("shows live WETH and USDC held in the connected wallet as public values", () => {
    const root = document.createElement("div");
    root.innerHTML = borrowMarkup({
      position,
      privatePosition,
      portfolio,
      privateAccess: "ready",
      walletBalances: {
        status: "ready",
        weth: 1_250_000_000_000_000_000n,
        usdc: 42_500_000n,
      },
    });
    expect(root.textContent).toContain("Wallet balances");
    expect(root.textContent).toContain("1.25 WETH");
    expect(root.textContent).toContain("42.5 USDC");
    expect(root.textContent).toContain("In wallet");
    expect(root.textContent).toContain("Live on Sepolia");
    expect(root.querySelector('[data-wallet-balance="WETH"]')?.hasAttribute("data-private-value")).toBe(false);
    expect(root.querySelector('[data-wallet-balance="USDC"]')?.hasAttribute("data-private-value")).toBe(false);
  });

  it("keeps stable loading and unavailable wallet states without hiding actions", () => {
    const loading = borrowMarkup({ position, walletBalances: { status: "loading" } });
    expect(loading).toContain("Loading...");
    const unavailable = document.createElement("div");
    unavailable.innerHTML = borrowMarkup({ position, walletBalances: { status: "error" } });
    expect(unavailable.textContent).toContain("Unavailable");
    expect(unavailable.querySelector("#open-supply")).not.toBeNull();
    expect(unavailable.querySelector("#open-borrow")).not.toBeNull();
  });

  it("renders the familiar four position actions without a manual decrypt control", () => {
    const html = borrowMarkup({ position, privatePosition, portfolio, privateAccess: "ready" });
    expect(html).toContain("Portfolio");
    expect(html).toContain("Supply"); expect(html).toContain("Withdraw");
    expect(html).toContain("Borrow"); expect(html).toContain("Repay");
    expect(html).not.toMatch(/Decrypt|Unlock account|Unlock your private/);
  });

  it("allows permissionless borrowing without underwriting and offers retry only on access failure", () => {
    const ready = document.createElement("div"); ready.innerHTML = borrowMarkup({ position, privatePosition, portfolio, privateAccess: "ready" });
    expect(ready.querySelector<HTMLButtonElement>("#open-borrow")?.disabled).toBe(false);
    const failed = borrowMarkup({ position, privateAccess: "failed" });
    expect(failed).toContain("Retry private access");
  });

  it("keeps pending guards without rendering protocol progress on Portfolio", () => {
    const html = borrowMarkup({ position: { ...position, pendingPositions: 1n }, privatePosition, portfolio, privateAccess: "ready" });
    expect(html).not.toContain("settlement-status");
    expect(html).not.toContain("Completing with Aave");
    expect(html).toContain("Action pending");
    const root = document.createElement("div"); root.innerHTML = html;
    expect(root.querySelector<HTMLButtonElement>("#open-borrow")?.disabled).toBe(true);
    expect(root.querySelector<HTMLButtonElement>("#open-repay")?.disabled).toBe(true);
    expect(root.querySelector<HTMLButtonElement>("#open-withdraw")?.disabled).toBe(true);
  });
});
