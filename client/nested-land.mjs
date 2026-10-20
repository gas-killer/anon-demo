// Lands the payload of an earlier Gas Killer task: node client/nested-land.mjs <task id>
import { readFileSync } from 'node:fs';
import { createPublicClient, createWalletClient, http } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { sepolia } from 'viem/chains';
const env = Object.fromEntries(readFileSync(new URL('../.env', import.meta.url), 'utf8').split(/\r?\n/).filter((l) => /^\w+=/.test(l)).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]));
const me = privateKeyToAccount(env.PRIVATE_KEY), rpc = http('https://ethereum-sepolia-rpc.publicnode.com');
const pub = createPublicClient({ chain: sepolia, transport: rpc }), wallet = createWalletClient({ account: me, chain: sepolia, transport: rpc });
const t = await (await fetch(`${env.GK_ROUTER_URL || 'https://testnet.gaskiller.xyz'}/tasks/${process.argv[2]}`, { headers: { Authorization: `Bearer ${env.GK_API_KEY}` } })).json();
console.log('task', t.status, t.error ?? '');
if (!t.payload) process.exit(1);
const tx = { to: t.payload.to, data: t.payload.data, value: BigInt(t.payload.value) };
await pub.call({ account: me, ...tx });
const h = await wallet.sendTransaction({ ...tx, gas: BigInt(Math.ceil(Number(t.payload.estimated_gas) * 1.3)) });
const r = await pub.waitForTransactionReceipt({ hash: h });
console.log('settled', r.status, h, 'gas', r.gasUsed);
