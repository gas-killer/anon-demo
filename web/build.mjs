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
// The header and hero follow gaskiller.xyz/life: the Gas Killer wordmark and links, then an eyebrow, a testnet chip, the
// title, a lede and "What is…" buttons. Links are absolute so the page works proxied at gaskiller.xyz/anon or on its own.
let GK_WALLET = '';
// The header is gaskiller.xyz's own (components/header.tsx): the wordmark, Gas Analyzer, Docs, Blog and the social icons,
// a menu on phones, and the account button (Sign In, or the account's avatar). The wallet button moves into the app card.
patch('site header', /<header class="top">\s*<span class="brand">[\s\S]*?<\/span>\s*(<button class="chip" id="wallet"[\s\S]*?<\/button>)\s*<\/header>/,
  (_, wallet) => { GK_WALLET = wallet; return `<header class="top">
    <div class="gk-hc">
      <a class="gk-brand" href="https://gaskiller.xyz/" aria-label="Gas Killer home"><img src="https://gaskiller.xyz/brand/gk-wordmark-transparent.png" alt="Gas Killer" width="200" height="200"></a>
      <div class="gk-right">
        <nav class="gk-nav" aria-label="Resources"><a href="https://gaskiller.xyz/analyzer">Gas Analyzer</a><a href="https://gaskiller.xyz/docs">Docs</a><a href="https://paragraph.com/@gaskiller" target="_blank" rel="noopener">Blog</a><a class="gk-ico" href="https://github.com/gas-killer" target="_blank" rel="noopener" aria-label="GitHub" title="GitHub"><svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 .3a12 12 0 0 0-3.8 23.4c.6.1.8-.3.8-.6v-2c-3.3.7-4-1.6-4-1.6-.6-1.4-1.4-1.8-1.4-1.8-1.1-.8.1-.8.1-.8 1.2.1 1.9 1.3 1.9 1.3 1.1 1.9 2.9 1.3 3.6 1 .1-.8.4-1.3.8-1.6-2.7-.3-5.5-1.3-5.5-6 0-1.3.5-2.4 1.3-3.3-.1-.3-.6-1.6.1-3.3 0 0 1-.3 3.3 1.3a11.5 11.5 0 0 1 6 0c2.3-1.6 3.3-1.3 3.3-1.3.7 1.7.2 3 .1 3.3.8.9 1.3 2 1.3 3.3 0 4.7-2.8 5.7-5.5 6 .4.3.8 1 .8 2.1v3c0 .3.2.7.8.6A12 12 0 0 0 12 .3"/></svg></a><a class="gk-ico" href="https://x.com/gaskiller_" target="_blank" rel="noopener" aria-label="X / Twitter" title="X / Twitter"><svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z"/></svg></a><a class="gk-ico" href="https://t.me/gaskillerfriends" target="_blank" rel="noopener" aria-label="Telegram" title="Telegram"><svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 0a12 12 0 1 0 0 24 12 12 0 0 0 0-24zm5.56 8.24-1.86 8.77c-.14.62-.51.77-1.03.48l-2.85-2.1-1.37 1.32c-.15.15-.28.28-.57.28l.2-2.9 5.28-4.77c.23-.2-.05-.32-.36-.11l-6.52 4.1-2.81-.88c-.61-.19-.62-.61.13-.9l10.99-4.24c.51-.19.96.12.79.95z"/></svg></a></nav>
        <details class="gk-menu"><summary aria-label="Menu"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 12h16"/><path d="M4 6h16"/><path d="M4 18h16"/></svg></summary><div class="gk-menu-list"><a href="https://gaskiller.xyz/analyzer"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m12 14 4-4"/><path d="M3.34 19a10 10 0 1 1 17.32 0"/></svg>Gas Analyzer</a><a href="https://gaskiller.xyz/docs"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 7v14"/><path d="M3 18a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h5a4 4 0 0 1 4 4 4 4 0 0 1 4-4h5a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1h-6a3 3 0 0 0-3 3 3 3 0 0 0-3-3z"/></svg>Docs</a><a href="https://paragraph.com/@gaskiller" target="_blank" rel="noopener"><svg viewBox="-6 -6 93 94" fill="none" stroke="currentColor" stroke-width="10.66" aria-hidden="true"><path d="M6 0V76.13H81" stroke-miterlimit="10"/><path d="M34.41 5.3L6 76.13l70.07-29.17" stroke-linejoin="round"/><path d="M6 76.13 59.03 21.58" stroke-miterlimit="10"/></svg>Blog</a><a href="https://github.com/gas-killer" target="_blank" rel="noopener"><svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 .3a12 12 0 0 0-3.8 23.4c.6.1.8-.3.8-.6v-2c-3.3.7-4-1.6-4-1.6-.6-1.4-1.4-1.8-1.4-1.8-1.1-.8.1-.8.1-.8 1.2.1 1.9 1.3 1.9 1.3 1.1 1.9 2.9 1.3 3.6 1 .1-.8.4-1.3.8-1.6-2.7-.3-5.5-1.3-5.5-6 0-1.3.5-2.4 1.3-3.3-.1-.3-.6-1.6.1-3.3 0 0 1-.3 3.3 1.3a11.5 11.5 0 0 1 6 0c2.3-1.6 3.3-1.3 3.3-1.3.7 1.7.2 3 .1 3.3.8.9 1.3 2 1.3 3.3 0 4.7-2.8 5.7-5.5 6 .4.3.8 1 .8 2.1v3c0 .3.2.7.8.6A12 12 0 0 0 12 .3"/></svg>GitHub</a><a href="https://x.com/gaskiller_" target="_blank" rel="noopener"><svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z"/></svg>X / Twitter</a><a href="https://t.me/gaskillerfriends" target="_blank" rel="noopener"><svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 0a12 12 0 1 0 0 24 12 12 0 0 0 0-24zm5.56 8.24-1.86 8.77c-.14.62-.51.77-1.03.48l-2.85-2.1-1.37 1.32c-.15.15-.28.28-.57.28l.2-2.9 5.28-4.77c.23-.2-.05-.32-.36-.11l-6.52 4.1-2.81-.88c-.61-.19-.62-.61.13-.9l10.99-4.24c.51-.19.96.12.79.95z"/></svg>Telegram</a></div></details>
        <a id="gk-acct" class="gk-signin" href="https://gaskiller.xyz/login?next=/anon">Sign In</a>
      </div>
    </div>
  </header>`; });
