# Shipping to the Apple App Store

## Launch risks — decide these first

1. **"March Madness" is an NCAA registered trademark.** Apple rejects apps that use
   third-party marks in the name, icon or screenshots without permission (Guideline 5.2.1).
   **Decided: the app is named "Squares Pool"** (name, icon, page title, passkey prompt).
   **App icon:** logo D ("Bold grid": white grid, gold winning square, navy). Source is
   `web/assets/icon.png` (1024 × 1024, square corners, no transparency, as Apple requires);
   in Xcode, drop it into `App/Assets.xcassets/AppIcon` as the single 1024 size. The rounded
   `web/assets/icon.svg` is the web favicon and top-bar mark. The old hornet and basketball
   files at the repository root are unused.
   Keep NCAA logos and "March Madness" out of screenshots and the listing too, and describe
   it as tracking "the college basketball tournament". The repo name can stay.
2. **Real-money gaming (Guideline 5.3).** A squares pool with cash payouts can be read as
   gambling. Keep the app a *tracker*: no in-app payments, deposits or prize handling; copy
   says "pool", "square", "payout" — never "bet". Note in App Review that money is handled
   offline by a youth-sports fundraiser. Check fundraiser/raffle rules in your state.
3. **ESPN's scoreboard API is unofficial and undocumented.** It works today and the app
   degrades gracefully (stale cache, projected schedule), but ESPN's terms restrict
   commercial use. For a free fundraiser app the risk is low; a licensed feed (e.g.
   Sportradar) is the safe option if this grows.
4. **Minimum functionality (4.2).** The native share sheet, Face ID, and passkeys help show
   the app is more than a website in a wrapper.

