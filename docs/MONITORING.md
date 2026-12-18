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
- **`#/status`** renders it, linked from the front page footer and from Account. During an
  incident set the `STATUS_NOTICE` var in `worker/wrangler.jsonc` (plain text, not a secret) and
  deploy; the page shows it as a notice at the top. Remove it and deploy again when it is over.

## Alerts

Two issue alert rules exist on the project (Alerts → Alert Rules):

- **New issue (email)**: fires when an issue is first seen, emails the Slyder Consulting Group team,
  at most once per issue every 30 minutes. Added Dec 17, 2026.
- **Send a notification for high priority issues**: Sentry's default rule.

During a live game day consider a third rule on `source: server` with a 5-minute window.
