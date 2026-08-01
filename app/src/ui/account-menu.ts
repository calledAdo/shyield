import type { Address } from "viem";
import { bindCopyButtons, copyAddressButton, shortAddress } from "./dom.js";
import { renderIcons } from "./icons.js";

function escapeHtml(value: string): string {
  return value.replace(/[&<>"]/g, (character) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
  })[character]!);
}

export function accountControlMarkup(address: Address, walletName: string): string {
  return `<div class="account-menu-wrap"><button id="account-menu-trigger" class="account-control-button"
    aria-haspopup="menu" aria-expanded="false" aria-controls="account-menu" aria-label="Connected wallet ${address}">
    <i data-lucide="wallet"></i><code>${shortAddress(address)}</code></button>
    <div id="account-menu" class="account-menu" role="menu" hidden><strong>${escapeHtml(walletName)}</strong>
      <span class="address-control"><code title="${address}">${address}</code>${copyAddressButton(address, 'role="menuitem"')}</span>
      <span>Ethereum Sepolia</span><button type="button" role="menuitem" data-change-wallet>Change wallet</button><span class="sr-only" data-copy-status aria-live="polite"></span></div></div>`;
}

export function bindAccountMenu(root: ParentNode, onChangeWallet: () => void): () => void {
  const trigger = root.querySelector<HTMLButtonElement>("#account-menu-trigger");
  const menu = root.querySelector<HTMLElement>("#account-menu");
  if (!trigger || !menu) return () => undefined;
  const events = new AbortController();
  const close = (restoreFocus = false) => {
    menu.hidden = true;
    trigger.setAttribute("aria-expanded", "false");
    if (restoreFocus) trigger.focus();
  };
  const open = () => {
    menu.hidden = false;
    trigger.setAttribute("aria-expanded", "true");
    menu.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
  };

  trigger.addEventListener("click", () => menu.hidden ? open() : close(), { signal: events.signal });
  root.querySelector<HTMLButtonElement>("[data-change-wallet]")?.addEventListener("click", onChangeWallet, { signal: events.signal });
  document.addEventListener("keydown", (event) => {
    if (menu.hidden) return;
    if (event.key === "Escape") {
      close(true);
      return;
    }
    const items = [...menu.querySelectorAll<HTMLElement>('[role="menuitem"]')];
    const current = items.indexOf(document.activeElement as HTMLElement);
    let next: number | undefined;
    if (event.key === "ArrowDown") next = (current + 1) % items.length;
    else if (event.key === "ArrowUp") next = (current - 1 + items.length) % items.length;
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = items.length - 1;
    if (next !== undefined) {
      event.preventDefault();
      items[next]?.focus();
    }
  }, { signal: events.signal });
  document.addEventListener("click", (event) => {
    if (!menu.hidden && event.target instanceof Node && !root.contains(event.target)) close();
  }, { signal: events.signal });
  bindCopyButtons(root);
  renderIcons(root);
  return () => events.abort();
}
