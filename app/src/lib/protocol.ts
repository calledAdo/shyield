import { getAddress, type Address, type Hash, type Hex } from "viem";
import { sepolia } from "viem/chains";
import { NotYetComputedHandleError } from "@iexec-nox/handle";
import { CONFIG } from "../config.js";
import { AAVE_POOL_ABI, ERC20_ABI, SHIELDED_CREDIT_POOL_ABI } from "./abis.js";
import { publicClient, type ConnectedWallet } from "./clients.js";
import { currentDebt } from "./debt.js";
import { claimTypedData } from "./claim-authorization.js";
import {
  actionEpochFromLogs,
  CANCELED_POSITION_FINALIZED,
  claimHandleFromLogs,
  POSITION_FINALIZED,
} from "./events.js";
import type { PoolRef } from "./pools.js";
import { capabilitiesFor } from "./roles.js";
import { sendAndConfirm, type WriteProgress } from "./transactions.js";
import type { ClaimRelayPackage, EpochStatus, PositionSnapshot, WithdrawalRequest } from "./types.js";

const ZERO = `0x${"0".repeat(64)}` as Hex;

export interface PreparedAction {
  amountHandle: Hex;
  amountProof: Hex;
  directionHandle: Hex;
  directionProof: Hex;
}

export class ProtocolService {
  constructor(
    readonly pool: PoolRef,
    readonly account: Address,
    readonly wallet: ConnectedWallet["walletClient"],
    readonly nox: ConnectedWallet["handleClient"],
    private readonly client: typeof publicClient = publicClient,
  ) {}

  async verifyDeployment(): Promise<void> {
    if (!(await this.client.getBytecode({ address: this.pool.address }))) {
      throw new Error(`No pool bytecode at ${this.pool.address}`);
    }
  }

  async capabilities() {
    const [role, underwritten, auditors] = await Promise.all([
      this.read("RISK_MANAGER_ROLE"),
      this.read("isUnderwritten", [this.account]),
      this.read("auditors"),
    ]);
    const riskManager = await this.read("hasRole", [role, this.account]);
    return capabilitiesFor({
      underwritten,
      riskManager,
      currentAuditor: (auditors as readonly Address[]).some((auditor) => getAddress(auditor) === getAddress(this.account)),
    });
  }

  async position(): Promise<PositionSnapshot> {
    const [managed, underwritten, collateral, publicCap, maxLtvBps, liquidationLtvBps,
      privacyFeeBps, currentEpoch, pendingPositions, handles, creditLimit] = await Promise.all([
      this.read("managedPool"),
      this.read("isUnderwritten", [this.account]),
      this.read("collateralOf", [this.account]),
      this.read("publicBorrowCap", [this.account]),
      this.read("maxLtvBps"),
      this.read("liquidationLtvBps"),
      this.read("privacyFeeBps"),
      this.read("currentEpoch"),
      this.read("pendingPositions", [this.account]),
      this.read("privatePositionHandles", [this.account]),
      this.read("creditLimitHandle", [this.account]),
    ]);
    const epochEndsAt = await this.read("epochEndsAt", [currentEpoch]);
    return {
      pool: this.pool,
      account: this.account,
      managed,
      underwritten,
      collateral,
      publicCap,
      maxLtvBps,
      liquidationLtvBps,
      privacyFeeBps,
      currentEpoch,
      epochEndsAt,
      pendingPositions,
      handles: {
        scaledDebt: handles[0],
        claimable: handles[1],
        reservedBorrow: handles[2],
        reservedRepay: handles[3],
        ...(managed ? { creditLimit } : {}),
      },
    };
  }

  async decryptCurrentDebt(handle: Hex): Promise<bigint> {
    if (handle === ZERO) return 0n;
    const scaled = (await this.pollNox(() => this.nox.decrypt(handle))).value as bigint;
    const [aavePool, borrowAsset] = await Promise.all([this.read("aavePool"), this.read("borrowAsset")]);
    const index = await this.client.readContract({
      address: aavePool,
      abi: AAVE_POOL_ABI,
      functionName: "getReserveNormalizedVariableDebt",
      args: [borrowAsset],
    });
    return currentDebt(scaled, index);
  }

  async approveCollateral(amount: bigint, progress: WriteProgress = {}): Promise<Hash> {
    return this.approveAsset(await this.read("collateralAsset"), amount, progress);
  }

  async collateralAsset(): Promise<Address> { return this.read("collateralAsset"); }
  async borrowAsset(): Promise<Address> { return this.read("borrowAsset"); }

  async tokenBalance(asset: Address, owner = this.account): Promise<bigint> {
    return this.client.readContract({ address: asset, abi: ERC20_ABI, functionName: "balanceOf", args: [owner] });
  }

  async tokenAllowance(asset: Address, owner = this.account): Promise<bigint> {
    return this.client.readContract({ address: asset, abi: ERC20_ABI, functionName: "allowance", args: [owner, this.pool.address] });
  }

