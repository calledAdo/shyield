import { encodeAbiParameters, encodeEventTopics, type Address, type Hex, type Log } from "viem";
import { describe, expect, it } from "vitest";
import { SHIELDED_CREDIT_POOL_ABI } from "./abis.js";
import { actionEpochFromLogs, claimHandleFromLogs } from "./events.js";
import { POOL_REGISTRY } from "./pools.js";

describe("claimHandleFromLogs", () => {
  it("takes the pending handle from the routed pool's exact receipt event", () => {
    const user = "0x0000000000000000000000000000000000000001" as Address;
    const handle = `0x${"7".repeat(64)}` as Hex;
    const topics = encodeEventTopics({ abi: SHIELDED_CREDIT_POOL_ABI, eventName: "ClaimRequested", args: { user } });
    const log = { address: POOL_REGISTRY[0].address, data: encodeAbiParameters([{ type: "bytes32" }], [handle]), topics } as Log;
    expect(claimHandleFromLogs([log], user, POOL_REGISTRY[0].address)).toBe(handle);
  });

  it("rejects events from another pool or owner", () => {
    const owner = "0x0000000000000000000000000000000000000001" as Address;
    const other = "0x0000000000000000000000000000000000000002" as Address;
    const handle = `0x${"8".repeat(64)}` as Hex;
    const topics = encodeEventTopics({ abi: SHIELDED_CREDIT_POOL_ABI, eventName: "ClaimRequested", args: { user: other } });
    const log = { address: POOL_REGISTRY[0].address, data: encodeAbiParameters([{ type: "bytes32" }], [handle]), topics } as Log;
    expect(() => claimHandleFromLogs([log], owner, other)).toThrow("without a payout event");
  });
});

describe("actionEpochFromLogs", () => {
  it("returns the epoch only from the routed pool and connected user", () => {
    const user = "0x0000000000000000000000000000000000000001" as Address;
    const other = "0x0000000000000000000000000000000000000002" as Address;
    const eventLog = (address: Address, eventUser: Address, epoch: bigint) => ({
      address,
      data: "0x",
      topics: encodeEventTopics({
        abi: SHIELDED_CREDIT_POOL_ABI,
        eventName: "ActionSubmitted",
        args: { user: eventUser, epoch },
      }),
    }) as unknown as Log;

    const logs = [
      eventLog(other, user, 308n),
      eventLog(POOL_REGISTRY[0].address, other, 309n),
      eventLog(POOL_REGISTRY[0].address, user, 310n),
    ];
    expect(actionEpochFromLogs(logs, user, POOL_REGISTRY[0].address)).toBe(310n);
  });

  it("returns undefined when the receipt has no matching submitted action", () => {
    expect(actionEpochFromLogs([], "0x0000000000000000000000000000000000000001", POOL_REGISTRY[0].address))
      .toBeUndefined();
  });
});
