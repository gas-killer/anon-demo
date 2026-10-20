// Shared by the API routes: sessions, rate limits, the newsletter, the Gas Killer router, and a run lock.
// Vercel does not route files that start with an underscore.

import { createHmac, timingSafeEqual } from 'node:crypto';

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

/* ------------------------------------------------------------------ sessions */

const COOKIE = 'gk_session';
const SESSION_DAYS = 30;
const b64u = (b) => Buffer.from(b).toString('base64url');
const sign = (payload) => b64u(createHmac('sha256', env('SESSION_SECRET')).update(payload).digest());

export function sessionCookie(email, secure) {
  const payload = b64u(JSON.stringify({ e: email, x: Date.now() + SESSION_DAYS * 86_400_000 }));
  const value = `${payload}.${sign(payload)}`;
  return `${COOKIE}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSION_DAYS * 86_400}${secure ? '; Secure' : ''}`;
}

/** The signed-in email, or null. */
export function sessionOf(request) {
  const raw = (request.headers.get('cookie') ?? '').split(/;\s*/).find((c) => c.startsWith(`${COOKIE}=`))?.slice(COOKIE.length + 1);
  if (!raw) return null;
  const [payload, mac] = raw.split('.');
  if (!payload || !mac) return null;
  const want = Buffer.from(sign(payload)), got = Buffer.from(mac);
  if (want.length !== got.length || !timingSafeEqual(want, got)) return null;
  try {
    const { e, x } = JSON.parse(Buffer.from(payload, 'base64url').toString());
    return typeof e === 'string' && x > Date.now() ? e : null;
  } catch {
    return null;
  }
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

/* ------------------------------------------------------------------ newsletter (Paragraph), as on life.gaskiller.xyz */

export async function subscribe(email) {
  const key = process.env.PARAGRAPH_API_KEY;
  if (!key) return console.warn('PARAGRAPH_API_KEY is not set; not subscribing', email.replace(/(.).*@/, '$1…@'));
  const res = await fetch('https://public.api.paragraph.com/api/v1/subscribers', {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ email }),
  });
  if (res.ok) return;
  const text = await res.text();
  if (res.status === 400 && /invalid/i.test(text) && !/exist|already/i.test(text)) {
    throw new HttpError(400, 'INVALID_EMAIL', 'That email address was rejected. Check it and try again.');
  }
  if (!/exist|already/i.test(text)) console.warn('paragraph subscribe failed', res.status, text.slice(0, 300));
}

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
