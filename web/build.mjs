// Builds public/index.html from anon.wei's page (upstream/page.html, ERC8244/dapps@31b8c47, MIT) for the Gas Killer
// fork of Tacit's pool on Sepolia. Every change is a named patch below, applied by exact match: if upstream moves, the
// build stops instead of guessing. The page's one script is re-pinned in its Content-Security-Policy afterwards.
//
//   node build.mjs            (RELAYER_ADDRESS overrides the relay address the page pins)

import { readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';

const here = new URL('.', import.meta.url);
const dep = JSON.parse(readFileSync(new URL('../deployments/11155111.json', here), 'utf8'));
const RELAYER = process.env.RELAYER_ADDRESS || '0xD51243749Cdd661363d82995824B2c31bAB7ACb4';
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
  '<meta name="description" content="A Sepolia demo: Tacit\'s private ETH pool with Gas Killer settlement. Shield ETH, pay anyone privately, withdraw any part. Proved in your browser; sends and withdrawals settled by Gas Killer.">');
patch('brand icon', '<span class="brand"><svg class="tk" aria-hidden="true"><use href="#tk-tac"/></svg>', '<span class="brand"><svg class="tk" aria-hidden="true"><use href="#tk-peth"/></svg>');
patch('brand', '<b>anon.wei</b>', '<b>Private ETH</b><span class="gk-tag">Gas Killer · Sepolia</span>');
patch('hero copy',
  '<p>Shield ETH on Ethereum, Base or Robinhood Chain, pay anyone privately, and take out any part. Who you pay and how much stay hidden; shielding and withdrawing show on chain.</p>',
  '<p>Shield Sepolia ETH, pay anyone privately, and take out any part. Sends and withdrawals settle through Gas Killer: its operators check your proof off chain, so each costs about 60% less gas than checking it on chain, and you need none. Who you pay and how much stay hidden; shielding and withdrawing show on chain.</p>');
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
  { chainId: 11155111, key: 'sepolia', name: 'Sepolia', full: 'Sepolia', explorer: 'https://sepolia.etherscan.io', relay: '/api/relay', deployBlock: ${dep.deployBlock}, confirmations: 2, gasReserve: 10n ** 15n,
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
      <p class="note">This demo settles sends and withdrawals through Gas Killer, and Gas Killer pays the gas. Enter your email to use it. We'll add you to the Gas Killer newsletter; unsubscribe any time.</p>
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
        const r = await fetch('/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: document.getElementById('login-email').value }) });
        const j = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(j.error || 'That did not work. Try again.');
        d.close(); loginOpen = null; resolve(true);
      } catch (x) { err.textContent = x.message; } finally { go.disabled = false; }
    };
    d.showModal();
  });
  return loginOpen;
}
fetch('/api/session').then((r) => { if (r.status === 401) gkLogin(); }).catch(() => {});
`);

// ── re-pin the module script ───────────────────────────────────────────────────────────────────────────────────────────
const m = /<script type="module">([\s\S]*?)<\/script>/.exec(page);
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
