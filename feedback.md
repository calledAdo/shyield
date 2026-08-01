# Feedback on the iExec Nox tooling

Collected while building Shyield, a timed confidential lending layer that nets encrypted borrow
and repayment actions before composing with unmodified Aave v3.

## What worked well

- The Solidity API feels close to ordinary arithmetic. `Nox.add`, comparisons, `select`, and the
  safe arithmetic variants made encrypted financial policy practical without a separate DSL.
- `safeAdd`, `safeSub`, and `safeMul` returning an encrypted success bit are a strong fit for
  branchless policy. A private request can become a silent zero instead of reverting and revealing
  which limit failed.
- Public decryption proofs are the key interoperability primitive. They let the contract publish
  only an epoch net, verify the KMS result on-chain, and call Aave without changing Aave.
- ACLs support useful separation of duties: borrowers read their positions, and managed pools let
  risk managers and selected auditors read only the mandate handles authorized for them.
- The Hardhat plugin starting the complete off-chain stack gives much stronger confidence than a
  mocked encryption facade. The final core suite exercises real encrypt, compute, ACL, decrypt, and
  public-proof round trips.

## Documentation gaps

### Public decryption needs a first-class integration guide

The most important composability pattern is:

```text
allowPublicDecryption(handle)
-> relayer obtains plaintext plus KMS proof
-> contract verifies with Nox.publicDecrypt(handle, proof)
-> contract calls a public protocol
```

This should be the central example for Aave, Uniswap, and other integrations. We found the full
pattern by reading package source rather than from one end-to-end documentation page.

### Published types and examples should match the installed package

The available encrypted integer types and helper names have differed between documentation,
GitHub `main`, the starter, and published npm packages. Release-tagged docs generated from the
published `Nox.sol` surface would prevent developers from designing around APIs they cannot install.

### Network configuration should be plain data

NoxCompute addresses, chain IDs, gateway URLs, and subgraph URLs should appear in a static table or
machine-readable JSON. Rendering them only through a documentation component makes automation and
verification unnecessarily difficult.

### ACL semantics need one compact table

It is not immediately obvious that `allow` also grants decryption rights, how that differs from
`addViewer`, or which rights survive when an application removes an auditor from its own list. A
matrix of operation, compute authority, decrypt authority, and revocability would help.

## Sharp edges

### Input ownership errors are difficult to diagnose

`encryptInput` binds the proof to a signer. Submitting from a different account correctly fails,
but viem sees an unknown custom error and the useful `Owner mismatch` message is buried in return
data. Publishing the protocol error ABI and naming the expected/actual owner would save substantial
debugging time.

The Hardhat-wallet case is particularly subtle: `createViemHandleClient` can derive identity from
`getAddresses()[0]`, while a Hardhat wallet client may return all node accounts. A local-account
viem client avoids this. The SDK should prefer `walletClient.account` when present, consistently
with its signing path.

### Handle readiness affects later transactions, not only decryption

Asynchronous computation can make a transaction that consumes a newly produced handle revert, even
after the producing receipt succeeds. The same call may simulate successfully moments later with no
state change. A supported `waitForHandleResolved` helper and a documented on-chain-consumption
readiness condition would make sequencing deterministic.

### Error propagation from Docker loses the useful cause

Some Docker Compose failures surface as `[object Object]` because an object-shaped rejection is
stringified directly. Prefer `error.err`, `error.message`, or structured serialization, and check
Compose v2 explicitly alongside the Docker daemon prerequisite.

### Arithmetic failure semantics need stronger warnings

The distinction between operations is security-relevant. For example, `safeSub` resolves to zero on
underflow, while `Nox.transfer` leaves both balances unchanged when the transfer cannot complete.
Division by zero also has saturating behavior. These deserve a comparison table and financial-code
recommendations rather than being discoverable in interface comments.

### Persisted constant and undefined-handle behavior is hard to infer

The package's undefined-handle resolver makes untouched encrypted mapping slots usable as zero, but
lower-level interfaces also expose `UndefinedHandle`. Similarly, transient-versus-persistent
constant behavior has differed across package versions. A documented `Nox.zero()` or persistent
constant helper would remove a common storage footgun.

## Findings from timed epochs

### Nox latency and product waiting are different states

A user action has three distinct waits:

1. wallet submission and receipt;
2. the deliberate fixed epoch deadline;
3. Nox resolving close-time net handles and returning public proofs.

The UI should label these as queued, settling, and finalized. A single indefinite spinner makes a
healthy 60-second privacy window look like a failed transaction. The keeper therefore places a
hard decryption deadline before the contract's settlement timeout and cancels deterministically
after timeout.

### Public-decryption latency needs operational guidance

Keeper design depends on realistic worst-case proof latency, retry advice, and clear classification
of permanent versus transient gateway failures. Suggested production guidance should cover polling
intervals, timeouts, duplicate requests, proof caching, and whether the same proof remains valid
after another caller relays it.

### Artifact ABIs matter with rapidly changing confidential APIs

The protocol changed from separate borrow/repay batches to one encrypted action API. Handwritten
ABIs allowed old functions to survive in scripts without a compile error. Importing the compiled
artifact ABI removed that drift. The starter should recommend artifact-derived ABIs for all local
contracts.

## Aave integration lessons

- Aave's deployed Sepolia variable-debt token uses half-up RAY multiplication and division. A mock
  using floor arithmetic can hide a one-unit scaled-debt bug. Our regression now runs at a
  live-style `3.17 RAY` index and proves a full private repayment reaches zero.
- Per-user encrypted rounding and one aggregate Aave position cannot be perfectly identical for
  every participant. The conservative policy is floor-rounded borrow shares and ceiling-rounded
  repayment shares: user debt never exceeds pooled Aave debt, while public aggregate monitoring
  exposes bounded micro-unit Aave dust.
- Aave `repay` pulls only what the account owes and returns the amount pulled. A mock must reproduce
  that exactly; otherwise overpayment and stranded-balance bugs remain invisible.
- Aave supply positions are index-scaled too. Storing raw collateral principal silently separates
  accrued aToken yield from its depositor. Scaled collateral accounting lets the yield remain with
  the user without a distribution loop.
- A pooled adapter presents one account to Aave. Even a user with zero private debt can be unable to
  withdraw all collateral while that aggregate account has debt. Product copy and cleanup tooling
  must state this clearly.
