/**
 * Canonical deployed addresses. Nothing here is a mock — every address is a live
 * contract on Ethereum Sepolia.
 */

export const SEPOLIA_CHAIN_ID = 11155111;

/** iExec Nox confidential computing layer (from @iexec-nox/handle network config). */
export const NOX = {
  noxCompute: "0x24ef36ec5b626d7dcd09a98f3083c2758f0f77bf",
  gatewayUrl: "https://gateway-testnets.noxprotocol.dev",
  subgraphUrl:
    "https://thegraph.ethereum-sepolia-testnet.noxprotocol.io/api/subgraphs/id/9CsccKwvgYFo72zZeU4k4wj2NEBLdWhVE3EUandgmzgo",
} as const;

/** Aave v3 Sepolia testnet market (bgd-labs address book). */
export const AAVE_V3 = {
  poolAddressesProvider: "0x012bAC54348C0E635dCAc9D5FB99f06F24136C9A",
  pool: "0x6Ae43d3271ff6888e7Fc43Fd7321a503ff738951",
  oracle: "0x2da88497588bf89281816106C7259e31AF45a663",
  dataProvider: "0x3e9708d80f7B3e43118013075F7e95CE3AB31F31",
  /** Mints test collateral/borrow assets — this is what keeps the demo free of mock data. */
  faucet: "0xC959483DBa39aa9E78757139af0e9a2EDEb3f42D",
} as const;

export const ASSETS = {
  WETH: {
    underlying: "0xC558DBdd856501FCd9aaF1E62eae57A9F0629a3c",
    aToken: "0x5b071b590a59395fE4025A0Ccc1FcC931AAc1830",
    variableDebtToken: "0x22a35DB253f4F6D0029025D6312A3BdAb20C2c6A",
    decimals: 18,
  },
  USDC: {
    underlying: "0x94a9D9AC8a22534E3FaCa9F4e7F2E2cf85d5E4C8",
    aToken: "0x16dA4541aD1807f4443d92D26044C1147406EB80",
    variableDebtToken: "0x36B5dE936eF1710E1d22EabE5231b28581a92ECc",
    decimals: 6,
  },
  DAI: {
    underlying: "0xFF34B3d4Aee8ddCd6F9AFFFB6Fe49bD371b8a357",
    aToken: "0x29598b72eb5CeBd806C5dCD549490FdA35B13cD8",
    variableDebtToken: "0x22675C506A8FC26447aFFfa33640f6af5d4D4cF0",
    decimals: 18,
  },
} as const;
