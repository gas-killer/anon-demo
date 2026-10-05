# tacit-gk

Tacit's private ETH pool ([src-company/tacit](https://github.com/src-company/tacit), the contracts behind
[anon.wei](https://anon.wei.limo/)) with **Gas Killer** settlement, deployed on Sepolia.

> Experimental fork for testnet. Neither Tacit's code as modified here nor the Gas Killer SDK has been audited in
> this combination. Do not deploy with real funds.

## What changes

Tacit's pool checks a Groth16 proof on chain for every shield, private send and withdrawal. That pairing check is most
of the ~350–440k gas each one costs. In this fork the pool also inherits `GasKillerSDK`, so the same `transact()` can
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
4. **Deposits are backed at settlement.** The quorum signs what a deposit did with the simulated `msg.value`, but
   `verifyAndUpdate` can be sent with any value. The pool now tracks `owed` (deposits in, less withdrawals and fees
   out), and a deposit ends with an external self-call to `checkBacked()`. Gas Killer records that call in the diff, so
   it runs again at settlement and reverts unless the settler actually sent the deposit's ETH
   (`test_gk_deposit_without_its_eth_reverts`).
5. The upstream function body is split into helpers. The SDK's assembly isn't marked memory-safe, which stops the
   compiler moving variables off the stack. Checks and writes are the upstream ones, in the same order.

The ceremony verifier is deployed from Tacit's source and the deploy script asserts its runtime code hash equals the
verifier Tacit runs on mainnet (`0x2d705e…a3ac`). The router (`TacitEvmPoolRouter`, receive and deposit boxes,
withdraw-and-call) is Tacit's, unchanged, pointed at this pool. Its calls into the pool take the direct path.

### Measured on Sepolia

`npm run e2e` on 5 October 2026: real proofs from Tacit's ceremony key (about 21 s each in Node), real Gas Killer
operator signatures, Tacit's own wallet library finding every note by scanning.

| Action | Direct (pool checks the proof) | Through Gas Killer | Saving |
|---|---|---|---|
| Private send, with change | 384,428 gas ([tx](https://sepolia.etherscan.io/tx/0x59f08e31f97d7584f6aad313fc557ed27c53c420ac38f76a102abf7e87d3ad00)) | 150,285 gas ([tx](https://sepolia.etherscan.io/tx/0x34697f2835af7a618a8301d644f2b46a8d44834580eb6ca67bf96aba3a896c16)) | 61% |
| Withdraw, with change | 420,518 gas ([tx](https://sepolia.etherscan.io/tx/0xd2ffffa5862ba6343f1975e1fca32265507e8a9adc2a1828953626bbf3ccd595)) | 192,845 gas ([tx](https://sepolia.etherscan.io/tx/0x518440fbd1c5d181c089789b655cd9897192ce70fbe70dff7d4412a349bd4364)) | 54% |
| Withdraw everything (no change note) | — | 131,443 gas ([tx](https://sepolia.etherscan.io/tx/0xbecbe6ffaf2801e435320b817ecbfe35e4d6864992b3287cbea368229852936c)) | |
| Shield | 385,867 gas ([tx](https://sepolia.etherscan.io/tx/0x8f073b7ba6dc0544e27d2ed24335d278d39c56b9e20dd69d9e9161e502ae0272)) | refused, see below | |
| Receive-box sweep (Tacit's router) | 506,345 gas ([tx](https://sepolia.etherscan.io/tx/0xadd2973d5e189290a5b2fd5a43fb47d7b65e4830e6808a2e7c09e4e4c461ed6a)) | not routed | |

From proof to receipt, a Gas Killer spend took 25–36 s, of which the quorum's signing was 2–3 s. Withdrawals paid the
exact amounts, and the pool ended backed (`balance == owed`).

### Deposits stay on the direct path

The Gas Killer service refuses to sign a deposit into this pool. Before signing, it estimates settlement gas by
replaying the diff, and that replay doesn't send the deposit's ETH, so the replayed `checkBacked()` reverts with
`Unbacked()`. This is the safe outcome. Without the check, the service would sign a deposit that anyone could settle
with no ETH, crediting a note the pool can't pay. A deposit has to carry the user's ETH anyway, so shields go direct;
private sends and withdrawals are where Gas Killer saves gas.

If the service ever forwards a task's `value` when it replays (and the settler funds `verifyAndUpdate` with it), the
backing check already makes Gas Killer deposits safe, with no contract change.

### Trust model

On the Gas Killer path, the proof's validity is attested by Gas Killer's operators (a stake-weighted quorum of the
Schnorr registry) instead of checked by the pairing precompile. A quorum that signed a false diff could mint notes or
pay out funds. That's the trade for cheaper settlement. It's acceptable on a testnet, and a production version would
want the direct path for large withdrawals, or a fraud-proof window.

## Sepolia deployment

| | |
|---|---|
| Pool (`TacitEvmPoolGK`) | [`0x1dF8C164E77673cA23D8de316da17bE9d2ec2938`](https://sepolia.etherscan.io/address/0x1dF8C164E77673cA23D8de316da17bE9d2ec2938) |
| Router (`TacitEvmPoolRouter`) | [`0x037A8c41fD7813bdA157BD4607F536Af0BE0B08a`](https://sepolia.etherscan.io/address/0x037A8c41fD7813bdA157BD4607F536Af0BE0B08a) |
| Verifier (ceremony) | [`0x82F643f63Ae9b399dA6454d2565CD1CC388A3612`](https://sepolia.etherscan.io/address/0x82F643f63Ae9b399dA6454d2565CD1CC388A3612) |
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

`forge script script/DeployTacitGK.s.sol --rpc-url sepolia --broadcast` deploys a fresh suite.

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
