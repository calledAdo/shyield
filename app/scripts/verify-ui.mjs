import { spawn } from "node:child_process";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import WebSocket from "ws";

const chromePort = 9334;
const appUrl = process.env.APP_URL ?? "http://127.0.0.1:4174";
const profile = `/tmp/shielded-credit-chrome-${process.pid}`;
const screenshots = new URL("../screenshots/", import.meta.url);
const env = Object.fromEntries(readFileSync(new URL("../.env", import.meta.url), "utf8")
  .split(/\r?\n/)
  .filter((line) => line && !line.startsWith("#") && line.includes("="))
  .map((line) => {
    const split = line.indexOf("=");
    return [line.slice(0, split), line.slice(split + 1)];
  }));
const rpcUrl = env.VITE_SEPOLIA_RPC_URL;
if (!rpcUrl) throw new Error("VITE_SEPOLIA_RPC_URL is required in app/.env");

const chrome = spawn("/usr/bin/google-chrome", [
  "--headless=new",
  "--no-sandbox",
  "--disable-gpu",
  "--hide-scrollbars",
  `--remote-debugging-port=${chromePort}`,
  `--user-data-dir=${profile}`,
  "--window-size=1440,900",
  "about:blank",
], { stdio: "ignore" });

async function retry(operation, timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs;
  let last;
  while (Date.now() < deadline) {
    try { return await operation(); } catch (error) { last = error; await delay(100); }
  }
  throw last;
}

class Cdp {
  constructor(url) {
    this.socket = new WebSocket(url);
    this.nextId = 1;
    this.pending = new Map();
    this.events = new Map();
  }

  async open() {
    await new Promise((resolve, reject) => {
      this.socket.once("open", resolve);
      this.socket.once("error", reject);
    });
    this.socket.on("message", (data) => {
      const message = JSON.parse(String(data));
      if (message.id) {
        const pending = this.pending.get(message.id);
        if (!pending) return;
        this.pending.delete(message.id);
        if (message.error) pending.reject(new Error(message.error.message));
        else pending.resolve(message.result);
        return;
      }
      for (const listener of this.events.get(message.method) ?? []) listener(message.params);
    });
  }

  send(method, params = {}) {
    const id = this.nextId++;
    this.socket.send(JSON.stringify({ id, method, params }));
    return new Promise((resolve, reject) => this.pending.set(id, { resolve, reject }));
  }

  on(method, listener) {
    this.events.set(method, [...(this.events.get(method) ?? []), listener]);
  }

  close() { this.socket.close(); }
}

async function evaluate(cdp, expression) {
  const result = await cdp.send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.text);
  return result.result.value;
}

async function waitFor(cdp, expression, timeoutMs = 20_000) {
  return retry(async () => {
    const value = await evaluate(cdp, expression);
    if (!value) throw new Error(`Waiting for: ${expression}`);
    return value;
  }, timeoutMs);
}

async function screenshot(cdp, name) {
  const result = await cdp.send("Page.captureScreenshot", { format: "png", fromSurface: true, captureBeyondViewport: false });
  writeFileSync(new URL(name, screenshots), Buffer.from(result.data, "base64"));
}

async function measureCanvasDifference(cdp) {
  return retry(async () => {
    const difference = await evaluate(cdp, canvasDifferenceExpression);
    if (difference < 0) throw new Error("Canvas resized during pixel comparison");
    return difference;
  }, 8_000);
}

const canvasDifferenceExpression = `(async () => {
  const canvas = document.querySelector('#protocol-scene');
  const context = canvas.getContext('2d');
  const width = canvas.width;
  const height = canvas.height;
  const before = new Uint8ClampedArray(context.getImageData(0, 0, width, height).data);
  await new Promise((resolve) => setTimeout(resolve, 500));
  if (canvas.width !== width || canvas.height !== height) return -1;
  const after = context.getImageData(0, 0, width, height).data;
  let difference = 0;
  for (let index = 0; index < after.length; index += 4) {
    if (before[index] !== after[index] || before[index + 1] !== after[index + 1] || before[index + 2] !== after[index + 2] || before[index + 3] !== after[index + 3]) difference++;
  }
  return difference;
})()`;

