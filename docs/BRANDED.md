# Branded boards for businesses

Bars, restaurants and dealerships already run Super Bowl squares on paper. A **branded board** is
the same board with the business on it: their name and logo at the top ("Brought to you by"), an
offer every square gets, a prize for each round that the business supplies, and a button to their
site. **No money changes hands**: squares are free, there is no price per square and nothing to mark
paid, and the board says so in its fine print. That keeps it a promotion, not a pool, which is what
App Store guideline 5.3 and most state rules want (docs/APP_STORE.md).

Priced **per event**: setting up and previewing is free; activating the board for its event is a
one-time purchase (`BRANDED_PRICE_LABEL`, default `$149`; the real price lives in Stripe). Activation
removes the "Preview board" notice everyone sees, turns the ad slot off and gives clean keepsakes.

## For the business (what the organizer does)

1. **New board → "Branded board for a business"**, with the business name. The name becomes the
   board's "Brought to you by" line; the logo and website go in the Look card.
2. **Prize values** (the payouts card): the dollar value of each round's prize. They add up to
   "Prizes worth $…" on the board.
3. **Business & prizes** card: the offer on every square, what each round wins ("$50 gift card",
   "Free wings for a month"), an optional button ("Book a table" → their link), and their own fine
   print ("One prize per person. Must be 21+ to claim.").
4. Names go in as usual: the business takes them at the counter, or people claim squares through
   the share link's request flow. Numbers are drawn in the app so the draw is visibly fair.
5. **Activate** (the Branded board card, website only): Stripe Checkout, back to the editor, done.
   The iOS app shows the card but points to the website for the purchase.

## What participants see

- "Brought to you by <business>" with the logo, then the offer line and the button.
- Each round lists the prize text next to its value; results and the winner card use the prize text.
- Fine print: "Prizes are provided by <business>. Squares are free; no purchase is necessary and
  this app doesn't collect or send money." followed by the business's own terms.
- Until activation, a "Preview board · not yet activated by the business" banner at the top.

## Data and API

- `boards.kind` is `pool` (default) or `branded`; `boards.brand` is JSON
  `{ offer, prizes: { <unitKey>: text }, cta: { label, url } | null, terms }`; `boards.branded_at`
  is set by activation, which also sets `ad_free_at`.
- `POST /api/admin/boards` takes `kind: 'branded'` and `business`; a branded template copies the
  kind and brand to the new board (activation is per board).
- `PATCH /api/admin/boards/:id/brand` updates the brand (prize keys must be the event's rounds;
  blanks are dropped; the button link is normalized like sponsor links). Allowed after the lock.
- `PATCH /api/admin/boards/:id/payments` answers 400 on a branded board.
- `GET /api/admin/boards/:id/upgrade` adds `branded: { active, activeAt, product, price, web }`;
  `POST …/upgrade/checkout` with `{ product: 'branded_board' }` starts activation; the confirm and
  webhook paths are shared with the ad-free purchase (docs/PURCHASES.md). Secret:
  `STRIPE_PRICE_BRANDED`.

## Selling it

- The pitch: "Your Super Bowl squares, on every customer's phone, with your logo and your offer,
  for less than one table's bar tab." Target local bars and pizza places two to three weeks before
  the Super Bowl, car dealers before the NCAA tournament.
- The preview is the demo: set the board up for them in five minutes and send the link.
- Later: a "Featured" tier (share-preview image with their logo, an emailed reach report) and season
  packages (docs/MONETIZATION.md).
