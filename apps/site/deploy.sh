#!/usr/bin/env bash
set -euo pipefail

# Deploy the static OpenMail site to openmail.rodger.top.
#
# The server keeps every release under /opt/openmail/releases and switches
# /opt/openmail/current atomically, so a failed upload cannot leave the live
# site half-written.

SERVER="${SERVER:-root@8.133.184.23}"
REMOTE="/opt/openmail"
DOMAIN="openmail.rodger.top"
REL="$(date +%Y%m%d-%H%M%S)"
ROOT="$(cd "$(dirname "$0")" && pwd)"
STAGE="${REMOTE}/.staging-${REL}"
RELEASE="${REMOTE}/releases/${REL}"

echo "==> Building static site"
(
  cd "$ROOT"
  NEXT_TELEMETRY_DISABLED=1 npm run build
)

echo "==> Uploading ${REL}"
COPYFILE_DISABLE=1 tar --no-xattrs -czf - -C "${ROOT}/out" --exclude='.DS_Store' . | ssh "$SERVER" "set -euo pipefail
  mkdir -p '${REMOTE}/releases' '${STAGE}'
  tar -xzf - -C '${STAGE}'
  find '${STAGE}' -name '._*' -delete
  chown -R root:root '${STAGE}'
  mv '${STAGE}' '${RELEASE}'
  ln -sfn 'releases/${REL}' '${REMOTE}/current.new'
  mv -Tf '${REMOTE}/current.new' '${REMOTE}/current'
"

echo
echo "Live: https://${DOMAIN}/"
