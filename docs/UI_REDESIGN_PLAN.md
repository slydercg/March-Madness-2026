# Interface redesign: research and execution plan

Goal: replace the current interface with a clean, distinctive one that people can use without
thinking. Organizers should be able to run a pool, and participants should be able to see how
their squares are doing at a glance. It should ship before the iOS App Store launch, and the
first real test is the NFL playoffs (Wild Card weekend, Jan 16, 2027). The hard deadline is
Selection Sunday (Mar 14, 2027).

We research and build at the same time. Research is quick and runs alongside each build phase,
so every phase ships only after five real people have used it.

---

## 1. Who we're designing for

| | Organizer (admin) | Participant |
|---|---|---|
| Who | Parent, coach or office organizer running a fundraiser board | Family and friends who bought squares |
| How they arrive | Signs up, creates a board | Taps a link in a group text, usually on a phone, often not signed in |
| How often | Heavy at setup, then checks a few times per game | Short glances during games: "did I win?" |
| Job to be done | "Get the board filled, paid and drawn, then share it without fielding 30 texts." | "Show me my squares and whether I'm winning, right now." |
| Biggest fear | Getting money or numbers wrong in front of people they know | Missing that they won, or not understanding how the board works |

**Design priority:** the participant's 10-second check-in decides whether the app feels good.
The organizer's setup flow decides whether boards get created at all.

## 2. What feels wrong today (audit, to confirm with users)

These come from reviewing the current build. Treat them as hypotheses until the research
confirms them.

**Looks machine-made**
- Every surface is the same rounded dark card, with the same 1px border and the same grey
  label style.
- Five tabs with equal weight (Scores, Grid, Standings, Payouts, Activity) as a segmented
  control. Nothing says what matters most.
- System fonts only, a generic green accent, all-caps micro-labels (`WILD CARD $25 a game`).
- No sense of the event, the organization or the money involved. It could be any app.

**Hard to use**
- A board opens on **Scores**, which before kickoff is a row of `TBD vs TBD / Time TBD` cards:
  the most useless screen at the most important moment, the first visit from the shared link.
- "Where are my squares?" has no answer on the first screen. The grid is a tab away, and your
  own squares aren't summarized anywhere.
- The date chips (`SAT 1/16 … SUN 1/31`) give equal weight to days with no games.
- Dark mode is forced on desktop browsers set to dark, and grey-on-near-black text is low
  contrast (`--ink-3` on `--surface`).
- Wide screens leave a lot of empty space. The layout is a phone column stretched out.

**Bugs found along the way:** the toast never dismissed (fixed in 4772982).

## 3. Research plan

| Study | Method | Who | Size | When | Answers |
|---|---|---|---|---|---|
| A. Baseline | Usability test of today's app on a phone, remote, think-aloud | Participants via a shared link | 5 | Week 1 | Where do people get lost? Can they find their squares and winnings? |
| B. Organizer interviews and setup test | 45-min interview plus watching them set up a real board | People who have run a squares pool (paper or app) | 5 | Week 1 | How do they run pools today: money, names, draw, sharing? What goes wrong? |
| C. First impression | 5-second test and preference test of 2–3 visual directions | Mix | 15–20 | Week 2 | Which direction feels trustworthy, fun and not generic? |
| D. Prototype validation | Same tasks as A, on the redesigned build | New participants | 5 | End of each phase | Did we fix it? Task success and time |
| E. In-product | Lightweight analytics (Cloudflare Web Analytics is already on) plus a one-question prompt after a game ends | All users | – | From launch | Ongoing signal |

**Recruiting:** start with the Highland Hornets parents and coaches (warm audience, real
boards) plus 2–3 office-pool organizers outside the team, so we don't design only for one
group. Offer a free featured-sponsor slot or a small gift card.

**Logistics:** remote over FaceTime or Zoom with screen share from a phone. One facilitator,
one note-taker. Record with consent.

### Participant usability test (studies A and D), about 20 minutes

Setup: "Your friend organized a squares pool for the NFL playoffs and texted you this link.
You bought 3 squares under the name Jamie."

