#!/bin/bash
# Builds Voxa from this folder and installs it in /Applications. Run it again to update.
#
#   git clone https://github.com/aslam-khan-glean/Voxa.git ~/Voxa && ~/Voxa/scripts/install.sh
#
#   scripts/install.sh               get the newest code, build, install and open Voxa
#   scripts/install.sh --no-pull     build this folder as it stands
#   scripts/install.sh --build-only  get the newest code and build dist/Voxa.app, without
#                                    installing (used by Voxa's own updater)
#
# Building on this Mac means macOS doesn't treat Voxa as a downloaded app, so there is no
# "Not Opened" prompt. Each Mac signs its own copy with a certificate made on first run.
set -euo pipefail
cd "$(dirname "$0")/.." && cd "$(pwd -P)"
ROOT="$PWD"

PULL=1
INSTALL=1
for arg in "$@"; do
  case "$arg" in
    --no-pull) PULL=0 ;;
    --build-only) INSTALL=0 ;;
    *) echo "Unknown option: $arg" >&2; exit 2 ;;
  esac
done

say() { printf '\n\033[1m%s\033[0m\n' "$*"; }
fail() { printf '\n\033[1;31mVoxa was not installed.\033[0m %s\n' "$*" >&2; exit 1; }

[ "$(uname -s)" = "Darwin" ] || fail "Voxa only runs on macOS."
[ "$(uname -m)" = "arm64" ] || fail "Voxa needs a Mac with Apple Silicon (M1 or newer)."
MACOS_MAJOR=$(sw_vers -productVersion | cut -d. -f1)
[ "$MACOS_MAJOR" -ge 13 ] || fail "Voxa needs macOS 13 Ventura or newer."

if ! xcode-select -p >/dev/null 2>&1 || ! command -v swiftc >/dev/null 2>&1; then
  [ "$INSTALL" = "1" ] && xcode-select --install 2>/dev/null || true
  fail "Apple's Command Line Tools are needed. A window to install them may have opened. When it finishes, run this again."
fi
command -v node >/dev/null 2>&1 && command -v npm >/dev/null 2>&1 \
  || fail "Node.js is needed. Install the LTS version from https://nodejs.org, then run this again."

# Use the company's npm security firewall when this Mac has one, so packages are checked
# the same way they are for any other npm install.
NPM=(npm)
command -v sfw >/dev/null 2>&1 && NPM=(sfw npm)

if [ "$PULL" = "1" ] && [ -d .git ]; then
  say "Getting the newest Voxa code…"
  BEFORE=$(git rev-parse HEAD)
  git pull --ff-only --quiet || fail "Could not update the code in $ROOT. If you changed files there, undo the changes, then run this again."
  # bash keeps reading the old copy of this script, so restart it when the pull changed anything.
  if [ "$(git rev-parse HEAD)" != "$BEFORE" ]; then
    args=(--no-pull)
    [ "$INSTALL" = "1" ] || args+=(--build-only)
    exec /bin/bash "$ROOT/scripts/install.sh" "${args[@]}"
  fi
fi

say "Installing build tools…"
"${NPM[@]}" install --no-fund --no-audit --loglevel=error
# npm firewalls that skip install scripts also skip Electron's own download, so run it
# directly; it fetches the official build and checks it against the package's checksums.
if [ ! -d node_modules/electron/dist/Electron.app ] && [ -f node_modules/electron/install.js ]; then
  say "Downloading Electron (about 100 MB the first time)…"
  node node_modules/electron/install.js || true
fi
if [ ! -d node_modules/electron/dist/Electron.app ]; then
  fail "Electron, which Voxa is built on, could not be downloaded. Check your internet connection and run this again."
fi

say "Building Voxa (about a minute)…"
VOXA_SOURCE_DIR="$ROOT" VOXA_SOURCE_PATH="$PATH" npm run --silent dist >/dev/null
codesign --verify --deep --strict dist/Voxa.app || fail "The build is not signed correctly."
VERSION=$(node -p "require('./package.json').version")
[ "$INSTALL" = "1" ] || { echo "Built Voxa $VERSION in $ROOT/dist/Voxa.app"; exit 0; }

TARGET=/Applications/Voxa.app
[ -w /Applications ] || TARGET="$HOME/Applications/Voxa.app"
mkdir -p "$(dirname "$TARGET")"

if pgrep -f "$TARGET/Contents/MacOS/Voxa" >/dev/null 2>&1; then
  say "Closing the running Voxa…"
  osascript -e 'tell application id "com.voxa.app" to quit' >/dev/null 2>&1 || true
  for _ in $(seq 1 50); do pgrep -f "$TARGET/Contents/MacOS/Voxa" >/dev/null 2>&1 || break; sleep 0.2; done
fi

say "Installing Voxa $VERSION in $(dirname "$TARGET")…"
OLD="$(dirname "$TARGET")/.Voxa-previous.app"
rm -rf "$OLD"
[ -d "$TARGET" ] && mv "$TARGET" "$OLD"
if ditto dist/Voxa.app "$TARGET"; then
  rm -rf "$OLD"
else
  rm -rf "$TARGET"
  [ -d "$OLD" ] && mv "$OLD" "$TARGET"
  fail "Could not copy Voxa into $(dirname "$TARGET"). The previous version was kept."
fi

open "$TARGET"
say "Voxa $VERSION is installed."
echo "It updates itself from $ROOT, so keep that folder. To update by hand, run: $ROOT/scripts/install.sh"
