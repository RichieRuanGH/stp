#!/usr/bin/env bash
# Starts the STP API with the configuration from the repo-root .env.
#
# Read line by line rather than `source`d: that file holds the old Express system's settings
# too, and this needs three values out of it. (Same reasoning as scripts/db.sh.)
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
STP_DIR="$REPO_ROOT/stp"

if [[ -f "$REPO_ROOT/.env" ]]; then
  while IFS='=' read -r key value; do
    value="${value%$'\r'}"
    case "$key" in
      STP_DATABASE_URL|STP_AUTH_PEPPER|STP_API_PORT|STP_MATCH_ENGINE_ENABLED|STP_SECRET_BOX_KEY)
        export "$key=$value" ;;
      # RooRooEx settings pass through under the API's own names (STP_ROOROO_EX_X -> ROOROO_EX_X).
      # Empty ones are left unset, so the API's defaults apply instead of an invalid "".
      STP_RISK_MODE|STP_RISK_JOBS_ENABLED|STP_RISK_MOCK_SCENARIO) if [[ -n "$value" ]]; then export "${key#STP_}=$value"; fi ;;
      STP_ROOROO_EX_*) if [[ -n "$value" ]]; then export "${key#STP_}=$value"; fi ;;
      # Webhook signing keys of any channel (STP_WEBHOOK_SECRET, STP_WEBHOOK_SECRET_<CODE>) and Zai
      # settings (webhook key, API credentials and addresses) pass through under the API's own
      # names (STP_ZAI_CLIENT_ID -> ZAI_CLIENT_ID). Empty ones are left unset so defaults apply.
      STP_ZAI_WEBHOOK_SECRET|STP_WEBHOOK_SECRET|STP_WEBHOOK_SECRET_*|STP_WEBHOOK_TOLERANCE_SECONDS|STP_ZAI_CLIENT_ID|STP_ZAI_CLIENT_SECRET|STP_ZAI_SCOPE|STP_ZAI_AUTH_URL|STP_ZAI_API_URL|STP_ZAI_WEBHOOKS_API_URL|STP_ZAI_TIMEOUT_MS)
        if [[ -n "$value" ]]; then export "${key#STP_}=$value"; fi ;;
    esac
  done < "$REPO_ROOT/.env"
fi

: "${STP_DATABASE_URL:?STP_DATABASE_URL is not set in $REPO_ROOT/.env}"
: "${STP_AUTH_PEPPER:?STP_AUTH_PEPPER is not set in $REPO_ROOT/.env}"

cd "$STP_DIR/apps/api"
exec env \
  DATABASE_URL="$STP_DATABASE_URL" \
  AUTH_PEPPER="$STP_AUTH_PEPPER" \
  SECRET_BOX_KEY="${STP_SECRET_BOX_KEY:-}" \
  PORT="${STP_API_PORT:-3100}" \
  MATCH_ENGINE_ENABLED="${STP_MATCH_ENGINE_ENABLED:-true}" \
  NODE_ENV=development \
  pnpm dev
