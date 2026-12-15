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

## Recommended architecture: one Worker plus one SQLite Durable Object

```
playsquarespool.com ──► Worker (routing, auth, CSP headers, rate limits)
                          ├─ static assets: web/ (Workers static assets)
                          ├─ ESPN fetches, cached with the Cache API (one upstream call per feed, per TTL)
                          └─ Durable Object "PoolDB" (SQLite storage) ── all users/boards/sessions
```

Why a Durable Object rather than D1:
- **Transactions:** our board rules (1–2 admins, an admin keeps at least one board, unique names) are check-then-write transactions. D1 only offers atomic *batches*, not interactive transactions, so those rules would need rewriting. A SQLite-backed Durable Object keeps **synchronous SQL with real transactions**, the same model as today's `node:sqlite` code. The port is mostly mechanical.
- **Capacity:** one Durable Object easily handles this app's load. Boards are tiny, and the busy part, scores, is served from the edge cache, not the database.
- **Backups:** Durable Object SQLite has point-in-time recovery (30 days).

What carries over unchanged, per Cloudflare's docs:
- **`node:crypto`**, including scrypt for passwords. It's fully supported in Workers, and Node compatibility is on by default from compatibility date 2026-08-04.
- **App logic:** `@simplewebauthn/server`, `zod` and the pool, event and feed logic, which is plain JavaScript.

What changes:

| Today | On Cloudflare |
|---|---|
| Express 5 routes | Hono (Express-like router built for Workers); same paths and middleware order |
| `node:sqlite` DatabaseSync | `ctx.storage.sql` inside the Durable Object; the migrations are reused as-is |
| `express-rate-limit` (in memory) | Workers Rate Limiting binding, plus a WAF rate-limit rule on `/api/auth/*` |
| `multer` photo upload | `request.formData()`; the image stays in memory, same magic-byte check |
| `helmet` headers | The same headers, set in one middleware |
| Hourly cleanup timer | Durable Object alarm (or a Cron Trigger) |
| Dockerfile / VM | `wrangler deploy` |

Secrets (`ANTHROPIC_API_KEY`) go in Worker secrets, never in the repo.

## Cost (rough)
- **Workers Paid:** $5/month. It includes requests, Durable Objects and storage far beyond this app's needs.
- **Domain:** about $10–11/year at cost.

## Plan
1. **Register the domain** in Cloudflare: you, in the dashboard.
2. **Port the server:** add `worker/` (a Hono app, the Durable Object and `wrangler.jsonc`), reusing `server/src/services/*` as-is. Keep the Node server for local development and tests until the Worker passes the same API test suite.
3. **Test against a preview:** run the API tests against `wrangler dev`, then a preview deploy on a `*.workers.dev` URL.
4. **Cut over:** point `playsquarespool.com` at the Worker, set `PUBLIC_ORIGIN` and `WEBAUTHN_RP_ID`, and point the iOS build's `api-base` at the domain.
5. **Before real traffic:**
   - turn on Bot Fight Mode
   - add the WAF rate-limit rule
   - serve `/.well-known/apple-app-site-association` from the Worker (passkeys on iOS)

Not yet done: everything after step 1 is a proposal, and no code has been written for it.
