import { readFile, mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const appRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const artifactPath = resolve(
  appRoot,
  "../artifacts/contracts/ShieldedCreditPool.sol/ShieldedCreditPool.json",
);
const outputPath = resolve(appRoot, "src/generated/pool-abi.ts");
const artifact = JSON.parse(await readFile(artifactPath, "utf8"));

if (!Array.isArray(artifact.abi)) {
  throw new TypeError(`Missing ABI array in ${artifactPath}`);
}

await mkdir(dirname(outputPath), { recursive: true });
await writeFile(
  outputPath,
  `// Generated from the compiled root artifact. Do not edit.\nexport const SHIELDED_CREDIT_POOL_ABI = ${JSON.stringify(artifact.abi, null, 2)} as const;\n`,
);
