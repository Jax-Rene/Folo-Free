#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/../../.."
scratch=$(mktemp -d)
trap 'rm -rf "$scratch"' EXIT
export SWIFT_MODULE_CACHE_PATH="${SWIFT_MODULE_CACHE_PATH:-$scratch/cache}"
node apps/native-desktop/tests/create-signer.mjs "$scratch/signer"
export FOLO_DESKTOP_PUBLIC_KEY="$(cat "$scratch/signer/public.txt")"
export FOLO_DESKTOP_SIGNING_KEY_FILE="$scratch/signer/private.pem"
apps/selfhost-mac/build.sh --public "$scratch/legacy"
bash apps/native-desktop/macos/build.sh "$scratch/native"
info="$scratch/native/Folo Free.app/Contents/Info.plist"
version=$(plutil -extract CFBundleShortVersionString raw "$info")
node apps/native-desktop/tests/create-signer.mjs "$scratch/wrong"
if FOLO_DESKTOP_SIGNING_KEY_FILE="$scratch/wrong/private.pem" bash selfhost/sign-macos.sh "$scratch/native" "v$version"; then
  echo "Unexpected signer accepted" >&2
  exit 1
fi
bash selfhost/sign-macos.sh "$scratch/native" "v$version"
cmp "$scratch/native/Folo-Free-macOS.json" "$scratch/native/feed/macos-reader/latest.json"
node apps/native-desktop/sign-release.mjs release macos-reader "$scratch/native/current" "$scratch/native/Folo-Free-macOS.zip" 0.1.0 1
node apps/native-desktop/sign-release.mjs release macos-qa "$scratch/native/feed" "$scratch/native/Folo-Free-macOS.zip" 0.1.1 2
xcrun swiftc -swift-version 6 -warnings-as-errors apps/native-desktop/{macos/DesktopRelease,macos/DesktopUpdates,tests/UpdateTest}.swift -o "$scratch/verify"
for item in 'native/Folo Free.app' 'legacy/Folo Free.app'; do
  app="$scratch/$item"
  plutil -replace CFBundleVersion -string 1 "$app/Contents/Info.plist"
  plutil -replace CFBundleShortVersionString -string 0.1.0 "$app/Contents/Info.plist"
  codesign --force --sign - "$app"
  "$scratch/verify" "$app" "$scratch/native/feed"
  codesign --verify --strict --deep --all-architectures "$app"
done
