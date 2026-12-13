#!/bin/bash
# Builds the two native helpers as universal (Apple Silicon + Intel) app bundles and
# ad-hoc signs them. Run before `npm run dist`; `npm run dist` runs it automatically.
set -euo pipefail
cd "$(dirname "$0")/.."

MIN_MACOS=13.0
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT

universal() {
  local out=$1 src=$2
  shift 2
  for arch in arm64 x86_64; do
    swiftc -O -target "$arch-apple-macos$MIN_MACOS" -o "$TMP/$arch" "$src" "$@"
  done
  mkdir -p "$(dirname "$out")"
  lipo -create -output "$out" "$TMP/arm64" "$TMP/x86_64"
}

bundle() {
  local app=$1 plist=$2
  rm -rf "$app/Contents/_CodeSignature"
  mkdir -p "$app/Contents/MacOS"
  cp "$plist" "$app/Contents/Info.plist"
  printf 'APPL????' > "$app/Contents/PkgInfo"
}

echo "Building Voxa Keys…"
bundle native/VoxaKeys.app native/KeysInfo.plist
universal native/VoxaKeys.app/Contents/MacOS/VoxaKeys native/KeyMonitor.swift
codesign --force --sign - native/VoxaKeys.app

echo "Building Voxa Transcribe…"
bundle native/VoxaTranscribe.app native/TranscribeInfo.plist
# The speech framework reads the usage strings from the binary itself, so embed the plist.
universal native/VoxaTranscribe.app/Contents/MacOS/voxa-transcribe native/Transcribe.swift \
  -Xlinker -sectcreate -Xlinker __TEXT -Xlinker __info_plist -Xlinker native/TranscribeInfo.plist
codesign --force --sign - native/VoxaTranscribe.app

lipo -archs native/VoxaKeys.app/Contents/MacOS/VoxaKeys
lipo -archs native/VoxaTranscribe.app/Contents/MacOS/voxa-transcribe
echo "Native helpers ready."
