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
| GET | `/auth/captcha` | — | `{siteKey}`: the Turnstile site key, or `null` when the check is off |
| POST | `/auth/signup` | `{email, password, displayName, client:"web"\|"native", firstBoard?: {name}, captchaToken?}` (`captchaToken` is required when the check is on; otherwise `400 captcha`) | `{user, token?}` (token only when client=native) |
| POST | `/auth/login` | `{email, password, client}` | `{user, token?}` |
| POST | `/auth/logout` | – | `{ok:true}` |
| POST | `/auth/logout-all` | – (step-up: see `/auth/reauth`) | `{ok:true}` |
| POST | `/auth/reauth` | `{password}` (auth required) | `{ok:true, until}`: marks this session as freshly confirmed for five minutes. Routes that need it answer `401 {error:"reauth"}` otherwise: `/auth/logout-all`, `DELETE /admin/boards/:id`, `/admin/boards/:id/updates/send`, and `PATCH /admin/boards/:id` with `payouts` once the numbers are drawn |
| POST | `/auth/passkey/reauth/verify` | `{flowId, response}` (auth required; options from `/auth/passkey/login/options`) | same as `/auth/reauth`, with a passkey of the signed-in account |
| GET | `/auth/me` | – | `{user}` or 401 |
| POST | `/auth/password` | `{currentPassword, newPassword, client}` (auth required) | same body as `/login`: the current session is **rotated** (new token / cookie) and every other session ends; `401` on a wrong current password, `400` on a weak or unchanged one |
| GET | `/auth/sessions` | – (auth required) | `{sessions:[{id, kind:"web"\|"native", device, createdAt, lastSeenAt, current}]}`, newest activity first. `device` is a coarse label ("Safari on iPhone", "Squares Pool app"); token hashes are never returned |
| DELETE | `/auth/sessions/:id` | – (auth required) | `{ok:true, current}`; revoking the current session also clears the cookie. Another user's id is `404` |
| POST | `/auth/verify` | `{token}` | `{ok:true}`; works signed out. `400 verify_invalid` when the link is expired, used or unknown |
| POST | `/auth/tips` | `{enabled}` (auth required) | `{user}`: the "Tips for organizers" switch. `user.tips` says whether the notes are on. |
| POST | `/auth/tips/stop` | `{token}` | The stop link in every organizer note → `{email}`; 404 on an unknown token. |
| POST | `/auth/verify/resend` | – (auth required) | `{ok:true, alreadyVerified?}`; sends a fresh link (the older one stops working). Limit: 5 per IP per hour |
| DELETE | `/auth/account` | `{password}` | `{ok:true}` (App Store 5.1.1(v)) |
| POST | `/auth/passkey/register/options` | – (auth required) | WebAuthn `PublicKeyCredentialCreationOptionsJSON` **plus** a `flowId` field (strip it before passing to WebAuthn) |
| POST | `/auth/passkey/register/verify` | `{flowId, response: RegistrationResponseJSON, nickname?}` | `{ok:true, passkey:{id,nickname,createdAt}}` |
| POST | `/auth/passkey/login/options` | `{email?}` | `{options: PublicKeyCredentialRequestOptionsJSON, flowId}` |
| POST | `/auth/passkey/login/verify` | `{flowId, response: AuthenticationResponseJSON, client}` | `{user, token?}` |
| GET | `/auth/passkeys` | – | `{passkeys:[{id,nickname,createdAt,lastUsedAt}]}` |
| DELETE | `/auth/passkeys/:id` | – | `{ok:true}` |

`user` = `{ id, email, displayName, isAdmin, emailVerified, createdAt }` — `isAdmin` is true iff the user administers ≥1 board; `emailVerified` is false until the sign-up confirmation link is opened (accounts from before the check count as verified).

### Tips for organizers

