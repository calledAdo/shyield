import { beforeEach, describe, expect, it, vi } from "vitest";
import { NotYetComputedHandleError } from "@iexec-nox/handle";
import type { Address, Hash, Hex, TransactionReceipt } from "viem";
import { POOL_REGISTRY } from "./pools.js";

const mocks = vi.hoisted(() => ({
  waitForTransactionReceipt: vi.fn(),
  claimHandleFromLogs: vi.fn(),
  actionEpochFromLogs: vi.fn(),
}));
vi.mock("./clients.js", () => ({
  publicClient: { waitForTransactionReceipt: mocks.waitForTransactionReceipt },
}));
vi.mock("./events.js", () => ({
  claimHandleFromLogs: mocks.claimHandleFromLogs,
  actionEpochFromLogs: mocks.actionEpochFromLogs,
  POSITION_FINALIZED: {},
  CANCELED_POSITION_FINALIZED: {},
}));

import { ProtocolService } from "./protocol.js";

const pool = POOL_REGISTRY[0];
const account = "0x0000000000000000000000000000000000000001" as Address;
const owner = "0x0000000000000000000000000000000000000002" as Address;
const hash = `0x${"4".repeat(64)}` as Hash;
const amountHandle = `0x${"5".repeat(64)}` as Hex;
const directionHandle = `0x${"6".repeat(64)}` as Hex;
const receipt = { status: "success", transactionHash: hash, logs: [] } as unknown as TransactionReceipt;

function service() {
  const wallet = { writeContract: vi.fn().mockResolvedValue(hash), signTypedData: vi.fn() };
  const nox = { encryptInput: vi.fn(), decrypt: vi.fn(), publicDecrypt: vi.fn() };
  const client = {
    getBytecode: vi.fn().mockResolvedValue("0x6000"),
    getTransactionReceipt: vi.fn().mockResolvedValue(receipt),
    readContract: vi.fn(),
    estimateContractGas: vi.fn().mockResolvedValue(500_000n),
    getLogs: vi.fn().mockResolvedValue([]),
  };
  return {
    protocol: new ProtocolService(pool, account, wallet as never, nox as never, client as never),
    wallet, nox, client,
  };
}

beforeEach(() => {
  mocks.waitForTransactionReceipt.mockReset().mockResolvedValue(receipt);
  mocks.claimHandleFromLogs.mockReset().mockReturnValue(amountHandle);
  mocks.actionEpochFromLogs.mockReset().mockReturnValue(310n);
});

