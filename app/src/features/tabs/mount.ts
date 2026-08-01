import type { DeskTab } from "../../lib/types.js";

export interface TabMountLease {
  isCurrent(): boolean;
  onInvalidate(cleanup: () => void): void;
  commit(render: () => void): boolean;
  fail(error: unknown, retry: () => void): boolean;
  finish(): boolean;
}

export function createTabMountCoordinator(
  panel: HTMLElement,
  onError: (error: unknown) => void = () => undefined,
) {
  let generation = 0;
  let cleanup: (() => void) | undefined;
  const advance = () => {
    generation += 1;
    cleanup?.();
    cleanup = undefined;
    return generation;
  };
  return {
    begin(tab: DeskTab, label: string = tab): TabMountLease {
      const ownGeneration = advance();
      panel.setAttribute("aria-busy", "true");
      panel.innerHTML = `<div class="tab-loading" role="status"><i data-lucide="loader-circle"></i><span>Loading ${label.toLowerCase()}</span></div>`;
      const isCurrent = () => generation === ownGeneration;
      return {
        isCurrent,
        onInvalidate(nextCleanup) {
          if (!isCurrent()) nextCleanup();
          else cleanup = nextCleanup;
        },
        commit(render) {
          if (!isCurrent()) return false;
          render();
          return true;
        },
        fail(error, retry) {
          if (!isCurrent()) return false;
          onError(error);
          panel.innerHTML = `<div class="tab-load-error" role="alert"><p>This area could not load from Sepolia.</p><button class="button quiet" data-retry-tab>Retry</button></div>`;
          panel.querySelector<HTMLButtonElement>("[data-retry-tab]")!
            .addEventListener("click", retry);
          panel.setAttribute("aria-busy", "false");
          return true;
        },
        finish() {
          if (!isCurrent()) return false;
          panel.removeAttribute("aria-busy");
          return true;
        },
      };
    },
    invalidate() {
      advance();
      panel.removeAttribute("aria-busy");
    },
  };
}
