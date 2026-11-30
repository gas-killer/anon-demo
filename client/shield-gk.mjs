// One shield (deposit) through Gas Killer, settled with its ETH; --direct sends the same shield straight to the pool.
//
//   node client/shield-gk.mjs [--direct] [unit wei]       (reads .env: PRIVATE_KEY, GK_API_KEY, SEPOLIA_RPC_URL, GK_ROUTER_URL)
//
// The test key is written to keys/ before anything is sent.

import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createPublicClient, http } from 'viem';
import { sepolia } from 'viem/chains';
import * as snarkjs from 'snarkjs';
import { makeGasKillerSigner } from './gk-signer.js';

const root = fileURLToPath(new URL('..', import.meta.url));
const env = Object.fromEntries(
  (existsSync(root + '.env') ? readFileSync(root + '.env', 'utf8') : '').split(/\r?\n/).filter((l) => /^\w+=/.test(l)).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]),
);
const E = (k, d) => process.env[k] || env[k] || d;
const RPC = E('SEPOLIA_RPC_URL', 'https://sepolia.drpc.org');
const dep = JSON.parse(readFileSync(root + 'deployments/11155111.json', 'utf8'));
const DIRECT = process.argv.includes('--direct');
const UNIT = BigInt(process.argv.slice(2).find((a) => /^\d+$/.test(a)) || 1_000_000_000_000_000n);

const { loadZk } = await import('../lib/tacit/worker-relay/src/lib/evm-pool-keeper-prover.js');
const { proveTransact } = await import('../lib/tacit/dapp/evm-pool-zk-prover.js');
const { evmPoolKeys, makeEvmPoolWallet, jsonRpc } = await import('../lib/tacit/dapp/evm-pool-wallet.js');
const { useDeploymentTemplates, checkBoxTemplates } = await import('./box-templates.mjs');
const ART = root + 'lib/tacit/dapp/evm-pool/';
const wasm = readFileSync(ART + 'transact.wasm'), zkey = readFileSync(ART + 'transact_final.zkey');
const prove = (input) => proveTransact(input, { wasm, zkey, snarkjs });

const t00 = Date.now();
const log = (...a) => console.log(`[${String(Math.round((Date.now() - t00) / 1000)).padStart(4)}s]`, ...a);
const pub = createPublicClient({ chain: sepolia, transport: http(RPC) });
const signer = makeGasKillerSigner({
  chain: sepolia, rpcUrl: RPC, pool: dep.pool, router: dep.router, settlerKey: E('PRIVATE_KEY'), gkUrl: E('GK_ROUTER_URL', 'https://testnet.gaskiller.xyz'), gkKey: E('GK_API_KEY'),
  log: (m) => log('   ', m),
});

const id = '0x' + randomBytes(32).toString('hex');
mkdirSync(root + 'keys', { recursive: true });
const keyFile = `${root}keys/shield-gk-${Date.now()}.json`;
writeFileSync(keyFile, JSON.stringify({ pool: dep.pool, alice: id }, null, 1), { mode: 0o600 });
log(`key saved to ${keyFile}`);

const zk = await loadZk();
useDeploymentTemplates(dep);
await checkBoxTemplates(pub, dep); // the client must derive boxes where the router puts them
const cfg = { chainId: 11155111, pool: dep.pool, router: dep.router, rpc: jsonRpc(RPC), deployBlock: dep.deployBlock, confirmations: 0, logChunk: 5_000 };
const alice = makeEvmPoolWallet({ zk, keys: evmPoolKeys(zk, Uint8Array.from(Buffer.from(id.slice(2), 'hex'))), chain: cfg, prove, signer, feed: false });

signer.setMode(DIRECT ? 'direct' : 'gk');
log(`shield ${Number(UNIT) / 1e18} ETH ${DIRECT ? 'straight to the pool' : 'through Gas Killer'}`);
const h = await alice.deposit({ amount: UNIT, onStep: (s) => log(`    ${s}`) });
const r = await pub.waitForTransactionReceipt({ hash: h, timeout: 180_000 });
log(`${r.status === 'success' ? '✓' : '✗'} ${h}  gas ${r.gasUsed}  value ${(await pub.getTransaction({ hash: h })).value}`);
process.exit(0);
