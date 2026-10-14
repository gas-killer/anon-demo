// POST /api/relay/relay  { tx }: a proven private send or withdrawal, landed through Gas Killer. Speaks the relay half
// of Tacit's keeper protocol, so anon.wei's page uses it unchanged.
//
// 1. Signed-in, rate-limited, and only the pool's transact() with no ETH in (deposits come from the user's wallet).
// 2. Checked on chain first (a stale proof is answered 409 { stale } so the page proves again).
// 3. The Gas Killer router runs it off chain and the operators sign the diff (POST /tasks, GET /tasks/:id).
// 4. The relayer sends verifyAndUpdate and waits for it, holding the lock so the next settlement builds on this one.
// 5. The reply carries the gas it used and what the same transaction would take sent straight to the pool.
//
// The proof binds recipient, amount, relayer and fee: this endpoint can refuse a payment but cannot change one.

import { createPublicClient, createWalletClient, http, encodeFunctionData, decodeFunctionData, decodeErrorResult, parseAbi } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { sepolia } from 'viem/chains';
import { HttpError, json, fail, env, sessionOf, rateLimit, withLock, clientIp, gkSubmit, gkWait } from '../_lib.js';
import { POOL, RELAYER } from '../_config.js';

const POOL_ABI = parseAbi([
  'function transact(uint256[2] pA, uint256[2][2] pB, uint256[2] pC, uint256[11] publicInputs, address recipient, int256 extAmount, address relayer, uint256 fee, bytes memo0, bytes memo1) payable',
  'function verifyAndUpdate(bytes32 msgHash, uint32 referenceBlockNumber, bytes storageUpdates, uint256 transitionIndex, bytes4 targetFunction, uint256 s, address Raddr, address[] nonSigners) payable',
  'error StaleRoot()', 'error WrongInsertionIndex()', 'error UnknownMembershipRoot()', 'error AlreadyNullified()', 'error BadProof()',
  'error WrongAsset()', 'error ValueOutOfRange()', 'error ZeroAddress()', 'error EthValueMismatch()', 'error PoolFull()', 'error Unbacked()',
  'error InvalidTransitionIndex()', 'error StaleBlockNumber()', 'error FutureBlockNumber()', 'error InvalidQuorumSignature()',
  'error RevertingContext(uint256 index, address target, bytes revertData, bytes callargs)',
]);
const STALE = new Set(['StaleRoot', 'WrongInsertionIndex', 'UnknownMembershipRoot', 'InvalidTransitionIndex', 'StaleBlockNumber']);
const SAY = {
  AlreadyNullified: 'AlreadyNullified: those notes are already spent.',
  BadProof: 'The proof does not check out against this payment.',
  WrongAsset: 'That proof is for another pool.',
  ValueOutOfRange: 'That amount is out of range.',
};

const rpcUrl = () => env('SEPOLIA_RPC_URL', 'https://ethereum-sepolia-rpc.publicnode.com');
const big = (x) => BigInt(String(x));

/** The pool's custom error in a viem error, if it carries one. */
function poolError(e) {
  for (let c = e; c; c = c.cause) {
    const data = c.data?.data ?? c.data ?? c.raw;
    if (typeof data === 'string' && data.startsWith('0x') && data.length >= 10) {
      try {
        const d = decodeErrorResult({ abi: POOL_ABI, data });
        if (d.errorName === 'RevertingContext') {
          try { return decodeErrorResult({ abi: POOL_ABI, data: d.args[2] }).errorName; } catch { return 'RevertingContext'; }
        }
        return d.errorName;
      } catch {}
    }
    if (c.errorName) return c.errorName;
  }
  return null;
}
const refuse = (name, e) => {
  if (name && STALE.has(name)) return new HttpError(409, 'STALE', 'Another payment landed first.', { stale: true });
  if (name && SAY[name]) return new HttpError(400, name.toUpperCase(), SAY[name]);
  return new HttpError(400, 'REVERTS', `The pool would refuse this: ${name ?? String(e?.shortMessage ?? e?.message ?? e).split('\n')[0]}`.slice(0, 200));
};

export async function POST(request) {
  try {
    const email = sessionOf(request);
    if (!email) throw new HttpError(401, 'SIGN_IN', 'Sign in with your email first.');
    await rateLimit(`relay-email:${email}`, 30, "You've sent a lot of payments this hour. Come back a little later.");
    await rateLimit(`relay-ip:${clientIp(request)}`, 60, 'Lots of payments from here this hour. Come back a little later.');

    const { tx } = await request.json().catch(() => ({}));
    if (!tx || !Array.isArray(tx.publicInputs) || tx.publicInputs.length !== 11) throw new HttpError(400, 'BAD_TX', 'Malformed transaction.');
    if (String(tx.relayer).toLowerCase() !== RELAYER.toLowerCase()) throw new HttpError(400, 'WRONG_RELAYER', 'That proof names another relayer.');
    if (big(tx.fee) !== 0n) throw new HttpError(400, 'FEE', 'This relay charges no fee.');
    if (big(tx.extAmount) > 0n) throw new HttpError(400, 'DEPOSIT', 'Deposits are sent from your own wallet.');

    const data = encodeFunctionData({
      abi: POOL_ABI,
      functionName: 'transact',
      args: [tx.pA.map(big), tx.pB.map((r) => r.map(big)), tx.pC.map(big), tx.publicInputs.map(big), tx.recipient, big(tx.extAmount), tx.relayer, big(tx.fee), tx.memo0, tx.memo1],
    });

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
      if (task.status !== 'ready' || !task.payload) {
        const m = /0x[0-9a-fA-F]{8,}/.exec(task.error ?? '')?.[0];
        if (m) { const name = poolError({ data: m }); if (name) throw refuse(name); }
        throw new HttpError(502, 'GK_FAILED', `Gas Killer did not sign it: ${String(task.error ?? task.status).slice(0, 160)}`);
      }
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
