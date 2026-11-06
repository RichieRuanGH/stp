#!/usr/bin/env bash
# Registers the STP webhook with Zai's pre-live environment. See apps/api/src/scripts/zai-prelive-setup.ts.
#
#   pnpm zai:prelive-setup -- --webhook-url https://<host>/api/v1/webhooks/zai          dry run
#   pnpm zai:prelive-setup -- --webhook-url https://<host>/api/v1/webhooks/zai --apply  sends
#
# The credentials are read line by line from the repo-root .env (as dev-api.sh does), so the old
# system's settings in that file are not loaded. Nothing is printed.
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
STP_DIR="$REPO_ROOT/stp"

if [[ -f "$REPO_ROOT/.env" ]]; then
  while IFS='=' read -r key value; do
    value="${value%$'\r'}"
    case "$key" in
      STP_ZAI_CLIENT_ID|STP_ZAI_CLIENT_SECRET|STP_ZAI_SCOPE|STP_ZAI_AUTH_URL|STP_ZAI_WEBHOOKS_API_URL|STP_ZAI_WEBHOOK_SECRET)
        export "$key=$value" ;;
    esac
  done < "$REPO_ROOT/.env"
fi

cd "$STP_DIR"
pnpm --filter @stp/api build >/dev/null
exec node apps/api/dist/scripts/zai-prelive-setup.js "$@"
