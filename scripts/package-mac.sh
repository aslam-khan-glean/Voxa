#!/bin/bash
# Packages Voxa into dist/Voxa.app, dist/Voxa-<version>-arm64.dmg and a .zip, using only
# macOS tools and the Electron build already in node_modules (no electron-builder).
#
#   npm run dist                       build helpers, then package
#   SKIP_NATIVE=1 npm run dist         reuse the helpers already in native/
#   SIGN_IDENTITY="Developer ID Application: …" npm run dist
#                                      sign with a certificate from your login keychain
#
# Without SIGN_IDENTITY, builds are signed with the "Voxa Local Signing" identity from
# scripts/make-signing-cert.sh (created on first run), so macOS permissions survive rebuilds.
# SIGN_IDENTITY=- signs ad hoc.
set -euo pipefail
# Physical path: npm reports dependency paths with symlinks resolved (/tmp is /private/tmp).
cd "$(dirname "$0")/.." && cd "$(pwd -P)"

NAME="Voxa"
BUNDLE_ID="com.voxa.app"
VERSION=$(node -p "require('./package.json').version")
ARCH=$(node -p "process.arch")
SIGN_KEYCHAIN_ARGS=()
if [ -z "${SIGN_IDENTITY:-}" ]; then
  LOCAL_KEYCHAIN="$HOME/.voxa-signing/voxa-signing.keychain-db"
  [ -f "$LOCAL_KEYCHAIN" ] || ./scripts/make-signing-cert.sh
  security unlock-keychain -p "$(cat "$HOME/.voxa-signing/keychain-password")" "$LOCAL_KEYCHAIN"
  SIGN_IDENTITY="Voxa Local Signing"
  SIGN_KEYCHAIN_ARGS=(--keychain "$LOCAL_KEYCHAIN")
fi
ELECTRON_APP="node_modules/electron/dist/Electron.app"
OUT="dist"
APP="$OUT/$NAME.app"
PB=/usr/libexec/PlistBuddy

[ -d "$ELECTRON_APP" ] || { echo "Electron is missing. Run npm install first." >&2; exit 1; }
[ "${SKIP_NATIVE:-0}" = "1" ] || ./scripts/build-native.sh
[ -f build/icon.icns ] || npm run icons

plist_set() { # file key type value
  $PB -c "Delete :$2" "$1" 2>/dev/null || true
  $PB -c "Add :$2 $3 $4" "$1"
}

echo "Copying Electron runtime…"
rm -rf "$OUT"
mkdir -p "$OUT"
ditto "$ELECTRON_APP" "$APP"

