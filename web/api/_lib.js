// Shared by the API routes: Gas Killer accounts, rate limits, the Gas Killer router, and a run lock.
// Vercel does not route files that start with an underscore.

export class HttpError extends Error {
  constructor(status, code, message, extra = {}) {
    super(message);
    this.status = status;
    this.code = code;
    this.extra = extra;
  }
}

export const json = (status, body, headers = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...headers } });

export const fail = (err) => {
  if (err instanceof HttpError) return json(err.status, { code: err.code, error: err.message, ...err.extra });
  console.error(err);
  return json(500, { code: 'INTERNAL', error: 'Something went wrong. Try again.' });
};

export const env = (k, d) => {
  const v = process.env[k] ?? d;
  if (v === undefined) throw new Error(`${k} is not set`);
  return v;
};

export const clientIp = (request) => (request.headers.get('x-forwarded-for') ?? 'unknown').split(',')[0].trim();

/* ------------------------------------------------------------------ Gas Killer accounts */

// The demo runs at gaskiller.xyz/anon, so the browser sends the site's Better Auth session cookie with every API call.
// The site says whose session it is, as its own Game of Life API does. Nothing about the account is stored here.
const SITE = () => env('GK_SITE_URL', 'https://gaskiller.xyz');

/** The signed-in Gas Killer account ({ id, verified }), or null. */
export async function accountOf(request) {
  if (process.env.DEV_ACCOUNT) return { id: 'dev', verified: true }; // dev.mjs only: there is no site session on localhost
  const cookie = request.headers.get('cookie');
  if (!cookie || !/better-auth\.session_token=/.test(cookie)) return null;
  const res = await fetch(`${SITE()}/api/auth/get-session?disableCookieCache=true`, { headers: { cookie } }).catch(() => null);
  if (!res?.ok) return null;
  const s = await res.json().catch(() => null);
  return s?.user?.id ? { id: String(s.user.id), verified: !!s.user.emailVerified } : null;
}

/** A confirmed account, as the Game of Life demo requires: 401 signed out, 403 until the email is confirmed. */
export async function requireAccount(request) {
  const a = await accountOf(request);
  if (!a) throw new HttpError(401, 'UNAUTHENTICATED', 'Sign in to your Gas Killer account to use the demo.');
  if (!a.verified) throw new HttpError(403, 'UNVERIFIED', 'Confirm your email to use the demo.');
  return a;
}

/* ------------------------------------------------------------------ rate limits and the lock (Upstash when configured) */

function redisConfig() {
  const url = process.env.UPSTASH_REDIS_REST_URL ?? process.env.KV_REST_API_URL;
  const token = process.env.UPSTASH_REDIS_REST_TOKEN ?? process.env.KV_REST_API_TOKEN;
  return url && token ? { url, token } : null;
}
async function redis(commands) {
  const r = redisConfig();
  const res = await fetch(`${r.url}/pipeline`, { method: 'POST', headers: { Authorization: `Bearer ${r.token}` }, body: JSON.stringify(commands) });
  return res.json();
}

const memory = new Map();
export async function rateLimit(key, limit, message) {
  let count;
  if (redisConfig()) {
    const [{ result }] = await redis([['INCR', `tgk:rl:${key}`], ['EXPIRE', `tgk:rl:${key}`, '3600', 'NX']]);
    count = result;
  } else {
    const now = Date.now(), e = memory.get(key);
    if (!e || e.resetAt < now) memory.set(key, { count: 1, resetAt: now + 3_600_000 });
    else e.count++;
    count = memory.get(key).count;
  }
  if (count > limit) throw new HttpError(429, 'RATE_LIMITED', message);
}

// Settlements must land one after another: each diff is computed against the pool the previous one left.
const LOCK_WAIT_MS = 90_000, LOCK_TTL_MS = 170_000;
let localChain = Promise.resolve();
export async function withLock(fn) {
  if (redisConfig()) {
    const token = crypto.randomUUID(), deadline = Date.now() + LOCK_WAIT_MS;
    for (;;) {
      const [{ result }] = await redis([['SET', 'tgk:lock', token, 'NX', 'PX', String(LOCK_TTL_MS)]]);
      if (result === 'OK') break;
      if (Date.now() > deadline) throw new HttpError(429, 'BUSY', 'Lots of payments are settling right now. Try again in a moment.');
      await sleep(1000);
    }
    try {
      return await fn();
    } finally {
      await redis([['EVAL', "if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('DEL', KEYS[1]) else return 0 end", '1', 'tgk:lock', token]]).catch(() => {});
    }
  }
  const prev = localChain;
  let release;
  localChain = new Promise((r) => (release = r));
  try {
    let timer;
    await Promise.race([prev, new Promise((_, rej) => (timer = setTimeout(() => rej(new HttpError(429, 'BUSY', 'Lots of payments are settling right now. Try again in a moment.')), LOCK_WAIT_MS)))]).finally(() => clearTimeout(timer));
    return await fn();
  } finally {
    release();
  }
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* ------------------------------------------------------------------ Gas Killer router */

async function gk(path, init = {}) {
  return fetch(`${env('GK_ROUTER_URL', 'https://testnet.gaskiller.xyz')}${path}`, {
    ...init,
    headers: { Authorization: `Bearer ${env('GK_API_KEY')}`, 'Content-Type': 'application/json', 'User-Agent': 'tacit-gk-demo/0.1', ...(init.headers ?? {}) },
  });
}

export async function gkSubmit({ target, data, from, blockHeight, value = 0n }) {
  const body = JSON.stringify({
    body: { target_address: target, call_data: Array.from(Buffer.from(data.slice(2), 'hex')), transition_index: 'auto', from_address: from, value: '0x' + BigInt(value).toString(16), block_height: blockHeight },
  });
  for (let attempt = 0; ; attempt++) {
    const res = await gk('/tasks', { method: 'POST', body });
    if (res.ok) return (await res.json()).task_id;
    const text = await res.text();
    if (res.status === 400 && /ahead of current chain height/i.test(text) && attempt < 10) { await sleep(1500); continue; }
    if (res.status === 429 || res.status === 503) throw new HttpError(429, 'BUSY', "Gas Killer's queue is full right now. Try again in a minute.");
    if (res.status === 400) throw new HttpError(502, 'GK_REFUSED', `Gas Killer refused the task: ${text.slice(0, 200)}`);
    throw new Error(`POST /tasks ${res.status}: ${text.slice(0, 300)}`);
  }
}

export async function gkWait(taskId, ms = 90_000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    const res = await gk(`/tasks/${taskId}`);
    if (res.status === 409) return { status: 'expired', error: 'payload expired' };
    if (!res.ok) throw new Error(`GET /tasks/${taskId} ${res.status}: ${(await res.text()).slice(0, 300)}`);
    const task = await res.json();
    if (['ready', 'failed', 'expired'].includes(task.status)) return task;
    await sleep(1200);
  }
  throw new HttpError(504, 'TIMEOUT', "Gas Killer's operators took too long to sign. Try again.");
}
