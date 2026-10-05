// Local server with Vercel's layout: public/ as static files, api/**/*.js as Web Request handlers. Reads .env.
//   node dev.mjs [port]

import { createServer } from 'node:http';
import { readFileSync, existsSync, statSync } from 'node:fs';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = fileURLToPath(new URL('.', import.meta.url));
if (existsSync(join(root, '.env'))) {
  for (const l of readFileSync(join(root, '.env'), 'utf8').split(/\r?\n/)) {
    const m = /^([A-Z0-9_]+)=(.*)$/.exec(l);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2];
  }
}
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml' };
const port = Number(process.argv[2] || 5190);

createServer(async (req, res) => {
  const url = new URL(req.url, `http://localhost:${port}`);
  try {
    // Dev only (never deployed): a test wallet for browsers without one. The page gets an EIP-1193 provider from
    // /dev/wallet.js (injected by hand, e.g. from the browser console), which forwards requests here; this signs with
    // DEV_WALLET_KEY, a throwaway Sepolia key.
    if (url.pathname === '/dev/wallet' && req.method === 'POST' && process.env.DEV_WALLET_KEY) {
      const chunks = [];
      for await (const c of req) chunks.push(c);
      const { method, params = [] } = JSON.parse(Buffer.concat(chunks).toString());
      const out = await devWallet(method, params).then((result) => ({ result }), (e) => ({ error: { code: e.code ?? -32000, message: String(e.shortMessage ?? e.message ?? e) } }));
      console.log(`dev wallet ${method} → ${out.error ? 'error ' + out.error.message.split('\n')[0] : 'ok'}`);
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify(out));
    }
    if (url.pathname.startsWith('/api/')) {
      const file = join(root, normalize(url.pathname).replace(/^[\/]+/, '') + '.js');
      if (!file.startsWith(join(root, 'api')) || /[\/]_/.test(file.slice(join(root, 'api').length)) || !existsSync(file)) {
        res.writeHead(404, { 'content-type': 'application/json' });
        return res.end('{"error":"not found"}');
      }
      const mod = await import(pathToFileURL(file).href + `?t=${statSync(file).mtimeMs}`);
      const handler = mod[req.method];
      if (!handler) { res.writeHead(405); return res.end(); }
      const chunks = [];
      for await (const c of req) chunks.push(c);
      const response = await handler(new Request(url, { method: req.method, headers: req.headers, body: chunks.length ? Buffer.concat(chunks) : undefined }));
      res.statusCode = response.status;
      response.headers.forEach((v, k) => res.setHeader(k, v));
      const out = Buffer.from(await response.arrayBuffer());
      console.log(`${req.method} ${url.pathname} → ${response.status}`);
      return res.end(out);
    }
    const path = join(root, 'public', url.pathname === '/' ? 'index.html' : normalize(url.pathname));
    if (!path.startsWith(join(root, 'public')) || !existsSync(path) || statSync(path).isDirectory()) { res.writeHead(404); return res.end('not found'); }
    res.writeHead(200, { 'content-type': TYPES[extname(path)] || 'application/octet-stream' });
    res.end(readFileSync(path));
  } catch (err) {
    console.error(err);
    res.writeHead(500, { 'content-type': 'application/json' });
    res.end('{"error":"local server error"}');
  }
}).listen(port, () => console.log(`http://localhost:${port}`));

let dev = null;
async function devWallet(method, params) {
  if (!dev) {
    const { createPublicClient, createWalletClient, http } = await import('viem');
    const { privateKeyToAccount } = await import('viem/accounts');
    const { sepolia } = await import('viem/chains');
    const account = privateKeyToAccount(process.env.DEV_WALLET_KEY);
    const transport = http(process.env.SEPOLIA_RPC_URL || 'https://ethereum-sepolia-rpc.publicnode.com');
    dev = { account, pub: createPublicClient({ chain: sepolia, transport }), wallet: createWalletClient({ account, chain: sepolia, transport }) };
  }
  const { account, pub, wallet } = dev;
  switch (method) {
    case 'eth_requestAccounts':
    case 'eth_accounts': return [account.address];
    case 'eth_chainId': return '0xaa36a7';
    case 'net_version': return '11155111';
    case 'wallet_switchEthereumChain':
    case 'wallet_addEthereumChain':
      if (BigInt(params[0]?.chainId ?? 0) !== 11155111n) throw Object.assign(new Error('the dev wallet is on Sepolia only'), { code: 4902 });
      return null;
    case 'wallet_requestPermissions': return [{ parentCapability: 'eth_accounts' }];
    case 'personal_sign': return account.signMessage({ message: { raw: params[0] } });
    case 'eth_sendTransaction': {
      const t = params[0];
      return wallet.sendTransaction({ to: t.to, data: t.data, value: t.value ? BigInt(t.value) : 0n, ...(t.gas ? { gas: BigInt(t.gas) } : {}) });
    }
    default: return pub.request({ method, params });
  }
}
