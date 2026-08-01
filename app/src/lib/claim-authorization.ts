import { getAddress, isAddress, type Address, type Hex } from "viem";
import type { ClaimRelayPackage } from "./types.js";

export interface ClaimAuthorizationInput {
  chainId: number;
  verifyingContract: Address;
  owner: Address;
  nonce: bigint;
  deadline: bigint;
}

export function claimTypedData(input: ClaimAuthorizationInput) {
  return {
    domain: {
      name: "ShieldedCreditPool",
      version: "1",
      chainId: input.chainId,
      verifyingContract: input.verifyingContract,
    },
    types: {
      Claim: [
        { name: "owner", type: "address" },
        { name: "nonce", type: "uint256" },
        { name: "deadline", type: "uint256" },
      ],
    },
    primaryType: "Claim" as const,
    message: {
      owner: input.owner,
      nonce: input.nonce,
      deadline: input.deadline,
    },
  } as const;
}

export function serializeRelayPackage(value: ClaimRelayPackage): string {
  const json = JSON.stringify({
    ...value,
    nonce: value.nonce.toString(),
    deadline: value.deadline.toString(),
  });
  return btoa(json)
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
}

export function parseRelayPackage(
  encoded: string,
  expected: { chainId: number; verifyingContract: Address; now: bigint },
): ClaimRelayPackage {
  const base64 = encoded
    .replaceAll("-", "+")
    .replaceAll("_", "/")
    .padEnd(Math.ceil(encoded.length / 4) * 4, "=");
  let raw: Record<string, unknown>;
  try {
    raw = JSON.parse(atob(base64)) as Record<string, unknown>;
  } catch {
    throw new Error("Claim link is malformed.");
  }

  if (raw.chainId !== expected.chainId) {
    throw new Error("Claim link belongs to another network.");
  }
  if (typeof raw.verifyingContract !== "string" || !isAddress(raw.verifyingContract)) {
    throw new Error("Claim link belongs to another contract.");
  }
  const verifyingContract = getAddress(raw.verifyingContract);
  if (verifyingContract !== getAddress(expected.verifyingContract)) {
    throw new Error("Claim link belongs to another contract.");
  }
  if (typeof raw.owner !== "string" || !isAddress(raw.owner)
    || typeof raw.signature !== "string" || !/^0x[0-9a-fA-F]{130}$/.test(raw.signature)) {
    throw new Error("Claim link has an invalid owner or signature.");
  }

  let nonce: bigint;
  let deadline: bigint;
  try {
    nonce = BigInt(String(raw.nonce));
    deadline = BigInt(String(raw.deadline));
  } catch {
    throw new Error("Claim link is malformed.");
  }
  if (nonce < 0n) throw new Error("Claim link is malformed.");
  if (deadline <= expected.now) throw new Error("Claim link has expired.");

  return {
    chainId: expected.chainId,
    verifyingContract,
    owner: getAddress(raw.owner),
    nonce,
    deadline,
    signature: raw.signature as Hex,
  };
}
