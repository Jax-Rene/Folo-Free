#!/usr/bin/env bash
set -euo pipefail
apk=${1:?Expected an APK path}
tools="${ANDROID_HOME:?Android SDK required}/build-tools/36.0.0"
"$tools/apksigner" verify --verbose --print-certs "$apk"
package=$("$tools/aapt" dump badging "$apk" | grep '^package:')
[[ "$package" == "package: name='dev.jaxrene.folo.selfhost.reader' versionCode='14' versionName='0.6.17'"* ]]
permissions=$("$tools/aapt" dump permissions "$apk")
for permission in REQUEST_INSTALL_PACKAGES UPDATE_PACKAGES_WITHOUT_USER_ACTION ACCESS_NETWORK_STATE; do
  grep -q "android.permission.$permission'" <<< "$permissions"
done
echo "$package"
PYTHONPATH=scripts python3 -B - "$apk" <<'PY'
import re, sys, zipfile
from qa_bundle_scan import check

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
            if entry.endswith(".dex") and b"Lio/invertase/firebase/" in data:
                raise SystemExit("Unexpected React Native Firebase module in " + entry)
            check(data, entry)
    print("Verified React Native bundle and renderer:", *assets)
PY
(cd "$(dirname "$apk")" && shasum -a 256 "$(basename "$apk")" | tee "$(basename "$apk").sha256")
