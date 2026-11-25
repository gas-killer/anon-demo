// A signer for Tacit's wallet library (lib/tacit/dapp/evm-pool-wallet.js, `makeEvmPoolWallet({ signer })`) that lands
// pool transactions through Gas Killer instead of sending them as they are.
//
// The wallet proves a transact() as usual and hands its calldata to `send({ to, data, value })`. For a call to the
// pool, this signer:
//   1. posts the calldata to the Gas Killer router as a task (POST /tasks) against the latest block;
//   2. waits for the operator quorum to run transact() off chain and sign the diff (GET /tasks/:id);
//   3. checks the payload settles on the pool, simulates it, and sends it from the settler account.
// It returns the settlement's hash; the wallet then waits for the pool's Transact log in its receipt, as it does on
// the direct path. Anything else (router calls: receive-box sweeps, deposit boxes) is sent directly.
//
// `mode: 'direct'` sends pool calls directly too, for measuring the same action both ways.

import { createPublicClient, createWalletClient, http, decodeFunctionData, parseAbi } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';

const SDK_ABI = parseAbi([
  'function verifyAndUpdate(uint32 referenceBlockNumber, bytes storageUpdates, uint256 transitionIndex, bytes4 targetFunction, uint256 s, address Raddr, address[] nonSigners) payable',
  'function stateTransitionCount() view returns (uint256)',
]);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function makeGasKillerSigner({ chain, rpcUrl, pool, router = null, settlerKey, gkUrl, gkKey, mode = 'gk', log = () => {}, onReceipt = () => {} }) {
  const account = privateKeyToAccount(settlerKey);
  const pub = createPublicClient({ chain, transport: http(rpcUrl) });
  const wallet = createWalletClient({ account, chain, transport: http(rpcUrl) });
  const same = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();
  const isPool = (to) => same(to, pool);
  // The router roots a nested tree for receive-box sweeps: its frame creates and closes the box, the pool's frame is the
  // deposit, signed off chain like any other.
  const isTarget = (to) => isPool(to) || (router && same(to, router));
  const TREE = '0xae3fe74c'; // verifyAndUpdateTree

  async function gk(path, init = {}) {
    return fetch(`${gkUrl}${path}`, {
      ...init,
      headers: { Authorization: `Bearer ${gkKey}`, 'Content-Type': 'application/json', 'User-Agent': 'tacit-gk/0.1', ...(init.headers || {}) },
    });
  }

  async function submitTask(target, data, value, blockHeight) {
    const body = JSON.stringify({
      body: {
        target_address: target,
        call_data: Array.from(Buffer.from(data.slice(2), 'hex')),
        transition_index: 'auto',
        from_address: account.address,
        value: '0x' + value.toString(16),
        block_height: blockHeight,
      },
    });
    for (let attempt = 0; ; attempt++) {
      const res = await gk('/tasks', { method: 'POST', body });
      if (res.ok) return (await res.json()).task_id;
      const text = await res.text();
      // The router's node can trail ours by a block or two.
      if ((res.status === 400 && /ahead of current chain height/i.test(text)) || res.status === 503 || res.status === 429) {
        if (attempt < 20) { await sleep(2000); continue; }
      }
      throw new Error(`Gas Killer POST /tasks ${res.status}: ${text.slice(0, 400)}`);
    }
  }

  async function waitForTask(id) {
    const t0 = Date.now();
    while (Date.now() - t0 < 180_000) {
      const res = await gk(`/tasks/${id}`);
      if (res.status === 409) return { status: 'expired', error: 'payload expired' };
      if (!res.ok) throw new Error(`Gas Killer GET /tasks/${id} ${res.status}: ${(await res.text()).slice(0, 300)}`);
      const task = await res.json();
      if (['ready', 'failed', 'expired'].includes(task.status)) return task;
      await sleep(1500);
    }
    throw new Error(`Gas Killer task ${id} timed out`);
  }

  async function sendDirect({ to, data, value }) {
    const hash = await wallet.sendTransaction({ to, data, value });
    pub.waitForTransactionReceipt({ hash }).then((r) => onReceipt({ path: 'direct', to, hash, receipt: r })).catch(() => {});
    return hash;
  }

  async function sendThroughGasKiller({ to, data, value }) {
    let lastError = '';
    for (let round = 0; round < 4; round++) {
      const height = Number(await pub.getBlockNumber());
      const t0 = Date.now();
      const id = await submitTask(to, data, value, height);
      log(`gas killer task ${id} at block ${height}`);
      const task = await waitForTask(id);
      if (task.status !== 'ready' || !task.payload) {
        lastError = task.error || task.status;
        log(`task ${task.status}: ${lastError.slice(0, 160)}`);
        // A revert in the operators' run, or a payload the fleet's profile refuses, is deterministic: retrying cannot help.
        if (/reverted|does not allow/i.test(lastError)) break;
        continue;
      }
      const p = task.payload;
      if (!same(p.to, to)) throw new Error(`Gas Killer payload targets ${p.to}, not ${to}`);
      const tree = p.data.slice(0, 10).toLowerCase() === TREE;
      const call = tree ? null : decodeFunctionData({ abi: SDK_ABI, data: p.data });
      if (!tree && (call.functionName !== 'verifyAndUpdate' || String(call.args[3]).toLowerCase() !== data.slice(0, 10).toLowerCase())) throw new Error('Gas Killer payload is not a settlement of this call');
      // The settlement carries exactly the ETH the task was analyzed with: the signed digest binds it, so any other
      // value fails the quorum check.
      if (BigInt(p.value) !== value) throw new Error(`Gas Killer payload carries ${p.value} wei, not the ${value} this call sends`);
      const tx = { account, to: p.to, data: p.data, value };
      try { await pub.call(tx); } catch (e) { lastError = `payload no longer valid: ${String(e.shortMessage || e.message).split('\n')[0]}`; log(lastError); continue; }
      log(`signed in ${((Date.now() - t0) / 1000).toFixed(1)}s (${tree ? 'nested tree' : `transition ${call.args[2]}`}, ${(p.data.length - 2) / 2} bytes); settling`);
      const hash = await wallet.sendTransaction({ ...tx, gas: BigInt(Math.ceil(Number(p.estimated_gas || 400_000) * 1.3)) });
      pub.waitForTransactionReceipt({ hash }).then((r) => onReceipt({ path: 'gk', to: p.to, hash, receipt: r, signedIn: Date.now() - t0 })).catch(() => {});
      return hash;
    }
    throw new Error(`Gas Killer could not settle: ${lastError}`);
  }

  return {
    address: account.address,
    rpc: null,
    async send({ to, data, value = 0n }) {
      value = BigInt(value);
      if (mode === 'gk' && isTarget(to)) return sendThroughGasKiller({ to, data, value });
      return sendDirect({ to, data, value });
    },
    setMode(m) { mode = m; },
    get mode() { return mode; },
  };
}