| # | Task | Success | Target |
|---|---|---|---|
| 1 | Open the link. What is this, and what happens next? | Explains a squares pool in their own words | 4/5 |
| 2 | Find your squares. | Points at all 3 | under 10 s |
| 3 | Which numbers did you get? | Correct pairs | 5/5 |
| 4 | (Live game) Who wins this quarter if the score stays like this? | Correct square or name | 4/5 |
| 5 | How much have you won so far, and how much is still possible? | Correct amounts | 4/5 |
| 6 | When does the next game start? | Correct | 5/5 |

Then ask: SUS (10 questions); "What would you text the organizer about?"; "Would you want
this as an app on your phone?"

### Organizer interview guide (study B), about 45 minutes

1. **Warm-up (5 min).** Role and which pools they've run. How many people, what stakes, what cause.
2. **Context (10 min).** Walk me through your last pool from start to finish. Where did
   names, money and the number draw happen? What tools did you use (paper, spreadsheet, group text)?
3. **Deep dive (15 min).** The worst moment of running it. How do people find out they won?
   How do you prove the draw was fair? Who asks you the most questions, and what about?
4. **Hands-on (10 min).** Set up a real board in the app, thinking aloud: create, add names,
   set payouts, draw, share. We watch and don't help.
5. **Wrap-up (5 min).** If this app did one thing perfectly, what should it be? Anything we missed?

Note-taking codes: `MONEY`, `NAMES`, `DRAW/TRUST`, `SHARE`, `LIVE`, `CONFUSED`, `DELIGHT`.

### Synthesis

- Affinity-map observations by code within 48 hours of each round.
- Plot findings on an **impact × effort** matrix. High-impact items go into the next phase.
- Keep a one-page **highlight reel** of quotes and clips for each round. That's what we review
  together before each phase starts.
- Journey map for each role, built from section 1 and corrected by study B.

## 4. Design direction (to validate in study C)

**Idea: "the pool sheet, live."** The grid is the product. Make it beautiful and the center of
the app, the way a well-made paper pool sheet is the center of the party. Everything else
supports it.

- **Light by default and warm,** like paper (off-white, ink, one strong color). Dark mode
  stays, but follows the device instead of defining the brand.
- **Team color per board.** The organizer picks their team's color, for example Hornets
  gold/black, and it carries the board. That instantly makes it feel like *their* pool, not a
  template.
- **Typography with character, self-hosted** (the security policy allows fonts only from
  'self'). A condensed sports-style face for numbers, scores and the grid digits, plus a clean
  humanist sans for text. Candidates: *Barlow Condensed* or *Oswald* with *Inter* or *Source
  Sans 3*. The final pick comes from study C.
- **Fewer, more purposeful surfaces:** content on the page, cards only where something is
  tappable, real hierarchy (one hero per screen), sentence-case labels.
- **Motion where it carries meaning:** the number draw, a winning square lighting up, score
  changes. Nothing decorative.
- **Sponsors given a real place:** one tasteful "Presented by" slot per board, designed in
  from the start, not bolted on.

Study C tests three moodboards of the board screen in this direction: *Paper* (warm, light,
ink grid), *Scoreboard* (dark, stadium lights, condensed numerals) and *Clubhouse* (team color
led).

## 5. Execution plan

Each phase ends with study D (5 users), and the phase ships only when its target is met.

### Phase 0: Foundations (3–4 days)
**Status: done (Dec 16).** Direction: Paper with per-board team color; the tokens make Scoreboard
or Clubhouse a one-file swap if study C prefers them.
- `web/css/tokens.css`: Barlow and Barlow Condensed self-hosted (`web/fonts`, SIL OFL), type
  scale, spacing, radius, shadows, light and dark themes. The theme follows the device, and
  `<html data-theme>` can force one.
- `web/js/color.js`: any team color is made readable in both themes. Text and links get an
  adjusted shade; filled buttons keep the true color when a label reads on it.
- All existing components restyled onto the tokens: condensed numerals for scores, money and
  grid digits; sentence-case labels; underline tabs; money in green; your squares outlined.
