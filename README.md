# Squares Pool — Highland Hornets 11U Fundraiser

Squares pool tracker for big sporting events: web app + iOS app (Capacitor).
Each board is tied to one event, and scores load automatically from ESPN:
the NCAA men's basketball tournament, the College Football Playoff, the NFL playoffs, or the
Super Bowl (paid by quarter). Admins run boards; participants follow along read-only from a
link sent by text. Live at https://playsquarespool.com on Cloudflare (Worker + SQLite Durable Object).

- **Plan & requirement status:** [docs/PLAN.md](docs/PLAN.md)
- **API contract:** [docs/API.md](docs/API.md)
- **Security model:** [docs/SECURITY.md](docs/SECURITY.md)
- **App Store path & launch risks:** [docs/APP_STORE.md](docs/APP_STORE.md)
- **Lock Screen Live Activity (iOS):** [docs/LIVE_ACTIVITY.md](docs/LIVE_ACTIVITY.md)
- **Hosting on Cloudflare (deploy guide):** [docs/CLOUDFLARE.md](docs/CLOUDFLARE.md)
- **Revenue plan (free app; sponsors, ads):** [docs/MONETIZATION.md](docs/MONETIZATION.md)
- **UX research plan & design rationale:** [docs/research/user-research.md](docs/research/user-research.md)
- The original single-page app is kept in [legacy/index.html](legacy/index.html).

## Run locally
```bash
cd server
npm install
npm run dev          # http://localhost:8787 (serves web/ and /api)
npm test             # unit + API tests
```
Browser tests (real Chromium against the Node server on a throwaway database) live in `e2e/`:
`cd e2e && npm install && npx playwright install chromium && npm test`. CI runs them on every
pull request.
Optional: set `ANTHROPIC_API_KEY` to enable photo import. Behind an HTTPS proxy (e.g. a
sandbox), Node's built-in fetch needs `NODE_USE_ENV_PROXY=1` to reach ESPN.

Testing the lock/season logic against a finished tournament:
```bash
SEASON_OVERRIDE=2026 NOW_OVERRIDE=2026-04-10T00:00:00Z npm run dev
```

Running the Cloudflare build locally (same app on the Workers runtime):
```bash
cd worker
npm install
npm run dev          # wrangler dev on http://localhost:8787
npm run smoke        # end-to-end API checks against it
```

## Layout
```
server/        Node 22 + Express API, SQLite, ESPN proxy, pool engine, tests
worker/        Cloudflare Worker + Durable Object that run the same API (wrangler)
web/           Client (ES modules, no build step) — also the Capacitor webDir
ios-plugin/    Native passkey plugin (Swift) for the iOS app
docs/          Plan, API, security, App Store, research
legacy/        Previous static version
```
