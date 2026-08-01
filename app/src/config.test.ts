import { describe, expect, it } from "vitest";
import { parseConfig } from "./config.js";

describe("parseConfig", () => {
  it("requires only a valid Sepolia RPC URL", () => {
    expect(parseConfig({ VITE_SEPOLIA_RPC_URL: "https://rpc.example/" })).toEqual({
      rpcUrl: "https://rpc.example/",
      explorerBaseUrl: "https://sepolia.etherscan.io",
      reownProjectId: undefined,
      keeperHealthUrl: undefined,
    });
  });

  it("accepts a valid optional Reown project id and ignores pool env overrides", () => {
    const config = parseConfig({
      VITE_SEPOLIA_RPC_URL: "https://rpc.example",
      VITE_REOWN_PROJECT_ID: "509abc50398651257a9b6ec1202c9922",
      VITE_POOL_ADDRESS: "0x0000000000000000000000000000000000000001",
      VITE_DEPLOYMENT_BLOCK: "1",
    });
    expect(config.reownProjectId).toBe("509abc50398651257a9b6ec1202c9922");
    expect(config).not.toHaveProperty("poolAddress");
    expect(config).not.toHaveProperty("deploymentBlock");
  });

  it("rejects missing and non-http RPC URLs", () => {
    expect(() => parseConfig({})).toThrow("Invalid Sepolia RPC URL");
    expect(() => parseConfig({ VITE_SEPOLIA_RPC_URL: "ws://rpc.example" })).toThrow("Invalid Sepolia RPC URL");
  });

  it("accepts an optional HTTP keeper health URL and rejects unsafe protocols", () => {
    expect(parseConfig({
      VITE_SEPOLIA_RPC_URL: "https://rpc.example",
      VITE_KEEPER_HEALTH_URL: "https://shyield-keeper.onrender.com/healthz",
    }).keeperHealthUrl).toBe("https://shyield-keeper.onrender.com/healthz");
    expect(() => parseConfig({
      VITE_SEPOLIA_RPC_URL: "https://rpc.example",
      VITE_KEEPER_HEALTH_URL: "file:///healthz",
    })).toThrow("Invalid keeper health URL");
  });
});
