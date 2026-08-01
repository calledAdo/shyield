import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, it } from "vitest";
import { POOL_REGISTRY } from "../lib/pools.js";
import { deskMarkup } from "../pages/credit-desk.js";
import { shell } from "./shell.js";

it("uses Shyield across visible application and documentation identity", () => {
  const chrome = shell("");
  const desk = deskMarkup(POOL_REGISTRY[0]);
  const index = readFileSync(resolve("index.html"), "utf8");
  const readme = readFileSync(resolve("../README.md"), "utf8");
  const feedback = readFileSync(resolve("../feedback.md"), "utf8");

  expect(chrome).toContain('class="brand" href="/" data-route>Shyield</a>');
  expect(chrome).toContain("Powered by Nox · First market on Aave v3 · Ethereum Sepolia");
  expect(desk).toContain('<h1 id="desk-title">Shyield pool</h1>');
  expect(index).toContain("<title>Shyield | Confidential lending for open markets</title>");
  expect(index).toContain('content="Private positions meet public liquidity');
  expect(readme).toMatch(/^# Shyield\n/);
  expect(feedback).toContain("while building Shyield");
});
