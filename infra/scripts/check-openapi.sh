#!/usr/bin/env bash
# Verifies that packages/api-contracts/openapi.json matches the API's current controllers/DTOs.
# Regenerates the spec via `pnpm openapi:export` and fails if the committed file differs.

set -euo pipefail
source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/lib.sh"

TARGET="$REPO_ROOT/packages/api-contracts/openapi.json"
[[ -f "$TARGET" ]] || die "packages/api-contracts/openapi.json is missing — run: pnpm openapi:export"

ensure_env_file

tmp="$(mktemp)"
trap 'rm -f "$tmp"' EXIT
cp "$TARGET" "$tmp"

(cd "$REPO_ROOT/apps/api" && pnpm --silent openapi:export >/dev/null)

if ! diff -u "$tmp" "$TARGET"; then
  die "OpenAPI spec is out of date — run 'pnpm openapi:export' and commit packages/api-contracts/openapi.json"
fi
log "OpenAPI spec is up to date"
