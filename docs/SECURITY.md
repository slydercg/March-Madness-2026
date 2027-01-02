# Security model

Threats considered: account takeover, privilege escalation to board admin, cross-board data
access (IDOR), tampering with payouts/grid after tipoff, XSS via participant names, CSRF,
share-link leakage, malicious uploads / prompt injection via board photos, credential theft
on device, scraping/DoS, and data exposure in logs.

| Area | Control | Where |
|---|---|---|
| Passwords | scrypt (N=2^15, r=8, p=1, 16-byte salt), timing-safe compare; ≥10 chars + common-password deny list; constant-time path for unknown emails (no enumeration) | `security/crypto.js`, `routes/auth.js` |
| Brute force | Per-IP limits (20 auth req / 15 min); account lockout after 8 failures for 15 min; generic error messages | `security/middleware.js`, `routes/auth.js` |
| Passkeys | WebAuthn, `userVerification: required`, discoverable credentials (no allow-list → no email probing), single-use 5-min challenges, counter tracking; native iOS via ASAuthorization (Face ID/Touch ID) | `routes/auth.js`, `ios-plugin/` |
| Sessions | 256-bit random opaque tokens; only SHA-256 stored; 30-day idle / 90-day absolute expiry; logout, "sign out everywhere", account deletion revoke all; Account lists live sessions (device label, last active) and revokes one at a time; a password change or reset ends every other session and rotates the current one | `security/sessions.js`, `routes/auth.js` |
| Email ownership | Sign-up mails a 32-byte single-use confirmation token (hashed, 24 h); `emailVerified` on the user; `REQUIRE_VERIFIED_EMAIL=1` gates share-link creation on it | `routes/auth.js` |
| Web session cookie | `HttpOnly`, `Secure` (prod), `SameSite=Lax`, `__Host-` prefix in prod; never readable by JS | `security/sessions.js` |
| Native session | Bearer token stored in the iOS Keychain so the app stays signed in for the server session's life (30 days sliding, 90 absolute). Optional lock: Face ID, or the device passcode as fallback, before the session is restored at launch, skipped within 15 minutes of the last unlock. The device's own lock is the first line; this is a second check for shared phones | `web/js/native.js` |
| CSRF | Mutations require `X-Requested-With: fetch` (forces CORS preflight), JSON/multipart content types only, Origin allow-list; SameSite cookie | `security/middleware.js` |
| CORS | Only `capacitor://localhost` (and configured origins) get CORS headers; credentials (cookies) are never allowed cross-origin | `app.js` |
| Authorization | Every admin route re-checks per-board admin membership; non-admins and wrong-board admins get the same 404 as non-existent boards | `services/boards.js`, `routes/boards.js` |
| Business invariants | 1–2 admins per board; admin keeps ≥1 board; unique name per admin; content frozen at tipoff (423) — all enforced in DB transactions server-side | `services/boards.js` |
| Input validation | zod schemas with `.strict()` (unknown fields rejected → no mass assignment); grid 10×10, digits permutation of 0–9, bounded amounts; names stripped of control & bidi-override characters | `services/boards.js` |
| XSS | Strict CSP (`script-src 'self'`, no inline scripts/handlers/styles, `object-src 'none'`, `frame-ancestors 'none'`); auto-escaping HTML templates in the client; ESPN logos limited to `a.espncdn.com` | `app.js`, `web/js/html.js` |
| Share links | 256-bit tokens, hash-only storage, revocable, read-only, bound to one board; token in the URL **fragment** so it never reaches server logs, proxies or `Referer`; `Referrer-Policy: no-referrer` | `services/boards.js` |
| Uploads | 8 MB cap, memory only (never on disk), type decided by magic bytes not Content-Type, 10 imports/hour/IP | `routes/boards.js`, `services/boardImport.js` |
| AI import | Image treated as untrusted data; system prompt forbids following embedded instructions; output constrained by JSON schema **and** re-validated; result is only a draft the admin must review and save | `services/boardImport.js` |
| Transport | HSTS (2 yrs, preload) in prod; `upgrade-insecure-requests`; production refuses to boot with an http origin; iOS ATS defaults (HTTPS only) | `config.js`, `app.js` |
| Headers | nosniff, no-referrer, Permissions-Policy, no `X-Powered-By` | `app.js` |
| Logging | Errors logged without request bodies; tokens never logged; clients get generic 500s | `security/middleware.js` |
| Audit | Board create/update/digit draw/admin add-remove/share create-revoke/import/delete recorded with actor + time; shown to admins | `audit_log` |
| Secrets | Env only (`.env.example`), `.env` git-ignored; container runs as non-root | `config.js`, `Dockerfile` |
| Privacy | In-app account deletion; minimal PII (email, display name); the public status page reports component health only, never counts or names | `routes/auth.js`, `routes/status.js` |

## Verified by tests (`npm test`)
CSRF blocks (missing header, foreign Origin, form content-type) · admin routes 401/404 for
non-admins · share token can't reach other boards or admin routes · revoked link stops
working · 423 after tipoff · unknown fields rejected · bidi characters stripped · upload
sniffing · security headers · account deletion revokes sessions · no account enumeration.

