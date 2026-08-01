import type { AnnouncedWallet } from "../lib/eip1193.js";
import { renderIcons } from "./icons.js";

export type WalletChoice =
  | { kind: "injected"; wallet: AnnouncedWallet }
  | { kind: "walletconnect" };

function safeIcon(icon: string): boolean {
  return /^data:image\/(?:png|jpeg|webp|gif|svg\+xml)(?:;[^,]*)?,/i.test(icon);
}

export function openWalletDialog(
  wallets: AnnouncedWallet[],
  walletConnectEnabled: boolean,
  returnFocus: HTMLElement | null = document.activeElement as HTMLElement | null,
): Promise<WalletChoice | undefined> {
  const dialog = document.createElement("dialog");
  dialog.className = "wallet-dialog";
  dialog.setAttribute("role", "dialog");
  dialog.setAttribute("aria-modal", "true");
  dialog.setAttribute("aria-labelledby", "wallet-dialog-title");
  dialog.innerHTML = `<div class="wallet-dialog-sheet">
    <header><div><p class="eyebrow">Connection method</p><h2 id="wallet-dialog-title">Choose a wallet</h2></div>
    <button class="icon-button" data-close-wallet-dialog aria-label="Close wallet chooser"><i data-lucide="x"></i></button></header>
    <div class="wallet-options"></div>
    <p class="wallet-dialog-note">After connecting, your wallet may ask for one free signature to load private balances. It is not a transaction and costs no gas.</p>
  </div>`;
  const options = dialog.querySelector<HTMLElement>(".wallet-options")!;

  wallets.forEach((wallet, index) => {
    const button = document.createElement("button");
    button.className = "wallet-option";
    button.dataset.walletIndex = String(index);
    if (safeIcon(wallet.info.icon)) {
      const image = document.createElement("img");
      image.src = wallet.info.icon;
      image.alt = "";
      image.width = 32;
      image.height = 32;
      button.append(image);
    }
    const label = document.createElement("span");
    label.textContent = wallet.info.name;
    button.append(label);
    options.append(button);
  });

  if (wallets.length === 0) {
    const empty = document.createElement("p");
    empty.className = "wallet-empty";
    empty.textContent = "No installed browser wallets detected.";
    options.append(empty);
  }

  const walletConnect = document.createElement("button");
  walletConnect.className = "wallet-option";
  walletConnect.dataset.walletconnect = "";
  walletConnect.disabled = !walletConnectEnabled;
  walletConnect.innerHTML = `<i data-lucide="smartphone"></i><span>WalletConnect</span>`;
  if (!walletConnectEnabled) {
    walletConnect.title = "WalletConnect is not configured for this deployment.";
  }
  options.append(walletConnect);

  document.body.append(dialog);
  renderIcons(dialog);
  dialog.showModal();

  return new Promise((resolve) => {
    let settled = false;
    const finish = (choice?: WalletChoice) => {
      if (settled) return;
      settled = true;
      dialog.remove();
      resolve(choice);
      if (!choice) setTimeout(() => returnFocus?.focus(), 0);
    };
    dialog.querySelectorAll<HTMLButtonElement>("[data-wallet-index]").forEach((button) => {
      button.addEventListener("click", () => {
        finish({ kind: "injected", wallet: wallets[Number(button.dataset.walletIndex)] });
      });
    });
    walletConnect.addEventListener("click", () => finish({ kind: "walletconnect" }));
    dialog.querySelector<HTMLButtonElement>("[data-close-wallet-dialog]")!
      .addEventListener("click", () => dialog.close());
    dialog.addEventListener("cancel", () => finish());
    dialog.addEventListener("close", () => finish());
    dialog.addEventListener("click", (event) => {
      if (event.target === dialog) dialog.close();
    });
  });
}
