import hardhatToolboxViemPlugin from "@nomicfoundation/hardhat-toolbox-viem";
import { defineConfig } from "hardhat/config";
import noxPlugin from "@iexec-nox/nox-hardhat-plugin";

const SEPOLIA_RPC_URL = process.env.SEPOLIA_RPC_URL ?? "https://ethereum-sepolia-rpc.publicnode.com";
const PRIVATE_KEY = process.env.PRIVATE_KEY ?? "";

export default defineConfig({
  plugins: [hardhatToolboxViemPlugin, noxPlugin],
  solidity: {
    version: "0.8.35",
    settings: {
      // This feature-dense single-contract protocol is deployment-size constrained on Ethereum.
      // Favor bytecode size over repeated-call gas; the demo has low transaction volume.
      optimizer: { enabled: true, runs: 1 },
      viaIR: true,
    },
  },
  networks: {
    default: {
      type: "edr-simulated",
      chainType: "op",
    },
    sepolia: {
      type: "http",
      chainType: "l1",
      url: SEPOLIA_RPC_URL,
      accounts: PRIVATE_KEY ? [PRIVATE_KEY] : [],
      chainId: 11155111,
    },
  },
  // The node:test plugin runs discovered files concurrently. These integration tests intentionally
  // share one timestamped Nox chain, so the default gate uses one import graph and executes in order.
  paths: {
    tests: {
      nodejs: "./test/suite",
    },
  },
});
