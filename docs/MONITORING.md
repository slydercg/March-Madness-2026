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

## Alerts

Two issue alert rules exist on the project (Alerts → Alert Rules):

- **New issue (email)**: fires when an issue is first seen, emails the Slyder Consulting Group team,
  at most once per issue every 30 minutes. Added Dec 17, 2026.
- **Send a notification for high priority issues**: Sentry's default rule.

During a live game day consider a third rule on `source: server` with a 5-minute window.
