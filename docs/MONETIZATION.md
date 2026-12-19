# Revenue plan: free for everyone, paid by sponsors and ads

**The constraint:** nobody pays to use Squares Pool, admins and participants alike. Revenue
has to come from businesses that want to reach the audience.

**The audience:** the people who look at a board are friends and family of the organizer.
They open it on their phones over and over during a few intense weeks: March, the college
football bowl season, and NFL playoffs through the Super Bowl. That repeated, local,
event-time attention is what we sell.

## Recommended mix, in order

### 1. Event sponsors (main revenue, build first)
One "Presented by …" slot on every **read-only** board view and share-link page. It never
appears in the admin editor, and it's sold **per event**:

| Slot | Shown on | Indicative price* |
|---|---|---|
| National event sponsor | All boards for one event (e.g. Super Bowl week) | $500–$2,500 per event to start; more once we can show impressions |
| Local sponsor | Boards in one area or organization | $50–$250 per board-season |

\*These are starting assumptions to test, not market data.

- **Why first:** we control what's shown, so there are no sportsbook ads and nothing inappropriate next to a youth fundraiser. It needs no third-party ad script, so the strict security policy stays as it is. It earns far more per view than banner networks.
- **Fundraiser angle:** admins can add **their own** sponsor (the pizza place that donated) for free. That's what organizers want, and it gives us a warm list of local businesses.
- **How it's sold:** outside the app, by invoice or a web checkout on playsquarespool.com. Buying an ad slot isn't a digital good used in the app by the buyer, so it shouldn't need Apple in-app purchase. Confirm with App Review before launch.

### 2. Banner ads on read-only views (fills unsold inventory)
- **Placement:** Google AdMob in the iOS app and Google AdSense on the web, **only** on participant views and **never** in the admin editor. One banner below the scores; no pop-ups or video.
- **Non-personalized ads only:** no tracking, so the app never shows Apple's "Allow tracking?" prompt, and the privacy label stays simple.
- **Blocked categories:** gambling and sportsbooks, alcohol and dating. Boards are run by youth-sports parents, and sportsbook ads would also put the App Store review at risk (guideline 5.3).
- **Expected size:** small. For example, 200 boards × 60 viewers × 25 visits = 300,000 views per event, at $1–3 per thousand = **$300–900 per event**. It's worth having as a fallback, not as the plan.
- **Security cost:** Google's policy does not allow AdSense inside iframes (checked Dec 2026), so the sandboxed-frame idea is out. The ad script runs on the page, and the security policy admits Google's ad hosts only once a publisher id is configured. See [ADS.md](ADS.md).

### 3. Affiliate links (small, on-brand)
- **What:** "Get the gear" links next to team names after a game, through Fanatics (via the Impact affiliate network), and "Get tickets" via SeatGeek or StubHub affiliate programs for upcoming games.
- **Disclosure:** clearly labeled as affiliate links.
- **No sportsbook or betting affiliates**, even though they pay the most. They conflict with the youth-fundraiser audience and App Store rule 5.3, and they're illegal in some states.

### 4. "Ad-free board" for admins — built Dec 19 (docs/PURCHASES.md)
- **What:** a one-time **$4.99 per board** (set the real price in Stripe and App Store Connect) that an admin can choose to pay to remove the ad slot from their board for everyone and the credit line from its keepsakes. The organizer's own sponsor line stays. The app stays free; this is opt-in.
- **Apple's cut:** on iOS it is a StoreKit consumable (one per board), and Apple keeps 15% under its Small Business Program. The website checks out through Stripe.
- **Status:** plumbing live, switched off until the Stripe keys and the App Store product exist (the editor card says "Not available yet").

## More ways to earn, ranked by fit (added Dec 2026)

Everything below keeps the app free to use and keeps pool money out of it.

