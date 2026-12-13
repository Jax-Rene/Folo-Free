#!/bin/bash
# Ship only the runtime and the prebuilt, self-hosted web app.
set -euo pipefail
cd "$(dirname "$0")/.."
out=${1:?Expected an output archive}
test -s apps/desktop/out/web/index.html
stage=$(mktemp -d)
trap 'rm -rf "$stage"' EXIT
mkdir -p "$stage/selfhost" "$stage/apps/desktop/out"
cp LICENSE compose.yaml "$stage/"
cp docs/self-hosted-web.md "$stage/README.md"
cp selfhost/{*.ts,package.json,package-lock.json,up.sh} "$stage/selfhost/"
cp -R selfhost/public "$stage/selfhost/"
cp -R apps/desktop/out/web "$stage/apps/desktop/out/"
# Keep the production layer in sync with the source build.
sed -n '/^FROM node:.*-slim/,$p' Dockerfile | sed 's|COPY --from=web /src/|COPY |' > "$stage/Dockerfile"
grep -q '^COPY apps/desktop/out/web ' "$stage/Dockerfile"
test -z "$(find "$stage" \( -type l -o -name '.env*' -o -name '*.sqlite*' -o -name '*.p12' -o -name '*.key' -o -name '*.pem' -o -name '*.map' \) -print -quit)"
COPYFILE_DISABLE=1 tar -czf "$out" -C "$stage" .
