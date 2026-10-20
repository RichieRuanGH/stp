#!/usr/bin/env bash
# Closes the sample customers and disables their whitelist entries, through the real services.
#
#   pnpm data:retire-demo --as richie            # lists what it would change, changes nothing
#   pnpm data:retire-demo --as richie --apply    # does it
#
# Uses the same database as the dev API (STP_DATABASE_URL in the repo-root .env), read line by line
# rather than `source`d, as the other scripts do.
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
STP_DIR="$REPO_ROOT/stp"

if [[ -f "$REPO_ROOT/.env" ]]; then
  while IFS='=' read -r key value; do
    value="${value%$'\r'}"
    case "$key" in
      STP_DATABASE_URL|STP_AUTH_PEPPER) export "$key=$value" ;;
    esac
  done < "$REPO_ROOT/.env"
fi
: "${STP_DATABASE_URL:?STP_DATABASE_URL is not set in $REPO_ROOT/.env}"
: "${STP_AUTH_PEPPER:?STP_AUTH_PEPPER is not set in $REPO_ROOT/.env}"
[[ $# -ge 2 && "$1" == "--as" ]] || { echo "usage: pnpm data:retire-demo --as <username> [--apply]" >&2; exit 1; }

cd "$STP_DIR"
pnpm --filter @stp/api build >/dev/null
cd apps/api
exec env \
  DATABASE_URL="$STP_DATABASE_URL" \
  AUTH_PEPPER="$STP_AUTH_PEPPER" \
  MATCH_ENGINE_ENABLED=false \
  NODE_ENV=development \
  node dist/main.js --retire-demo-data "$@"
