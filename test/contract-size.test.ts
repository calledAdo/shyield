import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

const EIP170_RUNTIME_LIMIT = 24_576;

describe("deployment constraints", () => {
  it("keeps ShieldedCreditPool runtime bytecode below the Ethereum limit", () => {
    const artifact = JSON.parse(
      readFileSync(
        new URL(
          "../artifacts/contracts/ShieldedCreditPool.sol/ShieldedCreditPool.json",
          import.meta.url,
        ),
        "utf8",
      ),
    ) as { deployedBytecode: string };
    const runtimeBytes = (artifact.deployedBytecode.length - 2) / 2;
    assert.ok(
      runtimeBytes <= EIP170_RUNTIME_LIMIT,
      `ShieldedCreditPool runtime is ${runtimeBytes} bytes; EIP-170 permits ${EIP170_RUNTIME_LIMIT}`,
    );
  });
});
