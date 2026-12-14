#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/.."
export EXPO_NO_DOTENV=1
sdk=${ANDROID_HOME:-${ANDROID_SDK_ROOT:-}}
[[ -n "$sdk" && -d "$sdk" ]] || { echo "An Android SDK is required" >&2; exit 2; }
[[ ! -d android ]] || { echo "Use a fresh worktree; refusing to replace an existing Android project" >&2; exit 2; }
export ANDROID_HOME="$sdk"
export PROFILE=selfhost-android-qa
export NODE_ENV=production
pnpm --dir web-app build --outDir "$(pwd)/../../out/rn-web/html-renderer"
pnpm exec expo prebuild --platform android --no-install
# Fail before compiling native libraries if the JS package would fail the artifact scan.
gradle=(./gradlew --no-daemon -PreactNativeArchitectures=arm64-v8a,x86_64 --max-workers=3)
(cd android && "${gradle[@]}" :app:createBundleReleaseJsAndAssets)
python3 scripts/qa_bundle_scan.py
(cd android && "${gradle[@]}" :app:assembleRelease)
# Replace the Expo template signature with a disposable QA certificate.
apk=android/app/build/outputs/apk/release/app-release.apk
keys=$(mktemp -d)
trap 'rm -rf "$keys"' EXIT
umask 077
openssl rand -hex 24 > "$keys/pass"
keytool -genkeypair -alias qa -keyalg RSA -keystore "$keys/qa.p12" -storetype PKCS12 \
  -storepass:file "$keys/pass" -dname "CN=Folo Native QA" -validity 30
"$sdk/build-tools/36.0.0/apksigner" sign --ks "$keys/qa.p12" --ks-pass "file:$keys/pass" "$apk"
bash scripts/verify-selfhost-qa.sh "$apk"
