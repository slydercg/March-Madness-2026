# Roadmap

Written December 17, 2026, the day Squares Pool 1.0 was submitted to App Review.
Effort is in working days for one engineer plus review. Order inside a phase is the
suggested build order. Status is updated as items land.

## Phase 1: trust and recovery (January 2027)

The two gaps a user hits first: "I forgot my password" and "did the game end?". Both
need email and push plumbing that later phases reuse.

| Item | Effort | Status | Notes |
|---|---|---|---|
| Password reset by email | 2 days | Built, gated | Live code; domain onboarded Dec 17. **Go-live gate:** Workers Paid ($5/mo), without it reset mail only reaches verified addresses. Decided to stay on Free until launch nears.  Cloudflare Email Sending via the `EMAIL` binding. Token hashed at rest, 30-minute expiry, single use, every session ends on reset. `/api/auth/forgot` always answers 200. |
| Email verification | 1 day | Built, gated | Sign-up mails a 24-hour confirmation link; Account shows "Not confirmed" with a resend button and the editor's share card nudges. Unverified accounts still work. **Go-live gate:** the same Workers Paid step as password reset, then set `REQUIRE_VERIFIED_EMAIL=1` so creating a share link needs a confirmed address. |
| Push notifications (iOS) | 4 days | In progress | Device tokens registered from the app, outbox table, Durable Object alarm sends "numbers drawn", "you won a square" and "game over" pushes. Sender transport is decided in `docs/PUSH.md`. |
| Error monitoring | 1 day | Live | Sentry on the Worker and Durable Object; client errors relayed through `/api/client-errors` so the CSP stays third-party free. Reporting to Sentry project `squares-pool` since Dec 17 (docs/MONITORING.md). |
| Durable Object backups to R2 | 1 day | Live | Nightly export of every table as gzip JSON to the `squares-pool-backups` bucket from the housekeeping alarm; 30 days kept; `GET /api/backups` shows the last run; restore in docs/BACKUPS.md. |

## Phase 2: organizer tools (February 2027, before the Super Bowl)

| Item | Effort | Status | Notes |
|---|---|---|---|
| Payment tracking | 3 days | Built | Price per square, Venmo/Cash App/PayPal/Zelle handles, per-square paid ticks on an admin Payments page with a "who still owes" list; participants see their own balance and pay chips. Editable after lock. No money moves through us. |
| More winning rules | 2 days | Built | Reverse square and touching-squares bonuses, each a per-board percentage of every payout, set in the editor and explained in words on the Payouts tab; bonus winners show in standings, the grid, sheets, activity and pushes. Quarter and halftime payouts already exist for Super Bowl and single-game CFP boards. |
| Board templates | 1 day | Built | "Start from" picker in the New board sheet: copies names, team color, sponsor, price and pay handles, and the payouts when the event matches. Numbers are drawn fresh and paid marks start clear. |
| Sponsor slot and ads | 2 days | Built | Organizer's "Presented by" line now counts views and taps (shown in the editor). A house-ad strip on read-only views, configured per event and date window in `HOUSE_ADS`, with Google AdSense (non-personalized, website only) filling unsold space once `ADSENSE_CLIENT`/`ADSENSE_SLOT` are set. docs/ADS.md. Sponsor logo upload: JPEG/PNG/WebP ≤ 2 MB into the `squares-pool-media` R2 bucket, served at `/media/…`, shown beside "Presented by" on the board. AdMob in the app is still open. |
| Ad-free board (paid) | 2 days | Built, gated | One-time purchase per board: Stripe Checkout on the website, StoreKit 2 consumable in the app, both confirmed server-side before the board's ad slot empties and its keepsakes lose the credit line. **Go-live gate:** Stripe price + keys and the App Store Connect product + API key (docs/PURCHASES.md); the card says "Not available yet" until then. |
| Branded business boards | 2 days | Built, gated | Board kind `branded`: business name/logo as "Brought to you by", offer line, prize text per round, button, fine print; no price or payments; preview banner until a per-event Stripe activation (`STRIPE_PRICE_BRANDED`), which also makes the board ad-free. docs/BRANDED.md. |
| Photo import limits | 0.5 day | Built | 4 imports per board and 8 per admin per UTC day (`IMPORT_DAILY_PER_BOARD`, `IMPORT_DAILY_PER_USER`), attempts counted whether or not the photo was readable; the editor shows what is left and disables the button at 0. On top of the existing 10-per-IP-per-hour limiter. |

## Phase 3: reach (March 2027, NCAA tournament)

| Item | Effort | Status | Notes |
|---|---|---|---|
| App Store smart link | 0.5 day | Blocked on Apple | `/app` becomes a Universal Link with App Store fallback once the app is live. Needs the Apple ID number from App Store Connect. |
| Android | 5 days | Not started | Capacitor Android target, Play listing, Digital Asset Links for passkeys. Push via Firebase (the same outbox feeds it). |
| Accessibility pass | 2 days | Built | Dynamic Type: the root size follows iOS text size and every type size is in rem. Grid: a caption, header digits read as "Win 7" / "Lose 3", each square reads name, digits, winnings, live and "yours". Tabs follow the ARIA pattern (ids, `aria-controls`, roving tabindex, arrow keys). Sheets focus their title, trap Tab, make the page behind inert and return focus on close. Error toasts are alerts. axe: 0 violations on 8 pages. Reduced motion was already honored. |
| Season archive | 1 day | Built | Boards whose season has rolled over, or whose games are all final, are flagged `past`: "My boards" files them under a collapsible "Past pools" list (open when nothing current remains), the board page says "Season over", and share links keep working. Past boards still serve as templates for the new season. |