Three short emails in an organizer's first days (`services/onboarding.js`), each once
(`user_mail_sent`), from the hourly housekeeping job, to confirmed emails only and one per run per
account: after a day, how to fill the board (skipped once every board is full or locked); after
three days, what to do before kickoff (skipped once the numbers are drawn); after ten days, what
is there after the game (recap, clone, groups, pick'em). Every note ends with a stop link
(`/#/tips/stop/<token>`); Account has the switch.

### Email verification
- Sign-up sends `PUBLIC_ORIGIN/#/verify/<token>` (24 hours, single use, hashed at rest). The account works unverified.
- With `REQUIRE_VERIFIED_EMAIL=1` on the server, `POST /admin/boards/:id/share-links` answers `403 email_unverified` for an unverified admin. Off by default until the mailer reaches every address (see docs/CLOUDFLARE.md).

### Find a board
- `POST /api/auth/find-board` `{organizerEmail, name, contact?, message?, captchaToken?}` → `200 {ok:true}` always. If the address belongs to a verified account that administers a board, the organizer gets an email with the asker's name, contact and note (links stripped) and a link to their own boards page to forward a share link from. The asker is never told whether the address runs a board, and the share link itself is never sent by the server. Limits: 5 per IP per hour; at most 3 notes to one organizer per day (further asks are accepted and dropped). Turnstile applies when it is on, as at sign-up. Page: `#/find`.

### Password reset
- `POST /api/auth/forgot` `{email}` → `200 {ok:true}` always (never reveals whether the email exists). Sends a one-time link `PUBLIC_ORIGIN/#/reset/<token>` valid for 30 minutes. Limit: 5 per IP per hour.
- `GET /api/auth/reset/:token` → `{valid: boolean}` so the page can say "expired" up front.
- `POST /api/auth/reset` `{token, password, client}` → same body as `/login` (`{user}` or `{user, token}`); `400 reset_invalid` when the link is expired, used or unknown. Ends all other sessions for the account.

## Push devices (signed-in user)
- `GET /api/push/devices` → `{enabled, devices}` (`enabled`: the server has a sender configured; `devices`: count registered to this account).
- `POST /api/push/devices` `{token, platform?: 'ios'|'android'|'web'}` → `201 {ok:true}`; re-posting the same token moves it to the current account.
- `DELETE /api/push/devices` `{token}` → `{ok:true}`.
- Messages are composed server-side: `drawn` (numbers drawn, to every admin and follower) and `won` (a finished payout unit whose square matches the member's display name). Payload: `{aps:{alert:{title,body}}, url:'/#/b/<id>'}`.

### Live Activities (docs/LIVE_ACTIVITY.md; anyone who can view the board)
- `POST /api/boards/:id/live-activities` `{token, name?}` → `201 {ok:true}`. `token` is the activity's APNs push token (64–200 hex characters), `name` the name picked above the board. Authorised like the board view: a signed-in admin or follower, or an `X-Share-Token` for the board; otherwise 404. At most 500 live activities per board.
- `DELETE /api/boards/:id/live-activities` `{token}` → `{ok:true}`.
- Tokens not seen for a day are dropped by housekeeping. Server pushes to the activity are part 2 (not yet built).

## Ads (docs/ADS.md)

| Method | Path | Auth | Notes |
|---|---|---|---|
| GET | `/ads?event=ncaam&board=<id>&client=web\|native` | none | `{unit}`: `{kind:'house', id, name, tagline, url, image}`, `{kind:'adsense', client, slot}` (web only, when configured) or `null` |
| POST | `/ads/events` | none, rate limited | `{unit: 'sponsor:<boardId>' \| 'house:<id>' \| 'adsense', type: 'impression' \| 'tap'}` → 202. Counted per unit per UTC day; unknown units are dropped |
| GET | `/ads/stats?days=90` | signed in, email in `OWNER_EMAILS` (else 404) | `{days, adsense, houseAds, units:[{unit, kind, impressions, taps, days, firstDay, lastDay}]}` |
| GET | `/ads.txt` | none | AdSense ownership line; 404 until `ADSENSE_CLIENT` is set |

## Media (public)

`GET /media/<key>` serves uploaded files (sponsor logos) from our own origin with a one-year immutable cache; keys are random. On Cloudflare the Worker reads the `MEDIA` R2 bucket directly; on Node the files live in `MEDIA_DIR` (default `./data/media`, `off` disables uploads). Board JSON carries the path in `sponsor.logo`; the iOS app prefixes it with the API origin. Logo files are not part of the nightly database backup.

## Status (public)
- `GET /api/status` → `{status: "ok"|"degraded"|"down", checkedAt, notice: string|null, components: [{id, name, status: "ok"|"degraded"|"down"|"off", detail?, updatedAt?, event?}]}`. Cached 60 s. Components: `api`, `database`, `scores:<event>` (one per distinct feed; also `source` and `delayed` as on the feed panel), `email`, `push`, `backups` (Cloudflare only). `notice` is the `STATUS_NOTICE` var. The web app shows it at `#/status`.

## Backups (public, Cloudflare only)
- `GET /api/backups` → `{enabled, last: {at, key, bytes, tables} | null}`: when the nightly R2 export last ran and per-table row counts. No data, no auth. Served by the Durable Object itself, not Express; the Node server has no such route. See docs/BACKUPS.md.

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

Board views include `board.squarePrice`, `board.payHandles` and `board.paid` (10×10 booleans) so a participant can see what they owe for the name they picked as theirs and how to pay; nobody's balance is listed to others.

| Method | Path | Notes |
|---|---|---|
| GET | `/boards` | auth. `{boards:[BoardSummary]}` — boards I administer + boards I follow |
| GET | `/boards/:id/view` | auth (admin or follower) **or** `X-Share-Token`. Returns `BoardView` |
| GET | `/share/view` | `X-Share-Token` only (no auth needed). Returns `BoardView` with `role:"link"` |
| POST | `/boards/:id/follow` | auth + `X-Share-Token` → save to "My boards" |
| DELETE | `/boards/:id/follow` | auth |
| POST | `/boards/:id/posts` | Same access as requests. Body `{name (2–40), body (1–500)}`. A comment under the board (see "Comments"); works before and after the lock. 400 when the organizer turned comments off; 409 past 500 posts on the board; rate limited 20 per IP per 15 minutes. Returns `201 {post: {id, author, body, at, organizer, hidden:false}}`. |
| POST | `/boards/:id/side-pot` | Same access as requests. Body `{name (2–40), guess (0–300 int)}`. One number per name for the side pot (see "Side pot"): `name` must be on the grid (case-insensitive) → 400 otherwise; a number someone else holds → 409 (`fields.guess: "Taken"`); your own name's guess can be changed until the lock → 423 after. 400 when the board has no side pot. Rate limited 10 per IP per 15 minutes. Returns `201 {guess: {name, guess}, taken: [numbers]}`. |
| POST | `/boards/:id/updates` | Same access as requests. Body `{email, name?, captchaToken?}` (Turnstile when configured). Signs the address up for email updates on this board (see "Email updates"): a confirmation email goes out → `202 {status: "pending"}`; an address already confirmed → `202 {status: "confirmed"}` with nothing sent. 400 on practice boards; 409 past 200 subscribers; rate limited 5 per IP per hour. |
| POST | `/updates/confirm` | Public. `{token}` from the confirmation email → `{board: {id, name}, email}`; 404 for an unknown token. Idempotent. |
| POST | `/updates/stop` | Public. `{token}` from any update email → `{board, email}`; no more email to that address for that board. |
| GET | `/groups/:token` | Public group standings (see "Groups"): `{group: {name, updatedAt}, boards: [{id, name, event, season, seasonLabel, sport, theme, locked, tipoff, drawn, paid, pool, live, over, winners, top: {name, total}\|null}], standings: [{name, total, wins, boards: {boardId: total}}], totals: {pool, paid, boards, live, final}}`. Names are merged across boards case-insensitively. Rate limited 30 per IP per minute. |
| POST | `/boards/:id/requests` | `X-Share-Token` for that board **or** auth as a follower/admin. Body `{name (2–40), count (1–25), contact? (≤80), note? (≤200)}`. "Put me down for N squares" without an account. 423 once the board is locked; 400 when fewer squares are open than asked for (message says how many); 409 past 200 pending requests on the board; rate limited 10 per IP per 15 minutes. Returns `201 {request:{id,name,count,createdAt}, amount, pay:{squarePrice, payHandles}, open}` so the client can show what to pay and where. Admins are pushed "Square request". |

`BoardSummary` = `{ id, name, season, role:"admin"|"viewer", locked, past, updatedAt }`

- `past` is true once the board's event has moved on to a new season, or once the board is locked and every game it pays on is final (a partial feed never decides that). Past boards keep working exactly as before: their views, winnings and share links stay available. The client files them under "Past pools" and shows "Season over" on the board page. `board.past` is also on `BoardView`.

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
  "activity": [ { "at","type":"result"|"live"|"board_update"|"draw"|"override"|"locked","text","amount"? } ],   // public: every role gets it
  "games": [Game] }
```

Also on `board`: `rules: {text, url, image}` (the organizer's house rules; `image` is a `/media/…` path), `hideNames` (`never`|`drawn`|`lock`), `claimsCloseMin`, `claimsCloseAt` (ISO or null) and `claimsOpen`. When names are hidden for this viewer (`namesHidden: true`), `grid` holds empty strings and `taken` is a 10×10 boolean grid; admins always get the names.

Also on `board`: `practice` (a practice board, see below) and `comments` (false when the organizer turned the thread off).

**Comments.** `posts` = `{items: [{id, author, body, at, organizer, hidden}], total}`: the newest 50 comments under the board, newest first, for everyone who can see it. `organizer` marks posts made by a board admin while signed in. Participants never receive hidden posts (`total` counts only visible ones); admins receive them flagged `hidden: true` so they can see what they removed. With comments off, `posts` is `{items: [], total: 0}`.

**Side pot.** `sidePot` is `null` unless the organizer turned it on, else `{amount, open, count, taken: [numbers], game: {id, title, status, total}|null, guesses?: [{name, guess}], leader: {name, guess, diff}|null, final}`. Everyone picks a number nobody else has: the total points in the final game (`game` is the only game of a single-game event, or the last round's game of a tournament; `total` is the live or final score total, `null` before kickoff). Until the board locks (`open: true`) participants see only which numbers are `taken`, never who holds them; admins see `guesses` at all times, and everyone does once the board is locked. `leader` is the closest guess to `total` (a tie goes to the lower number), `final` once the game is over. Guesses are kept when the side pot is turned off and come back if it is turned on again.

**Email updates.** Anyone who can see a board can leave an email address on it. After the confirmation link is opened, the address receives, for that board only: *the numbers are drawn*; *kickoff is tomorrow* (within 26 hours of the start, with whether the numbers are drawn and a nudge to pay when there is a price per square); *a payout is decided* (one email per housekeeping pass bundling every unit that went final since the last one, with the score, the square's holder and the prize, bonus squares included); *final results* (once every game is over: the amount paid out, the top five, and a link to the recap). The organizer can also send a note to everyone confirmed, up to three a day per board. Sending runs from the housekeeping job (hourly, every five minutes while a board with subscribers has a game live) and right after a draw; every event is keyed in `subscriber_sent` so nothing goes twice, and when a board gets its first confirmed subscriber its current state is marked as already sent, so nobody is told about things that happened before they signed up. Every email carries a one-click stop link. Practice boards never send.

**Activity log.** `activity` is public to everyone who can see the board. It lists results and live leads, plus these audit entries: board created, numbers drawn at random, numbers typed in by hand (`type: "override"`), names added/removed/changed per square (`request.placed` and grid edits, with a per-name summary; names are withheld while hidden), payout changes, payment-record updates, house-rules and setting changes, event/game switches, hand-entered scores, and the lock. Share links, co-admins, look and brand changes never appear. Admins see the actor's display name; everyone else sees "The organizer". Audit rows are insert-only.

`PayoutConfig` = `{ "rounds": { "0": {"enabled":true,"amount":10}, ... "6": {...} }, "rules"?: { "reverse"?: {"enabled", "percent": 1..100}, "touching"?: {"enabled", "percent": 1..100}, "upset"?: {"enabled", "mode": "diff"|"diffRound"|"seed", "perPoint": 1..1000} } }`

Bonus rules apply to every enabled payout unit as a share of that unit's amount, rounded to whole dollars per unit: **reverse** pays the square with the two digits swapped (skipped when both digits match); **touching** pays each square directly above, below, left and right of the winning square (no wrap, so edges have fewer). Each result in a view carries `extras: [{kind: "reverse"|"touching", row, col, holder, prize|null}]`; bonus prizes count in the leaderboard, totals, activity feed and "You won" pushes. `totals.pool` is the maximum (four touching squares per unit).

**Upset bonus** (`rules.upset`, tournament events only: multi-game, final-score, win–lose axis). When a game's winner has a worse seed than the loser, the winning square gets an extra line, `extras: [{kind: "upset", row, col, holder, prize, upset: {points, winSeed, loseSeed, winner}}]`, worth `points × perPoint` dollars. Points by `mode`: `diff` = winner's seed − loser's seed (a 16 seed over a 1 seed is 15), `diffRound` = that × the round number (First Four counts as round 1), `seed` = the winner's seed. Nothing is paid when either seed is missing from the feed or the better seed won. The bonus is not part of `totals.pool` (it is open-ended, funded by the sponsor or the house, which the organizer states in the house rules) but it does count in `totals.paid`, the leaderboard, the activity feed, pushes and emails.
Games per round used for pool totals: `{0:4,1:32,2:16,3:8,4:4,5:2,6:1}`.

## Admin (admin of that board only — 403 otherwise; 423 for content edits after tipoff)

| Method | Path | Body | Notes |
|---|---|---|---|
| GET | `/admin/boards` | – | `{boards:[BoardSummary & {admins:[{id,displayName,email}], shareLinks:n}]}` |
| POST | `/admin/boards` | `{name, event?, gameId?, templateId?, kind?: 'pool'\|'branded', business?}` | creates board for current season; caller becomes admin. The event (or `gameId`) must not have started → `423 locked`. Name unique per admin (case-insensitive) → 409. `templateId` (a board you admin, else 404) copies its names, team color, sponsor, square price, pay handles, house rules text and link, name visibility and request cut-off, and its payouts when the event is the same; numbers, paid marks, the rules photo and share links are never copied |
| POST | `/admin/boards/:id/updates/send` | `{message (1–1000)}` | Emails the note to everyone who confirmed updates on the board (subject "<board>: a note from <your name>"), with the board link and a stop link. `{sent, left}`; 400 with nobody confirmed; 409 past 3 a day. |
| GET | `/admin/groups` | – | `{groups: [{id, token, name, boardIds, createdAt, updatedAt, url}]}`, the caller's groups (see "Groups"). |
| POST | `/admin/groups` | `{name (2–60), boardIds (1–20)}` | Every board must be one the caller admins (404 otherwise). `201 {group}` with its public `url` (`/#/g/<token>`). |
| PATCH | `/admin/groups/:gid` | any of `{name, boardIds}` | `{group}` |
| DELETE | `/admin/groups/:gid` | – | The public link stops working. |
| POST | `/admin/boards/practice` | – | A practice board (below): `201 {board: BoardSummary}`, or `200 {board, existing: true}` when the caller already has one. |
| GET | `/admin/boards/:id` | – | full board + admins + shareLinks + audit (last 50) + `payments` + `sidePotGuesses: [{name, guess}]` (empty unless the side pot is on) + `subscribers: [{email, name, confirmed, at}]` (email-update sign-ups, for the organizer only) + `sponsorStats` (`{impressions, taps}` for the board's "Presented by" line, `null` without a sponsor) + `requests: {pending:[SquareRequest], recent:[SquareRequest]}` (`SquareRequest` = `{id, name, count, contact, note, status: "pending"|"placed"|"declined", cells: [{r,c}]|null, createdAt, resolvedAt}`; recent = last 20 handled, pruned after 90 days) |
| PATCH | `/admin/boards/:id` | any of `{name, grid, winDigits, loseDigits, payouts}` | 423 after tipoff |
| POST | `/admin/boards/:id/randomize-digits` | – | server CSPRNG shuffle of both axes; 423 after tipoff |
| PATCH | `/admin/boards/:id/look` | any of `{teamColor: "#rrggbb"\|null, sponsor: {name, url?: "https://…"\|null}\|null}` | `{board}`. Cosmetic, so allowed after tipoff. Sponsor URLs must be https. |
| PATCH | `/admin/boards/:id/settings` | `{rulesText? (≤2000), rulesUrl? (https url or null), hideNames? ("never"\|"drawn"\|"lock"), claimsCloseMin? (0–10080), sidePot? ({enabled, amount: 0–10000}\|null), comments? (boolean)}` | House rules, claim settings, the side pot and the comment thread. Allowed after the lock; changes are on the public activity log. `claimsCloseMin` closes `POST /boards/:id/requests` that many minutes before kickoff (423 "closed square requests"); admins can still edit until kickoff. |
| DELETE | `/admin/boards/:id/posts/:postId` | – | Hides a comment (kept, flagged for admins). 404 if already hidden. `{post}` |
| DELETE | `/admin/boards/:id/side-pot/:name` | – | Drops that name's side-pot number (URL-encoded, case-insensitive). `{ok, taken}` |
| POST | `/admin/boards/:id/rules-image` | multipart `image` (JPEG/PNG/WebP ≤ 2 MB) | A photo of the rules sheet, served at `board.rules.image`. |
| DELETE | `/admin/boards/:id/rules-image` | | |
| PUT | `/admin/boards/:id/scores/:gameId` | `{ periods: [{home, away}], final, note? }` | Scores by hand (below). Only once the game has kicked off. |
| DELETE | `/admin/boards/:id/scores/:gameId` | | Back to the live feed for that game. |

### Scores by hand

When the live feed is wrong, late or down, the organizer can type a game's score. `periods` are
cumulative scores at the end of each period, in order: up to four (Q1, half, Q3, final) on a
quarter-scoring event, exactly one on a final-score event. Scores can't go down from one period to
the next; a quarter-scoring final needs all four. The override replaces that game in every BoardView
(`games[i].override = {at, final, note}`, `feed.overridden` counts them), so results, standings,
"You won" pushes and the printable poster all pay on it. Reverting puts the feed back. Both actions
are on the public activity log as `type: "override"`.

Participants see "Score entered by organizer" on the game; `youSection` also shows "Still to play
for" (money not yet decided, with the units left) and, during a live unit, which of their squares a
single score (field goal, touchdown, safety; free throw, two, three) would land on.
| POST | `/admin/boards/:id/sponsor-logo` | multipart `image` (jpeg/png/webp ≤ 2 MB) | stores the sponsor's logo (needs a saved sponsor name, else 400) and returns `{board}` with `sponsor.logo` = `/media/sponsor/<boardId>/<random>.<ext>`; a previous logo is deleted. Allowed after lock. 503 when no media store is configured |
| DELETE | `/admin/boards/:id/sponsor-logo` | – | removes the logo → `{board}`. Clearing the sponsor via `/look` removes it too |
| PATCH | `/admin/boards/:id/payments` | any of `{squarePrice: 0..10000, payHandles: {venmo?, cashapp?, paypal?, zelle?}\|null, paid: 10×10 booleans, squares: [{r, c, paid}]}` | `{board, payments, priceLocked}`. Payment tracking; allowed after tipoff. `remind: [names]` stamps `board.reminders[name]` with now (names not on the grid are ignored) and each person in `payments.people` carries `remindedAt`; reminders are admin-only and never in share views. `squarePrice` is refused with `409 price_locked` once any sold square is marked paid (unmark first). `priceLocked` is also on `GET /admin/boards/:id`. Handles are stored without a leading `@`/`$`. `payments` = `{price, handles, sold, paid, unpaid, collected, outstanding, people:[{name, squares, paid, owed, cells:[{r,c,paid}]}]}` (people sorted by amount owed). `GET /admin/boards/:id` returns the same `payments` summary. |
| POST | `/admin/boards/:id/requests/:rid/place` | `{paid?: boolean, name?: string}` | writes the request's name (or `name`) onto the next open squares in reading order, optionally ticking them paid; 423 after tipoff, 400 if not enough squares are open or the request was already handled. `{board, request, payments, requests}`. Audit `request.placed` |
| POST | `/admin/boards/:id/requests/:rid/decline` | – | closes the request without changing the board. `{request, requests}`. Audit `request.declined` |
| DELETE | `/admin/boards/:id` | – | 409 if this is the caller's only board |
| POST | `/admin/boards/:id/admins` | `{email}` | add co-admin (existing account). Max 2 admins → 409 |
| DELETE | `/admin/boards/:id/admins/:userId` | – | 409 if last admin, or if it would leave that user with 0 boards |
| POST | `/admin/boards/:id/share-links` | `{label?}` | `{id, token, url}` — token shown ONCE |
| GET | `/admin/boards/:id/share-links` | – | `{links:[{id,label,createdAt,revokedAt,lastUsedAt}]}` |
| DELETE | `/admin/boards/:id/share-links/:linkId` | – | revoke |
| POST | `/admin/boards/:id/import-image` | multipart `image` (jpeg/png/webp ≤ 8 MB) | `{draft:{grid,winDigits,loseDigits,confidence,notes}, importQuota}` — NOT saved; admin reviews then PATCHes. Capped per UTC day: `IMPORT_DAILY_PER_BOARD` (4) per board and `IMPORT_DAILY_PER_USER` (8) per admin, counting failed reads too → `429 import_limit`. `GET /admin/boards/:id` returns `importQuota: {user, board, perUser, perBoard}` (what is left today) |

Share URL format: `${PUBLIC_ORIGIN}/#/s/${token}`. SMS: client opens `sms:&body=<encoded text+url>` or the native share sheet.

---

### Pick'em

A **playoff pick'em** is a companion pool for the NFL postseason, separate from boards: anyone with
the link enters by name and makes picks in two phases, as fbplayoffs ran it. Phase 1, Wild Card:
one pick per game, each locking at that game's kickoff. Phase 2, the bracket: once all six Wild
Card games are final and the four divisional matchups are published, pick each divisional winner,
one AFC and one NFC champion (from your divisional winners), the Super Bowl winner (from your
champions) and the Super Bowl total as the tiebreaker, all locking at the first divisional kickoff.
Points per correct pick by round, default 1/2/3/4. Standings: points, then the closest Super Bowl
total once it is final, then name; `max` is the most an entry can still score (picked teams not yet
eliminated). A pick stays private until it locks; the entry's own picks are shown to whoever holds
its `entryToken`, which the page keeps in localStorage. Conference is by team abbreviation (fixed
AFC list in `services/pickem.js`).

**Reminder emails.** An entry that gives an email gets at most four messages, each once
(`pickem_sent`), from the hourly housekeeping job (`pickem.remind()`): within 26 hours of the
next open Wild Card kickoff when the entry still has games without a pick (listing them), when
the bracket opens, within 26 hours of the bracket deadline when the bracket is incomplete, and the
final standings with the entry's place and the top three. Every email ends with a stop link
(`/#/pickem/stop/<entryToken>`) that clears the email.

| Method | Path | Notes |
|---|---|---|
| GET | `/pickem/:token` | Public. Optional header `X-Entry-Token`. `{pool: {name, season, seasonLabel, points, entries}, schedule: {wc, div, conf, sb: [{id, round, date, status, statusText, home, away, winner, locked}], bracketOpen, bracketDeadline, bracketLocked, field: [team×8], eliminated: [abbr], over, sbTotal}, entries: [{id, name, rank, points, max, correct, tiebreak, picks: {wc, div, conf, sb, sbTotal, hidden}, updatedAt}], mine: {id, name, email, picks}\|null}`. Only locked picks appear in `entries[].picks` (all of the holder's own with the token). Rate limited 30 per IP per minute. |
| POST | `/pickem/email/stop` | `{token: entryToken}`. The stop link in reminder emails: forgets that entry's email → `{pool: {name, token}\|null, email}`; 404 on an unknown token. |
| POST | `/pickem/:token/picks` | `{name (2–40), email?, entryToken?, picks: {wc?: {gameId: abbr}, div?: {gameId: abbr}, conf?: [abbr, abbr], sb?: abbr\|null, sbTotal?: 0–200\|null}}`. A new name creates an entry (409 if the name exists and the token does not match; 409 past 500 entries). Each pick is checked: the team must be in that game, bracket picks need `bracketOpen` (400) and not `bracketLocked` (423), a Wild Card pick after kickoff is 423, conference picks must be one per conference and among the entry's divisional winners, the Super Bowl pick one of its champions. Picks not sent are kept. → `{entryToken, entry: {id, name, picks}, score}`. Rate limited 40 per IP per 15 minutes. |
| GET | `/admin/pickem` | Auth. `{pools: [{id, token, name, season, points, entries, createdAt, url}]}` |
| POST | `/admin/pickem` | Auth. `{name (2–60), season?, points?: {wc, div, conf, sb}}` → `201 {pool}`. Season defaults to the current NFL playoffs. |
| GET | `/admin/pickem/:id` | Owner. `{pool, entries: [{id, name, email, picks, createdAt, updatedAt}]}` (every pick, every email). |
| PATCH | `/admin/pickem/:id` | Owner. Any of `{name, points}`. |
| DELETE | `/admin/pickem/:id` | Owner. Deletes the pool and every entry; the link stops working. |
| DELETE | `/admin/pickem/:id/entries/:entryId` | Owner. Removes one entry. |

### Funnel

First-party product stats (`services/stats.js`): one number per day per event name in
`product_stats`, nothing per person (no ids, no IPs, no cookies). Server events are counted
where they happen: `signup` (and `signup:web|native`), `board.create`, `board.digits_drawn`,
`board.shared` (a share-link view), `request`, `subscribe`, `pickem.create`, `pickem.entry`,
`purchase`. The client (`web/js/stats.js`) batches screen opens as `view:<route>` and
`client:web|native`. The owner reads the funnel on `/#/funnel`.

| Method | Path | Notes |
|---|---|---|
| POST | `/stats/views` | `{views: [{route, client: "web"\|"native", n ≤ 50}]}` (≤ 40 rows; `route` one of the router's names, else 400) → `202`. 20 batches per IP per minute. |
| GET | `/stats/funnel?days=30` | signed in, email in `OWNER_EMAILS` (else 404). `{days, totals: {name: n}, byDay: {day: {name: n}}, funnel: [{name, label, n}]}` in funnel order: home page, sign-up, board created, shared board opened, squares asked for, numbers drawn, email updates. |

### Groups

An organizer who runs several boards (the playoffs, the Super Bowl, the tournament) can put them
under one **group**: a public page at `/#/g/<token>` that ranks everyone by what they have won
across all of them, with each board's own state underneath. Names are matched across boards the
way the board page matches them (trimmed, case-insensitive), so "Dana" on one board and "dana" on
another are one person. Groups are made and edited from My boards (admins with two or more
boards); the token is random and only ever shown to the organizer, who shares the link.

### Practice board

`POST /admin/boards/practice` makes a board on **last season's Super Bowl** (the season before the
event's current one, so the feed has a final score): every square carries a made-up name and the
caller's own display name is on four of them; numbers are drawn; the event's default payouts; $20 a
square with about 70% of squares marked paid; sample house rules that say what it is. It behaves
like any other locked, finished board (results, standings, keepsakes, what-if, activity log), is
marked `practice: true` in summaries and views, is listed under past pools, and never triggers
"You won" pushes. One per admin: asking again returns the existing one. It does not count as the
admin's one required board, so it can be deleted even when it is their only board.

## Events & score feeds (multi-sport)

Every board is tied to one **event**. The event decides which ESPN feed supplies scores,
the rounds, how squares are read (axis), how payouts are counted, and when the board locks.

### Event ids
| id | Name | Axis | Scoring | Payout units (key: label × count) |
|---|---|---|---|---|
| `ncaam` | NCAA Men's Basketball Tournament | `win-lose` | `final` | `0` First Four ×4, `1` Round of 64 ×32, `2` Round of 32 ×16, `3` Sweet 16 ×8, `4` Elite Eight ×4, `5` Final Four ×2, `6` Championship ×1 |
| `cfp` | College Football Playoff | `win-lose` | `final` | `1` First Round ×4, `2` Quarterfinals ×4, `3` Semifinals ×2, `4` National Championship ×1 |
| `cfpgame` | CFP · single game | `home-away` | `quarters` | Same quarter units as `superbowl`. The board follows **one** CFP game (`board.gameId`); default is the National Championship |
| `bowlgame` | College bowls · single game | `home-away` | `quarters` | Same quarter units. One FBS postseason game: any of the ~36 bowls (round `0`, "Bowl game") or a CFP game (rounds `1`–`4`). Default: the next bowl to kick off. Shares the CFP feed request |
| `nfl` | NFL Playoffs | `win-lose` | `final` | `1` Wild Card ×6, `2` Divisional ×4, `3` Conference Championships ×2, `4` Super Bowl ×1 |
| `superbowl` | Super Bowl | `home-away` | `quarters` | `q1` End of 1st quarter ×1, `q2` Halftime ×1, `q3` End of 3rd quarter ×1, `final` Final score ×1 |
| `nflgame` | NFL · single game | `home-away` | `quarters` | Same quarter units. One NFL game, regular season or playoffs. Rounds are weeks: `1`–`18` "Week N", `19` Wild Card, `20` Divisional, `21` Conference Championships, `23` Super Bowl. The feed requests this week's slate and the next two, so `gameOptions` is a rolling three-week window. Default: the next game to kick off |

- **Axis `win-lose`**: columns (`winDigits`) = winning team's last digit, rows (`loseDigits`) = losing team's.
- **Axis `home-away`**: columns (`winDigits` field, kept for storage) = **home** team's last digit, rows (`loseDigits`) = **away** team's. When the matchup is known the client labels the axes with team names (`event.matchup`).
- **Scoring `final`**: one payout per finished game, amount set per round.
- **Scoring `quarters`**: one game, paid on the cumulative score at the end of Q1, Q2 (halftime), Q3 and the final (overtime included).
- `board.season` is the ESPN season year (football: the fall year, e.g. `2026` = playoffs in Jan/Feb 2027). Display `seasonLabel`, never the raw year.

### `EventDef` (returned by `GET /api/events` and inside every board view)
```json
{
  "id": "cfp", "name": "College Football Playoff", "short": "CFP", "sport": "football",
  "axis": "win-lose", "scoring": "final",
  "axisLabels": { "col": "Winner", "row": "Loser" },            // home-away: { "col": "Home", "row": "Away" }
  "rounds": { "1": "First Round", "2": "Quarterfinals", "3": "Semifinals", "4": "National Championship" },
  "payoutUnits": [ { "key": "1", "label": "First Round", "count": 4 }, ... ],
  "defaultPayouts": { "rounds": { "1": { "enabled": true, "amount": 25 }, ... } },
  "season": 2026, "seasonLabel": "2026–27 College Football Playoff",
  "startWord": "kickoff",                                          // "tipoff" for basketball
  "matchup": null                                                  // superbowl, once known: { "home": Team, "away": Team }
}
```

Single-game events (`singleGame: true`: `cfpgame`, `bowlgame`, `nflgame`) add to the EventDef:
- `gameOptions`: `[{ id, round, roundLabel, title, name, teams, date, timeValid, status, home, away }]`, every game ESPN lists for the event. `title` is what to call the game in a picker: the round or week ("Semifinals", "Week 16"), or for a bowl outside the playoff the bowl's name ("Pop-Tarts Bowl"); `name` is ESPN's headline when there is one
- `game`: the option the board (or, in `GET /api/events`, the default) follows
- `POST /admin/boards` accepts `gameId` alongside `event`, so a board can be created on its game in one step; `PATCH /admin/boards/:id` with `gameId` moves it (`423` once that game has kicked off)

### Paid upgrades (docs/PURCHASES.md), admins of the board only
| Method | Path | Body | Notes |
|---|---|---|---|
| GET | `/admin/boards/:id/upgrade` | | `{ adFree, adFreeAt, product: 'adfree_board', price, web: {available}, ios: {available, productId}, purchases: [{ id, product, provider, amountCents, currency, environment, createdAt }] }` |
| POST | `/admin/boards/:id/upgrade/checkout` | `{}` | `{ url, sessionId }`: a hosted Stripe Checkout page. `503 payments_unavailable` until Stripe is configured, `409 already_upgraded` once bought |
| POST | `/admin/boards/:id/upgrade/confirm` | `{sessionId}` | Reads the Checkout Session from Stripe; grants when paid. `{ adFree, status, …upgrade status }` |
| POST | `/admin/boards/:id/upgrade/apple` | `{transactionId}` | Confirms a StoreKit transaction with the App Store Server API (production, then sandbox); it must be this app's ad-free product with `appAccountToken` = the board id. `{ adFree, status, …upgrade status }` |
| POST | `/webhooks/stripe` | Stripe event | Signature-verified (`Stripe-Signature`, raw body); `checkout.session.completed` grants. No CSRF header needed; 404 until `STRIPE_WEBHOOK_SECRET` is set |

Board views carry `board.adFree`; `GET /api/ads?board=<id>` answers `{unit: null}` for an ad-free board.

### Branded boards (docs/BRANDED.md)
| Method | Path | Body | Notes |
|---|---|---|---|
| PATCH | `/admin/boards/:id/brand` | `{offer?, prizes?: {<unitKey>: text}, cta?: {label, url} \| null, terms?}` | Branded boards only (else 400). Prize keys must be the event's rounds; blank prizes are dropped; `cta.url` is normalized like sponsor links. Allowed after the lock. → `{board}` |
| POST | `/admin/boards/:id/upgrade/checkout` | `{product: 'branded_board'}` | Activation checkout (website only). `GET …/upgrade` adds `branded: { active, activeAt, product, price, web: {available} }` on branded boards |

Branded boards carry `kind: 'branded'`, `brand`, and `branded` (activated) in list rows and views; `squarePrice` is 0 and `PATCH …/payments` answers 400.

### `GET /api/events` (public)
`{ events: EventDef[] }`: every supported event with its current season. Each entry also carries
`tipoff` (ISO start of the event, or of its earliest unplayed game for single-game events; `null` when
unknown) and `started` (true once that moment has passed). A started event can't be picked for a new
board; clients list it greyed out.

### `GET /api/events/upcoming` (public, cached 15 min)
`{ days: 180, events: [{ event, season, name, short, sport, startWord, seasonLabel, startsAt, projected, daysOut }] }`:
every supported event whose start falls within the next 180 days and hasn't passed, soonest first.
`startsAt` comes from the score feed when it has the schedule, else from the event's projected start
(`projected: true`). Only the current season is asked of the feed; next season's events are always projected.
The My boards page lists these as "Coming up", each with a "Start a board" shortcut.

### `GET /api/tournament?event=ncaam&season=2027` (public; both params optional, default `ncaam`, current season)
Same shape as before, plus `event` (id). Games now also carry:
- `period` (number|null): current or last period
- `home.linescores` / `away.linescores` (number[]): points per period

### Board changes
- `Board` / board summaries gain `event` (id) and `seasonLabel`.
- `POST /api/admin/boards` body: `{ name, event? }` (default `ncaam`). The season is the event's current season. Payouts start at the event's `defaultPayouts`.
- `POST /api/auth/signup` `firstBoard`: `{ name, event? }`; a started event is refused with `423 locked` before the account is created.
- `PATCH /api/admin/boards/:id` accepts `event`. Rules:
  - The board must be editable (not locked), and the new event must not have started yet, else `423 locked`.
  - Changing the event resets `payouts` to the new event's defaults unless `payouts` is sent in the same request, and moves `season` to the new event's current season. Grid and digits are kept.
  - `payouts.rounds` keys must exactly match the board's event payout units, else `400 validation`.
- Single-game boards: `POST /api/admin/boards` and `PATCH` accept `gameId` (ESPN event id, digits). `null` or absent means the National Championship.
  - A game ESPN doesn't list gives `400`; a game that has kicked off gives `423`.
  - Changing the event clears `gameId`.
  - The board locks at **its game's** kickoff, its results come from that game only, and `seasonLabel` names the game (for example "2026–27 CFP · First Round · Indiana at BYU").
- Board view (`GET /api/boards/:id/view`, `GET /api/share/view`) gains:
  - `event`: EventDef for the board's event and season
  - `feed`: `{ source: "espn"|"projected", provider: "espn"|"espn-mirror"|"snapshot"|"ncaa"|null, updatedAt, freshAt, partial, stale, delayed }`. `freshAt` is when scores last came from a live source; `stale` means the last good copy is being served; `delayed` means stale for more than 90 s during a game day with no backup able to help (the board shows a "Scores delayed" banner); `provider: "ncaa"` means NCAA.com scores are overlaid while ESPN is down (quarter line scores pause). See docs/MONITORING.md → Score feed failover.
  - each `results[]` item gains `payoutKey` (key into `payouts.rounds` and `event.payoutUnits`) and `unitLabel` (for example "Halftime" or "Wild Card"). Quarter-scored events produce up to 4 results for the one game.
  - `leaderboard[].byRound` is keyed by `payoutKey`.
  - `board.theme`: `"auto"` (default; the board's sport picks the look: basketball → court, football → gridiron), `"classic"`, `"court"`, `"gridiron"`, `"diamond"` (baseball) or `"pitch"` (soccer). Set with `PATCH /api/admin/boards/:id/look` `{ theme }`, allowed after the lock like the rest of the look.
  - `board.teamColor` (`"#rrggbb"` or null), `board.sponsor` (`{name, url}` or null), and `board.drawnAt`: when the numbers now on the board were drawn by the server, or null if there are none or they were typed in by hand.

### `GET /api/admin/feeds/:event?refresh=1` (signed-in admins of any board)
Score-feed health for the admin "Game & score feed" panel. `refresh=1` bypasses the cache, at most once per 30 s per event; extra refreshes get the cached result.
```json
{
  "event": "cfp", "season": 2026, "seasonLabel": "2026–27 College Football Playoff",
  "provider": "ESPN", "endpoint": "college-football scoreboard (postseason)",
  "status": "ok" | "projected" | "degraded" | "error",
  "message": "11 games found",                      // human-readable
  "gamesFound": 11, "gamesByRound": { "1": 4, "2": 4, "3": 2, "4": 1 },
  "tipoff": "2026-12-19T01:00:00.000Z", "locked": false,
  "nextGame": Game | null, "lastFinal": Game | null,
  "stale": false, "delayed": false, "freshAt": "...", "source": "espn" | "espn-mirror" | "snapshot" | "ncaa" | null,
  "updatedAt": "...", "checkedAt": "..."
}
```
`status`: `ok` = ESPN returned games; `projected` = ESPN reachable but no games published yet (dates are projected); `degraded` = some requests failed, serving cached data; `error` = ESPN unreachable and nothing cached.
