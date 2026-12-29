#!/usr/bin/env bash
# Generates a local password-recovery link for a user without SMTP.
# Usage: bash infra/scripts/local-recovery-link.sh <email>

set -euo pipefail
source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/lib.sh"

EMAIL="${1:-}"
[[ -n "$EMAIL" ]] || die "usage: local-recovery-link.sh <email>"
ensure_env_file
SECRET="$(env_get SUPABASE_JWT_SECRET)"
[[ -n "$SECRET" ]] || die "SUPABASE_JWT_SECRET missing from .env"

SERVICE_TOKEN="$(SECRET="$SECRET" node - <<'NODE'
const crypto = require('node:crypto');
const b64 = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
const now = Math.floor(Date.now() / 1000);
const header = b64({ alg: 'HS256', typ: 'JWT' });
const payload = b64({
  aud: 'authenticated',
  iss: 'supabase',
  role: 'service_role',
  sub: 'rentok-local-cli',
  iat: now,
  exp: now + 300,
});
const signature = crypto
  .createHmac('sha256', process.env.SECRET)
  .update(`${header}.${payload}`)
  .digest('base64url');
process.stdout.write(`${header}.${payload}.${signature}`);
NODE
)"

RESPONSE="$(curl -fsS -X POST "http://127.0.0.1:$GOTRUE_PORT/admin/generate_link" \
  -H "apikey: $SERVICE_TOKEN" \
  -H "authorization: Bearer $SERVICE_TOKEN" \
  -H 'content-type: application/json' \
  -d "{\"type\":\"recovery\",\"email\":\"$EMAIL\"}")"

LINK="$(RESPONSE="$RESPONSE" node -e '
const body = JSON.parse(process.env.RESPONSE);
if (!body.action_link) {
  console.error(JSON.stringify(body));
  process.exit(1);
}
process.stdout.write(body.action_link);
')"

cat <<EOF
Recovery link (single use):
  $LINK

1. Follow the link to obtain the recovery access token (303 Location fragment):
   curl -sS -o /dev/null -D - "$LINK" | grep -i '^location'

2. Reset the password with the access_token from that fragment:
   curl -sS -X POST http://localhost:${API_PORT:-3000}/api/v1/auth/reset-password \\
     -H 'content-type: application/json' \\
     -d '{"access_token":"<access_token>","new_password":"NewPass!123"}'
EOF
