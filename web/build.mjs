// Builds public/index.html from anon.wei's page (upstream/page.html, ERC8244/dapps@31b8c47, MIT) for the Gas Killer
// fork of Tacit's pool on Sepolia. Every change is a named patch below, applied by exact match: if upstream moves, the
// build stops instead of guessing. The page's one script is re-pinned in its Content-Security-Policy afterwards.
//
//   node build.mjs            (RELAYER_ADDRESS overrides the relay address the page pins)

import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const here = new URL('.', import.meta.url);
const dep = JSON.parse(readFileSync(new URL('../deployments/11155111.json', here), 'utf8'));
const RELAYER = process.env.RELAYER_ADDRESS || '0xdaeAA9e4E5e0Cfd245DA8C27C7f80957C166aCfb';
let page = readFileSync(new URL('upstream/page.html', here), 'utf8');

const applied = [];
function patch(name, from, to, count = 1) {
  const n = typeof from === 'string' ? page.split(from).length - 1 : (page.match(new RegExp(from.source, from.flags.includes('g') ? from.flags : from.flags + 'g')) || []).length;
  if (n !== count) throw new Error(`patch "${name}": expected ${count} match(es), found ${n}`);
  page = typeof from === 'string' ? page.split(from).join(to) : page.replace(from, to);
  applied.push(name);
}

// ── identity ──────────────────────────────────────────────────────────────────────────────────────────────────────────
patch('title', '<title>anon.wei</title>', '<title>Private ETH · Gas Killer</title>');
patch('description', /<meta name="description" content="[^"]*">/,
  '<meta name="description" content="A Sepolia demo: Tacit\'s private ETH pool with Gas Killer settlement. Shield ETH, pay anyone privately, withdraw any part. Proved in your browser; shields, sends and withdrawals settled by Gas Killer.">');
patch('brand icon', '<span class="brand"><svg class="tk" aria-hidden="true"><use href="#tk-tac"/></svg>', '<span class="brand"><svg class="tk" aria-hidden="true"><use href="#tk-peth"/></svg>');
patch('brand', '<b>anon.wei</b>', '<b>Private ETH</b><span class="gk-tag">Gas Killer · Sepolia</span>');
patch('hero copy',
  '<p>Shield ETH on Ethereum, Base or Robinhood Chain, pay anyone privately, and take out any part. Who you pay and how much stay hidden; shielding and withdrawing show on chain.</p>',
  '<p>Shield Sepolia ETH, pay anyone privately, and take out any part. Shields, sends, withdrawals and take-ins all settle through Gas Killer: its operators check your proof off chain, so each costs a quarter to over a third less gas than checking it on chain, and only a shield needs gas from you. Who you pay and how much stay hidden; shielding and withdrawing show on chain.</p>');
patch('hero facts', '<li>Served by a contract</li>', '<li>Settled by Gas Killer</li>');
patch('footer links', /<nav aria-label="More">.*?<\/nav>/s,
  '<nav aria-label="More"><a href="https://gaskiller.xyz" rel="noopener">gaskiller.xyz</a><a href="https://github.com/src-company/tacit/blob/main/docs/EVM-POOL.md" rel="noopener">How the pool works</a><a href="https://anon.wei.limo" rel="noopener">anon.wei</a><button class="link" type="button" id="settings-open">Endpoints</button></nav>');
patch('footer credit', '<span id="served">anon.wei · an onchain page</span>',
  '<span id="served">A Gas Killer demo on Sepolia testnet. The page is <a href="https://anon.wei.limo" rel="noopener">anon.wei</a>\'s (MIT), the pool is <a href="https://tacit.finance" rel="noopener">Tacit</a>\'s; neither project runs or endorses this copy.</span>');
patch('no served-by lookup', 'servedBy().catch(() => {});', '');
// Demo keys must never be real Tacit keys: anon.wei's message opens the same balances in every Tacit app.
patch('identity message',
  "const IDENTITY = ['Tacit identity', '', 'Signing this creates your Tacit private key. Anyone who has this signature controls all of your Tacit funds.', '', 'Sign it only in a Tacit app you trust. Every Tacit app asks for exactly this message.', '', 'network: mainnet', 'version: 1'].join('\\n');",
  "const IDENTITY = ['Gas Killer demo identity (Sepolia)', '', 'Signing this creates your private key for the Gas Killer private ETH demo on Sepolia testnet.', '', 'It is not a Tacit key and opens no Tacit balance anywhere else.', '', 'network: mainnet', 'version: 1'].join('\\n');");