## Required by Apple — status
| Item | Status |
|---|---|
| In-app account deletion (5.1.1(v)) | Done — Account → Delete account |
| Sign in with Apple (4.8) | Not required: we offer no third-party social logins |
| Privacy policy URL | **Done** — https://playsquarespool.com/privacy (web/privacy.html; linked from the landing page, sign-up and Account) |
| Privacy "nutrition label" | Contact info (email, name) — linked to user, not used for tracking. Photos: uploaded photos go to Anthropic for transcription, aren't stored by us |
| Face ID usage string | Done — `NSFaceIDUsageDescription` in ios/App/App/Info.plist |
| Camera usage string | Done — `NSCameraUsageDescription` in ios/App/App/Info.plist |
| App-bound domains | Done — `WKAppBoundDomains` = `playsquarespool.com`, `challenges.cloudflare.com` in Info.plist |
| Export compliance | Done — `ITSAppUsesNonExemptEncryption = NO` in Info.plist |
| Screenshots (6.9") | Done — docs/app-store/screenshots/, 1320×2868, from `node scripts/appstore-screenshots.mjs` against the local harness |
| Device test | Done 2026-12-17 on a physical iPhone: sign-up with CAPTCHA, draw + haptics, share sheet, passkeys, Face ID sign-in, offline banner |

## Build steps (on a Mac with Xcode 16+)
```bash
npm ci
npx cap add ios
cp ios-plugin/PasskeyPlugin.swift ios-plugin/MainViewController.swift ios-plugin/App.entitlements ios/App/App/
npx cap sync ios   # also installs the Share, Haptics and NativeBiometric plugins
npx cap open ios
```
### The one Xcode warning

Every build used to show "Variable 'registrationList' was never mutated" from Capacitor's own `CapacitorBridge.swift`. It is a warning in upstream code, never an error. `scripts/patch-capacitor-warning.mjs` rewrites that one token after every `npm install` (and from the Xcode sync phase), so the warning is gone from the next build after pulling. When Capacitor ships its own fix the script finds nothing to change and exits quietly.

## Automatic uploads from GitHub

Merges to `main` that change the app's contents are archived and uploaded to App Store Connect
by `.github/workflows/ios-release.yml` on a macOS runner (TestFlight within minutes; attaching
the build and *Submit for Review* stay one click). Setup, secrets and build numbering are in
**docs/IOS_CI.md**. The Xcode steps below still work for a local archive.

## Keeping the app in step with main

The app bundles a copy of `web/` that is not in git, so a pull alone changes nothing in Xcode.
The **"Sync web bundle"** build phase (first phase of the App target, `scripts/xcode-sync.sh`)
runs on every build: on `main` with a clean tree it fast-forwards from GitHub, reinstalls npm
dependencies when the lockfile moved, copies `web/` into the app, and runs `cap sync` when the
plugin set changed. So the day-to-day loop is: open Xcode, press Run. For a Debug build (Run), network trouble or
local changes only produce a warning and the build goes ahead with what is on the Mac. For a Release
build (Archive) the same conditions are an error, because 1.1 (3) shipped with a web bundle from before
Dec 19 that way; `git checkout main && git pull`, then archive again, or set `ALLOW_STALE_WEB=1` in the
scheme to ship a local version on purpose. The phase also checks that the bundled `version.js` matches
`web/js/version.js`, and the stamp it prints is what the app shows at the bottom of Account. Needs Node 24+
on the Mac (Homebrew, nvm, fnm and Volta installs are found automatically). Set `SKIP_WEB_SYNC=1`
in the scheme's environment to turn it off for a build. Xcode Cloud skips it, since
`ci_scripts/ci_post_clone.sh` does the same job there.

In Xcode:
1. Signing & Capabilities: set Team to `2GS9NJVMV8`. Build Settings → Code Signing Entitlements = `App/App.entitlements`
   (it already lists `webcredentials:playsquarespool.com`, so Associated Domains shows up enabled).
2. Register the passkey plugin: `ios-plugin/MainViewController.swift` subclasses
   `CAPBridgeViewController` and registers `PasskeyPlugin`. Capacitor 9 generates a SwiftUI app
   (no Main.storyboard), so in `ios/App/App/CapacitorView.swift` change `CAPBridgeViewController()`
   to `MainViewController()`. Add both Swift files to the App target (File → Add Files to "App").
3. Add the Info.plist strings above.
4. API origin: nothing to do. In the app, `web/js/api.js` calls `https://playsquarespool.com`
   (the web build stays same-origin). Set `<meta name="api-base">` only to point a build at another server.
5. Server env: `APPLE_APP_ID=2GS9NJVMV8.com.playsquarespool.app` (set in `worker/wrangler.jsonc`),
   `ALLOWED_ORIGINS` includes `capacitor://localhost`.
6. Sign-up CAPTCHA: the page runs at `capacitor://localhost`, and the Turnstile widget already allows
   `localhost` (see docs/CLOUDFLARE.md). Check that sign-up works on a real device.
7. Archive → TestFlight → test passkeys + Face ID on a real device → submit.

The Swift plugin was written without access to Xcode and has **not been compiled yet**. Budget
time to build and fix it on device.

## Printable sheet

`web/squares-sheet.pdf` is generated by `node scripts/print-sheet.mjs` (needs Playwright). Its QR code points at `/app`, which sends iPhones and iPads to the App Store page and everyone else to sign-in (`appLink` in server/src/app.js, mirrored by the Worker). No reprint needed.

## Status 2026-12-19 — approved

**App Review approved 1.0 (1)** on Dec 19, 2026 ("eligible for distribution"). Version release was set
to manual, so the next step is *Release this version* in App Store Connect. The release checklist, the
in-app purchase setup and what the next build must carry are in **docs/LAUNCH.md**. The web is already
wired for the store page: `/app` sends iPhones to the App Store (everyone else to sign-in), the site
carries the Smart App Banner (`apple-itunes-app`, app id 6848790424) and Open Graph preview tags, and
the landing and Account pages link to the app. 1.1 (7) (single-game NFL and bowl boards, winner card fix, SCG credit; web 2026.12.21-4) is attached to version 1.1 in App Store Connect; builds 4–6 were blocked by a missing app-level encryption declaration (now set under App Information → App Encryption Documentation); the Xcode project should move to build 8 before the next archive; 1.1 (4) is on TestFlight and verified; 1.1 (3) went to TestFlight with a stale web bundle (its Account page has no build stamp).

## Status 2026-12-17

Build 1.0 (1) uploaded to App Store Connect as **Squares Pool: Live Scores** (com.playsquarespool.app), from release Xcode on the MacBook Pro. Next: TestFlight internal test, fill the listing from docs/app-store/LISTING.md, add a review demo account, submit for review.

**Submitted to App Review** Dec 17, 2026 3:54 PM (submission 2de93bc5-5163-4e6f-aaea-42b5b75af995), version release set to manual. After approval: switch the `/app` redirect in worker/src/index.js to the App Store URL, release, announce.

**Dec 19, 2026:** Build 1.0 (1) predates push notifications (uploaded 18:35 UTC Dec 17; push landed 21:16 UTC). The project is now at build 2 so the next archive uploads as 1.0 (2) for TestFlight; the submission under review stays on (1). APNs secrets are set on the Worker (`/api/status` shows `push: ok`); the first real send is the verification step in docs/PUSH.md.

**Dec 22, 2026:** Version 1.1 **submitted for review** with build 1.1 (7) (web 2026.12.21-4), manual release. The approved-but-unreleased 1.0 was cancelled and renumbered to 1.1 rather than released, so the stale Dec 17 bundle never ships. Keep the demo account and its board alive through approval and the first week after release.

**Dec 19, 2026 (later).** Found why the Notifications and Face ID cards never appeared in the app: `web/` has no bundler, so `@capacitor/core` (which defines `Capacitor.registerPlugin`) is never loaded, and the plugin lookup in `web/js/api.js` always returned null. `nativePlugin()` now builds a proxy on the runtime the WebView injects (`PluginHeaders`, `nativePromise`, `addListener`), so push, Face ID, Share and Passkey plugins resolve. Push registration now logs to the WebView console (`[push] …`), readable in Safari → Develop → iPhone. This ships inside the web bundle, so it needs a new TestFlight build.

**Dec 18, 2026:** App Review asked for more information (Guideline 2.1, Information Needed: screen recording plus seven written answers). Answered the same day with the reply in docs/app-store/REVIEW_REPLY.md, a recording of build 1.0 (1) from TestFlight on a physical iPhone, and a demo account in the review notes. **Resubmitted** Dec 18. Keep the demo account and its board alive until the app is approved.
