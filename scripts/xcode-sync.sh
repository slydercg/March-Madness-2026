#!/bin/sh
# Xcode "Sync web bundle" build phase (ios/App/App.xcodeproj, runs before Compile Sources).
#
# The iOS app ships a copy of web/ that is not in git, so a plain `git pull` never changes
# what Xcode builds. This script makes "pull main, press Run" the whole workflow:
#   1. on the main branch with a clean tree, fast-forward from origin (never fails the build:
#      offline or diverged just means you build what you have, with a warning);
#   2. install npm dependencies when the lockfile changed;
#   3. copy web/ into the app (`cap copy`), and when the Capacitor plugins changed, `cap sync`.
# Skipped on Xcode Cloud (ci_scripts/ci_post_clone.sh does it there) and with SKIP_WEB_SYNC=1.
set -u

[ "${CI:-}" = "TRUE" ] && { echo "note: Xcode Cloud, web sync handled by ci_post_clone.sh"; exit 0; }
[ "${SKIP_WEB_SYNC:-}" = "1" ] && { echo "note: SKIP_WEB_SYNC=1, keeping the current web bundle"; exit 0; }

ROOT="$(cd "${SRCROOT:-$(dirname "$0")/../ios/App}/../.." && pwd)"
cd "$ROOT" || { echo "error: cannot find the project root from $SRCROOT"; exit 1; }

# Xcode runs scripts with a minimal PATH: add Homebrew, nvm, fnm and Volta locations.
export PATH="$PATH:/opt/homebrew/bin:/usr/local/bin:$HOME/.volta/bin:$HOME/.fnm:$HOME/node/bin"
if ! command -v node >/dev/null 2>&1 && [ -s "$HOME/.nvm/nvm.sh" ]; then
  # shellcheck disable=SC1091
  . "$HOME/.nvm/nvm.sh" >/dev/null 2>&1 || true
fi
if ! command -v node >/dev/null 2>&1; then
  echo "error: node was not found. Install Node 24+ (https://nodejs.org; the Capacitor CLI needs it) or set SKIP_WEB_SYNC=1 in the scheme."
  exit 1
fi

# 1. Fast-forward main. Warnings only: a build must never fail because the network is down.
BRANCH="$(git rev-parse --abbrev-ref HEAD 2>/dev/null || echo detached)"
if [ "$BRANCH" = "main" ]; then
  if [ -n "$(git status --porcelain --untracked-files=no)" ]; then
    echo "warning: local changes on main, not pulling. Commit or stash them to get updates automatically."
  elif git fetch --quiet origin main 2>/dev/null; then
    if git merge --ff-only --quiet origin/main 2>/dev/null; then
      echo "note: main is at $(git rev-parse --short HEAD) ($(git log -1 --format=%s))"
    else
      echo "warning: main has diverged from origin/main; building the local version."
    fi
  else
    echo "warning: could not reach GitHub; building the version already on this Mac."
  fi
else
  echo "note: on branch $BRANCH, not pulling (only main is kept in sync automatically)."
fi

# 2. Dependencies, only when the lockfile moved.
STAMP="node_modules/.xcode-sync-lock"
if [ ! -d node_modules ] || [ ! -f "$STAMP" ] || [ package-lock.json -nt "$STAMP" ]; then
  echo "note: installing npm dependencies"
  npm ci --no-audit --no-fund --silent || { echo "error: npm ci failed"; exit 1; }
  touch "$STAMP"
fi
# Upstream Capacitor warning fix (also runs as npm postinstall; harmless when already applied).
node scripts/patch-capacitor-warning.mjs || true

# 3. Web bundle into the app. `cap sync` only when the plugin set may have changed, because
#    it rewrites the Swift package manifest, which Xcode should pick up on the next build.
if [ package.json -nt ios/App/CapApp-SPM/Package.swift ] || [ ! -d ios/App/App/public ]; then
  echo "note: plugins changed, running cap sync (if the build fails right after this, build once more)"
  npx cap sync ios >/dev/null || { echo "error: cap sync failed"; exit 1; }
else
  npx cap copy ios >/dev/null || { echo "error: cap copy failed"; exit 1; }
fi
echo "note: web bundle synced from web/ ($(git rev-parse --short HEAD))"
