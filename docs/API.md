# API Contract (v1)

Base path: `/api`. JSON in/out. All timestamps ISO-8601 UTC. Money is integer **whole dollars**.

## Transport & auth rules

- **Web**: session cookie `sid` (HttpOnly, Secure, SameSite=Lax). **Native (iOS)**: `Authorization: Bearer <token>`.
- Every mutating request (POST/PUT/PATCH/DELETE) MUST send `X-Requested-With: fetch` and, unless multipart, `Content-Type: application/json`. Missing → `403 {error:"csrf"}`.
- Errors: `{ "error": "<code>", "message": "<human text>", "fields"?: {field: msg} }`.
  Codes: `unauthenticated`(401) `forbidden`(403) `not_found`(404) `validation`(400) `conflict`(409) `locked`(423 — board past tipoff) `rate_limited`(429) `csrf`(403) `server`(500).
- Share-link reads send `X-Share-Token: <token>` (token comes from URL fragment `#/s/<token>`, never the path/query, so it is not logged or leaked via Referer).

## Auth

| Method | Path | Body | Returns |
|---|---|---|---|
| POST | `/auth/signup` | `{email, password, displayName, client:"web"\|"native", firstBoard?: {name}}` | `{user, token?}` (token only when client=native) |
| POST | `/auth/login` | `{email, password, client}` | `{user, token?}` |
| POST | `/auth/logout` | – | `{ok:true}` |
| POST | `/auth/logout-all` | – | `{ok:true}` |
| GET | `/auth/me` | – | `{user}` or 401 |
| DELETE | `/auth/account` | `{password}` | `{ok:true}` (App Store 5.1.1(v)) |
| POST | `/auth/passkey/register/options` | – (auth required) | WebAuthn `PublicKeyCredentialCreationOptionsJSON` **plus** a `flowId` field (strip it before passing to WebAuthn) |
| POST | `/auth/passkey/register/verify` | `{flowId, response: RegistrationResponseJSON, nickname?}` | `{ok:true, passkey:{id,nickname,createdAt}}` |
| POST | `/auth/passkey/login/options` | `{email?}` | `{options: PublicKeyCredentialRequestOptionsJSON, flowId}` |
| POST | `/auth/passkey/login/verify` | `{flowId, response: AuthenticationResponseJSON, client}` | `{user, token?}` |
| GET | `/auth/passkeys` | – | `{passkeys:[{id,nickname,createdAt,lastUsedAt}]}` |
| DELETE | `/auth/passkeys/:id` | – | `{ok:true}` |

`user` = `{ id, email, displayName, isAdmin, createdAt }` — `isAdmin` is true iff the user administers ≥1 board.

## Tournament (public, cached server-side)

`GET /tournament` →
```json
{ "season": 2027, "source": "espn"|"projected",
  "tipoff": "2027-03-16T22:40:00Z", "locked": false,
  "phases": [{"round":0,"label":"First Four","start":"2027-03-16","end":"2027-03-17"}, ...],
  "rounds": {"0":"First Four","1":"Round of 64","2":"Round of 32","3":"Sweet 16","4":"Elite Eight","5":"Final Four","6":"Championship"},
  "games": [Game], "updatedAt": "..." }
```
`Game` = `{ id, date, round, region, status:"pre"|"in"|"post", statusText, timeValid (false = ESPN placeholder, date only), home:Team, away:Team }`
`Team` = `{ name, short, abbr, seed, logo, score, winner }`

## Boards (participant / read-only)

| Method | Path | Notes |
|---|---|---|
| GET | `/boards` | auth. `{boards:[BoardSummary]}` — boards I administer + boards I follow |
| GET | `/boards/:id/view` | auth (admin or follower) **or** `X-Share-Token`. Returns `BoardView` |
| GET | `/share/view` | `X-Share-Token` only (no auth needed). Returns `BoardView` with `role:"link"` |
| POST | `/boards/:id/follow` | auth + `X-Share-Token` → save to "My boards" |
| DELETE | `/boards/:id/follow` | auth |

`BoardSummary` = `{ id, name, season, role:"admin"|"viewer", locked, updatedAt }`

`BoardView` =
```json
{ "board": { "id","name","season","locked","tipoff",
             "grid": [[ "name", ... x10 ] x10],          // rows = losing digit order, cols = winning digit order
             "winDigits": [10 ints] | null, "loseDigits": [10 ints] | null,
             "payouts": PayoutConfig, "updatedAt" },
  "role": "admin"|"viewer"|"link",
  "results": [ { "gameId","round","date","status","home","away",
                 "winScore","loseScore","winDigit","loseDigit",
                 "row","col","holder","prize" (null if live/disabled) } ],
  "leaderboard": [ { "name","total","wins","byRound":{"1":20} } ],
  "totals": { "paid", "remaining", "pool", "gamesFinal", "gamesLive" },
  "activity": [ { "at","type":"result"|"live"|"board_update"|"locked","text","amount"? } ],
  "games": [Game] }
```

`PayoutConfig` = `{ "rounds": { "0": {"enabled":true,"amount":10}, ... "6": {...} } }`
Games per round used for pool totals: `{0:4,1:32,2:16,3:8,4:4,5:2,6:1}`.

## Admin (admin of that board only — 403 otherwise; 423 for content edits after tipoff)

| Method | Path | Body | Notes |
|---|---|---|---|
| GET | `/admin/boards` | – | `{boards:[BoardSummary & {admins:[{id,displayName,email}], shareLinks:n}]}` |
| POST | `/admin/boards` | `{name}` | creates board for current season; caller becomes admin. Name unique per admin (case-insensitive) → 409 |
| GET | `/admin/boards/:id` | – | full board + admins + shareLinks + audit (last 50) |
| PATCH | `/admin/boards/:id` | any of `{name, grid, winDigits, loseDigits, payouts}` | 423 after tipoff |
| POST | `/admin/boards/:id/randomize-digits` | – | server CSPRNG shuffle of both axes; 423 after tipoff |
| DELETE | `/admin/boards/:id` | – | 409 if this is the caller's only board |
| POST | `/admin/boards/:id/admins` | `{email}` | add co-admin (existing account). Max 2 admins → 409 |
| DELETE | `/admin/boards/:id/admins/:userId` | – | 409 if last admin, or if it would leave that user with 0 boards |
| POST | `/admin/boards/:id/share-links` | `{label?}` | `{id, token, url}` — token shown ONCE |
| GET | `/admin/boards/:id/share-links` | – | `{links:[{id,label,createdAt,revokedAt,lastUsedAt}]}` |
| DELETE | `/admin/boards/:id/share-links/:linkId` | – | revoke |
| POST | `/admin/boards/:id/import-image` | multipart `image` (jpeg/png/webp ≤ 8 MB) | `{draft:{grid,winDigits,loseDigits,confidence,notes}}` — NOT saved; admin reviews then PATCHes |

Share URL format: `${PUBLIC_ORIGIN}/#/s/${token}`. SMS: client opens `sms:&body=<encoded text+url>` or the native share sheet.