const providerSource = `(() => {
  const rpcUrl = ${JSON.stringify(rpcUrl)};
  const account = "0xd69A7791A4d51629aCe0227b268ce7590c2c8786";
  let id = 1;
  window.__verificationSigningCalls = 0;
  window.__verificationTransactionCalls = 0;
  const listeners = new Map();
  const provider = {
    async request({ method, params }) {
      if (method === "eth_requestAccounts" || method === "eth_accounts") return [account];
      if (method === "eth_chainId") return "0xaa36a7";
      if (method === "wallet_switchEthereumChain") return null;
      if (method.startsWith("eth_sign") || method === "personal_sign") {
        window.__verificationSigningCalls += 1;
        throw new Error("Signing disabled during browser verification.");
      }
      if (method === "eth_sendTransaction") {
        window.__verificationTransactionCalls += 1;
        throw new Error("Signing disabled during browser verification.");
      }
      const response = await fetch(rpcUrl, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: id++, method, params: params ?? [] }),
      });
      const payload = await response.json();
      if (payload.error) throw new Error(payload.error.message);
      return payload.result;
    },
    on(event, listener) { listeners.set(event, [...(listeners.get(event) ?? []), listener]); },
    removeListener(event, listener) { listeners.set(event, (listeners.get(event) ?? []).filter((item) => item !== listener)); },
  };
  const detail = {
    info: { uuid: "350670db-19fa-4704-a166-e52e178b59d2", name: "Verification wallet", icon: "data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg'/>", rdns: "dev.shielded.verify" },
    provider,
  };
  const announce = () => window.dispatchEvent(new CustomEvent("eip6963:announceProvider", { detail }));
  window.addEventListener("eip6963:requestProvider", announce);
  queueMicrotask(announce);
})();`;

