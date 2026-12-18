# Error monitoring

Status: **live** since Dec 17, 2026. Events go to Sentry project `slyder-consulting-group/squares-pool`
(https://slyder-consulting-group.sentry.io/issues/?project=4512619338792960). The DSN is the
`SENTRY_DSN` var in `worker/wrangler.jsonc`; set it to `""` and deploy to turn monitoring off.

## What is reported

| Where | How | What Sentry sees |
|---|---|---|
| Worker outside Express (static serving, Durable Object startup, alarms) | `Sentry.withSentry` and `instrumentDurableObjectWithSentry` in `worker/src/index.js` | the exception, the URL path, no bodies, no IP, no user |
| Express 500s | `errorHandler` calls the app's `report(err, {method, path, userId})` hook | the exception, method and path, `signed_in` tag |
| Browser and iOS app | `web/js/errors.js` catches `error` and `unhandledrejection` events plus errors from view render, actions and forms, and posts them to `POST /api/client-errors`; the server forwards them through the same hook | message, stack, route (`#/...`), `platform` tag (web/native), user agent |

Expected errors (4xx, our own API errors shown in the UI, offline failures) are never reported.
Client reports are bounded (500-character message, 4 KB stack), deduplicated per page load, capped
at 5 per load and 10 per IP per minute. There is no Sentry SDK in the browser: the CSP allows no
third-party scripts, and this keeps it that way.

Tracing is off (`tracesSampleRate: 0`) and `dataCollection` disables user info, request bodies
and query-string values. Passwords, share tokens and board contents never leave the Worker.

## How it was turned on (for reference)

1. The project `squares-pool` (platform *Cloudflare Workers*) was created with the Sentry CLI
   (`sentry project create slyder-consulting-group/squares-pool:node-cloudflare-workers`).
2. Copy the project's DSN (Settings → Client Keys). A DSN is a public key, not a secret.
3. It lives in `worker/wrangler.jsonc` as the `SENTRY_DSN` var, so every deploy carries it.
   Do not also store it with `wrangler secret put`: a var and a secret of the same name clash.
4. Verify: open the site, run `throw new Error('sentry check')` in the browser console, and the
   issue appears in Sentry within a minute tagged `source: client`.

## Uptime and the status page

- **Sentry uptime monitor** `playsquarespool.com /healthz`
  (https://slyder-consulting-group.sentry.io/monitors/11322157/): `GET /healthz` every 5 minutes
  from outside Cloudflare, 10-second timeout, down after 2 consecutive failures, recovered after
  1 success. A downtime creates an uptime issue in the `squares-pool` project, so the existing
  "New issue (email)" alert rule emails the team. Added Dec 18, 2026. (Cloudflare's own Health
  Checks need a Pro zone, which this site does not have.)
- **`GET /api/status`** (public, cached 60 s) reports component health: API, database, one row
  per score feed (`ok`, `degraded` when ESPN partly failed or a locked event's feed is older than
  30 minutes, `down` when unreachable), email and push (`off` until configured) and the nightly
  backup (`degraded` when none in 36 hours). Row counts, names and keys are never included.
  Each score row also carries `source` and `delayed` (see below).

## Score feed failover

Scores come from ESPN's public scoreboard JSON. Since Dec 18, 2026 the feed service
(`server/src/services/feeds.js`) fails over on its own, in this order:

1. `site.api.espn.com` (primary).
2. Two ESPN mirror hosts that serve the same JSON: `site.web.api.espn.com`, then
   `cdn.espn.com/core/<league>/scoreboard?xhr=1` (unwrapped from `content.sbData`). A mirror
   that answers with no games while we hold games is rejected. Result `provider: "espn-mirror"`.
3. The last good copy from this process's memory, marked `stale`.
4. On a fresh process (a Durable Object restart with ESPN down) the last snapshot saved to
   Durable Object storage, written at most every 5 minutes on clean loads
   (`feed:snapshot:<event>|<season>`). `provider: "snapshot"`. Ids and rounds survive, so boards
   pinned to a game keep working.
5. During a game day, once the data is stale for more than 90 s, NCAA.com's public scoreboard
   (`data.ncaa.com/casablanca/scoreboard/<sport>/<division>/YYYY/MM/DD/scoreboard.json`) is read
   and its scores are overlaid onto the games we already know (matched by team name, both sides,
   at least one exact). `provider: "ncaa"`; `server/src/services/ncaa.js`. Only college events
   have a backup (CFP, NCAA tournament); the NFL and Super Bowl have no independent public feed.
   NCAA.com has no quarter line scores, so quarter payouts pause until ESPN returns.

What people see: the board shows a "Scores delayed · last update N min ago" banner when the feed
is stale on a game day and the backup could not help (`feed.delayed`), and a "Live scores are
coming from NCAA.com" banner during a takeover. `/api/status` and `#/status` show the same via
`source` and `delayed`; the admin "Game & score feed" panel's message names the source in play.
Tested in `server/test/feeds-fallback.test.js` with `test/fixtures/ncaa-fbs-2026-12-18.json`,
a hand-written copy of NCAA.com's shape (field names from the public scoreboard JSON; verify
against the live file on the first game day it is needed, and adjust `parseNcaaScoreboard`).
Mirror hosts are chosen by convention and verified by a live fetch before each season.
- **`#/status`** renders it, linked from the front page footer and from Account. During an
  incident set the `STATUS_NOTICE` var in `worker/wrangler.jsonc` (plain text, not a secret) and
  deploy; the page shows it as a notice at the top. Remove it and deploy again when it is over.

## Alerts

Two issue alert rules exist on the project (Alerts → Alert Rules):

- **New issue (email)**: fires when an issue is first seen, emails the Slyder Consulting Group team,
  at most once per issue every 30 minutes. Added Dec 17, 2026.
- **Send a notification for high priority issues**: Sentry's default rule.

During a live game day consider a third rule on `source: server` with a 5-minute window.