  async approveBorrowAsset(amount: bigint, progress: WriteProgress = {}): Promise<Hash> {
    return this.approveAsset(await this.read("borrowAsset"), amount, progress);
  }

  async approveWeth(amount: bigint, progress: WriteProgress = {}): Promise<Hash> {
    return this.approveCollateral(amount, progress);
  }

  async deposit(amount: bigint, progress: WriteProgress = {}): Promise<Hash> {
    return this.write("depositCollateral", [amount], progress);
  }

  async fundPrivateBalance(amount: bigint, beneficiary = this.account, progress: WriteProgress = {}): Promise<Hash> {
    return this.write("fundPrivateBalance", [beneficiary, amount], progress);
  }

  async prepareAction(amount: bigint, isRepayment: boolean): Promise<PreparedAction> {
    const [encryptedAmount, encryptedDirection] = await Promise.all([
      this.nox.encryptInput(amount, "uint256", this.pool.address),
      this.nox.encryptInput(isRepayment, "bool", this.pool.address),
    ]);
    return {
      amountHandle: encryptedAmount.handle,
      amountProof: encryptedAmount.handleProof,
      directionHandle: encryptedDirection.handle,
      directionProof: encryptedDirection.handleProof,
    };
  }

  async estimateAction(input: PreparedAction): Promise<bigint> {
    return this.client.estimateContractGas({
      account: this.account,
      address: this.pool.address,
      abi: SHIELDED_CREDIT_POOL_ABI,
      functionName: "submitAction",
      args: [input.amountHandle, input.amountProof, input.directionHandle, input.directionProof],
    });
  }

  async sendPreparedAction(input: PreparedAction, progress: WriteProgress = {}): Promise<Hash> {
    return this.write("submitAction", [input.amountHandle, input.amountProof, input.directionHandle, input.directionProof], progress);
  }

  async submittedActionEpoch(hash: Hash): Promise<bigint | undefined> {
    const receipt = await this.client.getTransactionReceipt({ hash });
    return actionEpochFromLogs(receipt.logs, this.account, this.pool.address);
  }

  async actionFinalization(epoch: bigint): Promise<"completed" | "canceled" | undefined> {
    const input = {
      address: this.pool.address,
      args: { user: this.account, epoch },
      fromBlock: this.pool.deploymentBlock,
      toBlock: "latest" as const,
    };
    const [completed, canceled] = await Promise.all([
      this.client.getLogs({ ...input, event: POSITION_FINALIZED }),
      this.client.getLogs({ ...input, event: CANCELED_POSITION_FINALIZED }),
    ]);
    if (completed.length > 0) return "completed";
    if (canceled.length > 0) return "canceled";
    return undefined;
  }

  async epochStatus(epoch: bigint): Promise<EpochStatus> {
    const [closed, settled, canceled, participants] = await this.read("epochStatus", [epoch]);
    return { closed, settled, canceled, participants };
  }

  async epochEndsAt(epoch: bigint): Promise<bigint> {
    return this.read("epochEndsAt", [epoch]);
  }

  async epochDuration(): Promise<bigint> { return this.read("epochDuration"); }
  async aavePoolAddress(): Promise<Address> { return this.read("aavePool"); }

  async currentEpoch(): Promise<bigint> {
    return this.read("currentEpoch");
  }

  async isEpochSettled(epoch: bigint): Promise<boolean> {
    return (await this.epochStatus(epoch)).settled;
  }

  async pendingActionHandles(epoch: bigint, user = this.account) {
    return this.read("pendingActionHandles", [epoch, user]);
  }

  async requestWithdrawal(amount: bigint, progress: WriteProgress = {}): Promise<Hash> {
    return this.write("requestWithdrawal", [amount], progress);
  }

  async pendingWithdrawal(user = this.account): Promise<WithdrawalRequest> {
    return this.read("pendingWithdrawal", [user]);
  }

  async withdrawCollateral(approvalProof: Hex, progress: WriteProgress = {}): Promise<Hash> {
    return this.write("withdrawCollateral", [approvalProof], progress);
  }

  async payoutLiquidity(): Promise<bigint> {
    const borrowAsset = await this.read("borrowAsset");
    return this.client.readContract({ address: borrowAsset, abi: ERC20_ABI, functionName: "balanceOf", args: [this.pool.address] });
  }

  async usdcLiquidity(): Promise<bigint> {
    return this.client.readContract({ address: CONFIG.usdc, abi: ERC20_ABI, functionName: "balanceOf", args: [CONFIG.usdcAToken] });
  }

  async decryptHandle(handle: Hex): Promise<bigint> {
    return handle === ZERO ? 0n : (await this.pollNox(() => this.nox.decrypt(handle))).value as bigint;
  }

