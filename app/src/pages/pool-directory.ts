import { readPoolSummary } from "../features/pools/model.js";
import { poolDirectoryRowsMarkup, type PoolRowState } from "../features/pools/view.js";
import { publicClient } from "../lib/clients.js";
import { POOL_REGISTRY, type PoolRef } from "../lib/pools.js";
import { navigate } from "../ui/dom.js";
import { renderIcons } from "../ui/icons.js";
import { shell } from "../ui/shell.js";

export function poolDirectoryMarkup(
  states: readonly PoolRowState[] = POOL_REGISTRY.map((ref) => ({ status: "loading", ref })),
): string {
  return shell(`<section class="pool-directory" aria-labelledby="pool-directory-title">
    <header><p class="eyebrow">Shyield markets</p><h1 id="pool-directory-title">Lending pools</h1>
      <p>Choose a market to supply collateral and borrow privately.</p></header>
    <div class="pool-table" aria-label="Available lending pools">
      <div class="pool-table-head" aria-hidden="true"><span>Pool</span><span>Mode</span><span>Max LTV</span><span>Privacy fee</span><span>Batch</span><span></span></div>
      <div id="pool-directory-rows" aria-live="polite">${poolDirectoryRowsMarkup(states)}</div>
    </div>
  </section>`);
}

export function renderPoolDirectory(root: HTMLElement): () => void {
  root.innerHTML = poolDirectoryMarkup();
  const rows = root.querySelector<HTMLElement>("#pool-directory-rows")!;
  const states = new Map(POOL_REGISTRY.map((ref) => [ref.address, { status: "loading", ref } as PoolRowState]));
  let active = true;

  const paint = () => {
    rows.innerHTML = poolDirectoryRowsMarkup(POOL_REGISTRY.map((ref) => states.get(ref.address)!));
    renderIcons(rows);
  };
  const load = async (ref: PoolRef) => {
    states.set(ref.address, { status: "loading", ref });
    paint();
    try {
      const summary = await readPoolSummary(publicClient, ref);
      if (active) states.set(ref.address, { status: "ready", summary });
    } catch (error) {
      if (active) states.set(ref.address, {
        status: "error",
        ref,
        message: error instanceof Error ? error.message : "The pool could not be loaded.",
      });
    }
    if (active) paint();
  };

  rows.addEventListener("click", (event) => {
    const retry = (event.target as Element).closest<HTMLButtonElement>("[data-retry-pool]");
    if (retry) {
      const ref = POOL_REGISTRY.find((item) => item.address === retry.dataset.retryPool);
      if (ref) void load(ref);
      return;
    }
    const link = (event.target as Element).closest<HTMLAnchorElement>("a[data-route]");
    if (!link) return;
    event.preventDefault();
    navigate(new URL(link.href).pathname);
  });
  POOL_REGISTRY.forEach((ref) => void load(ref));
  return () => { active = false; };
}
