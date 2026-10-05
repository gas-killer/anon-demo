// GET /api/session → 200 when signed in, 401 otherwise.

import { json, sessionOf } from './_lib.js';

export async function GET(request) {
  const email = sessionOf(request);
  return email ? json(200, { signedIn: true }) : json(401, { signedIn: false });
}
