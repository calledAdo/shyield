import { CONFIG } from "../config.js";
import { publicClient } from "../lib/clients.js";
import { POOL_REGISTRY } from "../lib/pools.js";
import { shell } from "../ui/shell.js";
import { ProtocolScene } from "../ui/protocol-scene.js";

const LIVE_POOL = POOL_REGISTRY[0];

export function landingMarkup(): string {
  return shell(`<section class="hero"><canvas id="protocol-scene" aria-hidden="true"></canvas><div class="hero-copy"><p class="eyebrow">Confidential lending for open markets</p><h1>Shyield</h1><p class="hero-offer">Private positions. Public liquidity.</p><p>Lend and borrow through familiar markets without putting every amount, balance, and debt position on public display. Shyield privately combines account activity before settling one net movement with existing liquidity.</p><div class="hero-actions"><a class="button primary" href="/app" data-route>Launch app <i data-lucide="arrow-right"></i></a><a class="button quiet" href="${CONFIG.explorerBaseUrl}/address/${LIVE_POOL.address}" target="_blank" rel="noreferrer">View live market <i data-lucide="external-link"></i></a></div></div></section>
    <section class="proof-strip" aria-label="Live deployment"><span>Live on Sepolia</span><span>Private accounting by Nox</span><span>Built for existing liquidity</span><span>First market: Aave v3</span></section>
    <section id="how" class="content-band"><p class="section-label">How Shyield works</p><h2>Lending feels familiar. What you reveal changes.</h2><ol class="protocol-steps"><li><b>Supply</b><span>Add collateral to a supported market.</span></li><li><b>Choose</b><span>Borrow or repay through familiar controls.</span></li><li><b>Combine</b><span>Shyield privately combines activity in short batches.</span></li><li><b>Settle</b><span>Only the market's net movement reaches the underlying protocol.</span></li></ol></section>
    <section id="privacy" class="content-band privacy-band"><p class="section-label">Privacy, with proof</p><h2>Privacy where it matters. Verifiability where it counts.</h2><dl class="privacy-table"><div><dt>Borrow and repayment amounts</dt><dd class="private">Private</dd></div><div><dt>Running debt and internal balance</dt><dd class="private">Private</dd></div><div><dt>Collateral and batch timing</dt><dd>Public</dd></div><div><dt>Aggregate market settlement</dt><dd>Public after close</dd></div><div><dt>Final token transfer</dt><dd>Public</dd></div></dl></section>
    <section class="content-band live-run"><p class="section-label">Live market</p><h2>One market live. Built to expand.</h2><p class="section-intro">Explore the WETH/USDC market settling against unmodified Aave v3 on Ethereum Sepolia.</p><code>${LIVE_POOL.address}</code></section>`);
}

export async function renderLanding(root: HTMLElement): Promise<void> {
  root.innerHTML = landingMarkup();
  const canvas = root.querySelector<HTMLCanvasElement>("#protocol-scene"); if (canvas) new ProtocolScene(canvas).start();
  try { root.querySelector(".proof-strip")?.classList.toggle("unverified", !(await publicClient.getBytecode({ address: LIVE_POOL.address }))); }
  catch { root.querySelector(".proof-strip")?.classList.add("unverified"); }
}