| Idea | What it is | Why it fits | Effort |
|---|---|---|---|
| **Sponsor upgrade for organizers** | The "Presented by" billboard is free. Sell a **Featured sponsor** tier ($20–$50 per board-event, web checkout): logo on the share preview image, a second line of copy, a tap-through stat report emailed to the sponsor after the event. | The pizza place that donated is already in the product; the organizer asks them for $25 to cover it. Warmest lead we have. | Small: a flag on the board, Stripe Checkout link, one email. |
| **Season packages for local businesses** | One business sponsors every board an organizer runs for a season, or every board in a school or league (an admin "organization" grouping). | Youth-sports fundraisers run several pools a year; sponsors want a season, not a game. | Medium: organizations, invoicing. |
| **Branded boards for businesses** | A bar, restaurant or dealership runs its own public squares board (no money, prizes they supply) with their logo, an offer on every square, prize text per round and a button to their site. Priced per event ($149 default label; set in Stripe). **Built Dec 19:** free to set up and preview, activation by Stripe Checkout removes the preview notice and includes ad-free (docs/BRANDED.md). | Businesses already do Super Bowl squares on paper. We are the tool and the audience in one. | Done; needs `STRIPE_PRICE_BRANDED`. |
| **Printable and digital keepsakes** | Season recap: a printable poster of the final grid with winners, and a "Winner" share card. Free with a sponsor logo, or $3–$5 clean. **Built Dec 19 (free version):** poster and winner card from the board page, with sponsor and credit. The clean version comes with the ad-free board purchase. | Turns the result into a souvenir and a social post that advertises the app. | Done. |
| **Affiliate gear and tickets** | Fanatics (Impact) links next to teams after a result; SeatGeek or StubHub for upcoming games listed in "Coming up". | Low effort, on-brand, no sportsbooks. | Small. |
| **"Coming up" placements** | A sponsor line inside the Coming up card and on the empty-state of My boards ("Set up your Super Bowl board, presented by …"). | The highest-intent moment: an organizer about to create a board. | Small: reuse HOUSE_ADS with a placement field. |
| **Push notification sponsor** | "Numbers are in" and "You won" pushes carry a one-line sponsor credit when the board has a featured sponsor. | Pushes are opened at a far higher rate than banners. | Small, once push is confirmed working. |
| **Ad-free board (IAP)** | Built (section 4): Stripe Checkout on the web, StoreKit 2 consumable in the app, server-confirmed. | Opt-in, honest, Apple-compliant. | Done; needs the accounts. |
| **White-label for leagues and media** | A league, radio station or team shop runs boards under its own name and domain for a flat annual fee. | Recurring revenue from a handful of accounts, not thousands of users. | Large: multi-tenant theming, custom domain on the Worker. |
| **Data we can sell without selling users** | Aggregate, anonymous reach numbers in the "Advertise with us" page (boards per state, views per event). Never personal data. | It is what makes every sponsor sale credible. | Small: `GET /api/ads/stats` already counts it. |

Not pursued: sportsbook or casino affiliates and ads (App Store 5.3, audience fit), paid entry or
pool payouts (regulated money movement), selling or sharing user data.

## What we won't do
- **Pool money:** no charging to join a board, and no collecting, holding or paying out pool money. That's regulated money movement and would turn the app into gambling under App Store rule 5.3.
- **Data:** no selling or sharing user data, and no tracking across apps.
- **Ads for admins:** no ads in the admin editor or during sign-up.

## What to build, and when
1. **Before the Super Bowl (Feb 14):**
   - The sponsor slot (built as `HOUSE_ADS`, see ADS.md): per-event targeting and date windows, the admin-entered "Presented by" line, and impression and tap counts kept as daily aggregates, not per-user.
   - A simple "Advertise with us" page on the website.
2. **Before March:**
   - AdSense on web board views (built; needs the AdSense account and two vars, see ADS.md), AdMob in the app after the 1.0 review, plus the blocked-category settings.
   - Privacy label and policy updates.
3. **After we have impression data:** affiliate links, then the optional ad-free purchase.

## Launch checklist
- **Privacy:** the privacy policy and App Store privacy label must list advertising data (AdMob) if banners ship.
- **Age rating:** answer Apple's questionnaire honestly. A pool tracker with real-money pools run offline will probably be rated 17+. Mark AdMob traffic as **not child-directed** only if that rating is accepted, and keep the app non-child-directed in its marketing.
- **Taxes:** sponsor income is business income, so set up the entity, a W-9 and invoicing before selling the first slot.
