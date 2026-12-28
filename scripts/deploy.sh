#!/usr/bin/env bash
set -euo pipefail

: "${DEPLOY_HOST:?Defina DEPLOY_HOST (alias SSH do servidor)}"

git archive HEAD | ssh "$DEPLOY_HOST" 'set -euo pipefail
  tmp=$(mktemp -d)
  trap "rm -rf \"$tmp\"" EXIT
  tar -xf - -C "$tmp"
  podman build -f "$tmp/Containerfile" -t localhost/radio-bot:latest "$tmp"
  systemctl --user restart radio-bot'
