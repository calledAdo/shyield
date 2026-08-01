/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_POOL_ADDRESS: `0x${string}`;
  readonly VITE_SEPOLIA_RPC_URL: string;
  readonly VITE_DEPLOYMENT_BLOCK: string;
  readonly VITE_REOWN_PROJECT_ID?: string;
}

interface ImportMeta { readonly env: ImportMetaEnv; }

interface Window {
  ethereum?: import("./src/lib/eip1193.js").Eip1193Provider;
}
