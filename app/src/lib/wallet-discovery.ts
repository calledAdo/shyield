import type { AnnouncedWallet, Eip1193Provider } from "./eip1193.js";

const LEGACY_INFO = {
  uuid: "legacy-window-ethereum",
  name: "Browser wallet",
  icon: "",
  rdns: "legacy.window.ethereum",
};

export async function discoverInjectedWallets(
  target: EventTarget = window,
  legacy: Eip1193Provider | undefined = window.ethereum,
  settleMs = 80,
): Promise<AnnouncedWallet[]> {
  const found = new Map<string, AnnouncedWallet>();
  const seenRdns = new Set<string>();
  const announce = (event: Event) => {
    const detail = (event as CustomEvent<AnnouncedWallet>).detail;
    if (!detail?.info?.uuid || !detail.info.rdns || !detail.provider) return;
    if (found.has(detail.info.uuid) || seenRdns.has(detail.info.rdns)) return;
    found.set(detail.info.uuid, detail);
    seenRdns.add(detail.info.rdns);
  };

  target.addEventListener("eip6963:announceProvider", announce);
  target.dispatchEvent(new Event("eip6963:requestProvider"));
  await new Promise((resolve) => setTimeout(resolve, settleMs));
  target.removeEventListener("eip6963:announceProvider", announce);

  if (found.size === 0 && legacy) {
    found.set(LEGACY_INFO.uuid, { info: LEGACY_INFO, provider: legacy });
  }
  return [...found.values()];
}
