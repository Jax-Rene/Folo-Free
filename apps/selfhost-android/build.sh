#!/bin/bash
set -euo pipefail
umask 077
cd "$(dirname "$0")"
sdk=${ANDROID_HOME:-"$HOME/Library/Android/sdk"}
export PATH="$JAVA_HOME/bin:$sdk/build-tools/36.0.0:$PATH"
platform="$sdk/platforms/android-36/android.jar"
origin=${1%/}
if [[ "$origin" == --public ]]; then
    origin=""
elif ! [[ "$origin" =~ ^https://[a-zA-Z0-9.-]+(:[0-9]{1,5})?$ ]]; then
    echo "Expected an HTTPS origin or --public" >&2; exit 1
fi
out=$2
keys=$3
[[ -f "$keys/release.p12" && -f "$keys/pass" && ! -e "$out" && "$out" == /*.apk ]] || exit 1
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
mkdir -p "$work/res/drawable-nodpi" "$work/classes" "$work/dex"
cp ../desktop/layer/renderer/public/maskable-icon-512x512.png "$work/res/drawable-nodpi/reader.png"
cp -R res/values "$work/res/"
printf '<resources><string name="origin" translatable="false">%s</string></resources>\n' "$origin" >"$work/res/values/server.xml"
aapt2 compile --dir "$work/res" -o "$work/res.zip"
aapt2 link -I "$platform" --manifest AndroidManifest.xml --java "$work" -o "$work/app.apk" "$work/res.zip"
javac -encoding UTF-8 -source 8 -target 8 -Xlint:all,-options,-deprecation -Werror -bootclasspath "$platform:$sdk/build-tools/36.0.0/core-lambda-stubs.jar" \
    -d "$work/classes" "$work/dev/jaxrene/folofree/R.java" ReaderActivity.java ServerOrigin.java
jar cf "$work/classes.jar" -C "$work/classes" .
d8 --release --lib "$platform" --min-api 26 --output "$work/dex" "$work/classes.jar"
(cd "$work/dex" && zip -q -0 ../app.apk classes.dex)
zipalign -p 4 "$work/app.apk" "$work/aligned.apk"
apksigner sign --ks "$keys/release.p12" --ks-pass "file:$keys/pass" --v4-signing-enabled false \
    --out "$work/signed.apk" "$work/aligned.apk"
apksigner verify --verbose "$work/signed.apk"
zipalign -c -p 4 "$work/signed.apk"
cp "$work/signed.apk" "$out"
shasum -a 256 "$out"
