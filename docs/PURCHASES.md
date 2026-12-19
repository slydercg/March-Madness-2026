# Paid upgrades: the ad-free board

Squares Pool stays free. The one thing an organizer can pay for today is the **ad-free board**: a
one-time purchase, per board, that empties the ad slot on that board for everyone who opens it and
drops the "Made free with Squares Pool" line from its poster and winner card. The sponsor line the
organizer set stays. Pool money never touches the app (docs/APP_STORE.md, guideline 5.3: this is a
software feature, not a prize or a deposit).

The price is yours to set in Stripe and App Store Connect; `ADFREE_PRICE_LABEL` (default `$4.99`)
is only the label the website shows before checkout. The app shows the App Store's localized price.

## How it works

| Where | Flow | Confirmed by |
|---|---|---|
| Website | Editor → "Remove ads" → hosted **Stripe Checkout** → back to `/?checkout=<session>#/admin/b/<id>` | The return visit calls `POST /api/admin/boards/:id/upgrade/confirm`, which reads the session from Stripe and grants when `payment_status = paid`. The optional webhook grants the same way if the person closes the tab first. |
| iOS app | Editor → "Remove ads" → StoreKit 2 purchase of a **consumable** with `appAccountToken = board id` | `POST /api/admin/boards/:id/upgrade/apple` looks the transaction up with the App Store Server API (production, then sandbox), checks bundle id, product id and that the token is this board, then grants. Only then does the app finish the transaction; unfinished ones are retried when the editor opens. |

Grants are idempotent on the provider's id (`purchases` table, unique on provider + external id), so a
webhook and a return visit, or a retried confirmation, never charge or record twice. The board's
`ad_free_at` is the switch: `GET /api/ads?board=…` answers `{unit: null}`, the board view carries
`board.adFree`, and keepsakes drop the credit line.

Each side is switched on only when its settings exist. Until then the editor card says "Not available
yet" and nothing can be bought, so the code can ship ahead of the accounts.

A second product shares the same plumbing: **activating a branded board** (`branded_board`,
`STRIPE_PRICE_BRANDED`, label `BRANDED_PRICE_LABEL`, default `$149`), website only, which sets
`branded_at` and `ad_free_at` together. See docs/BRANDED.md.

## Stripe (website)

1. In the Stripe dashboard create a product "Ad-free board" with a one-time price. Copy the `price_…` id.
2. Secrets on the Worker: `wrangler secret put STRIPE_SECRET_KEY` (a restricted key with Checkout
   Sessions write + read is enough) and `wrangler secret put STRIPE_PRICE_ADFREE`.
3. Optional but recommended: a webhook endpoint at `https://playsquarespool.com/api/webhooks/stripe`
   for `checkout.session.completed` and `checkout.session.async_payment_succeeded`; put its signing
   secret in `STRIPE_WEBHOOK_SECRET`. Signatures are verified over the raw body with a 5-minute
   tolerance; without the secret the endpoint answers 404.
4. Test with Stripe's test keys first: test checkout sessions are recorded with `environment = test`.

Checkout is a redirect to Stripe's page, so no card data and no Stripe script reach our pages and the
CSP is unchanged.

## App Store (iOS)

1. App Store Connect → the app → In-App Purchases: a **Consumable** with product id
   `com.playsquarespool.app.adfree_board` (or set `APPLE_PRODUCT_ADFREE`). Consumable, not
   non-consumable, because an organizer can buy it once per board. Fill in the localized name,
   description, price and the review screenshot (the editor card).
2. Users and Access → Integrations → **In-App Purchase** keys: create a key, note the Issuer ID and
   Key ID, download the `.p8` once. Secrets: `APPLE_IAP_ISSUER_ID`, `APPLE_IAP_KEY_ID`,
   `APPLE_IAP_PRIVATE_KEY` (the `.p8` contents). The bundle id comes from `APNS_BUNDLE_ID`.
3. Xcode: add the **In-App Purchase** capability to the App target. `PurchasesPlugin.swift` is in
   `ios/App/App/` and registered in `MainViewController.swift`; it was written without Xcode, so
   build it and fix any compile errors before the next TestFlight upload.
4. Test with a Sandbox tester (Settings → App Store → Sandbox Account on the device). Sandbox
   transactions are found on Apple's sandbox host and recorded with `environment = sandbox`.
5. Review notes: say the purchase removes advertising on one board and that no money for the pool
   moves through the app.

Apple keeps 15% under the Small Business Program (30% otherwise); Stripe about 2.9% + 30¢.

## Operations

- `GET /api/admin/boards/:id/upgrade` lists the board's purchases (provider, amount, environment).
- Refunds: Stripe refunds do nothing automatic today (the board stays ad-free); handle by hand if ever
  needed. An Apple refund sets `revocationDate` on the transaction, which blocks a later confirm
  but does not undo a grant already made.
- Deleting a board deletes its purchase rows (cascade). There is no transfer between boards.
