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

`npm run e2e` on 14 October 2026: real proofs from Tacit's ceremony key (about 14 s each in Node), real Gas Killer
operator signatures, Tacit's own wallet library finding every note by scanning. Run it with
`SEPOLIA_RPC_URL=https://sepolia.drpc.org`: publicnode has pruned the logs from the pool's deploy block.

| Action | Direct (pool checks the proof) | Through Gas Killer | Saving |
|---|---|---|---|
| Private send, with change | 657,188 gas ([tx](https://sepolia.etherscan.io/tx/0x4564a11a980ce9adc26c585a1b6b0a49640d3a9b7d82b0e70b8c14e1d848b930)) | 422,757 gas ([tx](https://sepolia.etherscan.io/tx/0x79dce984d137ac671d369a82632a83628e00f2e733da218f6abdea0616763cd5)) | 36% |
| Withdraw to a new address, with change | 861,814 gas ([tx](https://sepolia.etherscan.io/tx/0x02a0ed61e9aaefac961d56a737cc033c0fe23055ff505d1c087a374fb07ab9df)) | 633,681 gas ([tx](https://sepolia.etherscan.io/tx/0xac968251b4fbc415025634b83c893c7b28692b72cec764a96a040549bb787052)) | 26% |
| Withdraw everything (no change note) | — | 318,271 gas ([tx](https://sepolia.etherscan.io/tx/0x1aaebd527f4cbf46ea83fc4b9a3944317645320d2b714f02f26350d390f0ecc8)) | |
| Shield | 671,915 gas ([tx](https://sepolia.etherscan.io/tx/0x1b1eb4af47b3d60c0aab7e77501457fe1b77ae66e454db07c1fde4fce5ed21b7)) | refused, see below | |
| Receive-box sweep (Tacit's router) | 722,447 gas ([tx](https://sepolia.etherscan.io/tx/0xee8048def9fb95c09e87b72065df9d75ef25a774fa6a42940bae409347b89a15)) | not routed | |

The quorum signed each spend in about 2 s. Withdrawals paid the exact amounts, and the pool ended backed
(`balance == owed`).

Sepolia's Glamsterdam fork repriced gas between 5 and 14 October. Storage writes, which are most of what a settlement
pays for, now cost more, so the savings shrank. On 5 October the same run measured a send at 384,428 direct and
150,285 through Gas Killer (61% less), and a withdrawal at 420,518 and 192,845 (54% less).

### Deposits stay on the direct path

The Gas Killer service refuses to sign a deposit into this pool. Before signing, it estimates settlement gas by
replaying the diff, and that replay doesn't send the deposit's ETH, so the replayed `checkBacked()` reverts with
`Unbacked()`. This is the safe outcome. Without the check, the service would sign a deposit that anyone could settle
with no ETH, crediting a note the pool can't pay. A deposit has to carry the user's ETH anyway, so shields go direct;
private sends and withdrawals are where Gas Killer saves gas.

The fix is in two places. gas-killer/gas-analyzer#210 (merged 12 October) replays the diff with the task's value;
gas-killer/service#489 (draft) renders the payload, and its own gas estimate, with that value too. Once both are
deployed to testnet, the backing check already makes Gas Killer deposits safe, with no contract change.
`node client/shield-gk.mjs` tries one shield through Gas Killer; on 14 October it was still refused.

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
