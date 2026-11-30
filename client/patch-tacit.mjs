// Patches Tacit's client library (lib/tacit, fetched by setup.sh) for this fork's router. Run by setup.sh; safe to
// run again. Every patch is applied by exact match, so an upstream change fails here instead of deriving wrong
// addresses.
//
// Box templates: Tacit's router creates one box template, at its nonce 1, and every box clones it, so the client
// derives any box from the router address alone. This fork's router has two: receive boxes clone their own template,
// so the call policy can tell them from every other box by code hash, and deposit boxes, wrap boxes and call escrows
// clone the other. The client can't derive both from the router address, so it takes them from the deployment
// (deployments/<chainid>.json `receiveBoxImpl` and `boxImpl`) through useBoxTemplates(router, { receive, other }).
// A router with no templates set derives as upstream only if it is Tacit's canonical router; any other throws.
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const MARK = '// Gas Killer fork (client/patch-tacit.mjs)';

function patchFile(path, patches) {
  const file = root + path;
  let src = readFileSync(file, 'utf8');
  if (src.includes(MARK)) return console.log(`${path}: already patched`);
  for (const [name, from, to] of patches) {
    const n = src.split(from).length - 1;
    if (n !== 1) throw new Error(`patch-tacit: ${path} "${name}": expected 1 match, found ${n}`);
    src = src.split(from).join(to);
  }
  writeFileSync(file, src);
  console.log(`${path}: patched`);
}

patchFile('lib/tacit/dapp/evm-pool-gateway.js', [
  ['box templates',
    `// The router's box clone (implementation at the router's nonce 1) at \`salt\`.
function boxAddress(router, salt) {
  const r = addrWord(router).slice(12);
  const impl = keccak_256(concatBytes(Uint8Array.of(0xd6, 0x94), r, Uint8Array.of(0x01))).slice(12);
`,
    `${MARK}: a router's two box templates, \`receive\` for receive boxes and \`other\` for every other
// box, as its receiveBoxImpl() and boxImpl() return them. Tacit's canonical router has one, at its nonce 1.
const BOX_TEMPLATES = new Map();
export function useBoxTemplates(router, { receive, other }) {
  for (const a of [router, receive, other]) if (!/^0x[0-9a-fA-F]{40}$/.test(String(a))) throw new Error(\`evm-pool-gateway: bad address \${a}\`);
  BOX_TEMPLATES.set(router.toLowerCase(), { receive: toBytes(receive), other: toBytes(other) });
}
function boxTemplate(router, kind) {
  const t = BOX_TEMPLATES.get(String(router).toLowerCase());
  if (t) return t[kind];
  if (String(router).toLowerCase() !== EVM_POOL_ROUTER.toLowerCase()) throw new Error(\`evm-pool-gateway: no box templates for router \${router}; call useBoxTemplates\`);
  return keccak_256(concatBytes(Uint8Array.of(0xd6, 0x94), addrWord(router).slice(12), Uint8Array.of(0x01))).slice(12);
}
// The router's clone of its \`kind\` box template at \`salt\`.
function boxAddress(router, kind, salt) {
  const r = addrWord(router).slice(12);
  const impl = boxTemplate(router, kind);
`],
  ['receive boxes clone the receive template',
    'return boxAddress(router, keccak_256(concatBytes(RECEIVE_TAG,',
    "return boxAddress(router, 'receive', keccak_256(concatBytes(RECEIVE_TAG,"],
  ['call escrows clone the other template',
    "return boxAddress(router, keccak_256(abiEncode(['bytes32', CALL_INTENT],",
    "return boxAddress(router, 'other', keccak_256(abiEncode(['bytes32', CALL_INTENT],"],
]);
