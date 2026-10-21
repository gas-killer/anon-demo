// POST /api/relay/sweep  { npk, feeBps, tx }: a proven take-in (a receive-box sweep), landed through Gas Killer.
//
// The ETH is already at the deposit address, so the sweep carries none and the relayer can send it, as for a send:
// 1. Signed-in, rate-limited, and only a sweep that pays no relayer and no fee.
// 2. Checked on chain first (a stale proof is answered 409 { stale } so the page proves again).
// 3. The Gas Killer router traces the router's sweepReceive as a nested tree: the router's frame creates and closes
//    the box for real, the pool's frame is the deposit, and the operators sign the tree's root.
// 4. The relayer sends verifyAndUpdateTree and waits for it, holding the lock the relay holds.
//
// The proof binds the note to the box's owner and the whole box balance: this endpoint can refuse a take-in, not
// redirect one.

import { createPublicClient, createWalletClient, http, encodeFunctionData, parseAbi } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { sepolia } from 'viem/chains';
import { HttpError, json, fail, env, sessionOf, rateLimit, withLock, clientIp, gkSubmit, gkWait } from '../_lib.js';
import { rpcUrl, big, txOf, poolError, refuse, unsigned } from '../_pool.js';
import { ROUTER, RELAYER } from '../_config.js';

const ROUTER_ABI = parseAbi([
  'struct Tx { uint256[2] pA; uint256[2][2] pB; uint256[2] pC; uint256[11] publicInputs; address recipient; int256 extAmount; address relayer; uint256 fee; bytes memo0; bytes memo1; }',
  'function sweepReceive(uint256 npk, uint16 feeBps, Tx t)',
]);
const TREE = '0xae3fe74c'; // verifyAndUpdateTree
const ZERO = '0x0000000000000000000000000000000000000000';

export async function POST(request) {
  try {
    const email = sessionOf(request);
    if (!email) throw new HttpError(401, 'SIGN_IN', 'Sign in with your email first.');
    await rateLimit(`relay-email:${email}`, 30, "You've sent a lot of payments this hour. Come back a little later.");
    await rateLimit(`relay-ip:${clientIp(request)}`, 60, 'Lots of payments from here this hour. Come back a little later.');

    const body = await request.json().catch(() => ({}));
    const tx = txOf(body), npk = big(body.npk ?? -1), feeBps = Number(body.feeBps);
    if (npk < 0n || !Number.isInteger(feeBps) || feeBps < 0 || feeBps > 10_000) throw new HttpError(400, 'BAD_SWEEP', 'Malformed take-in.');
    if (big(tx.extAmount) <= 0n || String(tx.relayer).toLowerCase() !== ZERO || big(tx.fee) !== 0n || String(tx.recipient).toLowerCase() !== ZERO) {
      throw new HttpError(400, 'BAD_SWEEP', 'A take-in names no relayer, fee or recipient.');
    }

    const t = { pA: tx.pA.map(big), pB: tx.pB.map((r) => r.map(big)), pC: tx.pC.map(big), publicInputs: tx.publicInputs.map(big), recipient: tx.recipient, extAmount: big(tx.extAmount), relayer: tx.relayer, fee: big(tx.fee), memo0: tx.memo0, memo1: tx.memo1 };
    const data = encodeFunctionData({ abi: ROUTER_ABI, functionName: 'sweepReceive', args: [npk, feeBps, t] });

    const account = privateKeyToAccount(env('RELAYER_PRIVATE_KEY'));
    if (account.address.toLowerCase() !== RELAYER.toLowerCase()) throw new Error('RELAYER_PRIVATE_KEY does not match the relayer the page pins');
    const pub = createPublicClient({ chain: sepolia, transport: http(rpcUrl()) });
    const wallet = createWalletClient({ account, chain: sepolia, transport: http(rpcUrl()) });

    const settled = await withLock(async () => {
      const height = await pub.getBlockNumber();
      try {
        await pub.call({ account, to: ROUTER, data, blockNumber: height });
      } catch (e) {
        throw refuse(poolError(e), e);
      }
      // What the same sweep costs sent straight to the router, for the page's comparison.
      const direct = await pub.estimateGas({ account, to: ROUTER, data, blockNumber: height }).catch(() => null);

      const taskId = await gkSubmit({ target: ROUTER, data, from: account.address, blockHeight: Number(height) });
      const task = await gkWait(taskId);
      if (task.status !== 'ready' || !task.payload) throw unsigned(task);
      const p = task.payload;
      if (String(p.to).toLowerCase() !== ROUTER.toLowerCase() || BigInt(p.value) !== 0n) throw new Error('unexpected Gas Killer payload');
      if (p.data.slice(0, 10).toLowerCase() !== TREE) throw new Error('Gas Killer did not settle the sweep as a nested tree');

      const settle = { account, to: ROUTER, data: p.data, value: 0n };
      try {
        await pub.call(settle);
      } catch (e) {
        throw refuse(poolError(e), e);
      }
      const hash = await wallet.sendTransaction({ ...settle, gas: BigInt(Math.ceil(Number(p.estimated_gas || 500_000) * 1.3)) });
      // Hold the lock until it lands, so the next settlement is computed on top of it.
      const receipt = await pub.waitForTransactionReceipt({ hash, timeout: 60_000 }).catch(() => null);
      if (receipt && receipt.status !== 'success') throw new HttpError(502, 'SETTLEMENT_REVERTED', 'The settlement reverted. Try again.');
      console.log(`swept ${hash} for ${email.replace(/(.).*@/, '$1…@')} (task ${taskId}, gas ${receipt?.gasUsed ?? '?'}, direct ${direct ?? '?'})`);
      return { hash, used: receipt?.gasUsed ?? null, direct };
    });
    return json(200, { txHash: settled.hash, gas: { used: settled.used == null ? null : String(settled.used), direct: settled.direct == null ? null : String(settled.direct) } });
  } catch (err) {
    return fail(err);
  }
}
