# tacit-gk

Tacit's private ETH pool ([src-company/tacit](https://github.com/src-company/tacit), the contracts behind
[anon.wei](https://anon.wei.limo/)) with **Gas Killer** settlement, deployed on Sepolia.

> Experimental fork for testnet. Neither Tacit's code as modified here nor the Gas Killer SDK has been audited in
> this combination. Do not deploy with real funds.

## What changes

Tacit's pool checks a Groth16 proof on chain for every shield, private send and withdrawal. That pairing check is most
of the ~650–860k gas each one costs on Sepolia today. In this fork the pool also inherits `GasKillerSDK`, so the same `transact()` can
land two ways:

| Path | Who checks the proof | What lands on chain |
|---|---|---|
| Direct (upstream, unchanged) | the pool, on chain | `transact(...)` |
| Gas Killer | the operator quorum, off chain | `verifyAndUpdate(...)`: one aggregate Schnorr signature + the diff (2 nullifiers, root, tree size, `Transact` log, ETH payouts) |

The relation, public inputs, events and storage meaning are unchanged. Tacit's wallet library, its ceremony proving
key and its indexer work against this pool as they do against the original: the e2e script runs Tacit's own
`evm-pool-wallet.js` and only swaps in a signer that routes pool calls through Gas Killer
([`client/gk-signer.js`](client/gk-signer.js)).

The direct path is always open, so the pool never depends on Gas Killer being up.

### Changes to the pool ([`src/TacitEvmPoolGK.sol`](src/TacitEvmPoolGK.sol), each marked `GK:`)

1. **Inherits `GasKillerNestedSDK`** (solidity-sdk `v0.2.0`), wired to the registry and AVS at construction. No
   owner, as upstream.
2. **`transact()` is `trackState`.** A signed diff writes absolute values (the new root, the tree size). Every
   transact, direct or settled, moves the transition counter, so a diff signed before another transact landed reverts
   with `InvalidTransitionIndex` instead of overwriting it.
3. **Native ETH only.** On the Gas Killer path `msg.sender` is whatever `from_address` the task names. Upstream's
   ERC-20 deposit does `transferFrom(msg.sender, …)`, which a task could sign against someone else's allowance.
4. **Deposits settle only with their ETH.** A deposit's diff credits ETH, so two locks keep it from settling short.
   The SDK binds the `msg.value` a task was analyzed with into the signed digest, so `verifyAndUpdate` checks out
   only with exactly that ETH. And the pool tracks `owed` (deposits in, less withdrawals
   and fees out): a deposit ends with an external self-call to `checkBacked()`, which Gas Killer records in the diff,
   so it runs again at settlement and reverts if the pool would owe more than it holds
   (`test_gk_deposit_without_its_eth_reverts`).
5. The upstream function body is split into helpers. The SDK's assembly isn't marked memory-safe, which stops the
   compiler moving variables off the stack. Checks and writes are the upstream ones, in the same order.
6. **A call policy.** A signed program may only do what `transact()` does: pay out ETH (a plain transfer, or the
   forced-transfer fallback for a recipient that rejects ETH) and call `checkBacked()` on the pool. It can't call other
   contracts as the pool, deploy code or settle a nested frame (`test/CallPolicy.t.sol`). The quorum is still the
   pool's trust root, since a program writes the root, the nullifiers and `owed` directly; the policy keeps a forged
   program from reaching further than that.

The ceremony verifier is deployed from Tacit's source and the deploy script asserts its runtime code hash equals the
verifier Tacit runs on mainnet (`0x2d705e…a3ac`). The router is Tacit's (receive and deposit boxes, withdraw-and-call)
with Gas Killer nested settlement for sweeps (`src/TacitEvmPoolRouterGK.sol`, see Take-in below), pointed at this pool.
Its call policy lets a sweep's program do only what a sweep does: deploy the receive box, empty it into the router and
deposit into the pool, as a nested frame or a plain `transact` call. Receive boxes clone their own implementation, so
deposit boxes, wrap boxes and call escrows, which hold funds outside the pool, are out of any program's reach.
Tacit's client derives every box from one template at the router's first creation, so `setup.sh` patches it
(`client/patch-tacit.mjs`) to take both templates from `deployments/11155111.json`; the e2e checks both derivations
against the router before it starts.
Upstream's signature-approval deposits and zaps are removed: they deposit an ERC-20 or need zRouter, neither of which
this ETH pool uses, and without them the router fits the contract size limit.

### Measured on Sepolia

`npm run e2e` on 30 November 2026, against Gas Killer service v0.5.3 (gas-analyzer v0.3.2): real proofs from
Tacit's ceremony key (about 4 s each in Node), real Gas Killer operator signatures, Tacit's own wallet library finding
every note by scanning. Each pair is the same action sent directly and through Gas Killer, back to back.

| Action | Direct (pool checks the proof) | Through Gas Killer | Saving |
|---|---|---|---|
| Shield (your wallet sends it, with its ETH) | 672,054 gas ([tx](https://sepolia.etherscan.io/tx/0x548902278e95cff409c9c90b466e7aa177ec71e59954c457af85fde663098eaa)) | 475,266 gas ([tx](https://sepolia.etherscan.io/tx/0xfa2235d03aa9281f7f6c4830f886fb6338a40fa7494aa55bd11a3bcc53f63895)) | 29% |
| Private send, with change | 657,261 gas ([tx](https://sepolia.etherscan.io/tx/0xbe45de7ec8e7b295e00a737865a8886cc3a678137734f6765cc9b6b011197c64)) | 438,736 gas ([tx](https://sepolia.etherscan.io/tx/0xe91eb590683b631064815bc535d562c5b9515d86d799b20729959eba73e77086)) | 33% |
| Withdraw to a new address, with change | 861,887 gas ([tx](https://sepolia.etherscan.io/tx/0xca4b7daf981b541b163f57a5914887beaced532379dbd4ed1bb6cfdb306a8976)) | 650,549 gas ([tx](https://sepolia.etherscan.io/tx/0x7dd19ec27da7455ef49cf5112faa11ee028ef0e09fe4eec67ec1e32f1ddc87ff)) | 25% |
| Withdraw everything (no change note) | — | 334,110 gas ([tx](https://sepolia.etherscan.io/tx/0x5addc61fadc69938c6fc71856b3fb81235af42b86d27e41ff707f9c8d21c6113)) | |
| Take-in: receive-box sweep (not the box's first) | 637,570 gas ([tx](https://sepolia.etherscan.io/tx/0xb34792bcbfb2c9a88f7cd33e02f27d27852292c5795b0e355917c9a3ea622e55)) | 442,020 gas ([tx](https://sepolia.etherscan.io/tx/0xec46c83f0a300a0a039d3a111f3ffe9502e2aa7c258879f6523a7145a23efd68)), a nested tree | 31% |

The quorum signed each one in 2–4 s. Withdrawals paid the exact amounts, and the pool ended backed
(`balance == owed`).

Sepolia's Glamsterdam fork repriced gas between 5 and 14 October. Storage writes, which are most of what a settlement
pays for, now cost more, so the savings shrank. On 5 October a send measured 384,428 direct and 150,285 through Gas
Killer (61% less), and a withdrawal 420,518 and 192,845 (54% less).

### Take-in (receive-box sweeps)

A sweep is a call to the router, which creates the deposit box with CREATE2, has it hand its ETH over (`close()`,
a selfdestruct), and deposits it into the pool. For Gas Killer to settle that, the router roots a nested tree: its frame
creates and closes the box for real, and the pool's frame is the deposit, whose proof check runs off chain. So the
router here is `TacitEvmPoolRouterGK` ([`src/TacitEvmPoolRouterGK.sol`](src/TacitEvmPoolRouterGK.sol)), Tacit's router
with `GasKillerNestedSDK` and a tracked `sweepReceive`; the pool inherits `GasKillerNestedSDK` too, and both are wired to
the testnet's approval-capable registry (`0xC355…E4f0`), which nesting needs.

This settles since 21 October: gas-analyzer#232 admits CREATE/CREATE2 in a nested tree under the fleet's `unbounded`
profile, charged at its traced gas (#236 rejects a create that failed), and the service picked it up in #505. The pool's
frame nests because its program pins the proof check by the verifier's code instead of running it: from solidity-sdk
v0.2.0 until gas-analyzer v0.3.2 (#282) the analyzer priced that check as if settlement ran it, kept the pool as a plain
`CALL`, and the sweep cost slightly more through Gas Killer than directly. The e2e's step 6c fails if the testnet
refuses the sweep.

A steady-state sweep: 637,570 gas direct, 442,020 through Gas Killer (31% less). A box's first sweep writes fresh
router storage and costs more (735,490 gas direct). Sent directly, the router
behaves as Tacit's, plus the transition counter `trackState` writes. `client/nested-probe.mjs` checks the service
settles nested trees at all, against the SDK's nested-deposit example.

### Trust model

On the Gas Killer path, the proof's validity is attested by Gas Killer's operators (a stake-weighted quorum of the
Schnorr registry) instead of checked by the pairing precompile. A quorum that signed a false diff could mint notes or
pay out funds. That's the trade for cheaper settlement. It's acceptable on a testnet, and a production version would
want the direct path for large withdrawals, or a fraud-proof window.

## Sepolia deployment

| | |
|---|---|
| Pool (`TacitEvmPoolGK`) | [`0xca652e2e2c56Dc7d71963672E33156f8b04887e5`](https://sepolia.etherscan.io/address/0xca652e2e2c56Dc7d71963672E33156f8b04887e5#code) |
| Router (`TacitEvmPoolRouterGK`) | [`0x3552A82C84D0F2A157Fc6f740f5608b0dffbaCa6`](https://sepolia.etherscan.io/address/0x3552A82C84D0F2A157Fc6f740f5608b0dffbaCa6#code) |
| Box template (`TacitBoxGK`: deposit boxes, wrap boxes, call escrows) | [`0x8Cf3D26D30Cba21Ffc866BCDcFF05Acf68C1dee4`](https://sepolia.etherscan.io/address/0x8Cf3D26D30Cba21Ffc866BCDcFF05Acf68C1dee4#code) |
| Receive-box template (`TacitBoxGK`, receive boxes only) | [`0x82726D7d5301DBeF5447B2dD57cEC1E29B09E5ee`](https://sepolia.etherscan.io/address/0x82726D7d5301DBeF5447B2dD57cEC1E29B09E5ee#code) |
| Verifier (ceremony) | [`0x92fD231B28FF3C2A80788D1BCBe3e1d10E45923D`](https://sepolia.etherscan.io/address/0x92fD231B28FF3C2A80788D1BCBe3e1d10E45923D#code) |
| Gas Killer Schnorr registry | `0xC3550328D09EDC4dfda4f171fB1CE39269A2E4f0` (approval-capable, since 20 October) |
| Gas Killer AVS | `0x0eF3c25243004C0F81Dc678c3411E619D61577ef` |
| PoseidonT5 | the standard deterministic deployment |

Deploy block and addresses: [`deployments/11155111.json`](deployments/11155111.json).

All five are verified on Etherscan and Sourcify; the verifier is the one deployed for the first suite, reused. To verify a
new deployment: `forge verify-contract <address> <path>:<name> --chain sepolia --verifier etherscan --watch` with
`ETHERSCAN_API_KEY` set (constructor args from `broadcast/…/run-latest.json`), and `--verifier sourcify` for Sourcify.

The router was redeployed on its own after the suite, so that its receive-box template is its first creation, and
`run-latest.json` doesn't cover it: it records the suite's first router, `0xa46af2373e0dd084d50f38f859b45b09b08057b6`,
which is retired. The live router's constructor args are `(pool_ 0xca652e2e2c56Dc7d71963672E33156f8b04887e5, v1_
0x0000000000000000000000000000000000000000, poseidon4_ 0x555333f3f677Ca3930Bf7c56ffc75144c51D9767, avs_
0x0eF3c25243004C0F81Dc678c3411E619D61577ef, schnorrRegistry_ 0xC3550328D09EDC4dfda4f171fB1CE39269A2E4f0)`, as its
`POOL()`, `V1()`, `POSEIDON4()`, `avsAddress()` and `schnorrRegistry()` return them.

## Run it

```bash
./setup.sh                       # pinned forge-std, solady, Gas Killer SDK, Tacit client files (patched)
forge test                       # upstream pool tests + the Gas Killer path
npm install
cp .env.example .env             # PRIVATE_KEY (funded Sepolia key), GK_API_KEY
npm run e2e                      # real proofs, real settlements on Sepolia
```

`forge script script/DeployTacitGK.s.sol --rpc-url sepolia --broadcast --slow --skip-simulation` deploys a fresh suite.

## Layout

| Path | What |
|---|---|
| `src/TacitEvmPoolGK.sol` | the pool with Gas Killer settlement |
| `src/TacitEvmPoolRouterGK.sol` | Tacit's router with nested settlement for receive-box sweeps (changes marked `GK:`) |
| `src/upstream/` | Tacit's contracts at `39f13cc`, unmodified (the router and its interfaces, the verifier, the original pool for reference) |
| `test/TacitEvmPoolGK.t.sol` | both paths; the Gas Killer path emulated by recording what `transact()` writes, calls and logs and settling it through `verifyAndUpdate` |
| `test/upstream/` | Tacit's own pool tests (real proofs, dev key), run against the original pool |
| `client/gk-signer.js` | a signer for Tacit's wallet library that lands pool calls through the Gas Killer router |
| `client/e2e-sepolia.mjs` | shield, send, withdraw and receive-box sweep on Sepolia, each action measured both ways |

## Licences

`src/upstream/` and `lib/tacit/` are Tacit's, MIT (`LICENSE-TACIT`). The Gas Killer SDK is AGPL-3.0, so
`TacitEvmPoolGK` and the rest of this repo are AGPL-3.0.
