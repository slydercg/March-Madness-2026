# Hosting on Cloudflare

Goal: run Squares Pool on Cloudflare like our other apps. Domain, DNS, TLS, web app, API
and database all live in one Cloudflare account.

## Domain: playsquarespool.com
- **Registrar:** register it with **Cloudflare Registrar**. It charges the registry's price with no markup, and DNS, TLS and the domain end up in one place.
- **Buying it:** new registrations happen in the dashboard (Domain Registration → Register Domains). Our tooling here can't buy through Cloudflare, and I haven't bought it anywhere.
- **Hostnames:**

| Hostname | Serves |
|---|---|
| `playsquarespool.com` | Web app, API and share links |
| `www` | Redirects to the apex |
| `ads.playsquarespool.com` | Reserved for the sandboxed ad frame (see MONETIZATION.md) |

- **Passkeys:** passkeys are tied to this domain (`WEBAUTHN_RP_ID=playsquarespool.com`). Pick the final domain before real users register passkeys; changing it later invalidates them.

## Architecture: one Worker plus one SQLite Durable Object (built)

```
playsquarespool.com ──► Worker  worker/src/index.js
                          ├─ /api/*, /healthz, /.well-known/* ──► Durable Object "PoolDB"
                          │     runs the same Express app as server/, on Durable Object SQLite
                          └─ everything else ──► Workers static assets (web/), plus the CSP
                                and security headers from server/src/security/headers.js
```

Why a Durable Object rather than D1:
- **Transactions:** our board rules (1–2 admins, an admin keeps at least one board, unique names) are check-then-write transactions. D1 only offers atomic *batches*. A SQLite-backed Durable Object keeps **synchronous SQL with real transactions** (`ctx.storage.transactionSync`), the same model as the `node:sqlite` code.
- **Capacity:** one Durable Object easily handles this app's load. Boards are tiny, and score feeds are cached in the object's memory.
- **Backups:** Durable Object SQLite has point-in-time recovery (30 days).

### How the port works
The routes and services were not rewritten. The Worker runs the existing Express app inside the Durable Object through Cloudflare's Node HTTP compatibility (`handleAsNodeRequest` from `cloudflare:node`), so Node and Cloudflare share one code path.

| Piece | Node (local dev, tests) | Cloudflare |
|---|---|---|
| Database | `node:sqlite` file (`server/src/db.js`) | `worker/src/do-sqlite.js`: the same `prepare().get/all/run` and `exec` API over `ctx.storage.sql` |
| Schema | `server/src/schema.js` migrations, version in `PRAGMA user_version` | Same migrations; version in a `_schema` table, because DO SQL has no `user_version` |
| Transactions | `BEGIN IMMEDIATE` … `COMMIT` | `ctx.storage.transactionSync` (DO SQL rejects `BEGIN`); `tx()` picks one |
| Static client + headers | `express.static` + helmet | Workers Assets; the Worker adds the same CSP from `security/headers.js` |
| Client IP for rate limits | `trust proxy` | `CF-Connecting-IP`, which the edge sets and clients cannot override |
| Rate limiting | `express-rate-limit`, in memory | Same, in the one Durable Object (so effectively global). Created lazily, since Workers forbid timers at import time |
| Hourly cleanup | `setInterval` | Durable Object alarm |
| Photo upload | `multer`, in memory | Same (verified under workerd) |
| Passwords | `node:crypto` scrypt | Same; about 75 ms per hash under `wrangler dev` |

Verified locally under `wrangler dev` (workerd):
- `npm run smoke` in `worker/`: 16 end-to-end API steps covering signup, login, CSRF, board edits, share links, cross-user 404, passkey options, the live ESPN feed and account deletion.
- Data survives a restart.
- The browser flow works on an iPhone-sized viewport.
- The server test suite still passes on Node (41/41).

### Limits to know
- **One writer:** every API request goes through one Durable Object, which runs requests one at a time. That is fine at this scale. A burst of logins queues behind scrypt (about 13 per second). If that ever matters, move password hashing out to the stateless Worker.
- **Bundle:** about 4.5 MB uncompressed and 0.9 MB gzipped, within Workers limits. Most of it is the Anthropic SDK and Express.

## Configuration
`worker/wrangler.jsonc` holds the non-secret settings: `PUBLIC_ORIGIN`, `ALLOWED_ORIGINS`, `WEBAUTHN_RP_ID` and the Durable Object binding and migration. Secrets are set with wrangler and never go in the repo:

```bash
cd worker && npx wrangler secret put ANTHROPIC_API_KEY
```

```bash
cd worker && npx wrangler secret put APPLE_APP_ID
```

`APPLE_APP_ID` (Team ID plus bundle ID) turns on `/.well-known/apple-app-site-association` for iOS passkeys. It isn't really secret, but it differs per build, so it is kept out of the file.

## Running it
Local, on http://localhost:8787 (needs `npm ci` in both `server/` and `worker/`):

```bash
cd worker && npm run dev
```

```bash
cd worker && npm run smoke
```

## Cost (rough)
- **Workers Paid:** $5/month. It includes requests, Durable Objects and storage far beyond this app's needs.
- **Domain:** about $10–11/year at cost.

## Go-live checklist
1. **Register the domain** in Cloudflare: you, in the dashboard (Domain Registration → Register Domains).
2. **First deploy:** run `npx wrangler login` then `npm run deploy` in `worker/`. Or add the `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` repository secrets and run the **Deploy to Cloudflare** workflow, which is manual-only. This gives a `squares-pool.<account>.workers.dev` URL.
3. **Smoke-test the preview:** run `BASE=https://squares-pool.<account>.workers.dev npm run smoke`. CSRF checks the Origin against `ALLOWED_ORIGINS`, so add the workers.dev origin there for that run, or test after step 4.
4. **Attach the domain:** uncomment the `routes` entry in `wrangler.jsonc` and deploy again. Cloudflare creates the DNS record and certificate. Add a redirect rule from `www` to the apex.
5. **iOS:** set the app's `api-base` to `https://playsquarespool.com`, and set `APPLE_APP_ID`.
6. **Before real traffic:**
   - turn on Bot Fight Mode
   - add a WAF rate-limit rule on `/api/auth/*`, a second layer on top of the in-app limits

There is no data to migrate: nothing has run in production yet. The Node server stays as the local and test runtime.
