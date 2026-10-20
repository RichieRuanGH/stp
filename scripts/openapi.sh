#!/usr/bin/env bash
# Writes docs/openapi.json and docs/openapi.yaml from the built API, or checks they are current.
#
#   bash scripts/openapi.sh          regenerate both
#   bash scripts/openapi.sh --check  fail if either differs from a fresh build
#
# Both files are the same document, built once and written in two formats.
#
# The document is generated from the code (controllers, DTOs and the Swagger compiler plugin),
# so the file is never edited by hand: change the code and regenerate. The app is created but
# never started and makes no query, so only a well-formed configuration is needed — read from
# the repo-root .env, like scripts/dev-api.sh.
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
STP_DIR="$REPO_ROOT/stp"
DOCS="$STP_DIR/docs"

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

check=false
[[ "${1:-}" == "--check" ]] && check=true

outdir="$DOCS"
$check && outdir="$(mktemp -d -t stp-openapi.XXXXXX)"

cd "$STP_DIR/apps/api"
DATABASE_URL="$STP_DATABASE_URL" AUTH_PEPPER="$STP_AUTH_PEPPER" NODE_ENV=development \
  pnpm --silent openapi "$outdir/openapi.json" "$outdir/openapi.yaml"

if $check; then
  stale=0
  for f in openapi.json openapi.yaml; do
    if ! diff -q "$DOCS/$f" "$outdir/$f" >/dev/null 2>&1; then
      echo "docs/$f is out of date. Run: pnpm api:openapi" >&2
      diff -u "$DOCS/$f" "$outdir/$f" 2>&1 | head -40 >&2 || true
      stale=1
    fi
  done
  rm -rf "$outdir"
  [[ $stale -eq 0 ]] || exit 1
  echo "docs/openapi.json and docs/openapi.yaml are current."
fi