## Built after launch

| Item | Status | Notes |
|---|---|---|
| Collection nudges | Built Dec 18 | Payments page: "Remind" opens a text with what the person owes, a pay link with the amount filled in and the board link (addressed to the number they gave when requesting squares, if any); "Remind everyone who owes" steps through them one text at a time; "reminded 2h ago" per name, stored on the board for co-admins. Share page: a pinned banner shows the viewer's own balance with amount-prefilled pay chips. |
| Square requests from the share link | Built Dec 18 | A visitor taps "Get squares" on the share page, gives a name and a count (no account), and sees the total with the organizer's Venmo, Cash App or PayPal link prefilled with the amount and a note. The admin gets a push and a "Square requests" card in the editor: Place (paid or unpaid) writes the name onto the next open squares; Decline closes it. The share-page note turns into the person's squares once they're placed. |

## Ongoing

| Item | Effort | Status | Notes |
|---|---|---|---|
| Dependency and secret hygiene | 0.5 day | Built | `.github/workflows/ci.yml` runs tests, `npm audit` (production deps fail on high/critical) for the three manifests, and a gitleaks history scan on every PR, push to main and weekly. `.github/dependabot.yml` groups minor/patch bumps weekly for npm and Actions. Baseline Dec 18: 0 advisories, no secrets in history. |
| Session hardening | 0.5 day | Built | "Change password" in Account (needs the current one) rotates this session and ends every other; "Where you're signed in" lists live sessions with device and last-active time, each revocable. |
| support@ forward | 0.1 day | Not started | Same Email Routing rule as privacy@. |
| ESPN data terms | n/a | Open question | The public scoreboard JSON has no published license. Keep the cache TTLs long, show the ESPN logo credit; the fallback feed below reduces the single-vendor risk. |
| Board-first share page | Built Dec 18 | The grid is the hero: title → one-line "now" strip (countdown, or live score with the square winning right now) → the board → your ledger (won, squares, wins) and pay line. "Which name is yours?" is a chip-shaped native dropdown on the board's header row, sticky on phones; all ten columns fit a 390px phone with no horizontal scroll (names truncate; the tap sheet has the full name). Alternatives A, C and D are in `design/board-variations.html`. |
| Appearance: Light / Dark / System | Built Dec 18 | A sun/moon button in the top bar (every page, signed in or not) opens a three-way control; the same control sits on the Account page under "Appearance". The choice is per device (`localStorage` `theme`); `js/theme-boot.js` applies it before first paint so there is no flash. System follows the device as before. |
| Keepsakes | Built Dec 19 | Once the numbers are in, anyone on the board can print it as a letter-landscape poster: the full grid with winners marked, the winners list, the sponsor's logo and name, and a Squares Pool credit. Once a payout lands, every win has a 1080×1350 winner card (name, amount, unit, score, square, board, sponsor, credit) drawn in the browser and shared through the system sheet or saved as a PNG. Free version only; the credit-free paid version is planned (`web/js/keepsake.js`). |
| Sport themes | Built Dec 19 | Each board has a theme (`board.theme`): Auto follows the event's sport, or the organizer picks Classic, Court (hardwood, painted lines, orange) Gridiron (turf, yard lines, gold), Diamond (grass, infield dirt, baselines) or Pitch (mown stripes, penalty area) in the editor's Look card; Diamond and Pitch are ready for the baseball and soccer events in docs/SPORTS.md. The theme paints a hero behind the title and sponsor line, a scoreboard-style now line, the grid axes and the live cues; names and squares stay plain. Tab icons follow the sport. All CSS gradients, nothing new for the CSP (`web/css/themes.css`). |
| Coming up | Built Dec 19 | `GET /api/events/upcoming` lists every supported event starting in the next 180 days (feed schedule when posted, projected start otherwise). My boards shows them under "Coming up" with a "Start a board" shortcut that preselects the event, and marks events you already run a board for. |
| Live board cues | Built Dec 19 | The square winning right now carries a pulsing dollar badge and a glowing edge, and its row and column headers light up so the score can be read off the axes. Names are centered. On desktop, hovering a won or winning square shows the same details as tapping it. A legend sits under the grid. The Account page footer shows the web bundle stamp (`js/version.js`) and, in the app, the native plugins it was built with. |
| Score feed fallback | Built Dec 18 | Automatic failover: ESPN primary → two ESPN mirror hosts → last copy in memory → last snapshot in Durable Object storage → NCAA.com scoreboard overlay during a game day (college events only). The board shows "Scores delayed · last update N min ago" or "Live scores are coming from NCAA.com"; `/api/status`, `#/status` and the admin feed panel name the source. docs/MONITORING.md → Score feed failover. |
| Status page | 0.5 day | Built | `GET /api/status` rolls up API, database, each score feed, email, push and the nightly backup; `#/status` shows it (linked from the front page and Account) with an optional `STATUS_NOTICE` banner. An independent Sentry uptime monitor checks `/healthz` every 5 minutes (docs/MONITORING.md). Cloudflare's own Health Checks need a Pro zone, so Sentry's was used. |

## Done in 1.0

Cloudflare Workers port with a SQLite Durable Object, redesigned UI, logo, live
scores for NCAA, CFP, NFL playoffs and the Super Bowl, passkeys and Face ID, Turnstile
on sign-up (framed for the iOS app), photo import of paper sheets, printable squares
sheet with QR code, privacy policy, privacy@ forwarding, iOS app submitted to App Review.