patch('hero', /<section class="hero">[\s\S]*?<\/section>/,
  `<section class="hero">
    <div class="hero-top"><p class="eyebrow">Private ETH · settled by Gas Killer</p><span class="gk-chip"><span class="gk-dot"></span>Sepolia testnet</span></div>
    <h1>Private ETH, for less gas</h1>
    <p class="hero-lede">Shield ETH, pay anyone privately, and take out any part. Who you pay and how much stay hidden. Every transaction carries a zero-knowledge proof, and checking it on chain is most of the <strong>640–860k gas</strong> each one costs. Here Gas Killer's operators check it off chain instead, so shields, sends, withdrawals and take-ins all cost <strong>26–38% less</strong>.</p>
    <div class="about-links">
      <button type="button" class="about-btn" data-gk-open="gk-about-private">How does it stay private?</button>
      <button type="button" class="about-btn" data-gk-open="gk-about-gk">What is Gas Killer?</button>
      <a class="about-btn" href="https://cloud.google.com/application/web3/faucet/ethereum/sepolia" target="_blank" rel="noopener">Get Sepolia ETH ↗</a>
      <a class="about-btn" href="https://paragraph.com/@gaskiller/halving-railgun-gas-costs-how-gas-killer-scales-privacy-on-ethereum" target="_blank" rel="noopener">RAILGUN case study ↗</a>
      <a class="about-btn" href="https://anon.wei.limo" target="_blank" rel="noopener">Inspired by anon.wei ↗</a>
    </div>
  </section>`);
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

// ── Gas Killer accounts, as on gaskiller.xyz/life ─────────────────────────────────────────────────────────────────────
// The relay needs a confirmed Gas Killer account: the API asks the site whose session cookie it got, and answers 401
// (signed out) or 403 (email not confirmed). The page then shows the same choices the Game of Life demo does, and the
// action stops there rather than being retried or quietly sent another way.
patch('relay needs an account',
  "      const r = await fetch(keeper + path, { ...init, signal: timeoutSignal(path === '/relay' ? 180_000 : init.method === 'POST' ? 30_000 : 10_000) });\n",
  "      const r = await fetch(keeper + path, { ...init, signal: timeoutSignal(path === '/relay' ? 180_000 : init.method === 'POST' ? 30_000 : 10_000) });\n      if (r.status === 401 || r.status === 403) throw gkAccountNeeded(r.status === 403);\n");
patch('relay error keeps the account prompt',
  "        catch { await sync().catch(() => {}); throw new Error('The relay did not answer, and may still have sent it. Check Activity before sending again.'); }",
  "        catch (e) { if (e.gkAccount) throw e; await sync().catch(() => {}); throw new Error('The relay did not answer, and may still have sent it. Check Activity before sending again.'); }");
