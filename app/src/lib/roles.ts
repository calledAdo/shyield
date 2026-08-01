import type { Capabilities } from "./types.js";

export function capabilitiesFor(input: Omit<Capabilities, "borrower">): Capabilities {
  return { borrower: true, ...input };
}
