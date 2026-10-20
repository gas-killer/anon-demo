// End-to-end check of the Gas Killer fork of Tacit's EVM pool on Sepolia, with real proofs from Tacit's ceremony
// proving key and real Gas Killer settlements. Adapted from Tacit's tools/evm-pool-mega-check.mjs.
//
//   1. alice shields 2 units directly (the pool checks the proof on chain: the upstream path);
//   2. alice shields 1 unit through Gas Killer, settled with its ETH (the digest binds msg.value: solidity-sdk#106);
//   3. alice pays bob 1 unit privately, directly (a baseline for step 4);
//   4. alice pays bob 1 unit privately through Gas Killer; bob finds both payments by scanning;
//   5. bob withdraws half a unit to a fresh address through Gas Killer, and a quarter directly (a baseline);
//   6. the funder pays alice's private ETH address (a plain transfer) twice; alice sweeps it through the router,
//      directly and then as a nested Gas Killer tree (the router's frame runs the box, the pool's is signed off chain);
//   7. everything left is withdrawn to the funder through Gas Killer.
// Gas for each step is printed, then the same action's direct and Gas Killer costs side by side.
//
//   node client/e2e-sepolia.mjs [unit wei]       (reads .env: PRIVATE_KEY, GK_API_KEY, SEPOLIA_RPC_URL, GK_ROUTER_URL)
//
// The test's Tacit keys are written to keys/ before anything is sent, so every note stays recoverable if a step fails.

import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createPublicClient, http } from 'viem';
import { sepolia } from 'viem/chains';
import { privateKeyToAccount } from 'viem/accounts';
import * as snarkjs from 'snarkjs';
import { makeGasKillerSigner } from './gk-signer.js';

const root = fileURLToPath(new URL('..', import.meta.url));
const env = Object.fromEntries(
  (existsSync(root + '.env') ? readFileSync(root + '.env', 'utf8') : '').split(/\r?\n/).filter((l) => /^\w+=/.test(l)).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]),
);
const E = (k, d) => process.env[k] || env[k] || d;
const RPC = E('SEPOLIA_RPC_URL', 'https://ethereum-sepolia-rpc.publicnode.com');
const GK_URL = E('GK_ROUTER_URL', 'https://testnet.gaskiller.xyz');
const dep = JSON.parse(readFileSync(root + 'deployments/11155111.json', 'utf8'));
const UNIT = BigInt(process.argv[2] || 1_000_000_000_000_000n); // 0.001 ETH

const { loadZk } = await import('../lib/tacit/worker-relay/src/lib/evm-pool-keeper-prover.js');
const { proveTransact, verifyTransact, vkHash } = await import('../lib/tacit/dapp/evm-pool-zk-prover.js');
const { evmPoolKeys, makeEvmPoolWallet, jsonRpc } = await import('../lib/tacit/dapp/evm-pool-wallet.js');

const ART = root + 'lib/tacit/dapp/evm-pool/';
const pin = JSON.parse(readFileSync(ART + 'pin.json', 'utf8'));
const vk = JSON.parse(readFileSync(ART + 'transact_vk.json', 'utf8'));
if (vkHash(vk) !== pin.vk_hash) throw new Error('vk does not match pin.json');
const wasm = readFileSync(ART + 'transact.wasm'), zkey = readFileSync(ART + 'transact_final.zkey');
let proofs = 0, proveMs = 0;
const prove = async (input) => {
  const t0 = Date.now();
  const r = await proveTransact(input, { wasm, zkey, snarkjs });
  if (!(await verifyTransact(vk, r.publicSignals, r.proof, { snarkjs }))) throw new Error('proof does not verify');
  proofs++; proveMs += Date.now() - t0;
  return r;
};

