# Error monitoring

Status: built; **off until `SENTRY_DSN` is set** on the Worker (see "Turning it on").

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

## Turning it on (owner steps)

1. In Sentry (organization `slyder-consulting-group`) create a project named `squares-pool`,
   platform *Cloudflare Workers*. Members cannot create projects in this org, so do it as the
   owner, or turn on *Let Members Create Projects* in Settings → General.
2. Copy the project's DSN (Settings → Client Keys). A DSN is a public key, not a secret.
3. Put it in `worker/wrangler.jsonc` as the `SENTRY_DSN` var and deploy, or set it without a
   deploy from the Mac:
   ```bash
   cd worker && npx wrangler secret put SENTRY_DSN
   ```
4. Verify: open the site, run `throw new Error('sentry check')` in the browser console, and the
   issue appears in Sentry within a minute tagged `source: client`.

## Alerts

Once events flow, create one alert rule in Sentry: *a new issue is first seen* → email. During
a live game day consider a second rule on `source: server` with a 5-minute window.
