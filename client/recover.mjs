// Recovers what an interrupted e2e left: sweeps each test key's receive box (directly) and withdraws every private
// balance to the funder through Gas Killer.
//
//   node client/recover.mjs keys/e2e-<time>.json        (reads .env like the e2e)

import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createPublicClient, http } from 'viem';
import { sepolia } from 'viem/chains';
import { privateKeyToAccount } from 'viem/accounts';
import * as snarkjs from 'snarkjs';
import { makeGasKillerSigner } from './gk-signer.js';

const root = fileURLToPath(new URL('..', import.meta.url));
const env = Object.fromEntries((existsSync(root + '.env') ? readFileSync(root + '.env', 'utf8') : '').split(/\r?\n/).filter((l) => /^\w+=/.test(l)).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]));
const E = (k, d) => process.env[k] || env[k] || d;
const RPC = E('SEPOLIA_RPC_URL', 'https://ethereum-sepolia-rpc.publicnode.com');
const dep = JSON.parse(readFileSync(root + 'deployments/11155111.json', 'utf8'));
const ids = JSON.parse(readFileSync(process.argv[2], 'utf8'));
if (ids.pool.toLowerCase() !== dep.pool.toLowerCase()) throw new Error(`those keys are for pool ${ids.pool}, not ${dep.pool}`);

const { loadZk } = await import('../lib/tacit/worker-relay/src/lib/evm-pool-keeper-prover.js');
const { proveTransact } = await import('../lib/tacit/dapp/evm-pool-zk-prover.js');
const { evmPoolKeys, makeEvmPoolWallet, jsonRpc } = await import('../lib/tacit/dapp/evm-pool-wallet.js');
const { useDeploymentTemplates, checkBoxTemplates } = await import('./box-templates.mjs');
const ART = root + 'lib/tacit/dapp/evm-pool/';
const wasm = readFileSync(ART + 'transact.wasm'), zkey = readFileSync(ART + 'transact_final.zkey');
const prove = (input) => proveTransact(input, { wasm, zkey, snarkjs });
const log = (...a) => console.log(...a);
const pub = createPublicClient({ chain: sepolia, transport: http(RPC) });
const signer = makeGasKillerSigner({ chain: sepolia, rpcUrl: RPC, pool: dep.pool, router: dep.router, settlerKey: E('PRIVATE_KEY'), gkUrl: E('GK_ROUTER_URL', 'https://testnet.gaskiller.xyz'), gkKey: E('GK_API_KEY'), log: (m) => log('   ', m) });
const funder = privateKeyToAccount(E('PRIVATE_KEY')).address;
const zk = await loadZk();
useDeploymentTemplates(dep);
await checkBoxTemplates(pub, dep); // the client must derive boxes where the router puts them
const cfg = { chainId: 11155111, pool: dep.pool, router: dep.router, rpc: jsonRpc(RPC), deployBlock: dep.deployBlock, confirmations: 0, logChunk: 5_000 };

for (const [name, id] of Object.entries(ids)) {
  if (name === 'pool' || name.startsWith('fresh')) continue;
  const w = makeEvmPoolWallet({ zk, keys: evmPoolKeys(zk, Uint8Array.from(Buffer.from(id.slice(2), 'hex'))), chain: cfg, prove, signer, feed: false });
  await w.sync();
  const boxEth = await pub.getBalance({ address: w.receiveBox });
  if (boxEth > 0n) {
    signer.setMode('direct');
    const h = await w.sweep({ onStep: () => {} });
    await pub.waitForTransactionReceipt({ hash: h });
    log(`${name}: swept ${Number(boxEth) / 1e18} ETH from ${w.receiveBox}`);
    for (let i = 0; i < 60 && (await w.sync()).balance === 0n; i++) await new Promise((r) => setTimeout(r, 2000));
  }
  const b = (await w.sync()).balance;
  if (b > 0n) {
    signer.setMode('gk');
    const h = await w.withdraw({ to: funder, amount: b, via: 'self', onStep: () => {} });
    const r = await pub.waitForTransactionReceipt({ hash: h });
    log(`${name}: withdrew ${Number(b) / 1e18} ETH to the funder (${r.status}, gas ${r.gasUsed})`);
  } else log(`${name}: nothing left`);
}
process.exit(0);