const pub = createPublicClient({ chain: sepolia, transport: http(RPC) });
const t00 = Date.now();
const log = (...a) => console.log(`[${String(Math.round((Date.now() - t00) / 1000)).padStart(4)}s]`, ...a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const eth = (w) => (Number(w) / 1e18).toFixed(6);
const hexb = (h) => Uint8Array.from(Buffer.from(h.slice(2), 'hex'));
const until = async (f, what, ms = 240_000) => { const t0 = Date.now(); for (;;) { const v = await f(); if (v) return v; if (Date.now() - t0 > ms) throw new Error('timed out: ' + what); await sleep(2000); } };

const signer = makeGasKillerSigner({
  chain: sepolia, rpcUrl: RPC, pool: dep.pool, router: dep.router, settlerKey: E('PRIVATE_KEY'), gkUrl: GK_URL, gkKey: E('GK_API_KEY'),
  log: (m) => log('   ', m),
});
const funder = privateKeyToAccount(E('PRIVATE_KEY'));

const K = () => '0x' + randomBytes(32).toString('hex');
const ids = { alice: K(), bob: K(), fresh: K(), fresh2: K() };
mkdirSync(root + 'keys', { recursive: true });
const keyFile = `${root}keys/e2e-${Date.now()}.json`;
writeFileSync(keyFile, JSON.stringify({ pool: dep.pool, ...ids }, null, 1), { mode: 0o600 });
log(`keys saved to ${keyFile}`);

const zk = await loadZk();
const cfg = { chainId: 11155111, pool: dep.pool, router: dep.router, rpc: jsonRpc(RPC), deployBlock: dep.deployBlock, confirmations: 0, logChunk: 5_000 };
const mk = (id) => makeEvmPoolWallet({ zk, keys: evmPoolKeys(zk, hexb(id)), chain: cfg, prove, signer, feed: false });
const alice = mk(ids.alice), bob = mk(ids.bob);
const fresh = privateKeyToAccount(ids.fresh).address, fresh2 = privateKeyToAccount(ids.fresh2).address;
const poolEth = () => pub.getBalance({ address: dep.pool });
const owed = () => pub.readContract({ address: dep.pool, abi: [{ type: 'function', name: 'owed', stateMutability: 'view', inputs: [], outputs: [{ type: 'uint256' }] }], functionName: 'owed' });

const rows = [];
async function step(label, path, fn) {
  signer.setMode(path === 'gk' ? 'gk' : 'direct');
  log(`${label} [${path === 'gk' ? 'Gas Killer' : 'direct'}]`);
  const t0 = Date.now();
  const h = await fn();
  const r = await pub.waitForTransactionReceipt({ hash: h, timeout: 180_000 });
  if (r.status !== 'success') throw new Error(`${label}: reverted ${h}`);
  rows.push({ label, path, hash: h, gas: r.gasUsed, fee: r.gasUsed * r.effectiveGasPrice, secs: (Date.now() - t0) / 1000 });
  log(`   ✓ ${h}  gas ${r.gasUsed}  ${((Date.now() - t0) / 1000).toFixed(0)}s`);
  return h;
}
const onStep = (who) => (s) => log(`    ${who}: ${s}`);
const settle = async () => { await sleep(3000); return Promise.all([alice.sync(), bob.sync()]); };

log(`pool ${dep.pool} holds ${eth(await poolEth())} ETH; funder ${funder.address} has ${eth(await pub.getBalance({ address: funder.address }))} ETH; unit ${eth(UNIT)} ETH`);
log(`alice ${alice.address.slice(0, 24)}…  bob ${bob.address.slice(0, 24)}…`);

// 1–2. shield
await step('1. alice shields 2 units', 'direct', () => alice.deposit({ amount: 2n * UNIT, onStep: onStep('alice') }));
// The quorum signs the deposit's diff together with its msg.value, so the settlement must carry exactly that ETH;
// the diff's closing checkBacked() would refuse it short anyway.
await step('2. alice shields 1 unit', 'gk', () => alice.deposit({ amount: UNIT, onStep: onStep('alice') }));
const poolAfter2 = await poolEth(), owedAfter2 = await owed();
if (poolAfter2 < owedAfter2) throw new Error(`pool unbacked after the Gas Killer shield: holds ${poolAfter2}, owes ${owedAfter2}`);
const a1 = await until(async () => { const x = await alice.sync(); return x.balance === 3n * UNIT && x; }, 'alice sees 3 units');
log(`   alice's private balance: ${eth(a1.balance)} ETH`);

// 3–4. private sends
await step('3. alice pays bob 1 unit privately', 'direct', () => alice.send({ to: bob.address, amount: UNIT, via: 'self', onStep: onStep('alice') }));
await step('4. alice pays bob 1 unit privately', 'gk', () => alice.send({ to: bob.address, amount: UNIT, via: 'self', onStep: onStep('alice') }));
const b1 = await until(async () => { const x = await bob.sync(); return x.balance === 2n * UNIT && x; }, 'bob finds both payments');
const a2 = await until(async () => { const x = await alice.sync(); return x.balance === UNIT && x; }, 'alice sees her change');
log(`   bob found ${eth(b1.balance)} ETH by scanning; alice kept ${eth(a2.balance)} ETH`);

// 5. withdrawals
await step('5a. bob withdraws 1/2 unit to a fresh address', 'gk', () => bob.withdraw({ to: fresh, amount: UNIT / 2n, via: 'self', onStep: onStep('bob') }));
await step('5b. bob withdraws 1/4 unit to another fresh address', 'direct', () => bob.withdraw({ to: fresh2, amount: UNIT / 4n, via: 'self', onStep: onStep('bob') }));
const [got, got2] = await Promise.all([pub.getBalance({ address: fresh }), pub.getBalance({ address: fresh2 })]);
log(`   fresh address holds ${eth(got)} ETH ${got === UNIT / 2n ? '(exact)' : '(MISMATCH)'}; second holds ${eth(got2)} ETH ${got2 === UNIT / 4n ? '(exact)' : '(MISMATCH)'}`);
if (got !== UNIT / 2n || got2 !== UNIT / 4n) throw new Error('withdrawal amount mismatch');

// 6. receive box through the router: a direct warm-up (the box's first sweep writes fresh storage), then the same sweep
// directly and as a nested Gas Killer tree, for the comparison.
const box = alice.receiveBox, payBox = UNIT / 2n;
// A sweep through Gas Killer is refused while the fleet simulates under the `unbounded` profile: the router's frame
// creates the box (CREATE2), and that profile's net diff can't carry initcode. The contracts are nested-ready, so this
// step flips to settling once the fleet runs the `chain` profile; until then the box is swept directly.
for (const [label, path] of [['6a. alice sweeps her private ETH address (first sweep)', 'direct'], ['6b. alice sweeps her private ETH address', 'direct'], ['6c. alice sweeps her private ETH address', 'gk']]) {
  await settle();
  signer.setMode('direct');
  await signer.send({ to: box, data: '0x', value: payBox }).then((h) => pub.waitForTransactionReceipt({ hash: h }));
  log(`   funder paid ${eth(payBox)} ETH to alice's private ETH address ${box}`);
  const before = (await alice.sync()).balance;
  if (path === 'gk') {
    signer.setMode('gk');
    log(`${label} [Gas Killer] — refused while the fleet runs the unbounded profile`);
    const refused = await alice.sweep({ onStep: onStep('alice') }).then(() => null, (e) => String(e.message));
    if (refused === null) log('   ✓ it SETTLED through Gas Killer: the fleet nests sweeps now');
    else if (/CREATE\/CREATE2/.test(refused)) {
      log('   ✓ refused: unbounded profile does not allow CREATE/CREATE2; sweeping it directly');
      await step(`${label.split('.')[0]}. alice sweeps it directly instead`, 'direct', () => alice.sweep({ onStep: onStep('alice') }));
    } else throw new Error(`unexpected sweep refusal: ${refused}`);
  } else await step(label, path, () => alice.sweep({ onStep: onStep('alice') }));
  const a3 = await until(async () => { const x = await alice.sync(); return x.balance === before + payBox && x; }, 'alice finds the swept note');
  log(`   alice's private balance ${eth(a3.balance)} ETH`);
}

// 7. cash out
for (const [n, w] of [['alice', alice], ['bob', bob]]) {
  const b = (await w.sync()).balance;
  if (b > 0n) await step(`7. ${n} withdraws ${eth(b)} ETH to the funder`, 'gk', () => w.withdraw({ to: funder.address, amount: b, via: 'self', onStep: onStep(n) }));
}
await settle();
const [pe, ow] = await Promise.all([poolEth(), owed()]);
log(`pool holds ${eth(pe)} ETH and owes ${eth(ow)} ETH ${pe >= ow ? '(backed)' : '(UNBACKED)'}`);

// ── report ──
console.log('\n step                                                   path        gas      tx');
for (const r of rows) console.log(` ${r.label.padEnd(54)} ${(r.path === 'gk' ? 'GasKiller' : 'direct').padEnd(10)} ${String(r.gas).padStart(8)}   ${r.hash}`);
const pair = (a, b) => {
  const x = rows.find((r) => r.label.startsWith(a)), y = rows.find((r) => r.label.startsWith(b));
  return x && y ? `${String(x.gas).padStart(8)} → ${String(y.gas).padStart(8)}  (${(100 - (Number(y.gas) * 100) / Number(x.gas)).toFixed(0)}% less)` : '';
};
console.log('\n same action, direct → Gas Killer');
console.log(` shield            ${pair('1.', '2.')}`);
console.log(` private send      ${pair('3.', '4.')}`);
console.log(` withdraw          ${pair('5b.', '5a.')}`);
if (rows.some((r) => r.label.startsWith('6c.') && r.path === 'gk')) console.log(` take in (sweep)   ${pair('6b.', '6c.')}`);
console.log(`\n ${proofs} proofs, ${(proveMs / proofs / 1000).toFixed(1)}s each on average · ${Math.round((Date.now() - t00) / 1000)}s total`);
writeFileSync(`${root}deployments/e2e-${Date.now()}.json`, JSON.stringify(rows.map((r) => ({ ...r, gas: String(r.gas), fee: String(r.fee) })), null, 1));
process.exit(0);
