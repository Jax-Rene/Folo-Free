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
# Only report rule names and source paths. Never print matches, JS or source map content.
gradle=(./gradlew --no-daemon -PreactNativeArchitectures=arm64-v8a,x86_64 --max-workers=3)
(cd android && "${gradle[@]}" :app:createBundleReleaseJsAndAssets)
python3 - <<'PY'
import json, re
from pathlib import Path

root = Path("android/app/build")
bundle = (root / "generated/assets/react/release/index.android.bundle").read_bytes()
rules = {
    "reserved origin": rb"https://[a-z0-9.-]+[.]invalid\b",
    "private key": rb"-----BEGIN (?:RSA |EC )?PRIVATE KEY-----",
    "analytics": rb"phc_[A-Za-z0-9]{25,}",
    "cloud API": rb"AIza[A-Za-z0-9_-]{35}",
    "service API": rb"sk-[a-zA-Z0-9]{32,}",
}
hits = {name: re.compile(pattern) for name, pattern in rules.items() if re.search(pattern, bundle)}
if hits:
    sm = json.loads((root / "intermediates/sourcemaps/react/release/index.android.bundle.packager.map").read_bytes())
    for name, pattern in hits.items():
        matches = list(pattern.finditer(bundle))
        print("JS scan:", name, "count", len(matches), "preceded by letters",
              sum(bool(re.fullmatch(rb"[a-zA-Z]", bundle[m.start()-1:m.start()])) for m in matches))
        for source, content in zip(sm.get("sources", []), sm.get("sourcesContent", [])):
            if not content or not pattern.search(content.encode()):
                continue
            src = re.sub(r"^.*?/(?:Folo-Free/)?Folo-Free/", "", source)
            if re.fullmatch(r"[\w@./+-]+\.(?:[cm]?[jt]sx?|json)", src) and not pattern.search(src.encode()):
                print("Review source:", src)
    raise SystemExit("JS scan blocked APK assembly")
print("Verified Android JS configuration")
PY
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
