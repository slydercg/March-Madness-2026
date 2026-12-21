# Push notifications

Status: built and tested end to end against a fake APNs; **not yet live**. Going live needs
an APNs key in the Worker's secrets and one verification send (steps at the bottom).

## What people get

| Event | Who | Message |
|---|---|---|
| Organizer draws the numbers | every admin and follower of the board | "Numbers are in. *Board*: the digits were just drawn. See your squares." |
| A payout unit finishes and a square wins | the member whose display name is on that square | "You won $50! *Board*: your square hit for the Final (71–64)." |

Only the iOS app receives pushes today. The web app never asks for notification permission.
Tapping a notification opens the board.

## How it works

```
iOS app ── PushNotifications plugin ──▶ APNs device token
   │  POST /api/push/devices {token, platform:'ios'}         (web/js/push.js)
   ▼
push_devices (token → user)                                  (server/src/services/push.js)
push_outbox  (one row per person per event, dedupe_key UNIQUE)
   │  draw: notifyDrawn() right after the response
   │  wins: detectWins() from housekeeping (hourly; every 5 min while a game is live)
   ▼
flush() ──▶ APNs HTTP/2 API, ES256 provider token            (server/src/services/push-apns.js)
```

* **Idempotent by design.** Every message has a `dedupe_key` (`won:<board>:<game>:<unit>:<user>`),
  so detecting the same win on every housekeeping pass never sends twice.
* **Dead devices drop out.** A 410 or `BadDeviceToken` / `Unregistered` answer marks the device
  `failed_at`; it is skipped until the app registers it again.
* **Delivery never blocks a request.** The draw endpoint answers first, then flushes. Failures
  retry on the next pass, up to 5 attempts, then stay in the table with `last_error` for debugging.
* **Matching a winner to an account** uses the display name against the square's text, the same
  loose match the board page uses for "my squares". People who never signed in (paper names)
  simply get nothing.
* **Housekeeping cadence.** The Durable Object alarm runs hourly, and every 5 minutes while any
  board with a push-registered member has a game in progress (`anyLive`). On Node the hourly
  `setInterval` in `server/src/index.js` does the same.

## Sender transport

APNs requires HTTP/2 with a JWT (ES256, signed with the `.p8` key from the Apple Developer
portal). `push-apns.js` signs the token with WebCrypto and sends with `fetch`, which runs
unchanged on Node 22 and in the Workers runtime. Cloudflare's docs do not state whether
outbound `fetch` from a Worker negotiates HTTP/2 with APNs, so the first real send is a
verification step, not a formality. If Apple rejects the connection, the fallback is a Firebase
Cloud Messaging HTTP v1 relay (plain HTTPS, same outbox, same device table with
`platform:'ios'` tokens swapped for FCM registration tokens); Android will need FCM anyway.

## Going live (owner steps)

1. **Apple Developer portal → Keys → create a key** with *Apple Push Notifications service
   (APNs)* enabled. Download the `.p8` once; note the **Key ID** and your **Team ID** (`2GS9NJVMV8`).
   Keep the file out of chat, email and the repo.
2. **Xcode**: Signing & Capabilities → add *Push Notifications* (the entitlement is already in
   `App.entitlements` as `aps-environment`; Xcode switches it to `production` when archiving) and
   confirm *Background Modes → Remote notifications* is checked (already in `Info.plist`).
   Run `npx cap sync ios` so the `CapacitorPushNotifications` package resolves, then re-archive.
3. **Worker secrets** (from the `worker/` folder on the Mac, each prompts for the value):
   ```bash
   npx wrangler secret put APNS_TEAM_ID
   ```
   ```bash
   npx wrangler secret put APNS_KEY_ID
   ```
   ```bash
   npx wrangler secret put APNS_PRIVATE_KEY < ~/Downloads/AuthKey_XXXXXXXXXX.p8
   ```
   For a development build on a device, also set the var `APNS_SANDBOX=1` (TestFlight and
   App Store builds use production and need it unset).
