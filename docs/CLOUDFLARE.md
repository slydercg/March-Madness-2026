# Hosting on Cloudflare

Goal: run Squares Pool on Cloudflare like our other apps. Domain, DNS, TLS, web app, API
and database all live in one Cloudflare account.

## Domain: playsquarespool.com
- **Registered** on 2026-12-15 through the Cloudflare Registrar API, at $11.17/year with no markup (renews at the same price). Auto-renew is **on** (set through the Registrar API on 2026-12-15), so it renews in Dec 2027 at the at-cost price.
- **Live:** https://playsquarespool.com serves the app (Worker `squares-pool`, attached as a custom domain).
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
                          └─ everything else ──► the client files (web/), embedded in the Worker at
                                build time, with the CSP and security headers from
                                server/src/security/headers.js
```

Why a Durable Object rather than D1:
- **Transactions:** our board rules (1–2 admins, an admin keeps at least one board, unique names) are check-then-write transactions. D1 only offers atomic *batches*. A SQLite-backed Durable Object keeps **synchronous SQL with real transactions** (`ctx.storage.transactionSync`), the same model as the `node:sqlite` code.
- **Capacity:** one Durable Object easily handles this app's load. Boards are tiny, and score feeds are cached in the object's memory.
- **Backups:** Durable Object SQLite has point-in-time recovery (30 days), plus a nightly export to R2 (docs/BACKUPS.md).
- **Uploads:** sponsor logos live in the `squares-pool-media` R2 bucket (binding `MEDIA`) and are served by the Worker at `/media/<key>`. They are not in the nightly backup; a lost logo is re-uploaded by the organizer.

### How the port works
The routes and services were not rewritten. The Worker runs the existing Express app inside the Durable Object through Cloudflare's Node HTTP compatibility (`handleAsNodeRequest` from `cloudflare:node`), so Node and Cloudflare share one code path.

| Piece | Node (local dev, tests) | Cloudflare |
|---|---|---|
| Database | `node:sqlite` file (`server/src/db.js`) | `worker/src/do-sqlite.js`: the same `prepare().get/all/run` and `exec` API over `ctx.storage.sql` |
| Schema | `server/src/schema.js` migrations, version in `PRAGMA user_version` | Same migrations; version in a `_schema` table, because DO SQL has no `user_version` |
| Transactions | `BEGIN IMMEDIATE` … `COMMIT` | `ctx.storage.transactionSync` (DO SQL rejects `BEGIN`); `tx()` picks one |
| Static client + headers | `express.static` + helmet | `worker/scripts/embed-web.mjs` bundles web/ (~280 KB) into the Worker, which serves it with ETags and the same CSP from `security/headers.js`. Not Workers Assets: their upload step uses a short-lived key that a proxy injecting the API token overwrites, so embedding keeps deploys working from any environment |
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
`worker/wrangler.jsonc` holds the non-secret settings: `PUBLIC_ORIGIN`, `ALLOWED_ORIGINS`, `WEBAUTHN_RP_ID`, `APPLE_APP_ID` and the Durable Object binding and migration. Secrets are set with wrangler and never go in the repo:

```bash
cd worker && npx wrangler secret put ANTHROPIC_API_KEY
```

Or add it in the dashboard: Workers & Pages → squares-pool → Settings → Variables and Secrets → Add, type **Secret**. Secrets survive redeploys.

`APPLE_APP_ID` is `2GS9NJVMV8.com.playsquarespool.app` (Team ID plus bundle ID). It is public, so it lives in `wrangler.jsonc`, and it turns on `/.well-known/apple-app-site-association` for iOS passkeys. The matching `webcredentials:playsquarespool.com` entitlement is in `ios-plugin/App.entitlements`.

### Email and push
- `send_email` binding `EMAIL` (wrangler.jsonc) sends password-reset and email-confirmation mail
  through Cloudflare Email Service. The domain must be onboarded under *Compute → Email Service →
  Email Sending*, and delivery to arbitrary addresses needs the Workers Paid plan. `MAIL_FROM` is
  a var. Once mail reaches everyone, set the var `REQUIRE_VERIFIED_EMAIL=1` so an unconfirmed
  account cannot create a share link.
- Push secrets: `APNS_TEAM_ID`, `APNS_KEY_ID`, `APNS_PRIVATE_KEY` (the `.p8` contents) via
  `wrangler secret put`; `APNS_BUNDLE_ID` is a var, `APNS_SANDBOX=1` only for development builds.
  Setup and verification steps: `docs/PUSH.md`.
- The Durable Object alarm now also drains the push outbox: hourly, or every 5 minutes while a
  board with a push-registered member has a live game.

### Paid upgrades
- Stripe: `STRIPE_SECRET_KEY`, `STRIPE_PRICE_ADFREE`, `STRIPE_WEBHOOK_SECRET` via `wrangler secret put`.
  App Store: `APPLE_IAP_ISSUER_ID`, `APPLE_IAP_KEY_ID`, `APPLE_IAP_PRIVATE_KEY` (the `.p8` contents).
  Nothing can be bought until they are set. Setup and testing: `docs/PURCHASES.md`.

### Error monitoring
- `SENTRY_DSN` var (public key) turns on Sentry for the Worker, the Durable Object, Express 500s and
  relayed client errors. Empty means off. Setup and what is sent: `docs/MONITORING.md`.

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

## Go-live status
1. ~~Register the domain~~: done 2026-12-15.
2. ~~Deploy~~: done. `npm run deploy` in `worker/` (embeds web/, then `wrangler deploy`). The **Deploy to Cloudflare** GitHub workflow can do the same once the repository has `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` secrets.
3. ~~Smoke-test production~~: `BASE=https://playsquarespool.com npm run smoke` passed all 16 steps.
4. ~~Secrets~~: done. `ANTHROPIC_API_KEY` is set as a Worker secret (photo import reports enabled) and `APPLE_APP_ID` serves the association file.
5. ~~Auto-renew and `www`~~: done. Auto-renew is on. `www.playsquarespool.com` is a second custom domain on the Worker, which sends a 301 to the apex and keeps the path and query.
6. ~~Bot protection and sign-in rate limit~~: done in the dashboard on 2026-12-15.
   - **Rate limit:** one rule for paths that start with `/api/auth/`, 10 requests per 10 seconds per IP, blocks for 10 seconds. Tested: past the limit, Cloudflare answers `429` with `error code: 1015` and `Retry-After`. Other paths stay `200`, and the block lifts after about 10 seconds. The app's own per-IP limits (auth 20/15 min) still sit behind it.
   - **Bot Fight Mode:** on. Cloudflare adds an inline JS-detection script (`/cdn-cgi/challenge-platform/...`) and the Web Analytics `beacon.min.js` to HTML pages. The Worker sends a fresh CSP nonce with every HTML response (`script-src 'self' 'nonce-…' https://static.cloudflareinsights.com`), and Cloudflare copies it onto the scripts it injects, so both run without `'unsafe-inline'`. HTML is served `Cache-Control: no-store` with no ETag, because a 304 would pair a new nonce with an old body. Other files keep their ETag and 5-minute cache. Verified in a browser: no CSP errors, and the detection script loads and reports.