## Still to do before launch
- Third-party penetration test of the deployed stack.
- `npm audit` in CI + Dependabot: done (`.github/workflows/ci.yml`, `.github/dependabot.yml`). gitleaks scans history in CI. Still to do by hand in GitHub → Settings → Code security: turn on secret scanning, push protection and Dependabot security updates (free on this public repository). Pin the Node base image digest.
- Off-box encrypted DB backups (Litestream → S3) and a restore drill.
- Rate limiting is in-process: put the app behind a single instance or move limits to the edge (Cloudflare/WAF) when scaling out.

## Password reset

`POST /api/auth/forgot` answers `200 {ok:true}` whether or not the address has an account, and
spends a password-hash's worth of time either way, so it cannot be used to enumerate emails.
When there is an account, a 32-byte random token goes out by email (Cloudflare Email Service)
and only its SHA-256 is stored, with a 30-minute expiry; a newer request deletes the older
token. `POST /api/auth/reset` accepts a live, unused token once, enforces the normal password
rules, clears the lockout counter, **ends every existing session** for the account, writes an
`account.password_reset` audit row, and signs the browser or app in. Both endpoints sit behind
the auth rate limiter; `/forgot` additionally allows 5 requests per IP per hour. Passkeys are
untouched by a reset.

## Password change and sessions

`POST /api/auth/password` needs the current password (wrong answers count like a failed login
but never end the session), applies the sign-up password rules, refuses the unchanged password,
then in one transaction stores the new hash, clears the lockout counter, **deletes every session
of the account** and writes `account.password_change` to the audit log; the response opens a
fresh session for the caller, so a token or cookie captured before the change is dead
afterwards. `GET /api/auth/sessions` lists the account's live sessions with a coarse device
label derived from the User-Agent recorded at sign-in (never the IP, never the token hash) and
`DELETE /api/auth/sessions/:id` ends one; ids are random and scoped to the owner, so another
user's id is a 404.

## Step-up confirmation

Four actions ask the signed-in person to prove it is still them before they go through:
deleting a board, signing out everywhere, emailing everyone on a board, and changing the
payouts after the numbers are drawn. Each session carries `reauth_at`, set at sign-in and
refreshed by `POST /api/auth/reauth` (password) or `POST /api/auth/passkey/reauth/verify`
(a passkey of the same account, same ceremony as sign-in). A gated route answers
`401 {error:"reauth"}` when that stamp is older than five minutes; the client
(`web/js/reauth.js`) opens a "Confirm it's you" sheet, sends the password or passkey, and runs
the action again. The stamp is per session, so confirming on the phone does nothing for a
stolen cookie on a laptop, and a fresh sign-in never prompts twice. Covered by
`server/test/reauth.test.js` and the browser tests in `e2e/`.

## Email verification

Sign-up (and "Send the link again" in Account, 5 per IP per hour) mails
`PUBLIC_ORIGIN/#/verify/<token>`: 32 random bytes, SHA-256 at rest, 24-hour expiry, one live
token per account, deleted on use. `POST /api/auth/verify` works signed out, marks the account
verified only if its email still matches the one the token was minted for, and writes
`account.email_verified` to the audit log. Accounts from before the migration are marked
verified. Nothing is withheld from an unverified account until `REQUIRE_VERIFIED_EMAIL=1`, which
turns creating a share link into `403 email_unverified`; that switch waits for Workers Paid,
since Cloudflare Email Sending on the Free plan only delivers to verified destination addresses.

## Error monitoring

Sentry receives exceptions only: tracing is off and `dataCollection` turns off user info, request
bodies and query values, so passwords, tokens and board contents never leave the Worker. The
browser has no Sentry SDK (the CSP allows no third-party scripts); uncaught errors go to
`POST /api/client-errors`, bounded and rate-limited, and the server forwards them. The iOS app
also posts two diagnostic lines there (`iOS app boot: <how the session was restored>` and
`iOS app diagnostics`) with `level: info`; the Worker records those as info-level messages, so
they show in Sentry without raising an alert. Expected errors (4xx) are not reported. See
`docs/MONITORING.md`.

## Push notifications

Device tokens are tied to the signed-in account and can only be added or removed by it. The
server composes every message (board name, amount, unit); nothing a user types reaches a
notification except the board name, which is already length-limited and bidi-stripped. APNs
credentials live only in Worker secrets. See `docs/PUSH.md`.

## Sign-up CAPTCHA in the iOS app

Turnstile only runs on the hostnames listed on its widget, and the app's pages load from
`capacitor://localhost`, so the app can't render the widget itself ("Verification failed").
Instead `web/js/captcha.js` frames `https://playsquarespool.com/captcha-frame.html`, which
renders the widget on our domain and posts the token to the app with `postMessage`. That page
is the only one the app may frame: `frame-ancestors 'self' capacitor://localhost` (see
`FRAMEABLE_PAGES` in `server/src/security/headers.js`); every other page keeps
`frame-ancestors 'none'`. The parent checks the message's origin and source window, and a
token is single use, short-lived and only good for creating one account.

## Reporting and rate limits

- `/.well-known/security.txt` (RFC 9116) names security@ and support@playsquarespool.com and
  points at the Security section of the privacy page, which states the disclosure terms.
- Write rate limits count per account when the request is signed in and per address (IPv6 by
  /56) otherwise (`limitKey` in `server/src/security/middleware.js`), so a household or bar on
  one network does not share a bucket and one account cannot reset its own by moving networks.
  The `api` and `auth` limiters run before authentication and stay per address.
