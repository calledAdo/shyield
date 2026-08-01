import { getAddress } from "viem";

export interface AppConfig {
  rpcUrl: string;
  explorerBaseUrl: string;
  reownProjectId?: string;
  keeperHealthUrl?: string;
}

export function parseConfig(env: Record<string, string | undefined>): AppConfig {
  let rpcUrl: URL;
  try {
    rpcUrl = new URL(env.VITE_SEPOLIA_RPC_URL ?? "");
  } catch {
    throw new Error("Invalid Sepolia RPC URL");
  }
  if (!/^https?:$/.test(rpcUrl.protocol)) throw new Error("Invalid Sepolia RPC URL");

  const rawReownProjectId = env.VITE_REOWN_PROJECT_ID;
  const reownProjectId = rawReownProjectId && /^[0-9a-f]{32}$/.test(rawReownProjectId)
    ? rawReownProjectId
    : undefined;

  let keeperHealthUrl: string | undefined;
  if (env.VITE_KEEPER_HEALTH_URL) {
    let parsed: URL;
    try { parsed = new URL(env.VITE_KEEPER_HEALTH_URL); }
    catch { throw new Error("Invalid keeper health URL"); }
    if (!/^https?:$/.test(parsed.protocol)) throw new Error("Invalid keeper health URL");
    keeperHealthUrl = parsed.toString();
  }

  return {
    rpcUrl: rpcUrl.toString(),
    explorerBaseUrl: "https://sepolia.etherscan.io",
    reownProjectId,
    keeperHealthUrl,
  };
}

export const SEPOLIA_AAVE = Object.freeze({
  weth: getAddress("0xC558DBdd856501FCd9aaF1E62eae57A9F0629a3c"),
  usdc: getAddress("0x94a9D9AC8a22534E3FaCa9F4e7F2E2cf85d5E4C8"),
  usdcAToken: getAddress("0x16dA4541aD1807f4443d92D26044C1147406EB80"),
  aavePool: getAddress("0x6Ae43d3271ff6888e7Fc43Fd7321a503ff738951"),
  aaveOracle: getAddress("0x2da88497588bf89281816106C7259e31AF45a663"),
});

export const CONFIG = Object.freeze({ ...parseConfig(import.meta.env), ...SEPOLIA_AAVE });
