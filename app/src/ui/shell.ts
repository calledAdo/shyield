import { bindActionDialog, type ActionDialog } from "./action-dialog.js";

export function shell(content: string): string {
  return `<a class="skip-link" href="#main-content">Skip to content</a><header class="site-header">
    <a class="brand" href="/" data-route>Shyield</a>
    <button class="nav-toggle" aria-label="Open navigation" aria-expanded="false" aria-controls="primary-nav"><i data-lucide="menu"></i></button>
    <nav id="primary-nav" aria-label="Primary"><a href="/#how">How it works</a><a href="/#privacy">Privacy</a><a href="/app" data-route>Launch app</a></nav>
  </header><main id="main-content" tabindex="-1">${content}</main>
  <dialog id="action-dialog" class="action-dialog" aria-labelledby="action-dialog-title" aria-describedby="action-dialog-status" aria-modal="true">
    <div class="action-dialog-sheet">
      <span id="action-dialog-icon" class="action-dialog-icon" aria-hidden="true"></span>
      <h2 id="action-dialog-title"></h2>
      <p id="action-dialog-status" aria-live="polite"></p>
      <div id="action-dialog-body" class="action-dialog-body"></div>
      <div id="action-dialog-controls" class="action-dialog-controls"></div>
    </div>
  </dialog>
  <aside id="action-status-bar" class="action-status-bar" aria-label="Current transaction" hidden>
    <span><strong id="action-status-title"></strong><small id="action-status-detail"></small></span>
    <button type="button" class="button quiet" data-action-restore>View transaction</button>
  </aside>
  <footer>Powered by Nox · First market on Aave v3 · Ethereum Sepolia</footer>`;
}

let shellEvents: AbortController | undefined;
let actionDialog: ActionDialog | undefined;

export function currentActionDialog(): ActionDialog {
  if (!actionDialog) throw new Error("The action dialog is not mounted.");
  return actionDialog;
}

export function bindShell(root: HTMLElement): void {
  shellEvents?.abort();
  actionDialog?.destroy();
  shellEvents = new AbortController();
  actionDialog = bindActionDialog(root);
  const toggle = root.querySelector<HTMLButtonElement>(".nav-toggle");
  const nav = root.querySelector<HTMLElement>("#primary-nav");
  if (!toggle || !nav) return;
  const close = () => {
    toggle.setAttribute("aria-expanded", "false");
    nav.classList.remove("open");
  };
  toggle.addEventListener("click", () => {
    const open = toggle.getAttribute("aria-expanded") !== "true";
    toggle.setAttribute("aria-expanded", String(open));
    toggle.setAttribute("aria-label", open ? "Close navigation" : "Open navigation");
    nav.classList.toggle("open", open);
  });
  nav.addEventListener("click", close);
  addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      close();
      toggle.focus();
    }
  }, { signal: shellEvents.signal });
}
