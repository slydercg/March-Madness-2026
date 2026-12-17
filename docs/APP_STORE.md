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
| Face ID usage string | Add `NSFaceIDUsageDescription` = "Use Face ID to sign in to your pools." |
| Camera usage string | Add `NSCameraUsageDescription` = "Take a photo of a paper board to import names." |
| App-bound domains | `capacitor.config.json` sets `limitsNavigationsToAppBoundDomains`, so add `WKAppBoundDomains` = `playsquarespool.com`, `challenges.cloudflare.com` (the sign-up CAPTCHA iframe) |
| Export compliance | Uses only standard HTTPS/OS crypto → `ITSAppUsesNonExemptEncryption = NO` |

## Build steps (on a Mac with Xcode 16+)
```bash
npm ci
npx cap add ios
cp ios-plugin/PasskeyPlugin.swift ios-plugin/MainViewController.swift ios-plugin/App.entitlements ios/App/App/
npx cap sync ios   # also installs the Share, Haptics and NativeBiometric plugins
npx cap open ios
```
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
5. Server env: `APPLE_APP_ID=2GS9NJVMV8.org.highlandhornets.squarespool` (set in `worker/wrangler.jsonc`),
   `ALLOWED_ORIGINS` includes `capacitor://localhost`.
6. Sign-up CAPTCHA: the page runs at `capacitor://localhost`, and the Turnstile widget already allows
   `localhost` (see docs/CLOUDFLARE.md). Check that sign-up works on a real device.
7. Archive → TestFlight → test passkeys + Face ID on a real device → submit.

The Swift plugin was written without access to Xcode and has **not been compiled yet**. Budget
time to build and fix it on device.