patch('sign-in copy', 'One signature opens your Tacit key: the same key, with the same balances, as on tacit.finance.',
  'One signature opens your demo key. It is separate from any Tacit key: nothing here can touch a real Tacit balance.');

// ── chain and contracts ─────────────────────────────────────────────────────────────────────────────────────────────────
// Ethereum stays as L1 for reading .wei/.eth names; the pool runs on Sepolia only, where the relay is our API.
patch('chains', /const relayAt = [^\n]*\nconst CHAINS = \[\n  (\{ chainId: 1, [^\n]*\n[^\n]*\n)[\s\S]*?\n\];/,
  (_, eth) => `const L1 = ${eth.trim().replace(/relay: relayAt\(''\)/, 'relay: null').replace(/,$/, '')};
const CHAINS = [
  { chainId: 11155111, key: 'sepolia', name: 'Sepolia', full: 'Sepolia', explorer: 'https://sepolia.etherscan.io', relay: GK_API + '/relay', deployBlock: ${dep.deployBlock}, confirmations: 2, gasReserve: 10n ** 15n,
    rpc: ['https://ethereum-sepolia-rpc.publicnode.com', 'https://sepolia.drpc.org', 'https://sepolia.gateway.tenderly.co', 'https://1rpc.io/sepolia'] },
];`);
patch('default chain', "chain: chainOf(readJson('tacit-pay-chain-v1')) || CHAINS[1]", "chain: chainOf(readJson('tacit-pay-chain-v1')) || CHAINS[0]");
patch('relayer pin', /const RELAYERS = \{[^\n]*\};/, `const RELAYERS = { 11155111: '${RELAYER}' };`);
patch('relay fee ceiling', /const MAX_RELAY_FEE = \{[^\n]*\};/, 'const MAX_RELAY_FEE = { 11155111: 2n * 10n ** 15n };');
patch('pool', "const POOL = '0x000000c2A20657CE25f2Ba99737933D031AFBEE9';", `const POOL = '${dep.pool}';`);
patch('router', "const ROUTER = '0x0000006C96Afa6f1cD4DF8FE19bc0d8B6A6Cd7B5';", `const ROUTER = '${dep.router}';`);
patch('verifier', "const VERIFIER = '0x000000b1c0e84CEc8AdF8278B90c4d6400DfB153';", `const VERIFIER = '${dep.verifier}';`);
patch('names read on L1', 'ownNodes(CHAINS[0])', 'ownNodes(L1)', 3);
patch('name records written on L1', 'const k = S.key, eth = CHAINS[0];', 'const k = S.key, eth = L1;');
// The onchain node registry lists mainnet nodes only.
patch('no node registry', 'async function readRegistry() {\n', 'async function readRegistry() {\n  return;\n');

// ── relay → Gas Killer ──────────────────────────────────────────────────────────────────────────────────────────────────
patch('route line', 'Sent by the relay, no gas needed', 'Settled through Gas Killer, no gas needed');
patch('step label', "'sending through the relay': 'Sending through the relay'", "'sending through the relay': 'Gas Killer is checking and settling it'");
patch('relay down', "'The relay is not answering.'", "'Gas Killer is not answering.'");
patch('relay error', "'The relay could not do that just now. Try again, or send it from your wallet.'", "'Gas Killer could not settle that just now. Try again, or send it from your wallet.'");
patch('receive copy 1', 'Send ETH here from an exchange or any wallet, on Ethereum, Base or Robinhood Chain.', 'Send Sepolia ETH here from any wallet.');
patch('receive copy 2', 'Send only ETH, on Ethereum, Base or Robinhood Chain (the same address on all three).', 'Send only Sepolia ETH.');

// ── email login, as on life.gaskiller.xyz ──────────────────────────────────────────────────────────────────────────────
// The API answers 401 without a session; the page then asks for an email and retries.
patch('relay asks for login',
  "      const r = await fetch(keeper + path, { ...init, signal: timeoutSignal(path === '/relay' ? 180_000 : init.method === 'POST' ? 30_000 : 10_000) });\n",
  "      const r = await fetch(keeper + path, { ...init, signal: timeoutSignal(path === '/relay' ? 180_000 : init.method === 'POST' ? 30_000 : 10_000) });\n      if (r.status === 401 && i < 3) { await gkLogin(); continue; }\n");
patch('login dialog', '<div class="toasts" id="toasts"',
  `<dialog class="sheet" id="sheet-login" aria-labelledby="login-h">
  <div class="sheet-in">
    <div class="sheet-head"><h2 id="login-h" tabindex="-1">Try private ETH on Sepolia</h2></div>
    <form id="login-form" class="gk-login">
      <p class="note">This demo settles shields, sends, withdrawals and take-ins through Gas Killer, and pays the gas for all but shields. Enter your email to use it. We'll add you to the Gas Killer newsletter; unsubscribe any time.</p>
      <input id="login-email" type="email" autocomplete="email" required placeholder="you@example.com" aria-label="Email">
      <button class="btn" type="submit" id="login-go">Continue</button>
      <p class="note" id="login-err" role="alert"></p>
    </form>
  </div>
</dialog>
<div class="toasts" id="toasts"`);
patch('login styles', '</style>', `.gk-tag{margin-left:.6em;font-size:.72em;font-weight:500;opacity:.65;letter-spacing:.02em}
.gk-login{display:grid;gap:.8rem;min-width:0}.gk-login input{box-sizing:border-box;width:100%;min-width:0;font:inherit;padding:.7rem .8rem;border-radius:.6rem;border:1px solid currentColor;background:transparent;color:inherit}
#sheet-login::backdrop{backdrop-filter:blur(3px)}
</style>`);
patch('login logic', '<script type="module">\n', `<script type="module">
// ── email login (Gas Killer demo): one session cookie, set by /api/login, lets the page use /api/relay ──
// Served at its own root or proxied under gaskiller.xyz/anon, where the site's own /api is not ours.
const GK_API = location.pathname === '/anon' || location.pathname.startsWith('/anon/') ? '/anon/api' : '/api';
let loginOpen = null;
function gkLogin() {
  if (loginOpen) return loginOpen;
  const d = document.getElementById('sheet-login'), f = document.getElementById('login-form'), err = document.getElementById('login-err');
  loginOpen = new Promise((resolve) => {
    d.addEventListener('cancel', (e) => e.preventDefault());
    f.onsubmit = async (e) => {
      e.preventDefault();
      const go = document.getElementById('login-go');
      go.disabled = true; err.textContent = '';
      try {
        const r = await fetch(GK_API + '/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: document.getElementById('login-email').value }) });
        const j = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(j.error || 'That did not work. Try again.');
        d.close(); loginOpen = null; resolve(true);
      } catch (x) { err.textContent = x.message; } finally { go.disabled = false; }
    };
    d.showModal();
  });
  return loginOpen;
}
fetch(GK_API + '/session').then((r) => { if (r.status === 401) gkLogin(); }).catch(() => {});
`);

// ── gas: every settlement against the same transaction sent straight to the pool ─────────────────────────────────────
// The relay replies with the gas a settlement used and its estimate for sending the same transaction directly. The page
// keeps those per transaction and shows them when a payment lands and in Activity. A table prices each kind of
// transaction (measured on Sepolia by the e2e run) at mainnet's gas price and Chainlink's ETH/USD, both read live.
patch('gas styles', '</style>', `.gk-g{font-size:12px;color:var(--mute)}.gk-g b{color:var(--ink);font-weight:500}
.gk-t{width:100%;border-collapse:collapse;margin-top:14px;font-size:13px;font-variant-numeric:tabular-nums}
.gk-t th{font-weight:400;text-align:left;color:var(--mute);font-size:12px;padding:0 8px 8px 0;border-bottom:1px solid var(--hair)}
.gk-t td{vertical-align:top;padding:10px 8px 10px 0;border-bottom:1px solid var(--hair)}
.gk-t td:not(:first-child),.gk-t th:not(:first-child){text-align:right}.gk-t td:last-child,.gk-t th:last-child{padding-right:0}
.gk-t small{display:block;font-size:12px;color:var(--mute)}.gk-t a{color:inherit}
</style>`);
patch('gas card', '      <div id="activity"></div>\n    </section>\n', `      <div id="activity"></div>
    </section>

    <section class="card" aria-labelledby="gk-gas-h">
      <div class="card-h"><h2 id="gk-gas-h">Gas per transaction</h2><span id="gk-gas-at"></span></div>
      <div id="gk-gas"></div>
    </section>
`);
patch('gas logic', '<script type="module">\n', `<script type="module">
// ── gas (Gas Killer demo): each settlement against the same transaction sent straight to the pool ──
const GK_REF = [
  { k: 'shield', label: 'Shield', note: 'your wallet sends it', direct: 671939, dtx: '0x0566a01d483059f37f6196e010f38d1b751b12bcaddfeb5d755bb9559b974d99', gk: 444437, gtx: '0xbfe32b1899228181b601dbb58f5e3c64ca360953df9d9c9e9942a48fd49cba8e' },
  { k: 'send', label: 'Send privately', note: 'combining parts costs the same', direct: 657227, dtx: '0xc25c8a663c79d885493082665e546fe8679e3e86f57d66359a345c76fdc9f106', gk: 423337, gtx: '0xfe49bb5f4ac04b9a5760fe096c9162e2e45260855d84bbdb30002f13c572ba22' },
  { k: 'withdraw', label: 'Withdraw', note: 'to a new address, change kept', direct: 861805, dtx: '0x8f8228268c4abbf87e26fa98a5b64a88c6fe538e10ba6e4a0affd2741e8b609d', gk: 634297, gtx: '0x19444933d00fc42e145e4369c900b774498438c49ba9171bd3f007a32806763e' },
  { k: 'take', label: 'Take in', note: 'from a deposit address', direct: 637411, dtx: '0x132ef3f8234e26aa2b61ce3669b720b906de8ba3e9965867f91aa7ff92a6be07', gk: 394079, gtx: '0x12c0dcc1525e41c99758260f1bff3903e73e59124094f8cf9cec7f94ab92dca7' },
];
const GK_GAS = (() => { try { return JSON.parse(localStorage.getItem('gk-gas-v1')) || {}; } catch { return {}; } })();
function gkGasSave(h, g) {
  if (!g || (!g.used && !g.direct)) return;
  GK_GAS[String(h).toLowerCase()] = { used: g.used, direct: g.direct };
  try { localStorage.setItem('gk-gas-v1', JSON.stringify(GK_GAS)); } catch {}
}
const gkN = (n) => Number(n).toLocaleString('en-US');
const gkLess = (used, direct) => Math.round((1 - Number(used) / Number(direct)) * 100);
// Per transaction in Activity: the gas it used, and whether it was a Gas Killer settlement (it called verifyAndUpdate).
const GK_RC = {};
function gkReceipt(c, h) {
  if (h in GK_RC) return;
  GK_RC[h] = null;
  Promise.all([batched(c, 'eth_getTransactionReceipt', [h]), batched(c, 'eth_getTransactionByHash', [h])]).then(([rc, tx]) => {
    if (!rc || !tx) { delete GK_RC[h]; return; }
    // verifyAndUpdate, or verifyAndUpdateTree (0xae3fe74c) for a take-in settled as a nested tree.
    GK_RC[h] = { used: BigInt(rc.gasUsed), gk: lc(tx.input).startsWith('0x' + hex(selector('verifyAndUpdate(bytes32,uint32,bytes,uint256,bytes4,uint256,address,address[])'))) || lc(tx.input).startsWith('0xae3fe74c') };
    paintActivitySoon();
  }).catch(() => setTimeout(() => { delete GK_RC[h]; }, 30_000));
}
function gkRowGas(r) {
  const rc = GK_RC[r.tx];
  if (!rc) return '';
  if (!rc.gk) return html\`<div class="f gk-g"><b class="num">\${gkN(rc.used)}</b> gas, sent straight to the pool</div>\`;
  // The comparison needs the relay's estimate from the moment it settled, which this browser keeps for its own payments.
  const direct = GK_GAS[lc(r.tx)]?.direct;
  if (!direct) return html\`<div class="f gk-g">Settled through Gas Killer for <b class="num">\${gkN(rc.used)}</b> gas</div>\`;
  return html\`<div class="f gk-g">Gas Killer <b class="num">\${gkN(rc.used)}</b> gas · straight to the pool \${gkN(direct)} · <span class="ok">\${gkLess(rc.used, direct)}% less</span></div>\`;
}
const gkDoneLine = (used, direct) => html\`Gas Killer settled it for <b class="num">\${gkN(used)}</b> gas. Sent straight to the pool it would take \${gkN(direct)}: <span class="ok">\${gkLess(used, direct)}% less</span>.\`;
// A shield's settlement is sent by the user's wallet, so the gas it used is read from its receipt once it lands.
function gkDoneGas(c, h) {
  const g = GK_GAS[lc(h)];
  if (!g?.direct) return '';
  if (g.used) return html\`<br><small class="gk-g">\${gkDoneLine(g.used, g.direct)}</small>\`;
  batched(c, 'eth_getTransactionReceipt', [h]).then((rc) => {
    const el = document.getElementById('gk-done-gas');
    if (!rc || !el) return;
    gkGasSave(h, { used: String(BigInt(rc.gasUsed)), direct: g.direct });
    mount(el, gkDoneLine(BigInt(rc.gasUsed), g.direct));
  }).catch(() => {});
  return html\`<br><small class="gk-g" id="gk-done-gas">Settled through Gas Killer.</small>\`;
}
// The table: what each kind of transaction costs, priced at mainnet's gas price now.
const GK_PRICE = { gwei: null, usd: null };
function gkPaintGas() {
  const el = document.getElementById('gk-gas');
  if (!el) return;
  const { gwei, usd } = GK_PRICE;
  const price = (g) => {
    if (gwei == null) return '';
    const e = g * gwei / 1e9;
    return usd ? '$' + (e * usd).toFixed(e * usd < 0.1 ? 3 : 2) : e.toPrecision(2) + ' ETH';
  };
  const tx = (h, g) => html\`<a href="https://sepolia.etherscan.io/tx/\${h}" target="_blank" rel="noopener">\${gkN(g)}</a>\`;
  $('#gk-gas-at').textContent = gwei == null ? '' : \`mainnet \${gwei < 1 ? gwei.toFixed(2) : gwei.toFixed(1)} gwei\${usd ? \` · ETH $\${gkN(Math.round(usd))}\` : ''}\`;
  mount(el, html\`<p class="lede">The same transactions, measured on Sepolia on 20 Oct 2026: sent straight to Tacit's pool, as on anon.wei, and settled through Gas Killer here.\${gwei == null ? '' : ' Costs are at Ethereum mainnet’s gas price right now.'} Your own payments show their numbers in Activity.</p>
    <table class="gk-t"><thead><tr><th>Transaction</th><th>Straight to the pool</th><th>Through Gas Killer</th></tr></thead><tbody>
    \${GK_REF.map((x) => html\`<tr><td>\${x.label}<small>\${x.note}</small></td><td>\${tx(x.dtx, x.direct)} gas<small>\${price(x.direct)}</small></td>\${x.gk
      ? html\`<td>\${tx(x.gtx, x.gk)} gas<small>\${price(x.gk)}\${gwei == null ? '' : ' · '}<span class="ok">\${gkLess(x.gk, x.direct)}% less</span></small></td>\`
      : html\`<td class="mute">same<small>\${x.why}</small></td>\`}</tr>\`)}
    </tbody></table>\`);
}
async function gkPrices() {
  gkPaintGas();
  try {
    const eth = rpcOn(L1);
    const [gp, feed] = await Promise.all([eth('eth_gasPrice', []), eth('eth_call', [{ to: '0x5f4eC3Df9cbd43714FE2740f5E3616155c5b8419', data: '0xfeaf968c' }, 'latest']).catch(() => null)]);
    GK_PRICE.gwei = Number(BigInt(gp)) / 1e9;
    if (typeof feed === 'string' && feed.length >= 130) GK_PRICE.usd = Number(BigInt('0x' + feed.slice(66, 130))) / 1e8;
  } catch {}
  gkPaintGas();
}
`);
patch('relay reply keeps gas', '        h = r.body.txHash;\n', '        h = r.body.txHash;\n        gkGasSave(h, r.body.gas);\n');
patch('done shows gas', '<span class="ok">${text}</span> ${txLink(c, h)}`); };', '<span class="ok">${text}</span> ${txLink(c, h)}${gkDoneGas(c, h)}`); };');

// ── shields through Gas Killer ─────────────────────────────────────────────────────────────────────────────────────────
// A shield carries the user's ETH, so the relayer cannot send it. /api/relay/deposit has the operators sign it with that
// ETH as the task's value (the digest binds it), and the user's wallet sends the signed settlement with exactly that
// ETH. If Gas Killer cannot sign it, the shield goes straight to the pool as before.
patch('deposit through Gas Killer: signer', '  async function transact({ ins, outs, ext = 0n', `  // Gas Killer demo: the operators sign a proven shield with its ETH as the task's value. → { to, data, direct },
  // 'stale' (prove again), or null (send it straight to the pool).
  const GK_STALE = '0x' + hex(selector('InvalidTransitionIndex()'));
  // Gas Killer demo: a take-in (receive-box sweep) settled as a nested tree by the relayer, which pays its gas.
  // → tx hash, 'stale' (prove again), or null (send it from the wallet as before).
  async function gkSweep(npk, feeBps, tx, onStep) {
    if (!keeper) return null;
    let r;
    try {
      onStep('sending through the relay');
      r = await keeperPost('/sweep', { npk: String(npk), feeBps, tx });
    } catch { return null; }
    if (r.status === 409 && r.body.stale) return 'stale';
    if (r.status !== 200 || !/^0x[0-9a-f]{64}$/i.test(String(r.body.txHash))) { toast(\`\${r.body.error || 'Gas Killer could not settle this take-in'}. Sending it from your wallet instead.\`, true); return null; }
    gkGasSave(r.body.txHash, r.body.gas);
    return r.body.txHash;
  }
  async function gkDeposit(tx, onStep) {
    if (!keeper || !signer) return null;
    let r;
    try {
      await signer.ready();
      onStep('gas killer is signing the deposit');
      r = await keeperPost('/deposit', { tx, from: signer.address });
    } catch { return null; }
    if (r.status === 409 && r.body.stale) return 'stale';
    const p = r.body.payload;
    if (r.status !== 200 || !p) { toast(\`\${r.body.error || 'Gas Killer could not sign this shield'}. Sending it straight to the pool instead.\`, true); return null; }
    if (lc(p.to) !== lc(chain.pool) || BigInt(p.value) !== BigInt(tx.extAmount) || !lc(p.data).startsWith('0x82b35a01')) return null; // verifyAndUpdate
    return { to: p.to, data: p.data, direct: r.body.gas?.direct ?? null };
  }
  async function transact({ ins, outs, ext = 0n`);
patch('deposit through Gas Killer: send',
  'try { h = await sendSelf(chain.pool, calldata(`transact${TX_SIG}`, TX_TYPES, txValues(tx)), ext > 0n ? ext : 0n, onStep); }\n        catch (e) {',
  `const gk = ext > 0n ? await gkDeposit(tx, onStep) : null;
        if (gk === 'stale') continue;
        try { h = gk ? await sendSelf(gk.to, gk.data, ext, onStep) : await sendSelf(chain.pool, calldata(\`transact\${TX_SIG}\`, TX_TYPES, txValues(tx)), ext > 0n ? ext : 0n, onStep); }
        catch (e) {
          if (gk && revertData(e).slice(0, 10) === GK_STALE) continue;`);
patch('deposit through Gas Killer: gas', '        if (!h) continue;\n      }\n', '        if (!h) continue;\n        if (gk) gkGasSave(h, { used: null, direct: gk.direct });\n      }\n');
patch('take-in through Gas Killer',
  "const h = await sendSelf(chain.router, calldata(`sweepReceive(uint256,uint16,${TX_SIG})`, ['uint256', 'uint16', { tuple: TX_TYPES }], [npk, RECEIVE_FEE_BPS, txValues(tx)]), 0n, onStep);",
  `const gk = await gkSweep(npk, RECEIVE_FEE_BPS, tx, onStep);
        if (gk === 'stale') { onStep('another payment landed first, proving again'); continue; }
        const h = gk || await sendSelf(chain.router, calldata(\`sweepReceive(uint256,uint16,\${TX_SIG})\`, ['uint256', 'uint16', { tuple: TX_TYPES }], [npk, RECEIVE_FEE_BPS, txValues(tx)]), 0n, onStep);`);
// No keeper watches deposit addresses here: the owner takes a payment in, Gas Killer settles it, and there is no fee.
patch('take-in copy: tab', 'From an exchange<small>up to 0.25%</small>', 'From an exchange<small>no fee</small>');
patch('take-in copy: deposit address', 'The relay moves it into your private balance on that chain, usually within minutes, for up to 0.25%',
  'Take it in once it arrives: Gas Killer settles it into your private balance with no fee, and this demo pays the gas');
patch('take-in copy: payment link', 'A plain transfer lands in your private balance on the chain they pick, less a relay fee of up to 0.25%.',
  'A plain transfer waits at your deposit address until you take it in, which Gas Killer settles with no fee.');
patch('take-in copy: paid by box', "'It reaches their private balance within minutes (the relay takes up to 0.25%), or when they take it in themselves. '",
  "'It reaches their private balance when they take it in. '");
patch('take-in copy: pay by box', 'They receive it within minutes, less a relay fee of up to 0.25%.', 'It reaches them when they take it in.');
patch('deposit through Gas Killer: wait', "signal: timeoutSignal(path === '/relay' ? 180_000 :", "signal: timeoutSignal(path === '/relay' || path === '/deposit' || path === '/sweep' ? 180_000 :");
patch('deposit through Gas Killer: step', "'confirm in your wallet': 'Confirm in your wallet',", "'confirm in your wallet': 'Confirm in your wallet', 'gas killer is signing the deposit': 'Gas Killer is checking and signing it',");
patch('shield copy', 'Proved here, then sent from your wallet on ${c.full}: no fee, you pay the gas.',
  'Proved here and signed by Gas Killer, then sent from your wallet on ${c.full}: no fee, you pay less gas than sending it straight to the pool.');
patch('activity reads receipts', '    if (r.ext === undefined || (r.c.chainId === 1', '    gkReceipt(r.c, r.tx);\n    if (r.ext === undefined || (r.c.chainId === 1');
patch('activity shows gas', '${txLink(r.c, r.tx)}</div></li>', '${txLink(r.c, r.tx)}</div>${gkRowGas(r)}</li>');
patch('gas table on start', 'restoreWallet();\nreadRegistry();\n', 'restoreWallet();\nreadRegistry();\ngkPrices();\n');

// ── re-pin the module script ───────────────────────────────────────────────────────────────────────────────────────────
const m = /<script type="module">([\s\S]*?)<\/script>/.exec(page);
// A patch that breaks the script's syntax would only show in the browser: check it parses before writing anything.
{
  const dir = mkdtempSync(join(tmpdir(), 'tgk-')), f = join(dir, 'page.mjs');
  writeFileSync(f, m[1]);
  try { execFileSync(process.execPath, ['--check', f], { stdio: 'pipe' }); }
  catch (e) { throw new Error(`the page's script does not parse after patching:
${String(e.stderr).slice(0, 600)}`); }
  finally { rmSync(dir, { recursive: true, force: true }); }
}
const pin = createHash('sha256').update(m[1], 'utf8').digest('base64');
patch('script pin', /script-src 'sha256-[A-Za-z0-9+/=]+'/, `script-src 'sha256-${pin}'`);

const left = (page.match(/anon\.wei(?!\.limo)/g) || []).length;
writeFileSync(new URL('public/index.html', here), page);
console.log(`public/index.html: ${applied.length} patches, ${page.length} bytes, script sha256-${pin}${left ? `, ${left} plain anon.wei mention(s) kept as credit` : ''}`);

// The API reads the same addresses the page pins.
writeFileSync(new URL('api/_config.js', here), `// Written by build.mjs from ../deployments/11155111.json. Do not edit.
export const CHAIN_ID = ${dep.chainId};
export const POOL = '${dep.pool}';
export const ROUTER = '${dep.router}';
export const RELAYER = '${RELAYER}';
`);
