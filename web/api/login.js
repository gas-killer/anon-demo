// POST /api/login  { email } → sets the session cookie that /api/relay requires. Adds the email to the Gas Killer
// newsletter, as life.gaskiller.xyz does.

import { HttpError, json, fail, rateLimit, subscribe, sessionCookie, clientIp } from './_lib.js';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

export async function POST(request) {
  try {
    const { email } = await request.json().catch(() => ({}));
    if (typeof email !== 'string' || email.length > 254 || !EMAIL_RE.test(email.trim())) {
      throw new HttpError(400, 'INVALID_EMAIL', 'Enter a valid email address.');
    }
    const normalized = email.trim().toLowerCase();
    await rateLimit(`login-ip:${clientIp(request)}`, 10, 'Too many sign-ins from here this hour. Try again later.');
    await subscribe(normalized);
    const secure = new URL(request.url).protocol === 'https:' || request.headers.get('x-forwarded-proto') === 'https';
    return json(200, { ok: true }, { 'Set-Cookie': sessionCookie(normalized, secure) });
  } catch (err) {
    return fail(err);
  }
}
