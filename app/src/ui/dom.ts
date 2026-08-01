import type { PoolRef } from "../lib/pools.js";
import { findPool } from "../lib/pools.js";

export type Route =
  | { page: "landing" }
  | { page: "directory" }
  | { page: "pool"; pool: PoolRef }
  | { page: "not-found" };

export function routeFor(path: string): Route {
  const clean = path.replace(/\/+$/, "") || "/";
  if (clean === "/") return { page: "landing" };
  if (clean === "/app") return { page: "directory" };
  const match = clean.match(/^\/app\/pools\/([^/]+)\/([^/]+)$/);
  if (!match) return { page: "not-found" };
  const chainId = Number(match[1]);
  if (!Number.isSafeInteger(chainId)) return { page: "not-found" };
  let address: string;
  try {
    address = decodeURIComponent(match[2]!);
  } catch {
    return { page: "not-found" };
  }
  const pool = findPool(chainId, address);
  return pool ? { page: "pool", pool } : { page: "not-found" };
}

export function byId<T extends HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error(`Missing #${id}`);
  return node as T;
}

export function navigate(path: string): void {
  history.pushState({}, "", path);
  window.dispatchEvent(new PopStateEvent("popstate"));
}

export function shortAddress(address: string): string {
  return `${address.slice(0, 6)}...${address.slice(-4)}`;
}

export function copyAddressButton(address: string, attributes = ""): string {
  return `<button class="icon-button" type="button" data-copy-address="${address}" title="Copy ${address}" aria-label="Copy ${address}" ${attributes}><i data-lucide="copy"></i></button>`;
}

export function bindCopyButtons(root: ParentNode): void {
  root.querySelectorAll<HTMLButtonElement>("[data-copy-address]").forEach((button) => {
    button.addEventListener("click", async () => {
      const address = button.dataset.copyAddress;
      if (!address) return;
      try {
        await navigator.clipboard.writeText(address);
        button.setAttribute("title", `Copied ${address}`);
        root.querySelector<HTMLElement>("[data-copy-status]")?.replaceChildren("Address copied.");
      } catch {
        button.setAttribute("title", `Could not copy ${address}`);
        root.querySelector<HTMLElement>("[data-copy-status]")?.replaceChildren("Address could not be copied.");
      }
    });
  });
}
