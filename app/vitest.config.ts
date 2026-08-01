import { defineConfig } from "vitest/config";

export default defineConfig({
  define: {
    "import.meta.env.VITE_POOL_ADDRESS": JSON.stringify("0x07ac64a1e15d98f4395bcbb85e53af2d21150215"),
    "import.meta.env.VITE_SEPOLIA_RPC_URL": JSON.stringify("https://sepolia.drpc.org"),
    "import.meta.env.VITE_DEPLOYMENT_BLOCK": JSON.stringify("11389470"),
  },
  test: {
    environment: "jsdom",
    include: ["src/**/*.test.ts"],
    passWithNoTests: true,
    restoreMocks: true,
  },
});