  async requestClaim(progress: WriteProgress = {}): Promise<{ hash: Hash; handle: Hex }> {
    const { hash, receipt } = await sendAndConfirm(() => this.wallet.writeContract({
      address: this.pool.address, abi: SHIELDED_CREDIT_POOL_ABI, functionName: "requestClaim",
    }), progress);
    return { hash, handle: claimHandleFromLogs(receipt.logs, this.account, this.pool.address) };
  }

  async transferClaim(to: Address, amount: bigint, progress: WriteProgress = {}): Promise<Hash> {
    const encrypted = await this.nox.encryptInput(amount, "uint256", this.pool.address);
    return this.write("transferClaimable", [to, encrypted.handle, encrypted.handleProof], progress);
  }

  async claimNonce(owner = this.account): Promise<bigint> {
    return this.read("claimNonces", [owner]);
  }

  async createClaimAuthorization(deadline: bigint): Promise<ClaimRelayPackage> {
    const nonce = await this.claimNonce();
    const data = claimTypedData({ chainId: this.pool.chainId, verifyingContract: this.pool.address, owner: this.account, nonce, deadline });
    const signature = await this.wallet.signTypedData({ account: this.account, ...data });
    return { chainId: this.pool.chainId, verifyingContract: this.pool.address, owner: this.account, nonce, deadline, signature };
  }

  async relayClaim(pkg: ClaimRelayPackage, progress: WriteProgress = {}): Promise<{ hash: Hash; handle: Hex }> {
    if (pkg.chainId !== this.pool.chainId || getAddress(pkg.verifyingContract) !== this.pool.address) {
      throw new Error("Claim authorization belongs to another pool.");
    }
    if (await this.claimNonce(pkg.owner) !== pkg.nonce) throw new Error("Claim authorization has already been used or replaced.");
    const { hash, receipt } = await sendAndConfirm(() => this.wallet.writeContract({
      account: this.account,
      address: this.pool.address,
      abi: SHIELDED_CREDIT_POOL_ABI,
      functionName: "requestClaimFor",
      args: [pkg.owner, pkg.deadline, pkg.signature],
    }), progress);
    return { hash, handle: claimHandleFromLogs(receipt.logs, pkg.owner, this.pool.address) };
  }

  async finalizeClaim(handle: Hex, proof: Hex, progress: WriteProgress = {}): Promise<Hash> {
    return this.write("finalizeClaim", [handle, proof], progress);
  }

  async auditors(): Promise<readonly Address[]> { return this.read("auditors"); }
  async creditLimitHandle(borrower: Address): Promise<Hex> { return this.read("creditLimitHandle", [borrower]); }
  async publicBorrowCap(borrower: Address): Promise<bigint> { return this.read("publicBorrowCap", [borrower]); }

  async issueLimit(borrower: Address, amount: bigint, progress: WriteProgress = {}): Promise<Hash> {
    const encrypted = await this.nox.encryptInput(amount, "uint256", this.pool.address);
    return this.write("setCreditLimit", [encrypted.handle, encrypted.handleProof, borrower], progress);
  }

  async revokeLimit(borrower: Address, progress: WriteProgress = {}): Promise<Hash> { return this.write("revokeCreditLimit", [borrower], progress); }
  async addAuditor(auditor: Address, progress: WriteProgress = {}): Promise<Hash> { return this.write("addAuditor", [auditor], progress); }
  async removeAuditor(auditor: Address, progress: WriteProgress = {}): Promise<Hash> { return this.write("removeAuditor", [auditor], progress); }

  async pollNox<T>(operation: () => Promise<T>, timeoutMs = 120_000): Promise<T> {
    const deadline = Date.now() + timeoutMs;
    let delay = 1_000;
    let lastError: unknown;
    while (Date.now() < deadline) {
      try { return await operation(); }
      catch (error) {
        if (!(error instanceof NotYetComputedHandleError)) throw error;
        lastError = error;
        await new Promise((resolve) => setTimeout(resolve, delay));
        delay = Math.min(Math.floor(delay * 1.4), 6_000);
      }
    }
    throw new Error(`Nox computation timed out: ${String(lastError)}`);
  }

  private async approveAsset(asset: Address, amount: bigint, progress: WriteProgress): Promise<Hash> {
    const { hash } = await sendAndConfirm(() => this.wallet.writeContract({
      address: asset, abi: ERC20_ABI, functionName: "approve", args: [this.pool.address, amount],
    }), progress);
    return hash;
  }

  private read(functionName: string, args: readonly unknown[] = []): Promise<any> {
    return this.client.readContract({
      address: this.pool.address,
      abi: SHIELDED_CREDIT_POOL_ABI,
      functionName: functionName as never,
      args: args as never,
    }) as Promise<any>;
  }

  private async write(functionName: string, args: readonly unknown[] = [], progress: WriteProgress = {}): Promise<Hash> {
    const { hash } = await sendAndConfirm(() => this.wallet.writeContract({
      address: this.pool.address,
      abi: SHIELDED_CREDIT_POOL_ABI,
      functionName: functionName as never,
      args: args as never,
    }), progress);
    return hash;
  }
}
