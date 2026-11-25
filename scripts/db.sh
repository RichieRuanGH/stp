#!/usr/bin/env bash
# Database tasks for the STP Console.
#
# The database lives in the EXISTING PostgreSQL container (balance-ops-postgres), in its own
# database `stp_db` owned by `stp_user`. See db/create-databases.sql for why.
#
# dbmate runs from its Docker image rather than a global install, and joins the container's
# network so it can reach PostgreSQL by container name.
set -euo pipefail

PG_CONTAINER=balance-ops-postgres
PG_NETWORK=balance_ops_service_balance-ops-network
DBMATE_IMAGE=ghcr.io/amacneil/dbmate:latest
REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
STP_DIR="$REPO_ROOT/stp"

# STP_DATABASE_URL (and the _TEST variant) live in the repo-root .env, which is git-ignored.
# Read line by line rather than `source`d: sourcing would EXECUTE the whole .env as shell, and
# this only needs three named values. (bash 3.2 on macOS also mishandles `source <(...)`.)
if [[ -f "$REPO_ROOT/.env" ]]; then
  while IFS='=' read -r key value; do
    value="${value%$'\r'}"
    case "$key" in
      STP_DB_PASSWORD|STP_DATABASE_URL|STP_DATABASE_URL_TEST|STP_AUTH_PEPPER|STP_RISK_VENDOR_PASSWORD) export "$key=$value" ;;
    esac
  done < "$REPO_ROOT/.env"
fi

die() { echo "error: $*" >&2; exit 1; }

require_container() {
  docker ps --format '{{.Names}}' | grep -qx "$PG_CONTAINER" \
    || die "container $PG_CONTAINER is not running. Start the old project's compose first."
}

# dbmate inside Docker cannot use a localhost URL; swap the host for the container name.
in_network_url() {
  echo "${1/@localhost:5433/@$PG_CONTAINER:5432}"
}

dbmate() {
  local url="$1"; shift
  docker run --rm --network "$PG_NETWORK" \
    -v "$STP_DIR/db:/db" \
    -e "DATABASE_URL=$(in_network_url "$url")" \
    "$DBMATE_IMAGE" --no-dump-schema "$@"
}