- New components for Phase 1: game strip, hero stat, sponsor slot.
- Style guide: `/styleguide.html` (noindex), with a theme switch and a team-color picker.
- `server/test/contrast.test.js`: every token text pair meets WCAG AA in both themes, and so
  does any team color.

- Design tokens: colors including per-board team color with automatic accessible contrast;
  type scale; spacing; radius; elevation.
- Self-host the chosen fonts and keep `font-src 'self'`.
- Component set: button, field, list row, stat, grid cell, game strip, sheet, toast, empty
  state, sponsor slot.
- Contrast pass so all text meets WCAG AA in light and dark.
- **Done when:** a style sheet page renders every component in both themes, and `/simplify`
  and accessibility checks pass.

### Phase 1: Participant board (the 10-second check-in), about 1 week
- The shared link opens on **Your board**: a hero with your squares, your numbers, money won
  and what's live now. If you're not identified, ask "Which name is yours?" once and remember it.
- **Grid first:** full-width, your squares highlighted, the live winning square pulsing, team
  axes clearly labeled; pinch or tap to zoom on phones.
- A **"Now / Next" game strip** replaces the date chips: the live game with "if it ends now,
  ___ wins", then the next game and kickoff time.
- Tabs go from 5 to 3: **Board** (grid plus my squares), **Games** (scores by round), **Money**
  (payouts and standings). Activity moves into a feed under Money.
- Before kickoff: a countdown, "numbers drawn ✓ / not yet", and how payouts work, in place of
  TBD cards.
- **Target:** task 2 under 10 s, tasks 2–5 at 90% success, SUS of at least 80.
- **Status: built and deployed (Dec 16).** Your-board hero with numbers as tappable chips,
  "Which name is yours?" with name suggestions, Now/Next game strip with "If it ends now",
  pre-kickoff countdown and checklist, three tabs (old tab links still work), Activity under
  Money with "Show all". Pinch-to-zoom on the grid is not done yet; the grid scrolls sideways.
  The usability targets need Study D to measure.

### Phase 2: Organizer flow, about 1 week
- **Setup checklist** on the board: 1) Event and game, 2) Price and payouts, 3) Names (paste
  a list or import a photo), 4) Draw numbers, 5) Share. Each step shows done/not done. Sharing
  is blocked until the board is complete.
- Names entry: paste, autocomplete, duplicate warnings and a filled count ("87/100 sold").
- **Number draw as a moment:** an animated reveal that participants can watch live, with a
  timestamped record for trust.
- Share sheet: a link, a QR code for printing, and a ready-to-send group-text message.
- **Target:** a new organizer creates, fills (paste 100 names), draws and shares in under 5
  minutes, with no help.
- **Status: built and deployed (Dec 16).**
  - Setup checklist on the editor (event, payouts, names, draw, share), hidden once all five
    are done. Each step jumps to its section.
  - Names: "Paste a list" (one per line, `x3` for multiple squares, random or in-order
    placement into open squares only), a live "87/100 sold" count, autocomplete from names
    already on the board, and duplicate-spelling warnings with a one-tap fix.
  - Draw: confirms first (warns if squares are still open), then the numbers animate in. The
    draw time is recorded and shown to participants ("drawn at random by Squares Pool on…");
    numbers typed by hand say so instead. Participant pages check every 15 seconds while
    waiting for the numbers, so people can watch the draw arrive.
  - Share sheet: link, an editable group text, a QR code (decoded and checked in testing), a
    printable one-page sign, and a QR download.
  - Team color (10 presets or any color, contrast-corrected) and a "Presented by" sponsor
    line, both changeable after the lock. This settles decision 2 (any color).
  - Changed from the plan: sharing is not blocked while the board is unfinished. The organizer
    is told what is missing and can share anyway, because many pools share the link to sell
    the squares. "Price" is not in this phase; boards have no per-square price yet.

### Phase 3: Front door and empty states (3–4 days)
- Landing page: what it is in one sentence, a real board preview, and one call to action for
  each role.
