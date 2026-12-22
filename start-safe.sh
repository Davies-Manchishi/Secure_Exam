#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")"

BASE="${1:-}"
PASS="${2:-}"

if [[ -z "$BASE" || -z "$PASS" ]]; then
  echo "Usage: ./start-safe.sh https://your-public-url 'your-strong-password'"
  echo "Example: ./start-safe.sh https://abc123.trycloudflare.com 'MyStrongPass123!'"
  exit 1
fi

export PUBLIC_BASE_URL="$BASE"
export LECTURER_PASSWORD="$PASS"

echo "Starting with PUBLIC_BASE_URL=$PUBLIC_BASE_URL"
npm start
