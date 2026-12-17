#!/bin/sh
# Xcode Cloud runs this after cloning, before resolving Swift packages.
# The iOS project depends on Swift packages that live in node_modules (Capacitor and its
# plugins) and on symlinks and the web bundle that `cap sync` generates, none of which are
# in git. So: install Node, install the npm dependencies, run `cap sync ios`.
set -eu

cd "$CI_PRIMARY_REPOSITORY_PATH"

NODE_VERSION="24.24.0"
if ! node -e "process.exit(+process.versions.node.split('.')[0] >= 24 ? 0 : 1)" >/dev/null 2>&1; then
  ARCH="$(uname -m)"; case "$ARCH" in arm64) ARCH="arm64" ;; *) ARCH="x64" ;; esac
  TARBALL="node-v${NODE_VERSION}-darwin-${ARCH}.tar.gz"
  echo "Installing Node ${NODE_VERSION} (${ARCH})"
  curl -fsSL "https://nodejs.org/dist/v${NODE_VERSION}/${TARBALL}" -o "/tmp/${TARBALL}"
  mkdir -p "$HOME/node" && tar -xzf "/tmp/${TARBALL}" -C "$HOME/node" --strip-components=1
  export PATH="$HOME/node/bin:$PATH"
fi
node --version
npm --version

echo "Installing npm dependencies"
npm ci --no-audit --no-fund

echo "Syncing the web bundle and Swift package links into ios/"
npx cap sync ios

ls -la ios/App/CapApp-SPM/symlinks
