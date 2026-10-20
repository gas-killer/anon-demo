// Shared by the relay routes: the pool's ABI and errors, and how a refusal is answered.

import { encodeFunctionData, decodeErrorResult, parseAbi } from 'viem';
import { HttpError, env } from './_lib.js';

export const POOL_ABI = parseAbi([
  'function transact(uint256[2] pA, uint256[2][2] pB, uint256[2] pC, uint256[11] publicInputs, address recipient, int256 extAmount, address relayer, uint256 fee, bytes memo0, bytes memo1) payable',
  'function verifyAndUpdate(bytes32 msgHash, uint32 referenceBlockNumber, bytes storageUpdates, uint256 transitionIndex, bytes4 targetFunction, uint256 s, address Raddr, address[] nonSigners) payable',
  'error StaleRoot()', 'error WrongInsertionIndex()', 'error UnknownMembershipRoot()', 'error AlreadyNullified()', 'error BadProof()',
  'error WrongAsset()', 'error ValueOutOfRange()', 'error ZeroAddress()', 'error EthValueMismatch()', 'error PoolFull()', 'error Unbacked()',
  'error InvalidTransitionIndex()', 'error StaleBlockNumber()', 'error FutureBlockNumber()', 'error InvalidQuorumSignature()', 'error InvalidSignature()',
  'error RevertingContext(uint256 index, address target, bytes revertData, bytes callargs)',
]);
const STALE = new Set(['StaleRoot', 'WrongInsertionIndex', 'UnknownMembershipRoot', 'InvalidTransitionIndex', 'StaleBlockNumber']);
const SAY = {
  AlreadyNullified: 'AlreadyNullified: those notes are already spent.',
  BadProof: 'The proof does not check out against this payment.',
  WrongAsset: 'That proof is for another pool.',
  ValueOutOfRange: 'That amount is out of range.',
};

export const rpcUrl = () => env('SEPOLIA_RPC_URL', 'https://ethereum-sepolia-rpc.publicnode.com');
export const big = (x) => BigInt(String(x));

/** The proven transaction as the page sends it, checked for shape. */
export function txOf(body) {
  const tx = body?.tx;
  if (!tx || !Array.isArray(tx.publicInputs) || tx.publicInputs.length !== 11) throw new HttpError(400, 'BAD_TX', 'Malformed transaction.');
  return tx;
}

export const transactData = (tx) => encodeFunctionData({
  abi: POOL_ABI,
  functionName: 'transact',
  args: [tx.pA.map(big), tx.pB.map((r) => r.map(big)), tx.pC.map(big), tx.publicInputs.map(big), tx.recipient, big(tx.extAmount), tx.relayer, big(tx.fee), tx.memo0, tx.memo1],
});

/** The pool's custom error in a viem error, if it carries one. */
export function poolError(e) {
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

export const refuse = (name, e) => {
  if (name && STALE.has(name)) return new HttpError(409, 'STALE', 'Another payment landed first.', { stale: true });
  if (name && SAY[name]) return new HttpError(400, name.toUpperCase(), SAY[name]);
  return new HttpError(400, 'REVERTS', `The pool would refuse this: ${name ?? String(e?.shortMessage ?? e?.message ?? e).split('\n')[0]}`.slice(0, 200));
};

/** A task that did not come back signed, as an answer: the pool's own error when the operators' run hit one. */
export function unsigned(task) {
  const m = /0x[0-9a-fA-F]{8,}/.exec(task.error ?? '')?.[0];
  if (m) { const name = poolError({ data: m }); if (name) return refuse(name); }
  return new HttpError(502, 'GK_FAILED', `Gas Killer did not sign it: ${String(task.error ?? task.status).slice(0, 160)}`);
}
