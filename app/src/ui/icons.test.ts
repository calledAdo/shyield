import { expect, it } from "vitest";
import { renderIcons } from "./icons.js";

it("renders the static pending and canceled Activity icons", () => {
  document.body.innerHTML = '<i data-lucide="clock-3"></i><i data-lucide="minus"></i>';
  renderIcons(document.body);
  expect(document.body.querySelectorAll("svg")).toHaveLength(2);
  expect(document.body.querySelector('[data-lucide="clock-3"]')?.classList).toContain("lucide-clock-3");
  expect(document.body.querySelector('[data-lucide="minus"]')?.classList).toContain("lucide-minus");
});
