// POST /api/relay/deposit  { tx, from }: a proven shield, signed by Gas Killer's operators for the user's wallet to send.
//
// A shield carries the user's ETH, so the relayer cannot send it. Instead:
// 1. Signed-in, rate-limited, and only the pool's transact() with ETH in, no relayer and no fee.
// 2. Checked on chain from the user's address with its ETH (a stale proof is answered 409 { stale }).
// 3. The Gas Killer router runs it off chain with that ETH as the task's value, and the operators sign the diff
//    together with the value (solidity-sdk#106): the settlement lands only with exactly the deposit's ETH.
// 4. The reply is the signed verifyAndUpdate for the user's wallet to send with that ETH, and what the same
//    transaction would take sent straight to the pool.
//
// Nothing here moves funds: the page's wallet sends the payload, and the pool refuses it short of the deposit's ETH.

import { createPublicClient, http, decodeFunctionData, isAddress } from 'viem';
import { sepolia } from 'viem/chains';
import { HttpError, json, fail, sessionOf, rateLimit, clientIp, gkSubmit, gkWait } from '../_lib.js';
import { POOL_ABI, rpcUrl, big, txOf, transactData, poolError, refuse, unsigned } from '../_pool.js';
import { POOL } from '../_config.js';

const ZERO = '0x0000000000000000000000000000000000000000';

export async function POST(request) {
  try {
    const email = sessionOf(request);
    if (!email) throw new HttpError(401, 'SIGN_IN', 'Sign in with your email first.');
    await rateLimit(`relay-email:${email}`, 30, "You've sent a lot of payments this hour. Come back a little later.");
    await rateLimit(`relay-ip:${clientIp(request)}`, 60, 'Lots of payments from here this hour. Come back a little later.');

    const body = await request.json().catch(() => ({}));
    const tx = txOf(body), from = body.from;
    if (!isAddress(String(from))) throw new HttpError(400, 'BAD_FROM', 'Name the wallet that will send the deposit.');
    const value = big(tx.extAmount);
    if (value <= 0n) throw new HttpError(400, 'NOT_A_DEPOSIT', 'Only a deposit is signed here; sends and withdrawals go to /api/relay/relay.');
    if (String(tx.relayer).toLowerCase() !== ZERO || big(tx.fee) !== 0n) throw new HttpError(400, 'FEE', 'A deposit names no relayer and pays no fee.');

    const data = transactData(tx);
    const pub = createPublicClient({ chain: sepolia, transport: http(rpcUrl()) });
    const height = await pub.getBlockNumber();
    try {
      await pub.call({ account: from, to: POOL, data, value, blockNumber: height });
    } catch (e) {
      throw refuse(poolError(e), e);
    }
    const direct = await pub.estimateGas({ account: from, to: POOL, data, value, blockNumber: height }).catch(() => null);

    const taskId = await gkSubmit({ target: POOL, data, from, value, blockHeight: Number(height) });
    const task = await gkWait(taskId);
    if (task.status !== 'ready' || !task.payload) throw unsigned(task);
    const p = task.payload;
    if (String(p.to).toLowerCase() !== POOL.toLowerCase() || BigInt(p.value) !== value) throw new Error(`unexpected Gas Killer payload (to ${p.to}, value ${p.value})`);
    const call = decodeFunctionData({ abi: POOL_ABI, data: p.data });
    if (call.functionName !== 'verifyAndUpdate' || String(call.args[4]).toLowerCase() !== data.slice(0, 10).toLowerCase()) throw new Error('payload is not a settlement of transact()');

    console.log(`signed a ${value} wei deposit for ${email.replace(/(.).*@/, '$1…@')} (task ${taskId}, est. gas ${p.estimated_gas ?? '?'}, direct ${direct ?? '?'})`);
    return json(200, {
      payload: { to: POOL, data: p.data, value: String(value), gas: p.estimated_gas == null ? null : String(p.estimated_gas) },
      gas: { direct: direct == null ? null : String(direct) },
    });
  } catch (err) {
    return fail(err);
  }
}
