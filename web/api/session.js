// GET /api/session → 200 { signedIn: true, verified, id } for a Gas Killer account, 401 { signedIn: false } otherwise.
// `cookie` says whether a gaskiller.xyz session cookie arrived at all (it does only through gaskiller.xyz/anon).

import { json, accountOf } from './_lib.js';

export async function GET(request) {
  const a = await accountOf(request);
  if (a) return json(200, { signedIn: true, verified: a.verified, id: a.id });
  return json(401, { signedIn: false, cookie: /better-auth\.session_token=/.test(request.headers.get('cookie') ?? '') });
}