4. **Verify**: turn on *Notifications* in Account on a device, draw the numbers on a test
   board, and expect the push within seconds. If nothing arrives, read
   `SELECT last_error FROM push_outbox WHERE sent_at IS NULL` in the Durable Object
   (Cloudflare dashboard → Workers → squares-pool → Durable Objects → PoolDB → SQL). An
   HTTP/2 negotiation failure shows up there as `network:…`; that is the signal to switch
   to the FCM relay.

## When a push doesn't arrive (1.1 and later)

The app bundles its web code, so anything under `web/` reaches phones only with the next
archive; the server and the status page change on deploy. Three readouts, none needing the database:

0. **Web → Account → Notifications → "Send a test notification"** (any browser, same account,
   shown once an iPhone is registered). The best first check: lock the phone, press it on the
   laptop, and watch the lock screen. It exercises server → APNs → device without the app in the
   foreground, and works against whatever build is installed.

1. **In the app, Account → Notifications → "Send a test notification"** (builds after 1.1 (3)). It sends one alert to the
   account's devices through the real APNs path and reports the verdict in a toast. The line above
   the button says where this iPhone stands: waiting for Apple's token, token refused by Apple
   (`apns:…`, usually a build without the Push Notifications capability), token not saved by the
   server (`server:…`), or how many devices the account has registered.
2. **https://playsquarespool.com/api/status** → the `push` component. Its `detail` is counts only:
   devices registered, devices dropped by Apple, messages waiting, the last send time and, while
   anything is stuck, the last APNs error (`POST /api/push/test` is the quickest way to produce one).

What the errors mean:

| Readout | Cause | Fix |
|---|---|---|
| `N devices registered · last sent …` with no error, yet nothing showed on the phone | APNs took the message. Either it landed while the app was in the foreground (the status is `last sent` seconds after the switch went on: that is the "You won" catch-up for an already-finished game, delivered while the person was still on the Account page), or the phone's notification settings hide it (Deliver Quietly, a Focus, Notification Summary). | Send a test from the web with the phone locked. Builds after 1.1 (3) also echo a foreground push as an in-app toast. Check iPhone Settings → Notifications → Squares Pool → Banners on, and the active Focus. |
| `0 devices registered` after turning the switch on | The app never reached `POST /api/push/devices`: no token from Apple, or the request failed. The Account line says which. | Capability missing from the build → add *Push Notifications* in Signing & Capabilities and re-archive. `server:401` → sign in again, then toggle. |
| `403:InvalidProviderToken` | The `.p8` key, Key ID or Team ID don't match. | Re-check `APNS_KEY_ID` / `APNS_TEAM_ID`; re-put `APNS_PRIVATE_KEY` from the file. |
| `400:BadDeviceToken` | Gateway mismatch: a TestFlight/App Store build registered a production token but `APNS_SANDBOX=1` is set (or the reverse for a debug build). | Unset `APNS_SANDBOX` for TestFlight and the store. |
| `400:DeviceTokenNotForTopic` / `400:TopicDisallowed` | The token belongs to another bundle id. | `APNS_BUNDLE_ID` must be `com.playsquarespool.app`. |
| `network:…` | The Worker could not complete the HTTP/2 request to APNs. | This is the FCM-relay signal described under *Sender transport*. |
| `403:MissingProviderToken` / `403:ExpiredProviderToken` | JWT problem; the sender re-signs on the next pass. | If it persists, the key import failed: check the PEM has its header and footer lines. |

## Email (password reset) setup, for the same release

Password-reset mail goes out through the Worker's `EMAIL` binding (Cloudflare Email Service).
Two owner steps in the Cloudflare dashboard:

1. **Compute → Email Service → Email Sending → Onboard Domain** for `playsquarespool.com`
   (adds the DKIM/SPF records it asks for; Email Routing's existing records stay).
2. **Workers plan**: on the Free plan Email Sending only delivers to verified destination
   addresses, so real users would get nothing. Workers Paid ($5/month) removes that limit.

Status Dec 17, 2026: step 1 done (domain Enabled, DNS Configured); step 2 deliberately deferred until launch nears, so reset mail currently reaches only verified addresses.

Until both are done the Worker deploys fine (the binding exists, sends fail) and the forgot-password
page still says "check your email" by design, so do them before announcing the feature.
