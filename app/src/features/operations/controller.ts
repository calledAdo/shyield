import { CONFIG } from "../../config.js";
import type { ProtocolService } from "../../lib/protocol.js";
import { renderIcons } from "../../ui/icons.js";
import { operationsMarkup } from "./view.js";

export async function mountOperations(root: HTMLElement, protocol: ProtocolService, isCurrent: () => boolean = () => true): Promise<void> {
  const position = await protocol.position();
  const [status, duration, aavePool] = await Promise.all([
    protocol.epochStatus(position.currentEpoch),
    protocol.epochDuration(),
    protocol.aavePoolAddress(),
  ]);
  if (!isCurrent()) return;
  const panel = root.querySelector<HTMLElement>("#desk-panel")!;
  panel.innerHTML = operationsMarkup({
    pool: protocol.pool.address, managed: position.managed, maxLtvBps: position.maxLtvBps,
    privacyFeeBps: position.privacyFeeBps, epochDuration: duration, currentEpoch: position.currentEpoch,
    endsAt: position.epochEndsAt, epochStatus: status, aavePool,
    explorerBaseUrl: CONFIG.explorerBaseUrl, now: BigInt(Math.floor(Date.now() / 1_000)),
  });
  renderIcons(panel);
}
