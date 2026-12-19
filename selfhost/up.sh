#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
if [ ! -f .env ] && [ -z "${FOLO_PASSWORD:-}" ]; then
  umask 077
  password=$(openssl rand -hex 18)
  (set -C; printf 'FOLO_PASSWORD=%s\nGEMINI_API_KEY=\nDEEPSEEK_API_KEY=\n' "$password" >.env)
  echo 'A private .env was created. Read FOLO_PASSWORD from that file to sign in.'
fi
exec docker compose up -d --build --wait
