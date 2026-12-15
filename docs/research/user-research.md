# User research: Squares pool app

**Status:** research plan plus expert review. **No real participants have been interviewed or tested yet.** Every finding below is a heuristic judgement by the team, made against the legacy page (`legacy/index.html`) and the new client (`web/`). Treat them as hypotheses to confirm or kill in the sessions planned here, before the March tournament.

---

## 1. Research plan

### Goal
Learn whether pool admins can set up and run a board without help, and whether participants can answer "am I winning?" in a few seconds on a phone, during a live game.

### Research questions
1. How do admins run a squares pool today (paper, spreadsheet, group text), and where does it break?
2. What do participants check, how often, and in what context (couch, bar, at a kid's game, at work)?
3. Can a participant find their own squares and current standing without scrolling sideways through 100 names?
4. Do admins trust a photo import enough to save it after review? What makes them fix vs. retype?
5. Is "tipoff lock" understood, and is it seen as fair rather than as a restriction?
6. How do people want to share the board (text, group chat, email), and do they worry about strangers seeing it?

### Method
| Method | Who | N | When | Output |
|---|---|---|---|---|
| Remote semi-structured interviews (30 min) | Admins | 5 | 6 weeks before Selection Sunday | Current workflow, pain points |
| Remote semi-structured interviews (20 min) | Participants | 6 | Same window | Checking habits, needs |
| Moderated usability test on own phone (40 min) | 3 admins + 4 participants | 7 | 4 weeks out | Task success, time, errors |
| Diary check-in (text a screenshot when you open the app) | Participants | 8 | First weekend of the tournament | Real-context usage |
| Analytics review (tab usage, find-name use, share link opens) | All | — | After round 2 | Validation at scale |

Five to seven per group is enough to surface the large usability problems; we are not measuring rates.

### Recruiting
- **Admins:** people who have run a squares or bracket pool in the last two years for 20+ people. Mix of one sports-heavy admin, one parent-group admin (e.g. a youth team fundraiser like the Hornets 11U boards), one office-pool admin.
- **Participants:** bought at least one square last year; at least two who describe themselves as casual fans; at least one 60+; at least one person who uses large text or VoiceOver.
- Exclude anyone who works on the product.
- Incentive: $40 gift card per interview, $60 per usability session.
- Consent: recorded with permission; recordings deleted after synthesis; no real names in notes.

### Success signals
- 5 of 7 usability participants complete all core tasks unaided.
- Participants answer "how much have you won?" in under 10 seconds from the board.
- No admin saves an import without reviewing the highlighted squares.

---

## 2. Interview guides

### 2a. Admins (30 min)

**Warm-up (3 min)**
- Tell me about the last pool you ran. Who was in it, and how did people join?

**Current workflow (10 min)**
- Walk me through setup, from the first message to the first game. What tools did you use?
- How did you fill in names? How did you draw the numbers? How did people know it was fair?
- What happens when someone wants to swap a square after numbers are drawn?
- How did you tell people who won each game? How long did that take per game?
- Tell me about a time something went wrong. What happened next?

**Sharing and trust (7 min)**
- How do you send the board to people? Group text, email, photo?
- Who should be able to see it? Is there anyone who shouldn't?
- Have you ever had a co-organizer? How did you split the work?

**Payouts (5 min)**
- How did you set payouts per round? Did you pay the First Four?
- How do you explain the payout rules to people? Where did confusion come from?

**Wrap-up (5 min)**
- If you could take one chore off your plate during the tournament, which one?
- Anything I should have asked?

*Probes to use throughout:* "What did you do then?", "Show me if you still have it", "Why that way?" Avoid describing features; ask about past behaviour.

### 2b. Participants (20 min)

**Warm-up (2 min)**
- How did you end up in your last squares pool?

**Checking behaviour (10 min)**
- During a game, what do you want to know about the pool? How do you find it?
- Where are you usually when you check? On what device?
- How do you find your own squares on the board today?
- Tell me about the last time you won a game. How did you find out?

**Comprehension (5 min)**
- (Show the legacy grid screenshot.) What does this tell you? What are the numbers on the edges?
- If the score is 71–64, which square wins?

**Wrap-up (3 min)**
- What would make you check less often, because you already knew?

---

## 3. Usability test script (5 tasks)

Setup: participant's own phone, link sent by text, think-aloud. Facilitator does not help unless the participant is stuck for 2 minutes. Record task success (unaided / assisted / failed), time, and errors.

**Intro (read aloud):** "We're testing the app, not you. Please say what you're thinking. There are no wrong answers."

| # | Task (read verbatim) | Role | Success criteria |
|---|---|---|---|
| 1 | "You just got this text from the pool organizer. Open it and tell me how much the person named Mandy has won so far." | Participant | Opens share link, uses Find my name or Standings, states the amount |
| 2 | "A game is on right now. Who would win the pool if it ended this second?" | Participant | Finds the live game on Scores and reads the leading square |
| 3 | "Save this board so you can find it next week without the text." | Participant | Creates an account or signs in, taps Save to my boards, sees it in the boards list |
| 4 | "You're running a new pool. Here's a photo of the paper sheet. Get the names into the app and make sure they're right." | Admin | Imports, notices highlighted squares, fixes at least one seeded error, saves |
| 5 | "Send a view-only link to your team parents by text, then make sure the old link you sent last year stops working." | Admin | Creates a link, uses Text it, revokes the older link |

**Post-task questions (each):** How easy or hard was that, from 1 to 5? What did you expect to happen?
**Debrief:** What was the most confusing moment? What would you tell another parent about this app?

Seeded problems: the import fixture has two misread names and one duplicate; we watch whether the review highlight leads people to them.

---

## 4. Heuristic review of the legacy page

Reviewed against Nielsen's 10 heuristics and WCAG 2.1 AA, at iPhone 14 size (390 × 844). Line numbers refer to `legacy/index.html`.

| # | Problem | Evidence | Heuristic | Severity (0–4) |
|---|---|---|---|---|
| L1 | Square details are only in hover tooltips, which phones cannot show | `.grid-cell:hover .cell-tooltip { display: block; }` (l.530); `.lb-name-wrap:hover .lb-tooltip` (l.743) | Flexibility, Accessibility | 4 |
| L2 | No way to find your own squares; you scan 100 names | No search or highlight in the grid render (l.~1589–1724) | Recognition over recall | 4 |
| L3 | The grid needs horizontal scrolling with no sticky axis, so you lose which digit a column is | `.grid-wrap { overflow-x: auto; }` (l.433), digit headers scroll away | Visibility of status | 3 |
| L4 | Boards are hard-coded in the page; an admin needs a developer to change a name | `const BOARDS = [` (l.992) | User control, Flexibility | 4 |
| L5 | XSS: names and API strings go into `innerHTML` without escaping | `container.innerHTML = html` built from `${sw.name}` (l.1466, 1510, 1724, 1945) | Error prevention (security) | 4 |
| L6 | Emoji used as UI chrome and headings | 🏀 🏆 💰 in tabs and titles (l.943, 958–961, 1510, 1989) | Aesthetic and minimalist design | 2 |
| L7 | Text at 0.55–0.65rem (about 9–10px) in cells and labels | l.494, 500, 501, 579, 591 | Accessibility (WCAG 1.4.4) | 3 |
| L8 | Inline `onclick` handlers block a strict Content Security Policy | `onclick="switchTab(...)"` (l.958–961) | Error prevention (security) | 3 |
| L9 | Hover lift and scale effects with no reduced-motion handling | `.game-card:hover { transform... }` (l.324), `.bracket-game:hover` (l.810) | Accessibility (WCAG 2.3.3) | 1 |
| L10 | Error copy blames the data source and gives no next step | "The ESPN API may be unavailable..." (l.1398) | Help users recover from errors | 2 |
| L11 | Round names differ from the official labels ("1st Round", "Elite 8") | `ROUND_NAMES` (l.1038) | Match with the real world | 1 |
| L12 | Tournament dates are hard-coded for 2026 | `start:'20260316'` (l.1043) | Flexibility | 3 |
| L13 | No sign-in, so there is no concept of "my boards", admin rights, or a lock at tipoff | Single static page | User control | 4 |

### How the new client responds (hypotheses to test)
- L1 → tap any square to open a bottom sheet with its results (`web/js/views/board.js`, grid tab).
- L2 → "Find my name" highlights matches, dims the rest, and pins a summary strip ("10 squares · 1 win · $10 won"); the value is remembered per board.
- L3 → sticky digit row and sticky digit column; on phones the grid bleeds to the screen edge.
- L4, L13 → accounts, per-admin boards, co-admins (up to 2), lock at tipoff enforced by the server.
- L5, L8 → every interpolation is escaped by the `html` template tag; no inline handlers or style attributes; strict CSP. Verified: a name of `<img src=x onerror=alert(1)>` renders as text and no dialog fires.
- L6, L7, L9 → no emoji, gradients or glow; 11.5px minimum in grid cells, 15px body text; `prefers-reduced-motion` turns off transitions.
- L11, L12 → round labels and dates come from `/api/tournament`.

---

## 5. Jobs to be done

**Admins**
- When I'm collecting money from 100 people, I want the board filled in from the sheet I already have, so I don't retype names and make mistakes.
- When the numbers are drawn, I want everyone to see it was random and that nothing can change after tipoff, so nobody accuses me of rigging it.
- When a game ends, I want the winner shown to everyone without me texting the group, so I can watch the game too.
- When I share the board, I want only the people I sent it to to see it, and to be able to cut off an old link, so the board doesn't spread.

**Participants**
- When a game is on, I want to see at a glance whether my square is leading, so I know whether to care about the last two minutes.
- When I open the link, I want to see my squares and my total without searching through every name, so I can get back to what I was doing.
- When I won, I want to know how much and for which game, so I can check the organizer pays the right amount.

---

## 6. Prioritised recommendations

| Recommendation | Addresses | Impact | Effort | Status |
|---|---|---|---|---|
| Find my name with highlight and summary strip | L2 | High | Low | Built |
| Tap-to-open square sheet instead of hover | L1 | High | Low | Built |
| Escape all output; remove inline handlers; strict CSP | L5, L8 | High | Low | Built |
| Accounts, per-admin boards, lock at tipoff | L4, L13 | High | High | Built (server + client) |
| Photo import with highlighted review before save | Admin JTBD 1 | High | Medium | Built; needs test task 4 |
| Read-only share links with "Text it" and revoke | Admin JTBD 4 | High | Medium | Built |
| Sticky grid axes; edge-to-edge grid on phones | L3 | Medium | Low | Built |
| Remove emoji chrome; raise minimum text size | L6, L7 | Medium | Low | Built |
| Live-leading square on each game card | Participant JTBD 1 | High | Low | Built |
| Push notification when your square wins | Participant JTBD 3 | Medium | Medium | Not built; validate demand in interviews first |
| Show who drew the numbers and when, visible to participants | Admin JTBD 2 | Medium | Low | Partly (admin history only) |
| Large-text and VoiceOver pass on the grid | L7 | Medium | Medium | Not yet tested with real users |

---

## 7. Open risks and what would change our mind
- **Photo import trust.** If admins save without reviewing (task 4), make review a required step (for example, "Confirm 4 highlighted squares").
- **Grid on small phones.** If participants still pan sideways to read names, test a "my squares only" list as the default for signed-in participants.
- **Account wall.** If many participants drop at task 3, let them save a board on the device without an account.
- **Lock comprehension.** If admins read "locks at tipoff" as a bug, move the notice into the editor's save bar and add the exact time.
