#!/bin/bash
# Run on the trusted signing Mac after verifying the CI package and release tag.
set -euo pipefail
cd "$(dirname "$0")/.."
work=${1:?Expected a temporary staging directory}
tag=${2:?Expected a stable release tag}
key=${FOLO_DESKTOP_SIGNING_KEY_FILE:?Missing desktop signing key file}
[[ "$work" == /* && "$key" == /* && -f "$key" && ! -L "$key" ]]
archive="$work/Folo-Free-macOS.zip"
unzip -p "$archive" 'Folo Free.app/Contents/Info.plist' > "$work/Info.plist"
read_info() { plutil -extract "$1" raw "$work/Info.plist"; }
[[ "$(read_info CFBundleIdentifier)" == io.github.folo-free.reader ]]
version=$(read_info CFBundleShortVersionString)
build=$(read_info CFBundleVersion)
[[ "v$version" == "$tag" ]]
public=$(openssl pkey -in "$key" -pubout -outform DER | openssl base64 -A)
[[ -n "$public" && "$(read_info FoloUpdatePublicKey)" == "$public" ]] || {
  echo "The macOS package must trust this update signer" >&2
  exit 1
}
node apps/native-desktop/sign-release.mjs release macos-reader "$work/feed" "$archive" "$version" "$build"
cp "$work/feed/macos-reader/latest.json" "$work/Folo-Free-macOS.json"