case "${1:-}" in
  create)
    require_container
    [[ -n "${STP_DB_PASSWORD:-}" ]] || die "STP_DB_PASSWORD is not set in $REPO_ROOT/.env"
    # Bootstrap needs a superuser; balance_ops_user is one. It only CREATEs the new role and
    # databases and revokes PUBLIC on them — the old databases are not touched.
    # The risk party's role is NOLOGIN unless STP_RISK_VENDOR_PASSWORD is set (see create-databases.sql).
    risk_args=()
    [[ -n "${STP_RISK_VENDOR_PASSWORD:-}" ]] && risk_args=(-v "risk_vendor_password=$STP_RISK_VENDOR_PASSWORD")
    docker exec -i "$PG_CONTAINER" psql -U balance_ops_user -d postgres \
      -v ON_ERROR_STOP=1 -v "stp_password=$STP_DB_PASSWORD" ${risk_args[@]+"${risk_args[@]}"} \
      -f - < "$STP_DIR/db/create-databases.sql"
    ;;
  risk-grants)
    # Re-runs the risk party's grants in both databases. Needed only when the role was created
    # after the risk migration ran; the migration grants by itself when the role already exists.
    require_container
    for db in stp_db stp_db_test; do
      echo "--- granting risk_vendor access in $db"
      docker exec -i "$PG_CONTAINER" psql -U stp_user -d "$db" -v ON_ERROR_STOP=1 \
        -c "SELECT risk.grant_vendor_access('risk_vendor')"
    done
    ;;
  migrate)
    require_container
    [[ -n "${STP_DATABASE_URL:-}" ]] || die "STP_DATABASE_URL is not set"
    dbmate "$STP_DATABASE_URL" up
    [[ -n "${STP_DATABASE_URL_TEST:-}" ]] && dbmate "$STP_DATABASE_URL_TEST" up
    ;;
  status)
    require_container
    dbmate "$STP_DATABASE_URL" status
    ;;
  rollback)
    require_container
    dbmate "$STP_DATABASE_URL" down
    ;;
  seed)
    # Dev-only users, applied to stp_db and stp_db_test. The script is idempotent, so running
    # it twice is a no-op. It is never run against production: there is no production here,
    # and the guard is that the database name is hard-coded below.
    require_container
    for db in stp_db stp_db_test; do
      echo "--- seeding $db"
      docker exec -i "$PG_CONTAINER" psql -U stp_user -d "$db" -v ON_ERROR_STOP=1 \
        -f - < "$STP_DIR/db/seed/dev-seed.sql"
    done
    ;;
  reset-test)
    # A clean slate for integration tests. Needed because the schema is append-only by
    # design: most tables refuse DELETE and TRUNCATE (append_only and no_truncate triggers),
    # and an iam.user_role row cannot be removed at all while fewer than two active human
    # Admins exist. So "empty the test database" means dropping the schemas and re-applying
    # every migration.
    #
    # It drops the schemas rather than rolling migrations back. It used to roll back one at a
    # time, which stopped working once a migration was irreversible (20261012000005 drops tables
    # and columns it cannot restore), and rolling back was only ever a roundabout way to empty
    # the database. Only the test database, by its hard-coded name.
    require_container
    [[ -n "${STP_DATABASE_URL_TEST:-}" ]] || die "STP_DATABASE_URL_TEST is not set"
    [[ "$STP_DATABASE_URL_TEST" == *"/stp_db_test?"* || "$STP_DATABASE_URL_TEST" == *"/stp_db_test" ]] \
      || die "db.sh reset-test only runs against stp_db_test"
    docker exec -i "$PG_CONTAINER" psql -U stp_user -d stp_db_test -v ON_ERROR_STOP=1 \
      -c "DROP SCHEMA IF EXISTS raw, stp, customer, iam, audit, risk CASCADE; DROP TABLE IF EXISTS public.schema_migrations;"
    dbmate "$STP_DATABASE_URL_TEST" up
    docker exec -i "$PG_CONTAINER" psql -U stp_user -d stp_db_test -v ON_ERROR_STOP=1 \
      -f - < "$STP_DIR/db/seed/dev-seed.sql"
    ;;
  demo)
    # Development sample data, through the real services. Refuses anything but stp_db.
    require_container
    [[ -n "${STP_DATABASE_URL:-}" ]] || die "STP_DATABASE_URL is not set"
    [[ "$STP_DATABASE_URL" == *"/stp_db?"* || "$STP_DATABASE_URL" == *"/stp_db" ]] \
      || die "db.sh demo only runs against stp_db"
    ( cd "$STP_DIR/apps/api" \
      && DATABASE_URL="$STP_DATABASE_URL" AUTH_PEPPER="${STP_AUTH_PEPPER:?STP_AUTH_PEPPER is not set}" \
         NODE_ENV=development pnpm seed:demo )
    ;;
  types)
    # Regenerates the Kysely types from the live schema. Run after every migration: the
    # committed file is generated, never hand-edited, and a stale one types away a column that
    # no longer exists.
    require_container
    [[ -n "${STP_DATABASE_URL:-}" ]] || die "STP_DATABASE_URL is not set"
    DATABASE_URL="$STP_DATABASE_URL" pnpm --filter @stp/api db:types
    ;;
  psql)
    require_container
    docker exec -it "$PG_CONTAINER" psql -U stp_user -d "${2:-stp_db}"
    ;;
  *)
    die "usage: db.sh {create|risk-grants|migrate|status|rollback|seed|demo|reset-test|types|psql [db]}"
    ;;
esac
