# App Store listing — Squares Pool

Paste-ready text for App Store Connect. Character limits are Apple's.

## App information

| Field | Value |
|---|---|
| Name (30) | `Squares Pool: Live Scores` — the bare name "Squares Pool" is already taken in App Store Connect by another developer (Xcode's upload reported *The App Name you entered is already being used*). The home-screen name stays **Squares Pool** (CFBundleDisplayName). |
| Subtitle (30) | `Live scores for your pool` |
| Primary category | Sports |
| Secondary category | Utilities |
| Bundle ID | com.playsquarespool.app |
| SKU | squarespool |
| Content rights | Does not contain, show, or access third-party content (ESPN scores are facts, logos are shown as team identifiers) |

## Promotional text (170, editable without a new build)

`Running a squares pool for the playoffs, the CFP or the Super Bowl? Set up the board in minutes, send one link, and let the scores do the rest.`

## Description (4000)

```
Squares Pool runs the squares board so you don't have to.

Set up a board in minutes, draw the numbers in front of everyone, and send one link. From then on the scores update on their own, every square knows where it stands, and nobody has to text the organizer to ask who won the quarter.

FOR ORGANIZERS
• Create a board for the NFL playoffs, the Super Bowl, the College Football Playoff, a single CFP game, or the NCAA tournament.
• Add names by typing, pasting a list from a spreadsheet or group text, or taking a photo of the paper sheet. Names already on the board are never overwritten.
• Draw the numbers with one tap. The draw is random and recorded, so everyone can see it was fair.
• Set the payouts per quarter or per game. The app works out who wins what as each game ends.
• Share one link. Participants don't need an account to open it.
• Add a co-admin, pick your team color, and print a blank sheet for people who buy squares in person.

FOR PLAYERS
• Open the link, tap "Find my squares", and your squares light up.
• See live scores, the leading square in every game, and what you've won so far.
• Follow boards you're in from one place, with Face ID sign-in.

HOW IT WORKS
A squares board is a 10 by 10 grid. Each row and column gets a digit from 0 to 9, drawn after the board is full. When a quarter or game ends, the last digit of each team's score picks the winning square.

Squares Pool is free. The app keeps score and shows standings; it does not collect, hold, or pay out any money. Payouts, if any, are arranged between the organizer and the group under their own local rules.
```

## Keywords (100)

`squares,super bowl,football,pool,playoffs,bracket,office pool,march madness,fundraiser,scores`

(89 characters. Don't repeat words that are in the name or subtitle; Apple indexes those already.)

## URLs

| Field | Value |
|---|---|
| Support URL | https://playsquarespool.com |
| Marketing URL | https://playsquarespool.com |
| Privacy Policy URL | https://playsquarespool.com/privacy |

Support contact: set up `support@playsquarespool.com` → hello@scgstudios.biz in Cloudflare Email Routing (same steps as privacy@) and put it on the landing page footer. Apple also asks for a support email in the App Review contact fields; use that address.

## Age rating questionnaire

Answer **None** to everything except:

| Question | Answer | Why |
|---|---|---|
| Contests | Infrequent/Mild | A squares board is a contest among friends |
| Gambling (simulated) | None | No casino or betting mechanics |
| Unrestricted web access | No | WKAppBoundDomains limits the web view to our domain |

Expected rating: **4+** (Contests alone doesn't raise it). If Apple's reviewer reads the app as facilitating gambling (guideline 5.3), see Review notes.

## App privacy ("nutrition label")

Data collected, all **linked to the user**, **not used for tracking**:

| Data type | Purpose | Collected from |
|---|---|---|
| Contact info → Email address | App functionality (sign-in) | Account holders only |
| Contact info → Name | App functionality (shown to co-admins) | Account holders only |
| User content → Other user content | App functionality (board names, names in squares) | Account holders only |
| Identifiers → User ID | App functionality | Account holders only |

Not collected: location, purchases, financial info, browsing history, search history, diagnostics, contacts, photos (the board photo is sent for transcription and not stored; declare **Photos or Videos: not collected**, and mention transcription in the privacy policy, which it does).

Third-party SDKs: none that collect data. ESPN logo images are fetched like any web image.

## App Review information

Sign-in required: **Yes** for organizer features, **No** for viewing a board.

Demo account: create one just for review, e.g. a `review@…` account on a board that is already drawn, with a share link, and paste both into the review notes. Sign-up itself also works for the reviewer (Turnstile is on; it is invisible unless Cloudflare asks for a tap).

Review notes (paste):

```
Squares Pool is a free scorekeeping app for "squares" boards, a common fundraiser and office-pool format. The app does not collect, hold, transfer or pay out any money; there is no in-app purchase, no wallet, no payment integration and no odds. It shows scores from public ESPN data and tells participants which square each game result lands on. Any payouts are arranged by the organizer outside the app, which the app states on the landing page and in the privacy policy.

To review as an organizer: sign in with the demo account below, open the board "<name>", and try Draw numbers (already drawn on this board), Share, and Import from photo. To review as a participant: open the share link below without signing in and tap "Find my squares".

Demo account: <email> / <password>
Share link: <url>

Face ID sign-in and passkeys use the standard iOS APIs and the webcredentials association at https://playsquarespool.com/.well-known/apple-app-site-association.
```

## Version information

| Field | Value |
|---|---|
| Version | 1.0 |
| Copyright | 2026 SCG Studios |
| What's New (first release) | `First release.` |

## Screenshots

`docs/app-store/screenshots-6.3/` — five 1206×2622 PNGs for App Store Connect's "iPhone with Dynamic Island (medium display)" slot, which is the one it asks for first (`node scripts/appstore-screenshots-63.mjs`). `docs/app-store/screenshots/` holds the same five at 1320×2868 for the 6.9" slot if it is offered. Both sets are in this order with these captions if you add text frames later:

1. Landing — *Run a squares pool in minutes.*
2. Live board — *Scores update on their own.*
3. Find my squares — *Everyone sees their squares, no texting you.*
4. Games — *Every game, every quarter.*
5. Money — *Who wins what, worked out for you.*

Apple generates the 6.5" and 5.5" sets from the 6.9" upload. The app is iPhone-only (TARGETED_DEVICE_FAMILY = 1), so no iPad screenshots are needed.
