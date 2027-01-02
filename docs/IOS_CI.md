# Shipping the iPhone app automatically

Every merge to `main` that touches the app's contents (`web/**`, `ios/**`, the Capacitor config
or the root package files) runs **`.github/workflows/ios-release.yml`** on a macOS runner (`macos-26`, newest released Xcode: App Store Connect rejects anything built with an SDK older than the one Apple currently requires, iOS 26 as of 2026 and iOS 27 from April 2027). It
installs the npm dependencies, runs `cap sync ios`, archives the `App` scheme with automatic
signing and uploads the build to App Store Connect in one `xcodebuild -exportArchive` step. The
build appears on TestFlight a few minutes later and is ready to attach to a version. The web is
deployed separately to Cloudflare, as before; this covers the phone app, whose bundle is a copy
of `web/` baked in at build time.

## One-time setup (repository secrets)

Settings → Secrets and variables → Actions → **New repository secret**:

| Secret | What |
|---|---|
| `ASC_KEY_ID` | App Store Connect API key ID (Users and Access → Integrations → App Store Connect API → Team Keys). |
| `ASC_ISSUER_ID` | The Issuer ID shown at the top of that page. |
| `ASC_PRIVATE_KEY` | The full contents of the downloaded `AuthKey_XXXX.p8`, including the BEGIN/END lines. It can be downloaded once; keep the file. |

The key needs the **App Manager** role (Admin also works) with **"Access to Cloud Managed
Distribution Certificate"** ticked, so Xcode can sign with Apple's cloud-managed distribution
certificate and create the App Store provisioning profile itself. Nothing else has to be exported
from a Mac.

If the key dialog offers no such checkbox (the team has no cloud-managed signing), sign with
your own certificate and profile instead. Add three more secrets and the workflow signs manually
with them; the API key then only uploads:

| Secret | What |
|---|---|
| `IOS_DIST_P12_BASE64` | `base64 -i Certificates.p12 \| pbcopy` of an Apple Distribution certificate exported from Keychain Access **with its private key** ("Export 2 items"). Xcode → Settings → Accounts → Manage Certificates makes one if the team has none. |
| `IOS_DIST_P12_PASSWORD` | The password given on export. |
| `IOS_PROFILE_BASE64` | `base64 -i Squares_Pool_App_Store.mobileprovision \| pbcopy` of an **App Store Connect** distribution profile for `com.playsquarespool.app` made at developer.apple.com → Certificates, Identifiers & Profiles → Profiles → + → Distribution: App Store Connect, picking the same Apple Distribution certificate. |
| `IOS_EXT_PROFILE_BASE64` | The same kind of profile for the Live Activity extension, `com.playsquarespool.app.SquaresLive` (docs/LIVE_ACTIVITY.md): register that App ID first (no capabilities needed), then Profiles → + → Distribution: App Store Connect for it, same certificate. Required once the extension is in the project; the run stops with a clear message without it. |

With the profile present the archive and export both use manual signing (`Apple Distribution`
plus that profile); without it Xcode signs automatically through the cloud-managed certificate.
The certificate and the profile each last a year: when the run fails with an expired certificate
or profile, export a new certificate, make a new profile with it, and replace the secrets.

Until the three `ASC_*` secrets exist, the workflow runs, prints a warning and uploads nothing,
so a merge is never blocked by it. Set the repository **variable** `IOS_RELEASE_DISABLED=true`
to switch the job off entirely.

## What is automatic and what is still a click

- **Automatic:** archive, signing, build numbering, upload, TestFlight processing, and
  distribution to any internal TestFlight group that has *automatic distribution* turned on
  (TestFlight → Internal Testing → the group → Builds → Enable automatic distribution).
- **One click in App Store Connect:** attaching the build to the version and **Submit for
  Review**, then **Release This Version** if the version is set to manual release. These are
  left manual on purpose: every merge would otherwise open a new review and a version in review
  cannot be replaced without withdrawing it. Run the workflow by hand from the Actions tab with a
  *marketing version* (for example `1.2`) when a new store version is wanted; the project's
  `MARKETING_VERSION` is used otherwise.

## Build numbers

The uploaded build number is `100 + the workflow run number`, so it always rises and is always
above the `CURRENT_PROJECT_VERSION` in the Xcode project (8 when this was set up). Archives made
by hand from Xcode now need a build number above the last CI upload, which the Actions summary
shows; otherwise App Store Connect rejects the upload as a duplicate or lower number. The
marketing version (1.1, 1.2, …) still lives in the project, or is passed to a manual run.

## Checking a run

Actions → **iOS release** → the run. The summary lists the version, build number, web bundle
(`WEB_BUILD` from `web/js/version.js`, which the app shows at the bottom of Account) and the
commit. `archive.log`, `export.log` and the dSYMs are kept as artifacts for 14 days. Common
failures:

- **"Cloud signing permission error" / "No profiles for 'com.playsquarespool.app'"** at the export
  step: the API key has no cloud-managed-certificate permission, and Xcode will not use a local
  certificate for an automatic distribution signing. Add `IOS_DIST_P12_*` **and** `IOS_PROFILE_BASE64`
  (the certificate alone is not enough; run 6 showed exactly this).
- **"No profiles for 'com.playsquarespool.app'"**: automatic provisioning could not create one;
  check the App ID exists in the developer account with Push Notifications and Associated Domains
  enabled (it does today).
- **Upload rejected for the build number**: a higher build was uploaded by hand; re-run the
  workflow (the run number rises) or bump `CURRENT_PROJECT_VERSION` guidance above.

## Relationship to the other scripts

`scripts/xcode-sync.sh` (the Xcode "Sync web bundle" phase) is skipped on CI with
`SKIP_WEB_SYNC=1`, because the workflow has already run `cap sync` on a fresh checkout of `main`,
which is exactly the freshness the phase enforces for local archives. `ios/App/ci_scripts/
ci_post_clone.sh` remains for Xcode Cloud, should that ever be turned on instead.