let cdp;
try {
  const target = await retry(async () => {
    const response = await fetch(`http://127.0.0.1:${chromePort}/json/list`);
    const targets = await response.json();
    const page = targets.find((item) => item.type === "page");
    if (!page) throw new Error("No Chrome page target");
    return page;
  });
  cdp = new Cdp(target.webSocketDebuggerUrl);
  await cdp.open();
  const errors = [];
  cdp.on("Runtime.exceptionThrown", ({ exceptionDetails }) => errors.push(
    exceptionDetails.exception?.description ?? exceptionDetails.text,
  ));
  cdp.on("Log.entryAdded", ({ entry }) => { if (entry.level === "error") errors.push(entry.text); });
  await cdp.send("Page.enable");
  await cdp.send("Runtime.enable");
  await cdp.send("Log.enable");
  await cdp.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  await cdp.send("Page.addScriptToEvaluateOnNewDocument", { source: providerSource });
  await cdp.send("Page.navigate", { url: `${appUrl}/app` });
  await waitFor(cdp, "document.readyState === 'complete'");
  await waitFor(cdp, "document.querySelector('.pool-row-ready')");
  const directory = await evaluate(cdp, `(() => ({
    heading: document.querySelector('#pool-directory-title')?.textContent,
    market: document.querySelector('.pool-row-ready')?.textContent.replace(/\s+/g, ' ').trim(),
    horizontalOverflow: document.documentElement.scrollWidth > document.documentElement.clientWidth,
    href: document.querySelector('.pool-row-ready')?.getAttribute('href'),
  }))()`);
  await screenshot(cdp, "pool-directory-1440x900.png");
  await cdp.send("Emulation.setDeviceMetricsOverride", { width: 375, height: 812, deviceScaleFactor: 1, mobile: true });
  await delay(180);
  await screenshot(cdp, "pool-directory-375x812.png");
  const directoryMobileOverflow = await evaluate(cdp, "document.documentElement.scrollWidth > document.documentElement.clientWidth");
  await cdp.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  await evaluate(cdp, "document.querySelector('.pool-row-ready').click(); true");
  await waitFor(cdp, "document.querySelector('#connect-wallet') && !document.querySelector('#connect-wallet').disabled");
  await evaluate(cdp, "document.querySelector('#connect-wallet').click(); true");
  await waitFor(cdp, "document.querySelector('.wallet-option')");
  await evaluate(cdp, "document.querySelector('.wallet-option').click(); true");
  await waitFor(cdp, "document.querySelector('#account-menu-trigger') && document.querySelector('.portfolio-view')");
  await waitFor(cdp, `(() => {
    const values = [...document.querySelectorAll('[data-wallet-balance] strong')].map((node) => node.textContent);
    return values.length === 2 && values.every((value) => !/Loading|Unavailable/.test(value));
  })()`);
  await waitFor(cdp, "!document.body.textContent.includes('Loading privately...')");
  const desktop = await evaluate(cdp, `(() => ({
    account: document.querySelector('#account-menu-trigger code')?.textContent,
    privateRetry: document.body.textContent.includes('Retry private access'),
    revealControls: /Reveal|Decrypt|ciphertext/i.test(document.body.textContent),
    horizontalOverflow: document.documentElement.scrollWidth > document.documentElement.clientWidth,
    positionRows: [...document.querySelectorAll('.asset-row')].map((row) => row.getAttribute('data-asset')),
    supplyVisible: Boolean(document.querySelector('#open-supply')),
    borrowVisible: Boolean(document.querySelector('#open-borrow')),
    permanentForms: Boolean(document.querySelector('#deposit-form, #draw-form')),
    walletBalances: [...document.querySelectorAll('[data-wallet-balance]')].map((node) => ({
      asset: node.dataset.walletBalance,
      text: node.textContent.replace(/\s+/g, ' ').trim(),
      clipped: node.scrollWidth > node.clientWidth || node.scrollHeight > node.clientHeight,
    })),
    viewport: [innerWidth, innerHeight],
  }))()`);
  const accountMenu = await evaluate(cdp, `(() => {
    const trigger = document.querySelector('#account-menu-trigger');
    trigger.click();
    const opened = trigger.getAttribute('aria-expanded') === 'true';
    const focusedMenuItem = document.activeElement?.getAttribute('role') === 'menuitem';
    const fullAddressVisible = document.querySelector('#account-menu')?.textContent.includes('0xd69A7791A4d51629aCe0227b268ce7590c2c8786');
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    return { opened, focusedMenuItem, fullAddressVisible, focusRestored: document.activeElement === trigger };
  })()`);
  await screenshot(cdp, "app-connected-1440x900.png");

  await delay(800);
  const polling = await evaluate(cdp, `(() => ({
    signingCalls: window.__verificationSigningCalls,
    stillConnected: Boolean(document.querySelector('#account-menu-trigger')),
    refreshDelayed: document.body.textContent.includes('Live refresh delayed'),
  }))()`);

  await evaluate(cdp, "document.querySelector('#open-supply').click(); true");
  await waitFor(cdp, "document.querySelector('#action-dialog[open] #action-amount')");
  const supplyDialog = await evaluate(cdp, `(() => ({
    title: document.querySelector('#action-dialog-title')?.textContent,
    inputVisible: Boolean(document.querySelector('#action-amount')),
    dialogWidth: document.querySelector('#action-dialog')?.getBoundingClientRect().width,
  }))()`);
  await screenshot(cdp, "app-supply-dialog-1440x900.png");
  await evaluate(cdp, `(() => {
    const input = document.querySelector('#action-amount');
    input.value = '0.000001';
    const form = document.querySelector('#action-form');
    const button = form.querySelector('button[type="submit"]');
    button.click();
    return true;
  })()`);
  await waitFor(cdp, "document.querySelector('#action-dialog-icon')?.dataset.phase === 'failed'");
  const failedAction = await evaluate(cdp, `(() => ({
    phase: document.querySelector('#action-dialog-icon')?.dataset.phase,
    message: document.querySelector('#action-dialog-status')?.textContent,
    stillOpen: document.querySelector('#action-dialog')?.hasAttribute('open'),
  }))()`);
  await evaluate(cdp, "document.querySelector('[data-action-dismiss]').click(); true");
  await waitFor(cdp, "!document.querySelector('#action-dialog')?.hasAttribute('open')");
  const portfolioAfterAction = await evaluate(cdp, `(() => ({
    selectedTab: document.querySelector('[data-tab][aria-selected="true"]')?.dataset.tab,
    activityCountVisible: Boolean(document.querySelector('[data-activity-count]')),
    notificationHidden: document.querySelector('#activity-notification')?.hidden,
    portfolioProgress: Boolean(document.querySelector('.settlement-status')),
  }))()`);
  await screenshot(cdp, "app-no-prehash-activity-1440x900.png");
  await evaluate(cdp, "document.querySelector('[data-tab=\"activity\"]').click(); true");
  await waitFor(cdp, "document.querySelector('#activity-panel .activity-empty')");
  const activity = await evaluate(cdp, `(() => ({
    selectedTab: document.querySelector('[data-tab][aria-selected="true"]')?.dataset.tab,
    rows: [...document.querySelectorAll('.activity-list li')].map((row) => ({
      status: row.dataset.status,
      text: row.textContent.replace(/\s+/g, ' ').trim(),
    })),
    emptyText: document.querySelector('.activity-empty')?.textContent,
    notificationHidden: document.querySelector('#activity-notification')?.hidden,
    horizontalOverflow: document.documentElement.scrollWidth > document.documentElement.clientWidth,
  }))()`);
  if (portfolioAfterAction.selectedTab !== "portfolio"
    || portfolioAfterAction.activityCountVisible
    || !portfolioAfterAction.notificationHidden
    || portfolioAfterAction.portfolioProgress) {
    throw new Error(`Pre-hash failure leaked into Portfolio Activity state: ${JSON.stringify(portfolioAfterAction)}`);
  }
  if (activity.rows.length !== 0 || !activity.emptyText) {
    throw new Error(`Pre-hash failure created a durable Activity row: ${JSON.stringify(activity)}`);
  }
  await screenshot(cdp, "app-activity-1440x900.png");

  await evaluate(cdp, "document.querySelector('[data-tab=\"protocol\"]').click(); true");
  const immediateTabState = await evaluate(cdp, "document.querySelector('#desk-panel')?.textContent");
  await waitFor(cdp, "document.querySelector('.operations-view')");
  const protocol = await evaluate(cdp, `(() => ({
    facts: document.querySelector('.protocol-facts')?.textContent.replace(/\s+/g, ' ').trim(),
    hasManualButtons: Boolean(document.querySelector('.operations-view button')),
    explorerLinks: document.querySelectorAll('.protocol-facts a').length,
  }))()`);
  await evaluate(cdp, "document.querySelector('[data-tab=\"portfolio\"]').click(); true");
  await waitFor(cdp, "document.querySelector('.portfolio-view')");
  await waitFor(cdp, `(() => {
    const values = [...document.querySelectorAll('[data-wallet-balance] strong')].map((node) => node.textContent);
    return values.length === 2 && values.every((value) => !/Loading|Unavailable/.test(value));
  })()`);

  const viewportChecks = [];
  for (const [width, height, name] of [
    [375, 812, "375x812"],
    [768, 1024, "768x1024"],
    [1024, 768, "1024x768"],
    [720, 450, "200pct"],
  ]) {
    await cdp.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: width <= 768 });
    await delay(180);
    viewportChecks.push(await evaluate(cdp, `(() => ({
      viewport: [innerWidth, innerHeight],
      horizontalOverflow: document.documentElement.scrollWidth > document.documentElement.clientWidth,
      smallestControl: Math.min(...[...document.querySelectorAll('button,a')].map((node) => node.getBoundingClientRect().height).filter((value) => value > 0)),
      walletBalancesClipped: [...document.querySelectorAll('[data-wallet-balance]')].some((node) => node.scrollWidth > node.clientWidth || node.scrollHeight > node.clientHeight),
      portfolioHeadingBeforeBalances: document.querySelector('.portfolio-heading')?.getBoundingClientRect().top <= document.querySelector('.wallet-balance-band')?.getBoundingClientRect().top,
    }))()`));
    await screenshot(cdp, `app-connected-${name}.png`);
  }

  await cdp.send("Emulation.setDeviceMetricsOverride", { width: 375, height: 812, deviceScaleFactor: 1, mobile: true });
  await evaluate(cdp, "document.querySelector('[data-tab=\"activity\"]').click(); true");
  await waitFor(cdp, "document.querySelector('#activity-panel .activity-empty')");
  const activityMobile = await evaluate(cdp, `(() => ({
    horizontalOverflow: document.documentElement.scrollWidth > document.documentElement.clientWidth,
    clippedRows: [...document.querySelectorAll('.activity-list li')].some((row) => row.scrollWidth > row.clientWidth),
  }))()`);
  await screenshot(cdp, "app-activity-375x812.png");
  const signingCallsFinal = await evaluate(cdp, "window.__verificationSigningCalls");
  const transactionCallsFinal = await evaluate(cdp, "window.__verificationTransactionCalls");
  if (polling.signingCalls !== 1 || signingCallsFinal !== 1) {
    throw new Error(`Expected one private-access signature request, saw ${polling.signingCalls} before the action and ${signingCallsFinal} overall.`);
  }
  if (transactionCallsFinal !== 1) {
    throw new Error(`Expected one blocked Supply transaction request, saw ${transactionCallsFinal}.`);
  }

  await cdp.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  await cdp.send("Page.navigate", { url: `${appUrl}/?motion=normal` });
  await waitFor(cdp, "location.search === '?motion=normal' && document.querySelector('#protocol-scene') && document.readyState === 'complete'");
  await delay(1_200);
  const landing = await evaluate(cdp, `(() => ({
    title: document.title,
    brand: document.querySelector('.brand')?.textContent,
    heading: document.querySelector('.hero h1')?.textContent,
    offer: document.querySelector('.hero-offer')?.textContent,
    heroHasMarketAssets: /WETH|USDC/.test(document.querySelector('.hero-copy')?.textContent ?? ''),
    primaryHref: document.querySelector('.hero-actions .primary')?.getAttribute('href'),
    liveMarket: document.querySelector('.live-run')?.textContent?.replace(/\s+/g, ' ').trim(),
    horizontalOverflow: document.documentElement.scrollWidth > document.documentElement.clientWidth,
  }))()`);
  if (landing.title !== "Shyield | Confidential lending for open markets"
    || landing.brand !== "Shyield"
    || landing.heading !== "Shyield"
    || landing.offer !== "Private positions. Public liquidity."
    || landing.heroHasMarketAssets
    || landing.primaryHref !== "/app"
    || !landing.liveMarket?.includes("WETH/USDC market")
    || !landing.liveMarket?.includes("unmodified Aave v3")
    || landing.horizontalOverflow) {
    throw new Error(`Shyield landing thesis does not match the approved design: ${JSON.stringify(landing)}`);
  }
  const canvasDifference = await measureCanvasDifference(cdp);
  const canvas = await evaluate(cdp, `(() => {
    const ctx = document.querySelector('#protocol-scene').getContext('2d');
    const data = ctx.getImageData(0, 0, ctx.canvas.width, ctx.canvas.height).data;
    let nonblank = 0;
    for (let i = 3; i < data.length; i += 4) if (data[i] !== 0) nonblank++;
    return { width: ctx.canvas.width, height: ctx.canvas.height, nonblankRatio: nonblank / (data.length / 4) };
  })()`);
  await screenshot(cdp, "landing-1440x900.png");
  await cdp.send("Emulation.setDeviceMetricsOverride", { width: 375, height: 812, deviceScaleFactor: 1, mobile: true });
  await delay(180);
  const landingMobile = await evaluate(cdp, `(() => {
    const copy = document.querySelector('.hero-copy');
    const proof = document.querySelector('.proof-strip');
    const primary = document.querySelector('.hero-actions .primary');
    const primaryRect = primary?.getBoundingClientRect();
    return {
      horizontalOverflow: document.documentElement.scrollWidth > document.documentElement.clientWidth,
      copyClipped: copy ? copy.scrollWidth > copy.clientWidth || copy.scrollHeight > copy.clientHeight : true,
      primaryVisible: Boolean(primaryRect && primaryRect.top >= 0 && primaryRect.bottom <= innerHeight),
      nextSectionVisible: Boolean(proof && proof.getBoundingClientRect().top < innerHeight),
    };
  })()`);
  if (landingMobile.horizontalOverflow || landingMobile.copyClipped
    || !landingMobile.primaryVisible || !landingMobile.nextSectionVisible) {
    throw new Error(`Shyield mobile hero is not correctly framed: ${JSON.stringify(landingMobile)}`);
  }
  await screenshot(cdp, "landing-375x812.png");
  await cdp.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });

  await cdp.send("Emulation.setEmulatedMedia", { media: "", features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
  await cdp.send("Page.navigate", { url: `${appUrl}/?motion=reduced` });
  await delay(500);
  await waitFor(cdp, "location.search === '?motion=reduced' && document.querySelector('#protocol-scene') && document.readyState === 'complete'");
  await delay(1_000);
  const reducedMatches = await evaluate(cdp, "matchMedia('(prefers-reduced-motion: reduce)').matches");
  const reducedDifference = await measureCanvasDifference(cdp);
  if (canvas.nonblankRatio <= 0.01 || canvasDifference <= 0
    || !reducedMatches || reducedDifference !== 0) {
    throw new Error(`Landing canvas verification failed: ${JSON.stringify({
      ...canvas,
      changedPixels: canvasDifference,
      reducedMatches,
      reducedChangedPixels: reducedDifference,
    })}`);
  }

  console.log(JSON.stringify({
    directory,
    directoryMobileOverflow,
    desktop,
    accountMenu,
    polling,
    signingCallsFinal,
    transactionCallsFinal,
    supplyDialog,
    failedAction,
    portfolioAfterAction,
    activity,
    activityMobile,
    immediateTabState,
    protocol,
    viewportChecks,
    landing,
    landingMobile,
    canvas: { ...canvas, changedPixels: canvasDifference, reducedMatches, reducedChangedPixels: reducedDifference },
    consoleErrors: errors,
  }, null, 2));
} finally {
  cdp?.close();
  chrome.kill("SIGTERM");
  await delay(200);
  rmSync(profile, { recursive: true, force: true });
}
