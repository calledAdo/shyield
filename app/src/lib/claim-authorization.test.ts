import { getAddress, type Address, type Hex } from "viem";
import { describe, expect, it } from "vitest";
import {
  claimTypedData,
  parseRelayPackage,
  serializeRelayPackage,
} from "./claim-authorization.js";

const pool = getAddress("0x07ac64a1e15d98f4395bcbb85e53af2d21150215") as Address;
const owner = "0x0000000000000000000000000000000000000001" as Address;
const signature = `0x${"1".repeat(130)}` as Hex;

describe("claimTypedData", () => {
  it("matches the deployed Claim EIP-712 domain and message", () => {
    const data = claimTypedData({
      chainId: 11155111,
      verifyingContract: pool,
      owner,
      nonce: 4n,
      deadline: 99n,
    });
    expect(data.domain).toEqual({
      name: "ShieldedCreditPool",
      version: "1",
      chainId: 11155111,
      verifyingContract: pool,
    });
    expect(data.message).toEqual({ owner, nonce: 4n, deadline: 99n });
  });
});

describe("claim relay packages", () => {
  const relayPackage = {
    chainId: 11155111,
    verifyingContract: pool,
    owner,
    nonce: 4n,
    deadline: 99n,
    signature,
  };

  it("round-trips bigint fields through base64url", () => {
    expect(parseRelayPackage(serializeRelayPackage(relayPackage), {
      chainId: 11155111,
      verifyingContract: pool,
      now: 1n,
    })).toEqual(relayPackage);
  });

  it("rejects a package for another chain before relay", () => {
    const encoded = serializeRelayPackage({ ...relayPackage, chainId: 1 });
    expect(() => parseRelayPackage(encoded, {
      chainId: 11155111,
      verifyingContract: pool,
      now: 1n,
    })).toThrow("another network");
  });

  it("rejects wrong-contract, expired, and malformed packages", () => {
    const expected = { chainId: 11155111, verifyingContract: pool, now: 100n };
    expect(() => parseRelayPackage(serializeRelayPackage({
      ...relayPackage,
      verifyingContract: "0x0000000000000000000000000000000000000002",
    }), expected)).toThrow("another contract");
    expect(() => parseRelayPackage(serializeRelayPackage(relayPackage), expected)).toThrow("expired");
    expect(() => parseRelayPackage("not-json", expected)).toThrow("malformed");
  });
});
