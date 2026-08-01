# Shyield

Confidential lending for open markets, powered by iExec Nox.

Shyield brings private account activity to familiar lending markets. Users supply collateral,
borrow, repay, and receive funds through a conventional flow while Nox keeps individual action
amounts, running debt, and internal balances encrypted. Short timed batches collapse private
borrowing and repayment into one public net movement against existing liquidity. The first live
WETH/USDC market settles against unmodified Aave v3 on Ethereum Sepolia.

This is original work for the iExec WTF Hackathon. It does not reuse a VIBE Coding Hackathon
submission.

## Current status

The timed unified-credit contract, deterministic Nox test suite, guarded deployment tooling, and
restart-safe keeper are implemented. The verified permissionless build is deployed on Ethereum
Sepolia at [`0x080d...3C89`](https://sepolia.etherscan.io/address/0x080d6e702e8a25C5a45C478056EF93BA20c63C89),
created in block `11396331`.

The browser app in `app/` targets this deployment through an artifact-generated ABI. It provides a
live pool directory, a selected-pool portfolio, automatic owner-private reads, supply, borrow,
repay, withdraw, receive, activity, and a read-only protocol view.

## What users experience

```text
Supply WETH -> borrow USDC -> short private batch -> funds available -> receive USDC
```

There is no requirement to find counterparties, create auxiliary wallets, add cover traffic, or
wait for a minimum number of users. An active epoch ends after 60 seconds by default. The keeper
then closes it, asks Nox for the two net proofs, makes at most one Aave call, and finalizes each
participant's private position.

If nobody else participates, the action still completes. That availability choice is explicit:
encryption still hides contract state, but a public singleton net is easier to infer than a net
formed by several independent actions. The protocol never claims a fixed anonymity-set size.

## Privacy boundary

| Fact | Visibility |
| --- | --- |
| Permanent pool mode | Public: permissionless or managed |
| Managed-pool credit-line amount | Encrypted; borrower and authorized mandate viewers only |
| Borrow or repayment amount | Encrypted input |
| Running user debt and private balance | Encrypted; owner-authorized decryption |
| Borrow versus repay direction | Encrypted; both use `submitAction` and the same event shape |
| Public collateral and collateral deposits | Public |
| Address participating in an epoch | Public |
| Epoch's positive or negative net | Public after the epoch closes |
| Pool's aggregate Aave collateral and debt | Public on Aave |
| Claim-transfer edge | Public; transferred amount encrypted |
| Final ERC-20 payout address and amount | Public when USDC moves |
| Withdrawal solvency decision | One public bit; debt amount stays encrypted |

Nox provides encrypted state and private computation. Timed batching prevents Aave from receiving a
separate call for every user action. Confidential claim transfers and relayed claims can separate a
borrower address from a receiving address, but graph edges and final token transfers remain public.

## Protocol flow

1. A user supplies WETH collateral to the pool's shared Aave position.
2. A user submits an encrypted amount and encrypted direction through `submitAction`.
3. A permissionless pool caps borrowing at collateral capacity. A managed pool privately applies
   the smaller of collateral capacity and its encrypted mandate.
4. Repayment is privately clamped to settled debt and mature private balance, including its fee.
5. At the fixed deadline, `closeEpoch(epoch)` exposes only encrypted positive and negative net
   handles for public decryption.
6. `settleEpoch` verifies both proofs and performs one net Aave borrow, one net Aave repayment, or no
   token movement.
7. `finalizeEpochPosition` matures proceeds, updates scaled debt, and releases reservations.
8. The user claims normally or transfers an encrypted claim to another receiving address first.

Borrowers receive exactly the amount they requested. A 25 bps default privacy fee is financed into
borrow debt. Repayment charges the same fee on top of principal. Fees and a limited matching
bootstrap reserve reward capital-time participation; empty and zero-fee epochs cannot consume the
bootstrap reserve.

## Safety and accounting

- Public Aave collateral capacity is always the hard ceiling. Permissionless pools use that ceiling
  directly; a managed pool's private mandate can only tighten it.
- Pending borrow and repayment amounts are reserved immediately, preventing cross-epoch double use.
- Failed Aave calls revert the settlement atomically and remain retryable until timeout.
- Any account may cancel an unsettled epoch after the configured timeout. Cancellation restores
  private repayment escrow and releases reservations without revealing values.
- Position finalization is lazy and permissionless; settlement never loops over participants.
- Withdrawal approvals are one-bit, version-bound, expiring, and invalidated by position or risk
  changes.
- Aave debt uses its public normalized variable-borrow index. User borrow shares round down and
  repayment shares round up, so private debt never exceeds the pooled Aave position and a complete
  displayed repayment reaches zero. Aave may retain bounded micro-unit aggregate rounding dust;
  the keeper health endpoint exposes the public aggregate debt for monitoring.

## Requirements

- Node.js 22+
- Docker Engine and Docker Compose v2 for local Nox integration tests
- A Sepolia RPC endpoint
- Sepolia ETH plus test WETH/USDC for live flows

## Web app

The app has three routes:

```text
/                                               Landing page
/app                                            Live registered pool directory
/app/pools/11155111/0x080d...3C89               Selected pool workspace
```

Configure and run it:

```bash
cd app
cp .env.example .env
npm install
npm run dev
```

`VITE_SEPOLIA_RPC_URL` is required. `VITE_REOWN_PROJECT_ID` is optional and enables WalletConnect;
injected EVM wallets remain available without it. `VITE_KEEPER_HEALTH_URL` is optional locally and
should point to the hosted keeper's `/healthz` endpoint in production. Pool addresses and deployment
blocks are held in the checked-in registry, while asset identity, mode, and terms are read from the
contracts. Normal test, typecheck, and build commands regenerate the pool ABI from the compiled root
artifact first.

The connected workspace automatically requests owner-authorized access to private values. A failed
signature leaves public collateral visible and offers one retry control; there is no decrypt or
unlock workflow. Borrow and repayment progress persists across refreshes and polls the batch through
settlement and position finalization without requiring a tab switch.

Install and verify:

```bash
npm install
npm run build
npm run typecheck
npm run test:scripts
sg docker -c "npm test"
```

The contract suite uses the real local Nox off-chain stack and a faithful Aave test double. The
read-only live Aave probe checks the current Sepolia market separately:

```bash
SEPOLIA_RPC_URL=https://... npx tsx scripts/check-aave.ts
```

## Free hosted deployment

Deploy the keeper first so its public health URL can be supplied to the frontend. The checked-in
`render.yaml` creates a Render Free web service with the correct build command, start command,
health check, public bind address, and runtime port handling.

1. In Render, choose **New > Blueprint** and connect this GitHub repository.
2. Apply the detected `render.yaml` blueprint.
3. Enter `SEPOLIA_RPC_URL` and `PRIVATE_KEY` when prompted. Use a dedicated, funded Sepolia keeper
   account; never use a borrower wallet or expose this key to Vercel.
4. Wait for the service to become live, then open
   `https://<render-service>.onrender.com/healthz`. A healthy cycle returns `status: "ok"`.

Deploy the frontend after the keeper:

1. In Vercel, import `calledAdo/shyield`. Leave the repository root as the project root; the
   checked-in `vercel.json` compiles the contracts before building `app/` and configures SPA routes.
2. Add `VITE_SEPOLIA_RPC_URL`, `VITE_REOWN_PROJECT_ID`, and
   `VITE_KEEPER_HEALTH_URL=https://<render-service>.onrender.com/healthz` to Production environment
   variables.
3. Deploy, then verify `/`, `/app`, and the registered pool route on the generated Vercel domain.

Render Free services sleep after an idle period. The browser wakes the keeper on app load, keeps it
warm while the app is open, and waits for readiness before borrow or repay wallet requests. A cold
start can take about a minute; the action dialog reports that the private settlement service is
starting rather than presenting a wallet request too early.

## Deployment

Current Sepolia deployment:

| Field | Value |
| --- | --- |
| Pool | `0x080d6e702e8a25C5a45C478056EF93BA20c63C89` |
| Mode | Permissionless, immutable |
| Creation block | `11396331` |
| Transaction | `0x7b06e359eb07cc1236c2701472873e9eab4689ec8e9177746cb80670bfdeb3e3` |

Deployment is read-only by default. The command validates chain ID, contract bytecode, token
decimals, oracle prices, reserve state, risk headroom, liquidity, borrow index, configured
NoxCompute bytecode, constructor terms, and runtime size, then stops before sending a transaction.

```bash
PRIVATE_KEY=0x... \
SEPOLIA_RPC_URL=https://... \
POOL_MODE=permissionless \
npm run deploy:sepolia
```

Review the exact output. A future approved deployment requires an explicit confirmation:

```bash
CONFIRM_DEPLOY=1 \
PRIVATE_KEY=0x... \
SEPOLIA_RPC_URL=https://... \
POOL_MODE=permissionless \
npm run deploy:sepolia
```

Pool mode has no default and cannot change after deployment. A managed deployment instead uses:

```bash
POOL_MODE=managed RISK_MANAGER=0x... npm run deploy:sepolia
```

Production defaults:

| Setting | Default |
| --- | ---: |
| Pool policy mode | Explicit; hackathon pool is permissionless |
| Pool max LTV | 6,000 bps |
| Liquidation LTV | 7,500 bps |
| Liquidation bonus | 500 bps |
| Epoch duration | 60 seconds |
| Settlement timeout | 1,800 seconds |
| Privacy fee | 25 bps |
| Withdrawal approval lifetime | 900 seconds |

An explicitly confirmed deployment writes `deployments/sepolia.json` with the pool address,
creation block, transaction hash, immutable pool mode, constructor terms, and Aave addresses.
`POOL_ADDRESS` and `DEPLOYMENT_BLOCK` environment variables override that manifest when both are
supplied.

## Keeper

The keeper is required for normal automatic completion. It is idempotent and safe to run in more
than one process:

```bash
PRIVATE_KEY=0x... \
SEPOLIA_RPC_URL=https://... \
npm run keeper:sepolia
```

It performs these transitions:

```text
expired active epoch -> close -> decrypt both nets -> settle -> finalize observed users
timed-out epoch       -> cancel -> finalize observed users
```

The keeper scans `ActionSubmitted` and finalization events in bounded block chunks from the
deployment block. It scans only confirmed blocks and waits the same confirmation depth for its own
writes, preventing a shallow chain reorganization from permanently advancing the cursor past an
action. Before every write it re-reads current state. If another keeper wins the race, the process
recognizes the terminal state and converges instead of treating it as corruption.

Useful settings:

| Variable | Default | Meaning |
| --- | ---: | --- |
| `KEEPER_ONCE` | `0` | Set to `1` for one recovery cycle and exit |
| `KEEPER_INTERVAL_MS` | `15000` | Delay between completed cycles |
| `KEEPER_SCAN_CHUNK` | `5000` | Maximum block range per log query |
| `KEEPER_CONFIRMATIONS` | `3` | Confirmations required for scans and keeper writes |
| `KEEPER_HEALTH_HOST` | `127.0.0.1` | Health listener bind address |
| `KEEPER_HEALTH_PORT` | `PORT`, then `8787` | Health listener port; Render supplies `PORT` |

`GET /healthz` returns HTTP 200 for a recent successful cycle and HTTP 503 for stale or degraded
operation. It includes liveness, scan progress, transition counts, and public Aave `aWETH`,
variable-debt USDC, and loose-USDC balances. It never decrypts a user position.
The endpoint allows cross-origin browser health checks and disables response caching.
It also compares confirmed aggregate debt snapshots with public settlement/liquidation events. An
unexplained debt reduction creates a persistent degraded-health alert, catching outside Aave
repayments that could desynchronize the pooled public position from private accounting.

## Operator commands

Run a minimal live borrow. A permissionless pool accepts any sufficiently collateralized wallet;
a managed pool requires an existing mandate or a connected risk-manager wallet that can issue one:

```bash
PRIVATE_KEY=0x... BORROW_USDC=10 DEPOSIT_WETH=0.01 npx tsx scripts/demo.ts
```

Inspect public pool state, with optional owner-authorized private values:

```bash
ACCOUNT=0x... npx tsx scripts/status.ts
PRIVATE_KEY=0x... npx tsx scripts/status.ts
```

Repay through a private epoch, withdraw available collateral, and claim the remaining private
balance:

```bash
PRIVATE_KEY=0x... npx tsx scripts/sweep.ts
```

Claim tooling recovers an earlier `ClaimRequested` handle before starting a new claim, so a process
restart between request and finalization does not strand the pending payout.

## Repository layout

```text
contracts/ShieldedCreditPool.sol    Timed confidential credit protocol
contracts/test/MockAave.sol         Aave behavior and rounding test double
scripts/keeper.ts                   Idempotent Sepolia keeper and health server
scripts/deploy.ts                   Guarded deployment and manifest writer
scripts/check-aave.ts               Read-only live Aave preflight
scripts/demo.ts                     Minimal live borrow flow
scripts/status.ts                   Public and owner-authorized position status
scripts/sweep.ts                    Private repayment and collateral cleanup
scripts/lib/                        Artifact ABI, lifecycle, config, and keeper modules
test/integration/                   Real-Nox protocol integration tests
test/scripts/                       Pure keeper, config, sender, and preflight tests
feedback.md                         iExec Nox developer feedback
app/                                Current landing, pool directory, and selected-pool web app
```

## License

MIT