patch('wallet chip label', ": S.account ? short(S.account) : 'Sign in');", ": S.account ? short(S.account) : 'Connect wallet');");
patch('account prompt', '<div class="toasts" id="toasts"',
  `<dialog class="sheet gk-about" id="sheet-account" aria-labelledby="account-h">
  <div class="sheet-in">
    <div class="sheet-head"><h2 id="account-h">Sign in to Gas Killer</h2><button class="x" type="button" data-gk-close aria-label="Close">×</button></div>
    <div data-acct="out">
      <p>Shielding, sending, withdrawing and taking in through Gas Killer need a free Gas Killer account, as the Game of Life demo does. Gas Killer's relayer pays the gas for sends, withdrawals and take-ins.</p>
      <a class="btn" href="https://gaskiller.xyz/login?next=/anon">Sign in</a>
      <p class="note">No account yet? <a href="https://gaskiller.xyz/signup?next=/anon">Sign up</a>.</p>
    </div>
    <div data-acct="unverified" hidden>
      <p>Click the link we emailed you to unlock the demo. You can resend it from your dashboard.</p>
      <a class="btn" href="https://gaskiller.xyz/dashboard">Open your dashboard</a>
    </div>
  </div>
</dialog>
<div class="toasts" id="toasts"`);
patch('account line', '    <div class="about-links">\n', '    <p class="gk-account" id="gk-account" hidden></p>\n    <div class="about-links">\n');
patch('account styles', '</style>', `.gk-account { margin: 16px 0 0; padding: 10px 14px; font-size: 14px; color: var(--mute); background: var(--card); border: 1px solid var(--hair-2); border-left: 2px solid var(--accent); border-radius: 8px; }
.gk-account a, #sheet-account .note a { color: var(--accent); }
#sheet-account .btn { text-decoration: none; }
</style>`);
patch('account logic', '<script type="module">\n', `<script type="module">
// ── Gas Killer account (demo): the site's session, read through /anon/api/session ──
// Served at its own root or proxied under gaskiller.xyz/anon, where the site's own /api is not ours. The account
// lives on gaskiller.xyz, so anywhere else (the Vercel URL) is sent there; localhost stays for development.
if (!/^(localhost|127\.0\.0\.1)$/.test(location.hostname) && !(location.hostname === 'gaskiller.xyz' && location.pathname.startsWith('/anon'))) {
  location.replace('https://gaskiller.xyz/anon' + location.hash);
}
const GK_API = location.pathname === '/anon' || location.pathname.startsWith('/anon/') ? '/anon/api' : '/api';
function gkAccountShow(unverified) {
  const d = document.getElementById('sheet-account');
  d.querySelector('[data-acct="out"]').hidden = unverified;
  d.querySelector('[data-acct="unverified"]').hidden = !unverified;
  d.querySelector('#account-h').textContent = unverified ? 'Confirm your email' : 'Sign in to Gas Killer';
  if (!d.open) d.showModal();
}
function gkAccountNeeded(unverified) {
  gkAccountShow(unverified);
  return Object.assign(new Error(unverified ? 'Confirm your email to use the demo.' : 'Sign in to your Gas Killer account to use the demo.'), { gkAccount: true });
}
// The site's avatar for an account (components/account/user-avatar.tsx): a mirrored 5×5 glyph seeded by the user id.
function gkAvatar(link, seed) {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i++) h = Math.imul(h ^ seed.charCodeAt(i), 16777619);
  const next = () => { h ^= h << 13; h ^= h >>> 17; h ^= h << 5; return (h >>> 0) / 4294967296; };
  const hue = Math.floor(next() * 360), cells = [];
  for (let y = 0; y < 5; y++) for (let x = 0; x < 3; x++) if (next() < 0.5) { cells.push([x, y]); if (x !== 4 - x) cells.push([4 - x, y]); }
  link.className = 'gk-avatar'; link.href = 'https://gaskiller.xyz/dashboard'; link.title = 'Dashboard'; link.setAttribute('aria-label', 'Dashboard');
  link.innerHTML = '<svg viewBox="-1 -1 7 7" aria-hidden="true"><rect x="-1" y="-1" width="7" height="7" fill="hsl(' + hue + ' 45% 14%)"/>' +
    cells.map(([x, y]) => '<rect x="' + x + '" y="' + y + '" width="1.02" height="1.02" fill="hsl(' + hue + ' 80% 65%)"/>').join('') + '</svg>';
}
document.addEventListener('click', (e) => { const m = document.querySelector('.gk-menu[open]'); if (m && !m.contains(e.target)) m.open = false; });
fetch(GK_API + '/session').then((r) => r.json().catch(() => ({}))).then((s) => {
  const line = document.getElementById('gk-account'), link = document.getElementById('gk-acct');
  if (s.signedIn) gkAvatar(link, s.id);
  if (s.signedIn && s.verified) return;
  line.hidden = false;
  if (s.signedIn) {
    line.innerHTML = 'Confirm your email to use the demo: click the link we emailed you, or resend it from your <a href="https://gaskiller.xyz/dashboard">dashboard</a>.';
  } else {
    line.innerHTML = 'Using the demo needs a free Gas Killer account, as the Game of Life does. <a href="https://gaskiller.xyz/login?next=/anon">Sign in</a> or <a href="https://gaskiller.xyz/signup?next=/anon">sign up</a>.';
  }
}).catch(() => {});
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
  if (!rc.gk) return html\`<div class="f gk-g"><b class="num">\${gkN(rc.used)}</b> gas, without Gas Killer</div>\`;
  // The comparison needs the relay's estimate from the moment it settled, which this browser keeps for its own payments.
  const direct = GK_GAS[lc(r.tx)]?.direct;
  if (!direct) return html\`<div class="f gk-g">Settled through Gas Killer for <b class="num">\${gkN(rc.used)}</b> gas</div>\`;
  return html\`<div class="f gk-g">Gas Killer <b class="num">\${gkN(rc.used)}</b> gas · without it \${gkN(direct)} · <span class="ok">\${gkLess(rc.used, direct)}% less</span></div>\`;
}
const gkDoneLine = (used, direct) => html\`Gas Killer settled it for <b class="num">\${gkN(used)}</b> gas. Without Gas Killer it would take \${gkN(direct)}: <span class="ok">\${gkLess(used, direct)}% less</span>.\`;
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
  mount(el, html\`<p class="lede">The same transactions, measured on Sepolia on 20 Oct 2026, without Gas Killer and through it. For another privacy app, Gas Killer cut <a href="https://paragraph.com/@gaskiller/halving-railgun-gas-costs-how-gas-killer-scales-privacy-on-ethereum" target="_blank" rel="noopener">RAILGUN</a>'s gas by 40.9% on shields and 53.9% on transacts across 400 real transactions.\${gwei == null ? '' : ' Costs are at Ethereum mainnet’s gas price right now.'} Your own payments show their numbers in Activity.</p>
    <table class="gk-t"><thead><tr><th>Transaction</th><th>Without Gas Killer</th><th>Through Gas Killer</th></tr></thead><tbody>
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
    } catch (e) { if (e.gkAccount) throw e; return null; }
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
    } catch (e) { if (e.gkAccount) throw e; return null; }
    if (r.status === 409 && r.body.stale) return 'stale';
    const p = r.body.payload;
    if (r.status !== 200 || !p) { toast(\`\${r.body.error || 'Gas Killer could not sign this shield'}. Sending it without Gas Killer instead.\`, true); return null; }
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
  'Proved here and signed by Gas Killer, then sent from your wallet on ${c.full}: no fee, you pay less gas than without Gas Killer. Need Sepolia ETH? <a href="https://cloud.google.com/application/web3/faucet/ethereum/sepolia" target="_blank" rel="noopener">Get some free ↗</a>.');
patch('activity reads receipts', '    if (r.ext === undefined || (r.c.chainId === 1', '    gkReceipt(r.c, r.tx);\n    if (r.ext === undefined || (r.c.chainId === 1');
patch('activity shows gas', '${txLink(r.c, r.tx)}</div></li>', '${txLink(r.c, r.tx)}</div>${gkRowGas(r)}</li>');
patch('gas table on start', 'restoreWallet();\nreadRegistry();\n', 'restoreWallet();\nreadRegistry();\ngkPrices();\n');

// ── the Gas Killer look (gaskiller.xyz/life) ────────────────────────────────────────────────────────────────────────────
// Dark only, the site's fonts and tokens, cards with a hard offset shadow, the green accent, and the two-column stage.
// Applied as overrides after anon.wei's own CSS, so its layout rules stay and only the look changes.
patch('wallet in the app card', /<section class="card app" aria-label="Private ETH">/, () => `<section class="card app" aria-label="Private ETH">
      <div class="gk-wallet-row"><span class="gk-wallet-l">Your private wallet</span>${GK_WALLET}</div>`);
patch('dark only', '<html lang="en">', '<html lang="en" data-theme="dark">');
patch('color scheme', '<meta name="color-scheme" content="light dark">', '<meta name="color-scheme" content="dark">');
patch('theme colour', /<meta name="theme-color" content="#E8E0CC"[^>]*>\n<meta name="theme-color" content="#15130E"[^>]*>/,
  '<meta name="theme-color" content="#09090b">');
patch('favicon', /<link rel="icon" href="data:image\/svg\+xml[^"]*">/, '<link rel="icon" href="https://gaskiller.xyz/icon.png">');
patch('fonts and wordmark allowed', "img-src data:; style-src 'unsafe-inline';",
  "img-src data: https://gaskiller.xyz; style-src 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com;");
patch('fonts', '<style>\n', `<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Chakra+Petch:wght@500;600;700&family=JetBrains+Mono:wght@400;500&family=Space+Grotesk:wght@400;500;600;700&display=swap">
<style>
`);
patch('gk look', '</style>', `/* ── Gas Killer look: tokens and fonts from gaskiller.xyz/life ── */
:root {
  --paper: #09090b !important; --card: #111114 !important; --field: #16161b !important; --ink: #f4f4f5 !important;
  --mute: #a1a1aa !important; --hair: #26262c !important; --hair-2: #34343c !important; --chip: #16161b !important;
  --orange: #34d399 !important; --warn: #f97316 !important; --eth: #34d399 !important; --ok: #34d399 !important; --err: #f87171 !important;
  --scrim: rgba(0, 0, 0, .7) !important; --lift: 4px 4px 0 #1b1b21 !important;
  --mono: "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, Consolas, monospace !important;
  --serif: "Chakra Petch", "Space Grotesk", system-ui, sans-serif !important;
  --sans: "Space Grotesk", system-ui, sans-serif; --dim: #71717a; --shadow: #1b1b21; --accent: #34d399; --accent-ink: #052e1f;
  color-scheme: dark !important;
}
html, body { background: #000; }
body { font: 15px/1.55 var(--sans); letter-spacing: 0; background-image: none; -webkit-font-smoothing: antialiased; }
:focus-visible { outline-color: var(--accent); }
.shell { max-width: 1120px; }
a { text-decoration-color: var(--hair-2); }

/* header: gaskiller.xyz's own (sticky, full-bleed, Tailwind's centred container) */
.top { display: block; position: sticky; top: 0; z-index: 9; padding: 0; margin: 0 calc(50% - 50vw);
  background: rgba(0, 0, 0, .7); backdrop-filter: blur(24px); -webkit-backdrop-filter: blur(24px); border-bottom: 1px solid rgba(255, 255, 255, .1); }
.gk-hc { display: flex; align-items: center; justify-content: space-between; height: 64px; margin: 0 auto; padding: 0 16px; width: 100%; }
@media (min-width: 768px) { .gk-hc { padding: 0 32px; } }
@media (min-width: 1400px) { .gk-hc { max-width: 1400px; } } /* the site's container: full width, capped at 1400px */
.gk-brand { display: flex; align-items: center; flex: none; }
.gk-brand img { display: block; height: 40px; width: auto; transition: opacity .15s; }
.gk-brand:hover img { opacity: .8; }
.gk-right { display: flex; align-items: center; gap: 28px; }
.gk-nav { display: flex; align-items: center; gap: 28px; }
.gk-nav a { color: #a1a1aa; text-decoration: none; font: 14px/20px var(--sans); white-space: nowrap; transition: color .15s; }
.gk-nav a:hover { color: #fff; }
.gk-nav .gk-ico svg { display: block; width: 20px; height: 20px; }
.gk-menu { display: none; position: relative; }
.gk-menu summary { list-style: none; cursor: pointer; padding: 6px; border-radius: 999px; color: #a1a1aa; }
.gk-menu summary::-webkit-details-marker { display: none; }
.gk-menu summary svg { display: block; width: 20px; height: 20px; }
.gk-menu[open] summary, .gk-menu summary:hover { color: #fff; }
.gk-menu-list { position: absolute; right: 0; top: calc(100% + 12px); min-width: 176px; padding: 4px; background: #09090b; border: 1px solid rgba(255, 255, 255, .1); border-radius: 6px; box-shadow: 0 10px 30px rgba(0, 0, 0, .5); }
.gk-menu-list a { display: flex; align-items: center; gap: 12px; padding: 6px 8px; border-radius: 4px; color: #e4e4e7; text-decoration: none; font: 14px var(--sans); }
.gk-menu-list a:hover { background: rgba(255, 255, 255, .1); color: #fff; }
.gk-menu-list svg { width: 16px; height: 16px; color: #a1a1aa; flex: none; }
.gk-signin { white-space: nowrap; font: 500 14px/20px var(--sans); color: #000; background: #fff; padding: 6px 16px; border-radius: 999px; text-decoration: none; transition: background .15s; }
.gk-signin:hover { background: #e4e4e7; }
.gk-avatar { display: block; width: 32px; height: 32px; overflow: hidden; border-radius: 999px; box-shadow: 0 0 0 1px rgba(255, 255, 255, .2); transition: box-shadow .15s; }
.gk-avatar:hover { box-shadow: 0 0 0 1px rgba(255, 255, 255, .6); }
.gk-avatar svg { display: block; width: 100%; height: 100%; }
@media (max-width: 767px) { .gk-nav { display: none; } .gk-menu { display: block; } .gk-right { gap: 12px; } }

/* the wallet button, now in the app card */
.gk-wallet-row { display: flex; align-items: center; justify-content: space-between; gap: 12px; margin: 0 0 14px; }
.gk-wallet-l { font: 12px var(--mono); color: var(--dim); text-transform: uppercase; letter-spacing: .08em; }
#wallet { min-height: 36px; padding: 0 14px; border: 1px solid var(--hair-2); border-radius: 999px; background: var(--field); color: var(--ink); font: 500 14px var(--sans); }
#wallet:hover { border-color: var(--accent); }

/* hero */
.hero, .keyed .hero { display: block; padding: 40px 0 28px; max-width: 780px; }
.paying .hero { display: none; }
.hero-top { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 14px; margin: 0 0 12px; }
.hero .eyebrow { margin: 0; font: 13px var(--mono); color: var(--accent); text-transform: uppercase; letter-spacing: .08em; }
.gk-chip { display: inline-flex; align-items: center; gap: 8px; white-space: nowrap; font: 12px var(--mono); color: var(--mute);
  border: 1px solid var(--hair-2); background: var(--paper); padding: 4px 10px; border-radius: 999px; }
.gk-dot { width: 7px; height: 7px; border-radius: 50%; background: var(--accent); box-shadow: 0 0 8px var(--accent); }
.hero h1 { font: 700 clamp(30px, 5vw, 48px)/1.08 var(--serif); letter-spacing: -.01em; margin: 0; }
.hero .hero-lede { color: var(--mute); font-size: 18px; margin: 18px 0 0; max-width: none; }
.hero-lede strong { color: var(--ink); font-weight: 600; }
.about-links { display: flex; flex-wrap: wrap; gap: 10px; margin-top: 18px; }
.about-btn { font: 600 15px var(--sans); color: var(--accent); background: transparent; border: 1px solid #1f5b45; border-radius: 999px;
  padding: 8px 16px; cursor: pointer; text-decoration: none; white-space: nowrap; }
.about-btn:hover { background: rgba(52, 211, 153, .08); border-color: var(--accent); }

/* One chain only: its tab says nothing the testnet chip doesn't. */
#chains { display: none; }

/* stage: the app beside Activity and the device, the gas table below */
main { display: grid; grid-template-columns: minmax(0, 1fr) 360px; gap: 20px; align-items: start; }
main > .card { margin: 0; }
main > .card.app { grid-column: 1; grid-row: 1 / span 2; }
main > [aria-labelledby="activity-h"] { grid-column: 2; grid-row: 1; }
main > [aria-labelledby="device-h"] { grid-column: 2; grid-row: 2; }
main > [aria-labelledby="gk-gas-h"] { grid-column: 1 / -1; grid-row: 3; }
@media (max-width: 900px) { main { grid-template-columns: minmax(0, 1fr); } main > .card { grid-column: 1 !important; grid-row: auto !important; } }

/* cards, headings, controls */
.card { background: var(--card); border: 2px solid var(--hair); border-radius: 10px; box-shadow: 4px 4px 0 var(--shadow); padding: 22px; }
.card.app { border-color: var(--hair-2); box-shadow: 4px 4px 0 var(--shadow); }
.card-h h2, .sheet-head h2 { font: 700 24px/1.1 var(--serif); letter-spacing: -.01em; }
.card-h span, .lbl { font-family: var(--mono); }
.bal .v { font: 500 30px/1.1 var(--mono); }
.bal .v.t, .req-a, .req-to { font-family: var(--serif); font-weight: 700; }
.seg { border: 1px solid var(--hair-2); border-radius: 8px; overflow: hidden; }
.seg button { font-family: var(--sans); font-weight: 500; }
.seg button[aria-selected="true"] { background: var(--accent); color: var(--accent-ink); }
.seg.sub { border-color: var(--hair); }
.seg.sub button[aria-selected="true"] { background: var(--field); color: var(--ink); box-shadow: inset 0 -2px var(--accent); }
.amt, textarea, .gk-login input { background: var(--field); border: 1px solid var(--hair-2); border-radius: 8px; }
.amt:focus-within, textarea:focus, .gk-login input:focus { border-color: var(--accent); outline: none; }
.btn { border: 2px solid #6ee7b7; border-radius: 8px; background: var(--accent); color: var(--accent-ink); font: 700 17px var(--serif);
  box-shadow: 4px 4px 0 #065f46; transition: transform .08s, box-shadow .08s; }
@media (hover: hover) { .btn:hover:not(:disabled) { background: var(--accent); color: var(--accent-ink); transform: translate(-1px, -1px); box-shadow: 5px 5px 0 #065f46; } }
.btn:active:not(:disabled) { transform: translate(2px, 2px); box-shadow: 2px 2px 0 #065f46; }
.btn.ghost { background: transparent; color: var(--ink); border: 1px solid var(--hair-2); box-shadow: none; font: 500 14px var(--sans); }
@media (hover: hover) { .btn.ghost:hover:not(:disabled) { background: transparent; color: var(--accent); border-color: var(--accent); transform: none; box-shadow: none; } }
.opt, .picker button, .addr, .req, .callout, .chip { border-radius: 8px; }
.opt:hover:not(:disabled), .picker button:hover { border-color: var(--accent); }
.opt.main { border-color: #1f5b45; }
.callout { background: var(--field); border-left: 2px solid var(--accent); }
.link:hover, .lbl button:hover, footer a:hover { color: var(--accent); }
dialog.sheet { background: var(--card); border: 2px solid var(--hair-2); border-radius: 12px; box-shadow: 6px 6px 0 var(--shadow); }
.toast { background: var(--card); color: var(--ink); border: 2px solid var(--hair-2); border-radius: 8px; box-shadow: 4px 4px 0 var(--shadow); }
.toast.bad { background: #1f0d10; color: #fecaca; border-color: #7f1d1d; }
.meter { border-radius: 2px; }
.gk-t th { font-family: var(--mono); text-transform: uppercase; letter-spacing: .06em; font-size: 11px; }

/* what happens when you click */
.gk-how { margin-top: 36px; }
.gk-how h2 { font: 700 24px/1.1 var(--serif); margin: 0; }
.gk-how ol { list-style: none; padding: 0; margin: 16px 0 0; display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 16px; }
.gk-how li { padding: 18px; margin: 0; }
.gk-how .n { font: 13px var(--mono); color: var(--accent); }
.gk-how h3 { font: 700 18px/1.2 var(--serif); margin: 6px 0 8px; }
.gk-how p { color: var(--mute); font-size: 14px; margin: 0; }
.gk-how code, .gk-about code { font: .88em var(--mono); background: var(--field); border: 1px solid var(--hair); padding: .05em .35em; border-radius: 4px; }
@media (max-width: 900px) { .gk-how ol { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
@media (max-width: 560px) { .gk-how ol { grid-template-columns: 1fr; } .hero .hero-lede { font-size: 16px; } .hero { padding-top: 24px; } }

/* "What is…" dialogs */
dialog.gk-about { width: min(640px, calc(100vw - 32px)); }
.gk-about h2 { font: 700 22px/1.15 var(--serif); margin: 0; }
.gk-about h3 { font: 700 17px var(--serif); margin: 22px 0 6px; color: var(--accent); }
.gk-about p, .gk-about li { color: var(--mute); font-size: 15px; }
.gk-about p { margin: 12px 0; }
.gk-about strong { color: var(--ink); font-weight: 600; }
.gk-about ul { padding-left: 20px; margin: 8px 0; }
.gk-about li { margin-bottom: 6px; }
.gk-about .dialog-actions { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: 12px; margin-top: 18px; }
.gk-about .dialog-links { display: inline-flex; flex-wrap: wrap; gap: 14px; }
.gk-about .dialog-links a { color: var(--accent); text-decoration: none; font-weight: 500; }
.gk-about .dialog-links a:hover { text-decoration: underline; }
footer { color: var(--dim); border-top-color: var(--hair); }
</style>`);
patch('what happens when you click', '  </main>\n', `  </main>

  <section class="gk-how" aria-labelledby="gk-how-h">
    <h2 id="gk-how-h">What happens when you click</h2>
    <ol>
      <li class="card"><span class="n">01</span><h3>Prove</h3><p>Your browser proves the payment with Tacit's ceremony key: that you own the notes you spend and that the amounts add up. Your key never leaves this tab.</p></li>
      <li class="card"><span class="n">02</span><h3>Request</h3><p>The demo asks the Gas Killer router to run the pool's <code>transact()</code> on that proof. A take-in runs the router's sweep instead, which also opens your deposit box.</p></li>
      <li class="card"><span class="n">03</span><h3>Check off chain</h3><p>Gas Killer's operators each run the real contract code, proof check included, against Sepolia state, and sign the storage diff it produces.</p></li>
      <li class="card"><span class="n">04</span><h3>Verify and write</h3><p>One <code>verifyAndUpdate</code> checks the operators' quorum signature and writes the diff: new notes, spent markers and the new root. The proof's pairing check never runs on chain.</p></li>
    </ol>
  </section>
`);
patch('about dialogs', '<div class="toasts" id="toasts"', `<dialog class="sheet gk-about" id="gk-about-private" aria-labelledby="gk-about-private-h">
  <div class="sheet-in">
    <div class="sheet-head"><h2 id="gk-about-private-h">How does it stay private?</h2><button class="x" type="button" data-gk-close aria-label="Close">×</button></div>
    <p>You shield ETH into a pool, and it becomes notes that only your key can open. You can pay anyone else in the pool, or take ETH back out to any address, and nothing on chain links the two ends.</p>
    <h3>The proof</h3>
    <p>Every transaction carries a zero-knowledge proof, made in your browser, that you own the notes you spend and that the amounts add up. The pool records new notes and spent-note markers, never who paid whom or how much. Your key never leaves this tab.</p>
    <h3>What Gas Killer sees</h3>
    <p>The same transaction that would otherwise go on chain: the proof and its public inputs. No keys, no note contents, nothing the chain wouldn't show. Its operators check the proof and sign what the pool should write, and the pool writes exactly that.</p>
    <h3>What shows on chain</h3>
    <p>Shielding shows the wallet and amount going in, and withdrawing shows the address and amount coming out, as with any private pool. Private payments between notes show neither.</p>
    <div class="dialog-actions">
      <span class="dialog-links"><a href="https://anon.wei.limo" target="_blank" rel="noopener">Inspired by anon.wei ↗</a></span>
      <button class="btn ghost sm" type="button" data-gk-close>Close</button>
    </div>
  </div>
</dialog>
<dialog class="sheet gk-about" id="gk-about-gk" aria-labelledby="gk-about-gk-h">
  <div class="sheet-in">
    <div class="sheet-head"><h2 id="gk-about-gk-h">What is Gas Killer?</h2><button class="x" type="button" data-gk-close aria-label="Close">×</button></div>
    <p>Gas Killer makes smart contracts cheaper to run without rewriting them. Gas Killer's operators simulate a transaction off chain and write back only the storage changes it produces. On chain, the contract checks one aggregate signature from the operators and applies those changes, so heavy computation turns into a single signature check.</p>
    <h3>On this pool</h3>
    <p>The heavy part of every Tacit transaction is checking its zero-knowledge proof, about 254k gas of pairing math. Gas Killer's operators run that check off chain, so a shield, send, withdrawal or take-in costs <strong>26–38% less</strong>. The pool gained one import and one modifier; its proofs, notes and wallet are Tacit's own.</p>
    <h3>Why teams use it</h3>
    <ul>
      <li><strong>One line of Solidity.</strong> Inherit the Gas Killer SDK and mark the expensive function. No new language, no rewrite.</li>
      <li><strong>Verifiable.</strong> Results are signed by the operator quorum and checked on chain. Operators who return wrong outputs are rejected and slashed.</li>
      <li><strong>Never a bottleneck.</strong> If the network is unavailable, the same transaction still runs on chain as normal.</li>
      <li><strong>Past the gas limit.</strong> Computation that doesn't fit in a transaction or a block can still settle on chain.</li>
    </ul>
    <h3>Other privacy apps</h3>
    <p>Proof checks are what make private payments expensive, and that's the part Gas Killer takes off chain. Against 400 historical RAILGUN transactions, Gas Killer saved <strong>40.9% on shields</strong> and <strong>53.9% on transacts</strong>. <a href="https://paragraph.com/@gaskiller/halving-railgun-gas-costs-how-gas-killer-scales-privacy-on-ethereum" target="_blank" rel="noopener">Read the case study ↗</a></p>
    <div class="dialog-actions">
      <span class="dialog-links"><a href="https://gaskiller.xyz/docs">Read the docs →</a><a href="https://gaskiller.xyz/life">Game of Life demo →</a></span>
      <button class="btn ghost sm" type="button" data-gk-close>Close</button>
    </div>
  </div>
</dialog>
<div class="toasts" id="toasts"`);
patch('about dialogs open', '<script type="module">\n', `<script type="module">
// ── "What is…" dialogs (Gas Killer demo) ──
document.addEventListener('click', (e) => {
  const open = e.target.closest?.('[data-gk-open]');
  if (open) return document.getElementById(open.dataset.gkOpen)?.showModal();
  if (e.target.closest?.('[data-gk-close]')) return e.target.closest('dialog')?.close();
  if (e.target.matches?.('dialog.gk-about')) e.target.close(); // a click on the backdrop
});
`);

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
