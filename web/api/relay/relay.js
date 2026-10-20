// POST /api/relay/relay  { tx }: a proven private send or withdrawal, landed through Gas Killer. Speaks the relay half
// of Tacit's keeper protocol, so anon.wei's page uses it unchanged.
//
// 1. Signed-in, rate-limited, and only the pool's transact() with no ETH in (deposits: deposit.js).
// 2. Checked on chain first (a stale proof is answered 409 { stale } so the page proves again).
// 3. The Gas Killer router runs it off chain and the operators sign the diff (POST /tasks, GET /tasks/:id).
// 4. The relayer sends verifyAndUpdate and waits for it, holding the lock so the next settlement builds on this one.
// 5. The reply carries the gas it used and what the same transaction would take sent straight to the pool.
//
// The proof binds recipient, amount, relayer and fee: this endpoint can refuse a payment but cannot change one.

import { createPublicClient, createWalletClient, http, decodeFunctionData } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { sepolia } from 'viem/chains';
import { HttpError, json, fail, env, sessionOf, rateLimit, withLock, clientIp, gkSubmit, gkWait } from '../_lib.js';
import { POOL_ABI, rpcUrl, big, txOf, transactData, poolError, refuse, unsigned } from '../_pool.js';
import { POOL, RELAYER } from '../_config.js';

export async function POST(request) {
  try {
    const email = sessionOf(request);
    if (!email) throw new HttpError(401, 'SIGN_IN', 'Sign in with your email first.');
    await rateLimit(`relay-email:${email}`, 30, "You've sent a lot of payments this hour. Come back a little later.");
    await rateLimit(`relay-ip:${clientIp(request)}`, 60, 'Lots of payments from here this hour. Come back a little later.');

    const tx = txOf(await request.json().catch(() => ({})));
    if (String(tx.relayer).toLowerCase() !== RELAYER.toLowerCase()) throw new HttpError(400, 'WRONG_RELAYER', 'That proof names another relayer.');
    if (big(tx.fee) !== 0n) throw new HttpError(400, 'FEE', 'This relay charges no fee.');
    if (big(tx.extAmount) > 0n) throw new HttpError(400, 'DEPOSIT', 'A deposit carries your ETH, so your wallet sends it (see /api/relay/deposit).');

    const data = transactData(tx);

    const account = privateKeyToAccount(env('RELAYER_PRIVATE_KEY'));
    if (account.address.toLowerCase() !== RELAYER.toLowerCase()) throw new Error('RELAYER_PRIVATE_KEY does not match the relayer the page pins');
    const pub = createPublicClient({ chain: sepolia, transport: http(rpcUrl()) });
    const wallet = createWalletClient({ account, chain: sepolia, transport: http(rpcUrl()) });

    const settled = await withLock(async () => {
      const height = await pub.getBlockNumber();
      try {
        await pub.call({ account, to: POOL, data, blockNumber: height });
      } catch (e) {
        throw refuse(poolError(e), e);
      }
      // What the same transaction costs sent straight to the pool, for the page's comparison.
      const direct = await pub.estimateGas({ account, to: POOL, data, blockNumber: height }).catch(() => null);

      const taskId = await gkSubmit({ target: POOL, data, from: account.address, blockHeight: Number(height) });
      const task = await gkWait(taskId);
      if (task.status !== 'ready' || !task.payload) throw unsigned(task);
      const p = task.payload;
      if (String(p.to).toLowerCase() !== POOL.toLowerCase() || BigInt(p.value) !== 0n) throw new Error('unexpected Gas Killer payload');
      const call = decodeFunctionData({ abi: POOL_ABI, data: p.data });
      if (call.functionName !== 'verifyAndUpdate' || String(call.args[4]).toLowerCase() !== data.slice(0, 10).toLowerCase()) throw new Error('payload is not a settlement of transact()');

      const settle = { account, to: POOL, data: p.data, value: 0n };
      try {
        await pub.call(settle);
      } catch (e) {
        throw refuse(poolError(e), e);
      }
      const hash = await wallet.sendTransaction({ ...settle, gas: BigInt(Math.ceil(Number(p.estimated_gas || 300_000) * 1.3)) });
      // Hold the lock until it lands, so the next settlement is computed on top of it.
      const receipt = await pub.waitForTransactionReceipt({ hash, timeout: 60_000 }).catch(() => null);
      if (receipt && receipt.status !== 'success') throw new HttpError(502, 'SETTLEMENT_REVERTED', 'The settlement reverted. Try again.');
      console.log(`settled ${hash} for ${email.replace(/(.).*@/, '$1…@')} (task ${taskId}, gas ${receipt?.gasUsed ?? '?'})`);
      return { hash, used: receipt?.gasUsed ?? null, direct };
    });
    return json(200, { txHash: settled.hash, gas: { used: settled.used == null ? null : String(settled.used), direct: settled.direct == null ? null : String(settled.direct) } });
  } catch (err) {
    return fail(err);
  }
}