describe("ProtocolService", () => {
  it("binds deployment verification and every pool write to the routed pool", async () => {
    const { protocol, wallet, client } = service();
    await protocol.verifyDeployment();
    await protocol.deposit(1n);
    await protocol.fundPrivateBalance(2n, owner);
    await protocol.requestWithdrawal(3n);
    await protocol.withdrawCollateral("0x1234");

    expect(client.getBytecode).toHaveBeenCalledWith({ address: pool.address });
    expect(wallet.writeContract).toHaveBeenCalledTimes(4);
    for (const [request] of wallet.writeContract.mock.calls) {
      expect(request.address).toBe(pool.address);
    }
    expect(wallet.writeContract).toHaveBeenCalledWith(expect.objectContaining({
      functionName: "fundPrivateBalance", args: [owner, 2n],
    }));
  });

  it("encrypts amount and boolean direction concurrently for submitAction", async () => {
    const { protocol, nox, wallet } = service();
    let release!: () => void;
    const bothStarted = new Promise<void>((resolve) => { release = resolve; });
    let starts = 0;
    nox.encryptInput.mockImplementation(async (value: bigint | boolean) => {
      starts += 1;
      if (starts === 2) release();
      await bothStarted;
      return value === false
        ? { handle: directionHandle, handleProof: "0xabcd" }
        : { handle: amountHandle, handleProof: "0x1234" };
    });

    const prepared = await protocol.prepareAction(1_000_000n, false);
    expect(nox.encryptInput).toHaveBeenCalledWith(1_000_000n, "uint256", pool.address);
    expect(nox.encryptInput).toHaveBeenCalledWith(false, "bool", pool.address);
    await protocol.sendPreparedAction(prepared);
    expect(wallet.writeContract).toHaveBeenCalledWith(expect.objectContaining({
      address: pool.address,
      functionName: "submitAction",
      args: [amountHandle, "0x1234", directionHandle, "0xabcd"],
    }));
  });

  it("reads the current position, epoch, and withdrawal surfaces from the routed pool", async () => {
    const { protocol, client } = service();
    const zero = `0x${"0".repeat(64)}` as Hex;
    const values = new Map<string, unknown>([
      ["managedPool", false], ["isUnderwritten", false], ["collateralOf", 10n],
      ["publicBorrowCap", 6n], ["maxLtvBps", 6_000n], ["liquidationLtvBps", 7_500n],
      ["privacyFeeBps", 25n], ["currentEpoch", 4n], ["pendingPositions", 1n],
      ["privatePositionHandles", [zero, zero, zero, zero]], ["creditLimitHandle", zero],
      ["epochEndsAt", 123n], ["epochStatus", [true, false, false, 2n]],
      ["pendingWithdrawal", { approval: zero, amount: 2n, version: 1n, capAtRequest: 4n, expiresAt: 200n }],
    ]);
    client.readContract.mockImplementation(async ({ functionName }: { functionName: string }) => values.get(functionName));

    const position = await protocol.position();
    expect(position).toMatchObject({ pool, account, managed: false, collateral: 10n, currentEpoch: 4n, epochEndsAt: 123n });
    await expect(protocol.epochStatus(4n)).resolves.toEqual({ closed: true, settled: false, canceled: false, participants: 2n });
    await expect(protocol.pendingWithdrawal()).resolves.toMatchObject({ amount: 2n, expiresAt: 200n });
    for (const [request] of client.readContract.mock.calls) expect(request.address).toBe(pool.address);
  });

  it("keeps claim receipt parsing pool-scoped", async () => {
    const { protocol } = service();
    await expect(protocol.requestClaim()).resolves.toEqual({ hash, handle: amountHandle });
    expect(mocks.claimHandleFromLogs).toHaveBeenCalledWith(receipt.logs, account, pool.address);
  });

  it("resolves a submitted action epoch from its confirmed transaction receipt", async () => {
    const { protocol, client } = service();
    await expect(protocol.submittedActionEpoch(hash)).resolves.toBe(310n);
    expect(client.getTransactionReceipt).toHaveBeenCalledWith({ hash });
    expect(mocks.actionEpochFromLogs).toHaveBeenCalledWith(receipt.logs, account, pool.address);
  });

  it("resolves terminal action state from pool-scoped finalization events", async () => {
    const { protocol, client } = service();
    client.getLogs.mockResolvedValueOnce([{ transactionHash: hash }]);
    await expect(protocol.actionFinalization(310n)).resolves.toBe("completed");
    expect(client.getLogs).toHaveBeenCalledWith(expect.objectContaining({
      address: pool.address,
      args: { user: account, epoch: 310n },
      fromBlock: pool.deploymentBlock,
      toBlock: "latest",
    }));
  });

  it("does not retry a rejected private-access signature", async () => {
    const { protocol } = service();
    const operation = vi.fn().mockRejectedValue(new Error("Failed to sign data access authorization"));

    await expect(protocol.pollNox(operation, 5_000)).rejects
      .toThrow("Failed to sign data access authorization");
    expect(operation).toHaveBeenCalledOnce();
  });

  it("continues polling while a Nox handle is genuinely not computed", async () => {
    vi.useFakeTimers();
    const { protocol } = service();
    const operation = vi.fn()
      .mockRejectedValueOnce(new NotYetComputedHandleError(amountHandle))
      .mockResolvedValue("ready");
    const result = protocol.pollNox(operation, 5_000);

    await vi.advanceTimersByTimeAsync(1_000);

    await expect(result).resolves.toBe("ready");
    expect(operation).toHaveBeenCalledTimes(2);
    vi.useRealTimers();
  });
});
