#!/usr/bin/env bash
# Applies the Rentok database pipeline to the local native Postgres cluster:
#   1. supabase/migrations/0000_extensions.sql          (as superuser — PostGIS needs it)
#   2. apps/api/prisma/migrations                       (as rentok_api via `prisma migrate deploy`)
#   3. supabase/migrations/0001_rls.sql                 (as rentok_api — tables are owned by it)
# 0002_storage.sql is hosted-Supabase only and is intentionally skipped here.
#
# Usage: db-migrate.sh [dev|test]     (default: dev)

set -euo pipefail
source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/lib.sh"

TARGET="${1:-dev}"
case "$TARGET" in
  dev)  DB_NAME="$PG_DB" ;;
  test) DB_NAME="$PG_TEST_DB" ;;
  *)    die "usage: db-migrate.sh [dev|test]" ;;
esac

ensure_env_file

"$PG_BIN/pg_isready" -h 127.0.0.1 -p "$PG_PORT" >/dev/null 2>&1 \
  || die "PostgreSQL is not running on 127.0.0.1:$PG_PORT — start it with: bash infra/scripts/dev-infra.sh up"

SUPER_URL="$(pg_url_super "$DB_NAME")"
APP_URL="$(pg_url_app "$DB_NAME")"

log "applying extensions (0000_extensions.sql) to database '$DB_NAME'"
"$PG_BIN/psql" -v ON_ERROR_STOP=1 -X -q "$SUPER_URL" -f "$REPO_ROOT/supabase/migrations/0000_extensions.sql"

log "applying Prisma migrations to database '$DB_NAME'"
(
  cd "$REPO_ROOT/apps/api"
  # Invoke the Prisma CLI through node directly: `pnpm exec` adds noticeable startup overhead
  # on OneDrive/drvfs mounts, and migrate deploy must run with the app role's credentials.
  DATABASE_URL="$APP_URL" CHECKPOINT_DISABLE=1 \
    node "$REPO_ROOT/apps/api/node_modules/prisma/build/index.js" migrate deploy
)

log "applying RLS policies (0001_rls.sql) to database '$DB_NAME'"
"$PG_BIN/psql" -v ON_ERROR_STOP=1 -X -q "$APP_URL" -f "$REPO_ROOT/supabase/migrations/0001_rls.sql"

log "database '$DB_NAME' is up to date"
