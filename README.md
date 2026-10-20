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

1. **Inherits `GasKillerSDK`**, wired to the registry and AVS at construction. No owner, as upstream.
2. **`transact()` is `trackState`.** A signed diff writes absolute values (the new root, the tree size). Every
   transact, direct or settled, moves the transition counter, so a diff signed before another transact landed reverts
   with `InvalidTransitionIndex` instead of overwriting it.
3. **Native ETH only.** On the Gas Killer path `msg.sender` is whatever `from_address` the task names. Upstream's
   ERC-20 deposit does `transferFrom(msg.sender, …)`, which a task could sign against someone else's allowance.
4. **Deposits settle only with their ETH.** A deposit's diff credits ETH, so two locks keep it from settling short.
   The SDK (solidity-sdk `42fde57`, #106) binds the `msg.value` a task was analyzed with into the signed digest, so
   `verifyAndUpdate` checks out only with exactly that ETH. And the pool tracks `owed` (deposits in, less withdrawals
   and fees out): a deposit ends with an external self-call to `checkBacked()`, which Gas Killer records in the diff,
   so it runs again at settlement and reverts if the pool would owe more than it holds
   (`test_gk_deposit_without_its_eth_reverts`).
5. The upstream function body is split into helpers. The SDK's assembly isn't marked memory-safe, which stops the
   compiler moving variables off the stack. Checks and writes are the upstream ones, in the same order.

The ceremony verifier is deployed from Tacit's source and the deploy script asserts its runtime code hash equals the
verifier Tacit runs on mainnet (`0x2d705e…a3ac`). The router (`TacitEvmPoolRouter`, receive and deposit boxes,
withdraw-and-call) is Tacit's, unchanged, pointed at this pool. Its calls into the pool take the direct path.

### Measured on Sepolia

`npm run e2e` on 20 October 2026: real proofs from Tacit's ceremony key (about 11 s each in Node), real Gas Killer
operator signatures, Tacit's own wallet library finding every note by scanning. The shield pair is from
`node client/shield-gk.mjs [--direct]`, run back to back, because the e2e's first direct shield is the pool's first
deposit ever and pays for fresh storage.

| Action | Direct (pool checks the proof) | Through Gas Killer | Saving |
|---|---|---|---|
| Shield (your wallet sends it, with its ETH) | 671,939 gas ([tx](https://sepolia.etherscan.io/tx/0x0566a01d483059f37f6196e010f38d1b751b12bcaddfeb5d755bb9559b974d99)) | 444,437 gas ([tx](https://sepolia.etherscan.io/tx/0xbfe32b1899228181b601dbb58f5e3c64ca360953df9d9c9e9942a48fd49cba8e)) | 34% |
| Private send, with change | 657,176 gas ([tx](https://sepolia.etherscan.io/tx/0xfbc39bb30c626f4d179d1231b10d1921d97cff85070344eacf3c98b40cdef0fb)) | 422,904 gas ([tx](https://sepolia.etherscan.io/tx/0xffe76f9226a02563b98999fff511ac8b7d2731dd9665b29a5839318887efff69)) | 36% |
| Withdraw to a new address, with change | 861,826 gas ([tx](https://sepolia.etherscan.io/tx/0x6edb7fc5ed517e4fb7dc916410209fd0e2f9610152170e0ec3a5776755441ec8)) | 633,793 gas ([tx](https://sepolia.etherscan.io/tx/0x86f1b2737d2acc80b7db71d2d108071548ca600ebe6f4814dedefdcbaaf8b809)) | 26% |
| Withdraw everything (no change note) | — | 318,395 gas ([tx](https://sepolia.etherscan.io/tx/0x89b99253083badd70b323080d6a37c38907dc512e7e541ea5994c5fdd430d8a4)) | |
| Receive-box sweep (Tacit's router) | 830,343 gas ([tx](https://sepolia.etherscan.io/tx/0xd985cd8b701c96c8c5cc59d68f138896696e705d20ef01f66634b600cc2c9325)) | not routed | |

The quorum signed each one in about 3 s. Withdrawals paid the exact amounts, and the pool ended backed
(`balance == owed`).

Sepolia's Glamsterdam fork repriced gas between 5 and 14 October. Storage writes, which are most of what a settlement
pays for, now cost more, so the savings shrank. On 5 October a send measured 384,428 direct and 150,285 through Gas
Killer (61% less), and a withdrawal 420,518 and 192,845 (54% less).

The sweep goes through Tacit's router, which calls the pool itself, so it stays on the direct path.

### Shields through Gas Killer

A shield carries the user's ETH, so the user's wallet sends the settlement: Gas Killer's operators sign the deposit
with its ETH as the task's value, and the wallet sends `verifyAndUpdate` with exactly that ETH. The user pays less gas
than for `transact()`, and the pool can't be credited ETH that never arrived.

This needed the pool on solidity-sdk `42fde57` (#106, which binds `msg.value` into the digest), together with
gas-analyzer#210 and the service's nested-settlement release (#488). The testnet service refuses a valued task for a
contract without `getMessageHashWithValue`, so the pool deployed on 5 October can't take Gas Killer deposits and was
replaced on 20 October (its addresses are in `deployments/11155111-sdk-8b57a74.json`).

Deploying on Sepolia now needs `--skip-simulation`: forge's local simulation prices contract creation before the
repricing, and its gas limits come in several times too low.

### Trust model

On the Gas Killer path, the proof's validity is attested by Gas Killer's operators (a stake-weighted quorum of the
Schnorr registry) instead of checked by the pairing precompile. A quorum that signed a false diff could mint notes or
pay out funds. That's the trade for cheaper settlement. It's acceptable on a testnet, and a production version would
want the direct path for large withdrawals, or a fraud-proof window.

## Sepolia deployment

| | |
|---|---|
| Pool (`TacitEvmPoolGK`) | [`0xb92AF176BB81756BEd90E9b4eeaF23556d7d8C49`](https://sepolia.etherscan.io/address/0xb92AF176BB81756BEd90E9b4eeaF23556d7d8C49) |
| Router (`TacitEvmPoolRouter`) | [`0x59E3305c7f857849Fa31F278B47Ad874966E885b`](https://sepolia.etherscan.io/address/0x59E3305c7f857849Fa31F278B47Ad874966E885b) |
| Verifier (ceremony) | [`0x92fD231B28FF3C2A80788D1BCBe3e1d10E45923D`](https://sepolia.etherscan.io/address/0x92fD231B28FF3C2A80788D1BCBe3e1d10E45923D) |
| Gas Killer Schnorr registry | `0x8A86301675ac9617895117afFE9577f5154555F9` |
| Gas Killer AVS | `0x0eF3c25243004C0F81Dc678c3411E619D61577ef` |
| PoseidonT5 / Permit2 | the standard deterministic deployments |

Deploy block and addresses: [`deployments/11155111.json`](deployments/11155111.json).

## Run it

```bash
./setup.sh                       # pinned forge-std, solady, Gas Killer SDK, Tacit client files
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
| `src/upstream/` | Tacit's contracts at `39f13cc`, unmodified (the router and its interfaces, the verifier, the original pool for reference) |
| `test/TacitEvmPoolGK.t.sol` | both paths; the Gas Killer path emulated by recording what `transact()` writes, calls and logs and settling it through `verifyAndUpdate` |
| `test/upstream/` | Tacit's own pool tests (real proofs, dev key), run against the original pool |
| `client/gk-signer.js` | a signer for Tacit's wallet library that lands pool calls through the Gas Killer router |
| `client/e2e-sepolia.mjs` | shield, send, withdraw and receive-box sweep on Sepolia, each action measured both ways |

## Licences

`src/upstream/` and `lib/tacit/` are Tacit's, MIT (`LICENSE-TACIT`). The Gas Killer SDK is AGPL-3.0, so
`TacitEvmPoolGK` and the rest of this repo are AGPL-3.0.
