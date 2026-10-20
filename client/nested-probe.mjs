// Probe: does the testnet service settle nested trees? Sends one deposit to the SDK's nested-deposit example through
// Gas Killer, lands the payload, then sends the same deposit directly, and prints both.
import { readFileSync } from 'node:fs';
import { createPublicClient, createWalletClient, http, encodeFunctionData, parseAbi, toFunctionSelector } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { sepolia } from 'viem/chains';
const env = Object.fromEntries(readFileSync('C:/Users/jdavi/Documents/gas killer/tacit-gk/.env', 'utf8').split(/\r?\n/).filter((l) => /^\w+=/.test(l)).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]));
const GW = '0xC5dEd1626538D648745e3fE281703e4B0B8B69C7';
const me = privateKeyToAccount(env.PRIVATE_KEY);
const pub = createPublicClient({ chain: sepolia, transport: http('https://ethereum-sepolia-rpc.publicnode.com') });
const gk = (p, i = {}) => fetch(`${env.GK_ROUTER_URL || 'https://testnet.gaskiller.xyz'}${p}`, { ...i, headers: { Authorization: `Bearer ${env.GK_API_KEY}`, 'Content-Type': 'application/json' } });
const value = 100_000_000_000_000n;
const data = encodeFunctionData({ abi: parseAbi(['function deposit(address)']), functionName: 'deposit', args: [me.address] });
const h = Number(await pub.getBlockNumber());
let res;
for (let i = 0; i < 15; i++) {
  res = await gk('/tasks', { method: 'POST', body: JSON.stringify({ body: { target_address: GW, call_data: Array.from(Buffer.from(data.slice(2), 'hex')), transition_index: 'auto', from_address: me.address, value: '0x' + value.toString(16), block_height: h } }) });
  if (res.status !== 400) break; const t = await res.clone().text(); if (!/ahead/.test(t)) break; await new Promise((r) => setTimeout(r, 2000));
}
const sub = await res.json(); console.log('POST', res.status, JSON.stringify(sub).slice(0, 300));
if (!sub.task_id) process.exit(0);
for (let i = 0; i < 120; i++) {
  const t = await (await gk(`/tasks/${sub.task_id}`)).json();
  if (['ready', 'failed', 'expired'].includes(t.status)) {
    console.log('status', t.status, t.error ?? '');
    if (t.payload) {
      const sel = t.payload.data.slice(0, 10);
      const names = { [toFunctionSelector('verifyAndUpdate(bytes32,uint32,bytes,uint256,bytes4,uint256,address,address[])')]: 'verifyAndUpdate (flat)' };
      console.log('payload to', t.payload.to, 'value', t.payload.value, 'selector', sel, names[sel] ?? '(not flat verifyAndUpdate: nested tree?)', 'est gas', t.payload.estimated_gas);
      const wallet = createWalletClient({ account: me, chain: sepolia, transport: http('https://ethereum-sepolia-rpc.publicnode.com') });
      const settle = await wallet.sendTransaction({ to: t.payload.to, data: t.payload.data, value: BigInt(t.payload.value), gas: BigInt(Math.ceil(Number(t.payload.estimated_gas) * 1.3)) });
      const rs = await pub.waitForTransactionReceipt({ hash: settle });
      console.log('settled', rs.status, settle, 'gas', rs.gasUsed);
      const direct = await wallet.sendTransaction({ to: GW, data, value });
      const rd = await pub.waitForTransactionReceipt({ hash: direct });
      console.log('direct ', rd.status, direct, 'gas', rd.gasUsed);
    }
    break;
  }
  await new Promise((r) => setTimeout(r, 1500));
}
