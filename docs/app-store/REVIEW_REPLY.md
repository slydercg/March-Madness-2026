# App Review reply — Guideline 2.1 Information Needed (submission 2de93bc5, Dec 18 2026)

Apple's message asks for a screen recording and seven written answers. Nothing in the build was
rejected on its merits. Do the three steps below, then tap **Resubmit to App Review**.

## Step 1 — Demo account (do this first, in the app or on the web)

1. Sign up a review-only account, e.g. `review@playsquarespool.com` (or any address you control),
   with a password you will paste only into App Store Connect, never anywhere else.
2. On that account, create a board named **Review Board**, paste 100 names (or import a photo),
   set a square price and a Venmo handle, tap **Draw numbers**, and create a share link.
3. Keep the share link URL; it goes in the notes and in the recording.

## Step 2 — Screen recording (physical iPhone, latest iOS, Control Center → Screen Recording)

Start the recording from the Home Screen and go through this in one take (3–5 minutes is fine):

1. Launch the app from the Home Screen.
2. **Sign up** a brand-new account (any throwaway address; CAPTCHA is invisible unless Cloudflare asks for a tap).
3. Tap **New board**, name it, paste a few names, **Draw numbers**, open **Share** and show the share sheet.
4. Open the board page: Scores, Grid, Standings, Payouts, Activity tabs.
5. Admin editor: show the **Payments** card (price, handles, mark a square paid) and **Import from photo** (pick any photo of a grid; show the confirmation step).
6. Open the **share link** in Safari signed out, tap **Find my squares**, type a name.
7. Back in the app: Account → **Sign out**, **Sign in** with Face ID / passkey if set up, then
   Account → **Delete my account** and complete it. End the recording.

Upload the .mov in the reply thread (App Store Connect accepts attachments in "Reply to App Review").

## Step 3 — Paste this reply, and the same text into App Information → App Review Information → Notes

```
Thank you for the review. Answers to each item are below, and the requested screen recording is attached.

1. Screen recording: attached. It starts from launching the app and shows sign-up, creating a board, drawing numbers, sharing the link, viewing a board from the shared link as a participant, signing in with Face ID / passkey, and deleting the account from Account → Delete my account. The app has no paid content or features.

2. Purpose and audience: Squares Pool is a free scorekeeping app for "squares" boards, a common fundraiser and office-pool format run by youth-sports parents, coaches and office organizers in the United States. The organizer creates a 10×10 board, enters participants' names, draws the row and column digits, and shares one link. Participants open the link to see live scores and which square each game result lands on. The problem it solves is replacing a paper grid and a group text with one live, shareable board. The app does not collect, hold, transfer or pay out any money; there is no wallet, no payment processing, no odds and no in-app purchase. Any payouts are arranged by the organizer outside the app, as stated on the landing page and in the privacy policy (https://playsquarespool.com/privacy).

3. Setting up and accessing the main features:
   - Organizer: sign in with the demo account below, open the board "Review Board" (already drawn), and try Share, the Payments card in Edit, and Import from photo. New boards: My boards → New board.
   - Participant: open the share link below without signing in and tap "Find my squares". Signed-in participants can also tap "Save to my boards".
   Demo account: <email> / <password>
   Share link: <https://playsquarespool.com/#/s/...>
   Sign-up also works for the reviewer with any email address.

4. External services used:
   - Our own API at https://playsquarespool.com (Cloudflare Workers, SQLite storage, Cloudflare R2 for uploaded sponsor logos and backups).
   - ESPN's public scoreboard endpoint (site.api.espn.com) for schedules and scores, fetched server-side.
   - Cloudflare Turnstile on the sign-up form (anti-abuse check).
   - Anthropic's Claude API, server-side only, to transcribe a photo of a paper board into names in the optional "Import from photo" feature. The photo is processed and not stored.
   - Apple Push Notification service for optional score alerts; Apple passkeys / Face ID through the standard iOS APIs, with the webcredentials association at https://playsquarespool.com/.well-known/apple-app-site-association.
   - Sentry for crash and error reporting (no personal data in events).
   No third-party authentication, payment processors or advertising SDKs are in the iOS app.

5. Regional differences: none. The app functions identically in all regions; it is in English and covers US college and NFL football and the US college basketball tournament.

6. Regulated industry / protected material: not applicable. The app handles no money and holds no betting licence because it does not take bets. Team names and scores come from publicly available ESPN data; no logos, broadcasts or other protected material are included in the app.

7. In-App Purchase: not implemented. There is nothing to buy in the app.

User-generated content: the only user-entered content is the names an organizer types onto their own board, the board name, and an optional sponsor name and logo. Participants cannot post anything. A board is visible only to its organizer and to people holding its private share link; there is no public feed, search or discovery. The organizer can edit or remove any name and revoke any share link at any time, and anyone can report a board or request removal at support@playsquarespool.com (also linked from the privacy policy). Account deletion is available in the app under Account → Delete my account and removes the account and the boards it alone administers.
```

## Before you send

- Replace the three `<...>` placeholders. Put the demo password only in App Store Connect.
- Make sure `support@playsquarespool.com` actually delivers: add the Email Routing rule in Cloudflare
  (same steps as privacy@, see docs/app-store/LISTING.md) before Apple tries it.
- Leave "Version release" on manual so you control the launch day after approval.

## If Apple comes back on user-generated content (Guideline 1.2)

The answer above should cover a private, organizer-only board. If they still ask for an in-app
report/block control, ship 1.0.1 with a "Report this board" link in the share-link footer that
opens a prefilled email to support@, and note it in the resubmission. That needs a new build.
