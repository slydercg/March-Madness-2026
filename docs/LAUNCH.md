# Launch checklist — Squares Pool 1.0 on the App Store

App Review approved **Squares Pool: Live Scores 1.0 (build 1)** on Dec 19, 2026
(submission 2de93bc5-5163-4e6f-aaea-42b5b75af995). Version release is set to **manual**, so the
app is not on the store until someone presses *Release this version*. This page is what gets it
out the door and what the first weeks look like. Repo-side items are done; App Store Connect
items need the account owner.

## 1. Release (App Store Connect, 10 minutes)

| # | Step | Where | Status |
|---|---|---|---|
| 1 | **Release this version** (1.0). Consider *Phased release for automatic updates* on: it only throttles automatic updates, not downloads, and lets you pause if the first day's Sentry looks bad. | My Apps → Squares Pool → 1.0 → Release this version | **Owner** |
| 2 | Pricing: Free, all territories (or US/Canada only if you'd rather keep support simple for the first month). | App → Pricing and Availability | Owner |
| 3 | Keep the review demo account and its board alive for a week after release; Apple sometimes re-checks. | — | Owner |
| 4 | Store listing: promotional text, description, keywords and URLs are in docs/app-store/LISTING.md. Promotional text can be edited any time without a build; swap it to the Super Bowl angle in late January. | App → 1.0 → App Information | Owner (check it was pasted) |
| 5 | Support email: create `support@playsquarespool.com` in Cloudflare Email Routing (forward like privacy@) and set it as the App Review contact. | Cloudflare → Email Routing; ASC → App Information | Owner |

After step 1 the store page is live within a few hours (Apple says up to 24). The web already points at it:
`/app` (the printed sheet's QR code) sends iPhones to the App Store and everyone else to sign-in; Safari on iPhone
shows the Smart App Banner on playsquarespool.com; the landing page and Account page link to the app; share
links sent in Messages, Slack and social apps show a preview card (`web/assets/og.png`).

## 2. The next build (1.1) — what 1.0 (1) is missing

Build 1 was uploaded on Dec 17 and predates several things that ship inside the web bundle or
need new native code. None of them block the release; all of them want a 1.1 within a couple of weeks.

| Feature | State in 1.0 (1) | What 1.1 needs |
|---|---|---|
| Push notifications (docs/PUSH.md) | Server ready (`/api/status` shows `push: ok`), but the app's plugin lookup returned null, so no device ever registered. | The `nativePlugin()` fix is on main; a new archive picks it up. Verify a real push arrives on a device. |
| Face ID / Notifications cards in the app | Hidden for the same reason. | Same fix. |
| Ad-free board purchase (docs/PURCHASES.md) | Not in the build. | `ios/App/App/PurchasesPlugin.swift` is in the project but has never been compiled. Build, fix, test with a Sandbox tester. |
| Staying signed in | Build 1 asks for a password on every launch: the token was only kept when Face ID was turned on, and that path was broken by the plugin bug above. | On main the app now keeps the session in the Keychain after any sign-in (30 days sliding, 90 absolute) and Face ID is an optional lock. New archive. |
| Sign-out on app switch | Reported on 1.1 (3). | Next archive: one WebView controller for the app's lifetime (CapacitorView.swift), Face ID lock with a 15-minute grace and passcode fallback, an Unlock button on sign-in, and a boot diagnostics line in Sentry (`iOS app boot: …`) that says how the session was restored. |
| Started-event guard, branded boards, keepsakes, themes | Web bundle features; the app loads them live from playsquarespool.com only on the web, not in the bundled copy. | New archive. |

The Xcode project is at **1.1 (4)**. Build 3 went to TestFlight with a web bundle from before Dec 19 (its Account page shows no build stamp), so the Archive step now refuses a checkout that is not the tip of main. Build on the Mac: open Xcode, Run (the "Sync web bundle" phase pulls main), fix
PurchasesPlugin.swift compile errors, archive, upload, TestFlight on a device, then submit 1.1. Apple needs a new version
string for a new submission once 1.0 is released, which is why it is 1.1 and not 1.0 (3).

## 3. In-app purchases — set up before 1.1 ships

| Step | Where |
|---|---|
| Create a **consumable** in-app purchase `com.playsquarespool.app.adfree_board` ("Ad-free board", $4.99 tier). Attach it to version 1.1 when submitting: a first IAP must be reviewed with a build. | ASC → Monetization → In-App Purchases |
| Sign the Paid Apps agreement and add banking and tax forms; purchases are rejected until this is done. | ASC → Business |
| Create an **App Store Server API** key (Team key, In-App Purchase role) and set `APPLE_IAP_ISSUER_ID`, `APPLE_IAP_KEY_ID`, `APPLE_IAP_PRIVATE_KEY` on the Worker (`wrangler secret put`). | ASC → Users and Access → Integrations → In-App Purchase |
| Web side: Stripe live keys `STRIPE_SECRET_KEY`, prices `STRIPE_PRICE_ADFREE` ($4.99) and `STRIPE_PRICE_BRANDED` ($149), optional `STRIPE_WEBHOOK_SECRET` for `/api/webhooks/stripe`. Until these are set the upgrade cards say "not available yet". | Stripe Dashboard → Worker secrets |
| AdSense: `ADSENSE_SLOT` once Google approves the site (docs/ADS.md). Until then boards show no ad and ad-free has nothing to remove on the web. | AdSense → Worker secrets |

## 4. First week of operations

- **Sentry**: project `squares-pool`, alert rules and uptime monitor are set (docs/MONITORING.md). Check the Issues list daily for the first week; `sentry issue list slyder-consulting-group/squares-pool --period 24h`.
- **Status page**: https://playsquarespool.com/#/status shows score feeds and push health.
- **Backups**: nightly to R2 (docs/BACKUPS.md). Confirm one restore drill before the Super Bowl week.
- **App Store reviews**: reply to every review in the first month (ASC → Ratings and Reviews). A reply shows under the review and raises conversion more than the star count does.
- **App Analytics**: watch impressions → product page views → downloads. If product page conversion is under 25%, the first screenshot is the thing to change.
- **Keywords**: the listing's keywords are in docs/app-store/LISTING.md. Re-check rankings for "super bowl squares" in mid-January; it is the one search that matters for February.

## 5. Growth loop built into the product

Every share link is an acquisition channel: participants open the board on the web without an account,
see the Smart App Banner on iPhone, and the landing page offers "Get the iPhone app". Organizers who
run a second board are the retention signal to watch. Keep the share page fast and ad-light; that page
is the product most people ever see.

## 6. Not done, and deliberately so

- **Universal Links** for share links: the app routes by hash (`#/s/<token>`), which Universal Links cannot match. A real `/s/<token>` path and `applinks` in the AASA would let share links open the app directly. Worth doing with 1.1 or 1.2 once the app has installs.
- **Rate-the-app prompt** (`SKStoreReviewController`): a small native plugin, best triggered after a board's final score. Later.
- **Android**: Capacitor makes it a day of work, but the Play listing, policy forms and testing are a project of their own. After the Super Bowl.
