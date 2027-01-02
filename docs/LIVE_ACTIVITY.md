# Live Activity (iOS): a board's game on the Lock Screen

Phase 4 of the 2027 plan. While a game on a board is in progress, the iPhone app can put it on
the Lock Screen and in the Dynamic Island: the score, the period, which square is winning the
current payout unit, what it pays, and whether that square is yours.

## What people see

On a board page in the app, while a game is live and the person has picked their name above the
board, the line under the title offers **Show on Lock Screen**. One tap starts the activity; it
updates every 20 seconds while the board is open and, once the app is in the background, from
server pushes (part 2). It ends itself at the final and stays on the Lock Screen a little while
with the result. **Remove from Lock Screen** ends it early. Nothing is asked of the person up
front: iOS lets every app start Live Activities until the person turns them off in Settings.

## How it is built

| Piece | Where |
|---|---|
| Widget extension target **SquaresLive** (`com.playsquarespool.app.SquaresLive`): the Lock Screen and Dynamic Island views | `ios/App/SquaresLive/` |
| The activity's data (`SquaresActivityAttributes`), compiled into the app and the extension | `ios/App/Shared/` |
| Capacitor plugin `LiveActivity` (`isAvailable`, `start`, `update`, `end`, `list`, event `pushToken`) | `ios/App/App/LiveActivityPlugin.swift`, registered in `MainViewController.swift` |
| Web bridge | `web/js/native.js` (`startLiveActivity` and friends) |
| Board page: the button, the state from the board view, start/update/end on every poll | `web/js/views/board.js` |
| Push tokens: `POST /api/boards/:id/live-activities {token, name?}` (anyone who can view the board, share link included), `DELETE` the same | `server/src/routes/push.js`, table `live_activities` (v26) |
| Server pushes to the activity while the app is closed | part 2 (not yet built) |

The content state is plain text the web layer already shows, so the widget never has to know the
rules: `away`, `home`, `awayScore`, `homeScore`, `clock`, `unit`, `holder`, `mine`, `amount`,
`myDigits`, `final`. The attributes (`boardId`, `boardName`, `myName`, `url`) do not change.

## One-time setup (owner)

The extension is its own bundle, so under the manual signing the release workflow uses
(docs/IOS_CI.md) it needs its own App Store provisioning profile:

1. developer.apple.com → Certificates, Identifiers & Profiles → Identifiers → + → App IDs → App,
   description "Squares Live", **explicit** bundle ID `com.playsquarespool.app.SquaresLive`. No
   capabilities are needed (the activity's push token comes through the app's own push
   entitlement).
2. Profiles → + → Distribution: App Store Connect → that App ID → the same Apple Distribution
   certificate as the app's profile → name it "Squares Live App Store" → download.
3. `base64 -i Squares_Live_App_Store.mobileprovision | pbcopy` → repository secret
   `IOS_EXT_PROFILE_BASE64`.

Until that secret exists the iOS release run stops at the profile step with a message saying so.
Nothing in App Store Connect changes: the extension ships inside the app's build, and App Review
sees it as part of the next version.

## Testing

None of the Swift has been compiled here (no Mac in the session). The first build is the iOS
release workflow on the merge; if it fails, the archive log names the file and line. The web and
server parts are covered by `server/test/live.test.js` and the browser suite as usual.
