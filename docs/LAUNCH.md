# Launch checklist — Squares Pool 1.1 on the App Store

App Review approved **Squares Pool: Live Scores 1.0 (build 1)** on Dec 19, 2026
(submission 2de93bc5-5163-4e6f-aaea-42b5b75af995), with release set to **manual**. That build was
never released: it bundles the Dec 17 web code (no persistent sign-in, no push, no Face ID, see
section 2). **Build 1.1 (4)**, archived from main at the PR 50 merge on Dec 21, carries the current
web code (`App web 2026.12.21-1` in the Account footer) and passed its TestFlight checks on a
device: stays signed in across app switches and relaunch, Notifications toggle registers the
device, a test push arrives with the phone locked. **Build 1.1 (7)**, uploaded Dec 22 (`App web 2026.12.21-4`, the same bundle as the Dec 21 evening
archive 1.1 (6)), is attached to version 1.1 for submission, adds single-game NFL and bowl boards, the winner card fix and
the SCG credit; it is the launch build once it clears TestFlight processing. Repo-side items
are done; App Store Connect items need the account owner.

## 1. Submit and release 1.1 (App Store Connect)

| # | Step | Where | Status |
|---|---|---|---|
| 1 | Add version **1.1** to the app and attach **1.1 (7)** (done Dec 22; Account footer reads `App web 2026.12.21-4`). Builds 4 through 6 could not be attached: App Store Connect reported "missing export compliance" even though the builds carry `ITSAppUsesNonExemptEncryption = NO`. Fix was the app-level declaration under App Information → App Encryption Documentation (standard HTTPS only, exempt, no documents); builds uploaded after it attach normally. Leave 1.0 (1) unreleased. | My Apps → Squares Pool → + Version | **Owner** |
| 2 | Store listing: promotional text, description, keywords and URLs are in docs/app-store/LISTING.md (they carry over from 1.0; check). "What's New": stay signed in, Face ID lock, score notifications, board themes. | App → 1.1 → App Information | Owner |
| 3 | Support email: create `support@playsquarespool.com` in Cloudflare Email Routing (forward like privacy@) and set it as the App Review contact. | Cloudflare → Email Routing; ASC → App Information | Owner |
| 4 | Pricing: Free, all territories (or US/Canada only if you'd rather keep support simple for the first month). | App → Pricing and Availability | Owner |
| 5 | **Done Dec 22 — Waiting for Review.** Submit 1.1 for review with the same demo account and board as the 1.0 review; keep them alive for a week after release. The in-app purchase (section 3) can ship in a later version unless the Paid Apps agreement is already signed. | App → 1.1 → Submit for Review | Owner |
| 6 | On approval, **Release this version** (1.1). Consider *Phased release for automatic updates* on: it only throttles automatic updates, not downloads, and lets you pause if the first day's Sentry looks bad. | App → 1.1 → Release this version | Owner |

After step 6 the store page is live within a few hours (Apple says up to 24). The web already points at it:
`/app` (the printed sheet's QR code) sends iPhones to the App Store and everyone else to sign-in; Safari on iPhone
shows the Smart App Banner on playsquarespool.com; the landing page and Account page link to the app; share
links sent in Messages, Slack and social apps show a preview card (`web/assets/og.png`).

Archiving again: the "Sync web bundle" phase refuses a Release build when main has local changes
(a stray `package-lock.json` edit counts). Run `git checkout -- package-lock.json` or commit the
change, then archive.

## 2. What 1.0 (1) was missing (all in 1.1 (4))

Build 1 was uploaded on Dec 17 and predates several things that ship inside the web bundle or
need new native code. None of them block the release; all of them want a 1.1 within a couple of weeks.

| Feature | State in 1.0 (1) | What 1.1 needs |
|---|---|---|
| Push notifications (docs/PUSH.md) | Server ready (`/api/status` shows `push: ok`), but the app's plugin lookup returned null, so no device ever registered. | The `nativePlugin()` fix is on main; a new archive picks it up. Verify a real push arrives on a device. |
| Face ID / Notifications cards in the app | Hidden for the same reason. | Same fix. |
| Ad-free board purchase (docs/PURCHASES.md) | Not in the build. | `ios/App/App/PurchasesPlugin.swift` compiles in 1.1 (4). The purchase is live only once the App Store Connect side (section 3) exists; test with a Sandbox tester. |
| Staying signed in | Build 1 asks for a password on every launch: the token was only kept when Face ID was turned on, and that path was broken by the plugin bug above. | On main the app now keeps the session in the Keychain after any sign-in (30 days sliding, 90 absolute) and Face ID is an optional lock. New archive. |
| Sign-out on app switch | Reported on 1.1 (3). | Next archive: one WebView controller for the app's lifetime (CapacitorView.swift), Face ID lock with a 15-minute grace and passcode fallback, an Unlock button on sign-in, and a boot diagnostics line in Sentry (`iOS app boot: …`) that says how the session was restored. |
| Started-event guard, branded boards, keepsakes, themes | Web bundle features; the app loads them live from playsquarespool.com only on the web, not in the bundled copy. | New archive. |

Build 3 went to TestFlight with a web bundle from before Dec 19 (its Account page showed no build
stamp), which is why the Archive step now refuses a checkout that is not the tip of main. Build 4
was archived from main on Dec 21 and verified on a device (section 1). Apple needs a new version
string for a new submission, which is why it is 1.1 and not 1.0 (3).

## 3. In-app purchases — before the first version that sells them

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