echo "Renaming to ${NAME}…"
mv "$APP/Contents/MacOS/Electron" "$APP/Contents/MacOS/$NAME"
# Electron finds its helpers as "<executable> Helper*.app", so they must be renamed too.
for helper in "$APP/Contents/Frameworks/Electron Helper"*.app; do
  suffix=$(basename "$helper" .app)
  suffix=${suffix#Electron Helper}
  new="$APP/Contents/Frameworks/$NAME Helper$suffix.app"
  mv "$helper" "$new"
  mv "$new/Contents/MacOS/Electron Helper$suffix" "$new/Contents/MacOS/$NAME Helper$suffix"
  id_suffix=$(echo "$suffix" | tr -d ' ()' | tr '[:upper:]' '[:lower:]')
  plist_set "$new/Contents/Info.plist" CFBundleExecutable string "$NAME Helper$suffix"
  plist_set "$new/Contents/Info.plist" CFBundleName string "$NAME Helper$suffix"
  plist_set "$new/Contents/Info.plist" CFBundleDisplayName string "$NAME Helper$suffix"
  plist_set "$new/Contents/Info.plist" CFBundleIdentifier string "$BUNDLE_ID.helper${id_suffix:+.$id_suffix}"
done

INFO="$APP/Contents/Info.plist"
$PB -c "Delete :ElectronAsarIntegrity" "$INFO" 2>/dev/null || true
$PB -c "Delete :NSCameraUsageDescription" "$INFO" 2>/dev/null || true
$PB -c "Delete :NSBluetoothPeripheralUsageDescription" "$INFO" 2>/dev/null || true
$PB -c "Delete :NSBluetoothAlwaysUsageDescription" "$INFO" 2>/dev/null || true
plist_set "$INFO" CFBundleExecutable string "$NAME"
plist_set "$INFO" CFBundleName string "$NAME"
plist_set "$INFO" CFBundleDisplayName string "$NAME"
plist_set "$INFO" CFBundleIdentifier string "$BUNDLE_ID"
plist_set "$INFO" CFBundleIconFile string "icon.icns"
plist_set "$INFO" CFBundleShortVersionString string "$VERSION"
plist_set "$INFO" CFBundleVersion string "$VERSION"
plist_set "$INFO" LSMinimumSystemVersion string "13.0"
plist_set "$INFO" LSApplicationCategoryType string "public.app-category.productivity"
plist_set "$INFO" NSHumanReadableCopyright string "Voxa. Runs entirely on this Mac."
plist_set "$INFO" NSMicrophoneUsageDescription string "Voxa records your voice only while you hold the dictation shortcut."
plist_set "$INFO" NSAudioCaptureUsageDescription string "Voxa records your voice only while you hold the dictation shortcut."
plist_set "$INFO" NSSpeechRecognitionUsageDescription string "Voxa turns your speech into text on this Mac."
plist_set "$INFO" NSAppleEventsUsageDescription string "Voxa uses System Events to paste your dictation into the app you are typing in."

echo "Adding Voxa code, helpers and icon…"
RES="$APP/Contents/Resources"
rm -f "$RES/default_app.asar" "$RES/electron.icns"
cp build/icon.icns "$RES/icon.icns"
mkdir -p "$RES/app" "$RES/native"
cp package.json "$RES/app/"
cp -R electron renderer "$RES/app/"
# Production dependencies only, keeping their node_modules layout.
npm ls --omit=dev --parseable --all 2>/dev/null | tail -n +2 | sed "s|^$PWD/||" | while read -r dep; do
  mkdir -p "$RES/app/$(dirname "$dep")"
  cp -R "$dep" "$RES/app/$dep"
done
[ -d "$RES/app/node_modules/electron-store" ] || { echo "Voxa's dependencies were not copied into the app. Run npm install, then try again." >&2; exit 1; }
# Built by scripts/install.sh: tells the app's updater to rebuild from this checkout.
if [ -n "${VOXA_SOURCE_DIR:-}" ]; then
  VOXA_SOURCE_DIR="$VOXA_SOURCE_DIR" VOXA_SOURCE_PATH="${VOXA_SOURCE_PATH:-$PATH}" \
    node -e 'require("fs").writeFileSync(process.argv[1], JSON.stringify({ dir: process.env.VOXA_SOURCE_DIR, path: process.env.VOXA_SOURCE_PATH }) + "\n")' "$RES/source.json"
fi
ditto native/VoxaKeys.app "$RES/native/VoxaKeys.app"
ditto native/VoxaTranscribe.app "$RES/native/VoxaTranscribe.app"

echo "Signing ($([ "$SIGN_IDENTITY" = "-" ] && echo "ad hoc" || echo "$SIGN_IDENTITY"))…"
xattr -cr "$APP"
sign() { codesign --force --deep --sign "$SIGN_IDENTITY" ${SIGN_KEYCHAIN_ARGS[@]+"${SIGN_KEYCHAIN_ARGS[@]}"} "$1"; }
sign "$RES/native/VoxaKeys.app"
sign "$RES/native/VoxaTranscribe.app"
sign "$APP"
codesign --verify --deep --strict "$APP"

echo "Building disk image and zip…"
STAGE=$(mktemp -d)
trap 'rm -rf "$STAGE"' EXIT
ditto "$APP" "$STAGE/$NAME.app"
ln -s /Applications "$STAGE/Applications"
DMG="$OUT/$NAME-$VERSION-$ARCH.dmg"
hdiutil create -quiet -volname "$NAME" -srcfolder "$STAGE" -ov -format UDZO "$DMG"
ditto -c -k --keepParent "$APP" "$OUT/$NAME-$VERSION-$ARCH.zip"
# Same disk image under a fixed name, so releases/latest/download/Voxa.dmg always works.
cp "$DMG" "$OUT/$NAME.dmg"

echo
echo "Done:"
du -sh "$APP" "$DMG" "$OUT/$NAME.dmg" "$OUT/$NAME-$VERSION-$ARCH.zip"
