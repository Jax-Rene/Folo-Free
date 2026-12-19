#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/../../.."
scratch=$(mktemp -d)
trap 'rm -rf "$scratch"' EXIT
export SWIFT_MODULE_CACHE_PATH="${SWIFT_MODULE_CACHE_PATH:-$scratch/cache}"
node apps/native-desktop/tests/create-signer.mjs "$scratch/signer"
export FOLO_DESKTOP_PUBLIC_KEY="$(cat "$scratch/signer/public.txt")"
export FOLO_DESKTOP_SIGNING_KEY_FILE="$scratch/signer/private.pem"
apps/selfhost-mac/build.sh --public "$scratch/main"
bash apps/native-desktop/macos/build.sh "$scratch/qa"
ditto -c -k --keepParent "$scratch/main/Folo Free.app" "$scratch/reader.zip"
node apps/native-desktop/sign-release.mjs release macos-reader "$scratch/feed" "$scratch/reader.zip" 1.0.2 3
node apps/native-desktop/sign-release.mjs release macos-qa "$scratch/feed" "$scratch/qa/FoloQA-macos.zip" 0.2.0 3
xcrun swiftc -swift-version 6 -warnings-as-errors apps/native-desktop/{macos/DesktopRelease,tests/UpdateTest}.swift -o "$scratch/verify"
for item in 'main/Folo Free.app' 'qa/Folo Free QA.app'; do
  app="$scratch/$item"
  plutil -replace CFBundleVersion -string 1 "$app/Contents/Info.plist"
  plutil -replace CFBundleShortVersionString -string 0.1.0 "$app/Contents/Info.plist"
  codesign --force --sign - "$app"
  "$scratch/verify" "$app" "$scratch/feed"
  codesign --verify --strict --deep --all-architectures "$app"
done
