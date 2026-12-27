#!/bin/bash
# Run only on a trusted signing machine, from a clean checkout of the verified main SHA.
set -euo pipefail
cd "$(dirname "$0")/.."
version=${1:?Usage: publish.sh vX.Y.Z /absolute/signing/directory}
keys=${2:?Missing signing directory}
[[ "$version" =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ && "$keys" == /* ]] || exit 1
[[ -z "$(git status --porcelain)" ]] || { echo "Use a clean checkout" >&2; exit 1; }
sha=$(git rev-parse HEAD)
draft="build-${sha:0:12}"
export GH_REPO=Jax-Rene/Folo-Free
[[ "$sha" == "$(gh api "repos/$GH_REPO/commits/main" --jq .sha)" ]]
[[ "$(gh release view "$draft" --json isDraft,targetCommitish --jq 'select(.isDraft) | .targetCommitish')" == "$sha" ]]
[[ -z "$(git ls-remote --tags origin "refs/tags/$version")" ]]
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
gh release download "$draft" --dir "$work" --pattern Folo-Free-Server.tar.gz --pattern Folo-Free-macOS.zip --pattern SHA256SUMS
(
  cd "$work"
  shasum -a 256 Folo-Free-Server.tar.gz Folo-Free-macOS.zip | diff - SHA256SUMS
)
apps/selfhost-android/build.sh --public "$work/Folo-Free-Android.apk" "$keys"
python3 selfhost/verify-release.py \
  --tag "$version" \
  --macos-zip "$work/Folo-Free-macOS.zip" \
  --apk "$work/Folo-Free-Android.apk"
(cd "$work" && shasum -a 256 Folo-Free-Android.apk > Folo-Free-Android.apk.sha256)
export FOLO_DESKTOP_SIGNING_KEY_FILE="${FOLO_DESKTOP_SIGNING_KEY_FILE:-$(dirname "$keys")/.desktop-signing/desktop.pem}"
bash selfhost/sign-macos.sh "$work" "$version"
[[ "$sha" == "$(gh api "repos/$GH_REPO/commits/main" --jq .sha)" ]]
gh release upload "$draft" "$work"/Folo-Free-Android.apk{,.sha256} "$work/Folo-Free-macOS.json" --clobber
# Do not promote a draft whose signed bytes have changed since verification.
gh release download "$draft" --dir "$work/check" --pattern 'Folo-Free-*' --pattern SHA256SUMS
for asset in Folo-Free-Server.tar.gz Folo-Free-macOS.{zip,json} Folo-Free-Android.apk{,.sha256} SHA256SUMS; do
  cmp "$work/$asset" "$work/check/$asset"
done
gh release edit "$draft" --target "$sha" --tag "$version" --title "Folo Free $version" --draft=false --latest
gh release view "$version" --json url,assets --jq '.url, .assets[].name'
