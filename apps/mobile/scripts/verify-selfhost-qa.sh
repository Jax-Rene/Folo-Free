#!/usr/bin/env bash
set -euo pipefail
apk=${1:?Expected an APK path}
tools="${ANDROID_HOME:?Android SDK required}/build-tools/36.0.0"
"$tools/apksigner" verify --verbose --print-certs "$apk"
package=$("$tools/aapt" dump badging "$apk" | grep '^package:')
version=$(node -p "require('./package.json').version")
[[ "$package" == "package: name='dev.jaxrene.folo.selfhost.qa' versionCode='1' versionName='$version'"* ]]
echo "$package"
python3 - "$apk" <<'PY'
import re, sys, zipfile

with zipfile.ZipFile(sys.argv[1]) as apk:
    root = "assets/html-renderer/"
    html = apk.read(root + "index.html").decode()
    assets = re.findall(r'(?:src|href)="\./(assets/[^"]+)"', html)
    assert any(path.endswith(".js") for path in assets)
    assert any(path.endswith(".css") for path in assets)
    for path in assets:
        assert apk.getinfo(root + path).file_size > 0
    assert apk.getinfo("assets/index.android.bundle").file_size > 0
    for abi in ("arm64-v8a", "x86_64"):
        assert apk.getinfo(f"lib/{abi}/libreactnative.so").file_size > 0
    for entry in apk.namelist():
        if entry.endswith((".keystore", ".jks", ".p12", ".key", "google-services.json", ".env")):
            raise SystemExit("Unexpected private configuration file")
        if entry.startswith("assets/") or entry.endswith(("resources.arsc", ".dex")):
            data = apk.read(entry)
            if re.search(rb"https://[a-z0-9.-]+[.]invalid\b|-----BEGIN (?:RSA |EC )?PRIVATE KEY-----|phc_[A-Za-z0-9]{25,}|AIza[A-Za-z0-9_-]{35}|sk-[a-zA-Z0-9]{32,}", data):
                raise SystemExit("Unexpected configuration or key pattern in " + entry)
    print("Verified React Native bundle and renderer:", *assets)
PY
(cd "$(dirname "$apk")" && shasum -a 256 "$(basename "$apk")" | tee "$(basename "$apk").sha256")
