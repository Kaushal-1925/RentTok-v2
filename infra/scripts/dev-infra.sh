#!/usr/bin/env bash
# Rentok local infrastructure controller (rootless, no Docker).
#
#   dev-infra.sh install     Download/extract Postgres 18 + PostGIS 3.6 + Redis 8 + GoTrue
#   dev-infra.sh up          Install if needed, then start Postgres, Redis, GoTrue
#   dev-infra.sh down        Stop all services
#   dev-infra.sh status      Show service status and health
#   dev-infra.sh reset-db    Destroy and re-create the local Postgres cluster, then migrate
#   dev-infra.sh migrate     Run database migrations (see db-migrate.sh)
#   dev-infra.sh logs [svc]  Tail logs (postgres|redis|gotrue)
#
# Standard Docker/Supabase workflow for other machines: see docker-compose.yml + docs/runbook.md.

set -euo pipefail
source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/lib.sh"

require_installed() {
  if ! infra_installed; then
    log "local infrastructure binaries not found; running installer"
    python3 "$SCRIPT_DIR/install_native.py"
  fi
}

print_summary() {
  cat <<EOF

  Rentok local infrastructure is up (native, rootless):
    PostgreSQL 18 + PostGIS : postgresql://$PG_APP_USER:***@127.0.0.1:$PG_PORT/$PG_DB
    Redis 8                 : redis://127.0.0.1:$REDIS_PORT
    Supabase Auth (GoTrue)  : http://127.0.0.1:$GOTRUE_PORT
    State directory         : $STATE_HOME
    Logs                    : $LOG_DIR

  Next steps:
    pnpm db:migrate     # apply extensions, Prisma migrations, RLS
    pnpm db:seed        # create demo accounts (GoTrue + app tables)
    pnpm api:dev        # start the API on http://localhost:3000
EOF
}

cmd_status() {
  local ok=0
  if pg_running; then
    if "$PG_BIN/pg_isready" -h 127.0.0.1 -p "$PG_PORT" >/dev/null 2>&1; then
      log "postgres : RUNNING (127.0.0.1:$PG_PORT)"
    else
      log "postgres : process up but not ready"; ok=1
    fi
  else
    log "postgres : stopped"; ok=1
  fi
  if redis_running && "$ROOTFS/usr/bin/redis-cli" -p "$REDIS_PORT" ping 2>/dev/null | grep -q PONG; then
    log "redis    : RUNNING (127.0.0.1:$REDIS_PORT)"
  else
    log "redis    : stopped"; ok=1
  fi
  if gotrue_running && curl -fsS -m 2 "http://127.0.0.1:$GOTRUE_PORT/health" >/dev/null 2>&1; then
    log "gotrue   : RUNNING (127.0.0.1:$GOTRUE_PORT)"
  else
    log "gotrue   : stopped"; ok=1
  fi
  return $ok
}

cmd_up() {
  ensure_env_file
  require_installed
  pg_init
  pg_start
  pg_bootstrap
  redis_start
  gotrue_start
  print_summary
}

cmd_down() {
  gotrue_stop
  redis_stop
  pg_stop
  log "all local services stopped"
}

cmd_reset_db() {
  ensure_env_file
  require_installed
  pg_stop
  log "removing local cluster at $PGDATA"
  rm -rf "$PGDATA"
  pg_init
  pg_start
  pg_bootstrap
  bash "$SCRIPT_DIR/db-migrate.sh"
}

cmd_logs() {
  local svc="${1:-}"
  case "$svc" in
    postgres) tail -n 100 -f "$LOG_DIR/postgres.log" ;;
    redis)    tail -n 100 -f "$LOG_DIR/redis.log" ;;
    gotrue)   tail -n 100 -f "$LOG_DIR/gotrue.log" ;;
    *) die "usage: dev-infra.sh logs <postgres|redis|gotrue>" ;;
  esac
}

case "${1:-status}" in
  install)  python3 "$SCRIPT_DIR/install_native.py" ;;
  up)       cmd_up ;;
  down)     cmd_down ;;
  status)   cmd_status ;;
  reset-db) cmd_reset_db ;;
  migrate)  bash "$SCRIPT_DIR/db-migrate.sh" ;;
  logs)     shift; cmd_logs "${1:-}" ;;
  *)
    sed -n '2,13p' "$0" | sed 's/^# \{0,1\}//'
    exit 1
    ;;
esac
