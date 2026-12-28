#!/usr/bin/env bash
# Runs the API integration test suite against the disposable `rentok_test` database.
# Brings up local infra (idempotent), rebuilds the test database from scratch
# (extensions -> Prisma migrations -> RLS), then runs jest with test/setup-env.ts.
#
# Usage: test-integration.sh [extra jest args...]

set -euo pipefail
source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/lib.sh"

ensure_env_file
bash "$SCRIPT_DIR/dev-infra.sh" up >/dev/null

log "resetting schema of test database '$PG_TEST_DB'"
"$PG_BIN/psql" -v ON_ERROR_STOP=1 -X -q "$(pg_url_super "$PG_TEST_DB")" <<SQL
DROP SCHEMA IF EXISTS public CASCADE;
CREATE SCHEMA public AUTHORIZATION $PG_APP_USER;
GRANT USAGE ON SCHEMA public TO authenticated, anon;
SQL

bash "$SCRIPT_DIR/db-migrate.sh" test

log "running integration tests"
cd "$REPO_ROOT/apps/api"
pnpm exec jest --config jest.integration.config.js --runInBand "$@"
