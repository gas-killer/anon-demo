// GET /api/relay/quote: the relay's terms, in the shape Tacit's keeper serves (the page checks chain, pool, relayer and
// fee before it proves). Gas Killer pays the gas in this demo, so the fee is zero.

import { json } from '../_lib.js';
import { CHAIN_ID, POOL, RELAYER } from '../_config.js';

export async function GET() {
  return json(200, { chainId: CHAIN_ID, pool: POOL, relayer: RELAYER, fee: '0', via: 'gas-killer' });
}