7. **iOS API origin:** done. The app calls `https://playsquarespool.com` by default (`web/js/api.js`); the web build stays same-origin.
8. ~~Sign-up CAPTCHA (Cloudflare Turnstile)~~: on since 2026-12-16.
   - Widget "Squares Pool sign-up", mode Managed, hostnames `playsquarespool.com` and `localhost` (the iOS app's page runs at `capacitor://localhost`). Site key `0x4AAAAAAGyu7RFGBjyjgWm0` is in `worker/wrangler.jsonc` as `TURNSTILE_SITE_KEY`; it must live there because `wrangler deploy` replaces dashboard variables with the file's. The secret is the Worker secret `TURNSTILE_SECRET_KEY` and survives deploys.
   - The server checks each token with Cloudflare's siteverify (action `signup`) and refuses sign-up if the check fails or can't be reached. The widget is invisible unless Cloudflare needs a click. Both keys must be set for the check to run; without them, sign-up works without it (local development and tests).
   - Verified in production: a real browser sign-up passes the check, and sign-up with no token or a forged token returns `400 captcha`.
   - `npm run smoke` against production now checks that and skips the account steps, because only a browser can get a token. The server tests and `wrangler dev` (check off) cover those steps.
   - Deploys that change API code take a few minutes to reach the Durable Object. Wait before deciding a change didn't ship.
9. **Still to do:** a sign-up in the iOS app on a device.

There was no data to migrate. The Node server stays as the local and test runtime.

## Deploys and the Durable Object

A deploy replaces the Worker immediately, but the single `PoolDB` Durable Object is never idle
(hourly alarm, steady polling) and can keep running the previous version for a long time: on
Jan 1, 2027 it was still serving old code 40 minutes after a deploy. The Worker therefore stamps
every request it forwards with the deployed version id (`version_metadata` binding,
`x-sp-version` header). An object built from a different version calls `ctx.abort()` once and
the Worker retries the request on the fresh instance. Every API response carries the object's
version in `x-sp-version`, so `curl -sI https://playsquarespool.com/api/status` shows what is
really running; compare with `npx wrangler deployments status`.
