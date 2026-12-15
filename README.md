# Squares Pool — Highland Hornets 11U Fundraiser

Squares pool tracker for the NCAA men's basketball tournament: web app + iOS app (Capacitor).
Admins run boards; participants follow along read-only from a link sent by text.

- **Plan & requirement status:** [docs/PLAN.md](docs/PLAN.md)
- **API contract:** [docs/API.md](docs/API.md)
- **Security model:** [docs/SECURITY.md](docs/SECURITY.md)
- **App Store path & launch risks:** [docs/APP_STORE.md](docs/APP_STORE.md)
- **UX research plan & design rationale:** [docs/research/user-research.md](docs/research/user-research.md)
- The original single-page app is kept in [legacy/index.html](legacy/index.html).

## Run locally
```bash
cd server
npm install
npm run dev          # http://localhost:8787 (serves web/ and /api)
npm test             # unit + API tests
```
Optional: set `ANTHROPIC_API_KEY` to enable photo import. Behind an HTTPS proxy (e.g. a
sandbox), Node's built-in fetch needs `NODE_USE_ENV_PROXY=1` to reach ESPN.

Testing the lock/season logic against a finished tournament:
```bash
SEASON_OVERRIDE=2026 NOW_OVERRIDE=2026-04-10T00:00:00Z npm run dev
```

## Layout
```
server/        Node 22 + Express API, SQLite, ESPN proxy, pool engine, tests
web/           Client (ES modules, no build step) — also the Capacitor webDir
ios-plugin/    Native passkey plugin (Swift) for the iOS app
docs/          Plan, API, security, App Store, research
legacy/        Previous static version
```
