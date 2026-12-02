#!/usr/bin/env bash
# Push helper: injects the GitHub PAT at push time without storing it in .git/config.
set -euo pipefail
cd "$(dirname "$0")/.."
PAT_FILE="${PAT_FILE:-$HOME/.config/agenticso-pat}"
PAT="$(cat "$PAT_FILE")"
REMOTE_URL="https://x-access-token:${PAT}@github.com/agenticso/pi-web-agent.git"
git push "$REMOTE_URL" "${@:-main}"
