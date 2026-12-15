#!/bin/sh
# Build outside the checkout to keep each deployment's origin and login helper private.
set -eu
: "${1:?Usage: build.sh https://reader.example.com|--public /path/to/output [login-helper.sh]}"
: "${2:?Missing output directory}"
case "$1" in --public) test "$#" -eq 2 || exit 1;; https://*) ;; *) echo 'Use an HTTPS origin.' >&2; exit 1;; esac
if test -n "${FOLO_DESKTOP_PUBLIC_KEY:-}" && test "$1" != --public; then
    echo 'Use --public and a separate signed site profile for updatable builds.' >&2
    exit 1
fi
src=$(cd "$(dirname "$0")" && pwd)
mkdir -p "$2"
dest=$(cd "$2" && pwd -P)
repo=$(cd "$src/../.." && pwd -P)
case "$dest/" in "$repo/"*) echo 'Choose a directory outside the repository.' >&2; exit 1;; esac
app="$dest/Folo Free.app"
if test -e "$app"; then echo 'Choose a fresh output directory.' >&2; exit 1; fi
stage=$(mktemp -d)
trap 'rm -rf "$stage"' EXIT
bundle="$stage/Folo Free.app"
contents="$bundle/Contents"
mkdir -p "$contents/MacOS" "$contents/Resources"
cache=${SWIFT_MODULE_CACHE_PATH:-"$stage/cache"}
for arch in arm64 x86_64; do
    xcrun swiftc -swift-version 6 -O -warnings-as-errors -module-cache-path "$cache" -target "$arch-apple-macosx14.0" \
        "$src/../native-desktop/macos/DesktopRelease.swift" "$src/../native-desktop/macos/DesktopUpdates.swift" \
        "$src/Reader.swift" "$src/main.swift" -o "$stage/$arch"
done
xcrun lipo -create "$stage/arm64" "$stage/x86_64" -output "$contents/MacOS/FoloFree"
cp "$src/../desktop/resources/icon.icns" "$contents/Resources/Folo.icns"
if test -n "${3:-}"; then
    install -m 600 "$3" "$contents/Resources/Login.sh"
fi
info="$contents/Info.plist"
plutil -create xml1 "$info"
setvalue() { plutil -insert "$1" -string "$2" "$info"; }
setvalue CFBundleExecutable FoloFree
setvalue CFBundleName 'Folo Free'
setvalue CFBundleDisplayName 'Folo Free'
setvalue CFBundleIdentifier io.github.folo-free.reader
setvalue CFBundleIconFile Folo
setvalue CFBundlePackageType APPL
setvalue CFBundleShortVersionString 1.0.2
setvalue CFBundleVersion 3
if test -n "${FOLO_DESKTOP_PUBLIC_KEY:-}"; then setvalue FoloUpdatePublicKey "$FOLO_DESKTOP_PUBLIC_KEY"; fi
setvalue LSMinimumSystemVersion 14.0
setvalue NSPrincipalClass NSApplication
if test "$1" != --public; then setvalue ReaderOrigin "$1"; fi
plutil -insert NSHighResolutionCapable -bool YES "$info"
plutil -insert CFBundleLocalizations -json '["en","zh-Hans","ja"]' "$info"
codesign --force --sign - --options runtime "$bundle"
ditto "$bundle" "$app"
codesign --verify --strict --deep "$app"
