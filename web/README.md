# web: the demo site

anon.wei's page ([ERC8244/dapps](https://github.com/ERC8244/dapps) `tacit-pay/dapp/page.html` @ `31b8c47`, MIT) pointed
at the Gas Killer fork of Tacit's pool on Sepolia, plus the API that settles for it. Set up like life.gaskiller.xyz: an
Gas Killer account (gaskiller.xyz's own sign-in), and a server-side relayer that pays the gas. Served at gaskiller.xyz/anon, which proxies this app.

```
browser                                   api (Vercel functions)                 chain / Gas Killer
───────                                   ──────────────────────                 ──────────────────
Gas Killer account (gaskiller.xyz session) ▶ /api/session  (asks gaskiller.xyz whose session it is)
wallet signature → demo key (in the tab)
shield: proved here ─────────────────────▶ /api/relay/deposit
                                            simulates, POST /tasks with the ETH ▶ Gas Killer operators sign diff + value
         the user's wallet sends verifyAndUpdate with that ETH ──────────────▶ pool
take in: proved here ────────────────────▶ /api/relay/sweep
                                            POST /tasks to the router ──────────▶ operators sign a nested tree
                                            sends verifyAndUpdateTree ──────────▶ router (box) + pool
send / withdraw: proved here ────────────▶ /api/relay/relay
                                            checks session, relayer, no ETH in
                                            simulates ──────────────────────────▶ Sepolia
                                            POST /tasks, GET /tasks/:id ────────▶ Gas Killer operators sign the diff
                                            sends verifyAndUpdate, waits ───────▶ pool
```

The relay half of Tacit's keeper protocol is all the page needs (`GET /api/relay/quote`, `POST /api/relay/relay`); it
falls back by itself where the other keeper routes are absent. The proof binds recipient, amount, relayer and fee, so the
API can refuse a payment but cannot change one, and it never sees the user's key.

## What the build changes

`npm run page` (node build.mjs) writes `public/index.html` from `upstream/page.html` with named patches, each applied by exact match
(the build fails if upstream moved), then re-pins the page's script in its Content-Security-Policy. Among them:

- Sepolia only, with this repo's pool, router and verifier; the relay is `/api/relay`, pinned to our relayer, fee 0.
- **A demo identity message.** anon.wei's sign-in message is the same in every Tacit app, so the key it opens controls
  the user's real Tacit balances. The demo signs a different message, so its keys can never touch real funds.
- Names (.wei, .eth) are still read on Ethereum mainnet; the mainnet node registry read is off.
- Gas Killer copy and look (gaskiller.xyz/life's), and a credit line: inspired by anon.wei, whose page this is (MIT).
- **Gas Killer accounts.** The relay routes need a confirmed gaskiller.xyz account, as the Game of Life demo does:
  `_lib.js` forwards the site's Better Auth cookie to `gaskiller.xyz/api/auth/get-session` and answers 401 (signed
  out) or 403 (email not confirmed). The page then offers Sign in / Sign up / dashboard links back to `/anon`. The
  cookie only arrives through `gaskiller.xyz/anon`, so the Vercel URL sends visitors there. Nothing about the account
  is stored or logged here. Locally, `DEV_ACCOUNT=1` in `.env` stands in for a signed-in account.
- **Shields through Gas Killer.** The page posts a proven shield to `POST /api/relay/deposit`, which has the operators
  sign it with the deposit's ETH as the task's value and returns the signed `verifyAndUpdate`. The user's wallet sends
  it with exactly that ETH. If Gas Killer can't sign it, the shield goes straight to the pool as before.
- **Take-ins through Gas Killer.** `POST /api/relay/sweep` has the operators sign a proven receive-box sweep as a nested
  tree (the router's frame runs the box, the pool's is the deposit) and the relayer sends it, so the owner pays no gas
  and no fee. If Gas Killer can't settle it, the page sends the sweep from the wallet as before.
- **Gas, compared.** The relay replies with the gas a settlement used and its estimate for the same transaction sent
  straight to the pool; the page shows both when a payment lands and in Activity. A "Gas per transaction" card lists
  each kind of transaction, measured by `npm run e2e` (update `GK_REF` in build.mjs after a new run), priced at
  mainnet's gas price and Chainlink's ETH/USD read live.

It also writes `api/_config.js`. Both outputs are committed, so the deployed site needs no build step.

## Run locally

```bash
npm install
cp .env.example .env      # GK_API_KEY, RELAYER_PRIVATE_KEY, RELAYER_ADDRESS, DEV_ACCOUNT=1 (local only)
npm run dev               # http://localhost:5190
```

Without a wallet extension, set `DEV_WALLET_KEY` (a throwaway Sepolia key) and paste `dev/wallet.js` into the console:
the page then finds a test wallet. Both exist only in `dev.mjs`, never in the deployed site.

## Deploy (Vercel)

Project root `web/`, no build command, output `public/`. Environment: `GK_API_KEY`, `RELAYER_PRIVATE_KEY`,
`SEPOLIA_RPC_URL`, optionally `GK_SITE_URL` (default https://gaskiller.xyz), and Upstash (`UPSTASH_REDIS_REST_URL`/`TOKEN`) so the rate
limits and the one-at-a-time settlement lock hold across function instances.
