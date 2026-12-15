# Plan: Squares Pool v2 (web + iOS)

## Where we started
`legacy/index.html` — one static page, two boards and every participant name hardcoded in
JavaScript, 2026 dates hardcoded (First Four start was wrong: 3/16 vs actual 3/17), ESPN
called from every browser, all rendering via `innerHTML` with unescaped names (stored XSS
if a name ever came from user input). No accounts, no admin, no backend.

## Architecture

```
web/  (ES-module SPA, no build step, strict CSP)  ──►  server/ (Node 22 + Express 5)
  └─ wrapped by Capacitor → iOS app                    ├─ node:sqlite (WAL) — users, boards, sessions, passkeys, share links, audit
     ├─ ios-plugin/PasskeyPlugin.swift (passkeys)      ├─ ESPN scoreboard proxy + per-day cache (one upstream for all users)
     ├─ @capgo/capacitor-native-biometric (Face ID)    ├─ pool engine (pure, tested) — payouts computed server-side only
     └─ @capacitor/share (text the link)               └─ Claude vision (board photo → draft grid)
```

**Why these choices**
- *Server is the source of truth.* Payouts, locks and permissions can't be trusted to a client.
- *SQLite, not Postgres (yet).* One small instance comfortably serves thousands of viewers;
  zero native deps. Back up with Litestream or volume snapshots. Data access is isolated in
  `services/boards.js` if we need to move to Postgres.
- *No frontend framework.* Keeps the app tiny and the CSP strict; Capacitor wraps it as-is.
- *Capacitor over a native Swift rewrite.* One codebase for web + iOS; native plugins only
  where the web platform can't do the job (passkeys, Face ID Keychain, share sheet).

## Requirement traceability

| # | Requirement | Implementation | Status |
|---|---|---|---|
| 1 | Sign up / sign in; Face ID + passkey after first sign-up; 1 admin per board responsible for it | Email+password (scrypt), passkeys (WebAuthn; native ASAuthorization on iOS), Face ID unlocks a Keychain-stored session token bound to the current biometric set | Server done + tested; iOS plugin written, **not compiled** |
| 2 | Admin manages many boards, ≥1 board; name unique per admin | Becoming an admin requires creating a board (signup "I'm running a pool"); can't delete/leave last board; case-insensitive uniqueness across every admin of the board | Done + tested |
| 3 | Admin-only interface; ≤2 admins, ≥1 | `/api/admin/*` checks per-board admin membership server-side (404 to non-admins, no existence oracle); UI hidden unless `isAdmin` | Done + tested |
| 4 | Edit board/names until tipoff, then frozen | Tipoff = first real tournament game from ESPN (projected 6:40 PM ET First Four until the bracket exists); content edits → HTTP 423 after | Done + tested |
| 5 | Upload a picture; AI imports the board | `POST /admin/boards/:id/import-image` → Claude vision with a JSON schema → validated **draft** the admin reviews before saving | Done; stub-tested (no API key in this environment) |
| 6 | Read-only link via text | 256-bit revocable share tokens (hash stored), token in URL **fragment**; native share sheet / `sms:` | Done + tested |
| 7 | Read-only view of activity and winnings | Board view: scores, grid, standings, payouts, activity feed | Done |
| 8 | Boards isolated | Every read is scoped by board id + role or a token bound to exactly one board | Done + tested |
| 9 | Security | See `docs/SECURITY.md` | Done (pen test still recommended) |
| 10 | ESPN for the upcoming tournament without code changes | Season auto-rolls after April; schedule discovered from ESPN per day (`tournamentId 22`), round from headline with fuzzy matching, projected schedule fallback | Done; verified live against the full 2026 bracket (67 games) |
| 11 | Play-in games | First Four = round 0, included in results and payouts (toggleable) | Done + tested |
| 12 | Configurable payouts | Per-round enable + amount; pool total computed | Done + tested |
| 14 | Other events: Super Bowl, College Football Playoff, NFL playoffs | `services/events.js` registry; each board picks an event; per-event ESPN feed, rounds, payouts and lock time; Super Bowl pays per quarter on home/away axes; admin "Game & score feed" panel with live feed health and "Check now" | Server done + tested against live ESPN data; web UI in progress |
| 13 | UI research + less "AI-made" look | `docs/research/user-research.md`; redesigned UI | See that doc |

## ESPN format change found for 2027
ESPN's 2027 placeholders list **12 "Opening Round" games** (a 76-team field) instead of the
4-game First Four. The app now reads the play-in count and label from the feed, so the pool
total and round names follow whatever the NCAA does. No code change is needed if it changes again.

## Launch checklist (owner: you)
1. Pick a non-trademarked app name (see APP_STORE.md risk #1).
2. Deploy the server (Dockerfile) behind HTTPS; set env from `server/.env.example`.
3. Run `SEED_ADMIN_EMAIL=… SEED_ADMIN_PASSWORD=… npm run seed:legacy` only if you want the
   2026 boards migrated (they are past-season, read-only).
4. On a Mac: `npm ci && npx cap add ios`, add `ios-plugin/PasskeyPlugin.swift`, Associated
   Domains, set `<meta name="api-base">` to the server origin, build, TestFlight.
5. Before Selection Sunday 2027 (Mar 14): admins create boards, draw numbers, share links.
