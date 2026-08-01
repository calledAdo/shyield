import { expect, it } from "vitest";
import { errorMessage } from "./errors.js";

it("distinguishes rejected requests from cancelled WalletConnect sessions", () => {
  expect(errorMessage(new Error("User rejected the request"))).toBe("The wallet request was declined.");
  expect(errorMessage(new Error("Modal closed"))).toBe("Wallet connection was cancelled.");
});
