import "./styles/tokens.css";
import "./styles/base.css";
import "./styles/landing.css";
import "./styles/app.css";
import "./styles/responsive.css";
import { renderLanding } from "./pages/landing.js";
import { renderCreditDesk } from "./pages/credit-desk.js";
import { renderPoolDirectory } from "./pages/pool-directory.js";
import { navigate, routeFor } from "./ui/dom.js";
import { renderIcons } from "./ui/icons.js";
import { bindShell } from "./ui/shell.js";
import { actionController } from "./ui/action-controller.js";
import { PageLifecycle } from "./ui/page-lifecycle.js";
import { keeperHealth } from "./lib/keeper-health.js";

const pageLifecycle = new PageLifecycle();
keeperHealth.start();
let renderGeneration = 0;

async function render(): Promise<void> {
  const generation = ++renderGeneration;
  pageLifecycle.clear();
  actionController.reset();
  const root = document.getElementById("root");
  if (!root) throw new Error("Missing #root");
  const route = routeFor(location.pathname);
  let cleanup: (() => void) | undefined;
  if (route.page === "landing") await renderLanding(root);
  else if (route.page === "directory") cleanup = renderPoolDirectory(root);
  else if (route.page === "pool") cleanup = await renderCreditDesk(root, route.pool);
  else root.innerHTML = `<main class="not-found"><h1>Page not found</h1><a href="/app" data-route>Return to pools</a></main>`;
  if (generation !== renderGeneration) {
    cleanup?.();
    return;
  }
  pageLifecycle.replace(cleanup);
  root.querySelectorAll<HTMLAnchorElement>("a[data-route]").forEach((link) => link.addEventListener("click", (event) => {
    event.preventDefault();
    navigate(new URL(link.href).pathname);
  }));
  bindShell(root);
  renderIcons(root);
  root.querySelector<HTMLElement>("#main-content")?.focus({ preventScroll: true });
}

addEventListener("popstate", () => void render());
void render();