- Sign-up and sign-in: shorter, passkey-first, the invisible CAPTCHA already in place.
- "My boards" as a clean list showing status (setup, live, final) and your winnings per board.
- Every empty, error and offline state written and designed.
- **Status: built and deployed (Dec 16).**
  - Landing: one-line pitch, an example live board built in HTML, "Run a pool" (straight to
    `#/signup/run`) and "I got a link" (paste a link to open it), three-step how-it-works, and
    the events covered.
  - Sign-up: one form per role (`#/signup/run` creates the account and first board;
    `#/signup/join` is account only), shorter copy. Sign-in is unchanged (passkey first).
  - My boards: each board shows a status (setting up with sold count, ready with kickoff,
    live now, next game, final) and either your winnings (from the name you picked on that
    board) or, for organizers, paid out of the pool. Anyone can start a board from here.
  - Empty and error states: no boards (paste a link or set one up), board with no names yet,
    dead share link, missing board, offline (with a banner and automatic reload when back
    online), rate-limited and server errors, each with one next step and a Try again button.
  - Logo: four sport-neutral options were reviewed; logo D ("Bold grid") replaced the
    basketball mark in `web/assets/icon.svg` and `icon.png`.

### Phase 4: Polish and iOS (3–4 days, needs the Mac build)
- Safe areas, haptics on a win and on the draw, native share sheet, Face ID flow.
- App Store screenshots taken from the new design.
- Performance budget: first paint under 1 s on a mid-range phone, no layout shift on the grid.

**Status (web side done):**
- Safe areas: notch and home-indicator insets on the top bar, tab bar, sheets, toasts and sticky save bar.
- Haptics: a success tap when your name wins a game and a medium tap when the numbers are drawn
  (the board watcher and the organizer). `@capacitor/haptics` on iOS, a short vibration on Android
  browsers, nothing with Reduce Motion on.
- Share: the system share sheet on iOS (`@capacitor/share`) and on phones (`navigator.share`).
- Face ID: sign-in token in the Keychain behind Face ID (`@capgo/capacitor-native-biometric`).
- Performance, measured on a Pixel 5 profile with 4x CPU slowdown: every module is preloaded in
  parallel (was a four-level import waterfall), the QR encoder loads only with the share sheet,
  and the top bar's height is reserved so the page doesn't jump. Landing page layout shift went
  from 0.072 to 0.0001; the board shows 0. First paint is about 0.46 s locally; on production
  it was 1.9 s before this change, and gets measured again after deploy.
- Still to do on the Mac: the iOS build, screenshots, and testing on a device.

### Timeline

| Week | Research | Build |
|---|---|---|
| Dec 21 | Recruit; run study A (baseline) and study B (organizers) | Phase 0 |
| Dec 28 | Study C (directions); synthesize A and B | Phase 1 |
| Jan 4 | Study D on Phase 1 | Phase 2 |
| Jan 11 | Study D on Phase 2 | Phase 3; **NFL Wild Card Jan 16 = first live use** |
| Jan 18+ | Study E (live signal) | Phase 4, iOS build, TestFlight |
| by Mar 1 | – | App Store submission ahead of Selection Sunday (Mar 14) |

## 6. Success metrics

| Metric | Today (study A) | Target |
|---|---|---|
| Participant finds own squares | measure | under 10 s, 5/5 |
| Participant task success (tasks 2–5) | measure | at least 90% |
| SUS | measure | at least 80 |
| Organizer setup to share | measure | under 5 min, no help |
| "Looks like a real product" (5-second test, 1–5) | measure | at least 4.2 |
| Shared-link visits that view the grid | Web Analytics | at least 80% |

## 7. Decisions needed

1. **Visual direction:** let study C decide, or pick one of Paper, Scoreboard or Clubhouse now
   to save a week.
2. **Per-board team color:** allow any color (contrast-corrected automatically), or a curated
   palette.
3. **Participant identity:** "Which name is yours?" (no account) as the default for shared
   links, with accounts optional. Recommended.
4. **Research participants:** OK to recruit from the Hornets families, plus who owns
   scheduling.
