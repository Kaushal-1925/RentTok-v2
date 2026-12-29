# Rentok — Developer Runbook

How to run, migrate, seed, test and troubleshoot Rentok locally. Written for the verified
**native, rootless stack** (no Docker, no sudo) and the standard **Docker/Supabase stack** for
Docker-capable machines. Environment facts and constraints: `docs/architecture/local-dev-environment.md`.

## 1. Prerequisites

| Tool | Version | Notes |
|---|---|---|
| Node.js | ≥ 22.12 (verified on 22.14.0) | `process.loadEnvFile` is used to load `.env` |
| pnpm | 10.34.10 | `packageManager` pinned in root `package.json` |
| python3, curl, tar, xz | system | used by `infra/scripts/install_native.py` |
| `apt-get download` + `dpkg-deb` | system | user-space extraction of Postgres/PostGIS/Redis debs (no root) |
| Docker + Docker Compose | optional | only for the alternative stack in §8 |

Flutter is **not** required for backend work; see `apps/mobile/README.md`.

## 2. Quick start (native stack — verified)

```bash
pnpm install                 # workspace deps + Prisma client (postinstall)
pnpm infra:up                # installs binaries on first run, starts Postgres 18 + PostGIS 3.6, Redis 8, GoTrue
pnpm db:migrate              # 0000_extensions.sql -> Prisma migrations -> 0001_rls.sql
pnpm db:seed                 # demo accounts (GoTrue admin API) + demo listings (idempotent)
pnpm api:dev                 # http://localhost:3000  (docs: http://localhost:3000/docs)
```

Verify:

```bash
curl http://localhost:3000/health/live
curl http://localhost:3000/health/ready     # 200 when database + redis + storage are ok
pnpm infra:status
```

`pnpm infra:up` creates `.env` from `.env.example` on first run. All values are dev-only.

### Local endpoints & credentials

| Service | Address | Credentials |
|---|---|---|
| PostgreSQL 18 + PostGIS 3.6 | `127.0.0.1:54322` | app role `rentok_api` / `rentok_dev_password`; superuser `postgres` (trust auth, localhost only) |
| Redis 8 | `127.0.0.1:6379` | none (localhost) |
| Supabase Auth (GoTrue v2.200.0) | `http://127.0.0.1:9999` | HS256 secret = `SUPABASE_JWT_SECRET` in `.env` |
| API | `http://localhost:3000` | Swagger UI at `/docs`, OpenAPI JSON at `/docs/openapi.json` |

Databases: `rentok` (dev) and `rentok_test` (disposable, rebuilt by integration tests).

### Seed accounts (dev only, from `.env` `SEED_*`)

| Role | Email | Password |
|---|---|---|
| admin | `admin@rentok.local` | `RentokDemo!Admin1` |
| landlord | `landlord@rentok.local` | `RentokDemo!Landlord1` |
| tenant | `tenant@rentok.local` | `RentokDemo!Tenant1` |
| both | `both@rentok.local` | `RentokDemo!Both1` |

## 3. Command reference

| Command | What it does |
|---|---|
| `pnpm infra:install` | Download/extract pinned binaries into `.local-infra/` (cached; idempotent) |
| `pnpm infra:up` | Start Postgres, Redis, GoTrue (installs first if needed) |
| `pnpm infra:down` | Stop all services |
| `pnpm infra:status` | Show service status/health |
| `pnpm db:migrate` | Apply extensions → Prisma migrations → RLS to `rentok` |
| `pnpm db:reset` | Destroy the local cluster, re-init, re-migrate (wipes GoTrue users too) |
| `pnpm db:seed` | Idempotent demo seed (GoTrue admin API + app tables) |
| `pnpm api:dev` | NestJS watch mode |
| `pnpm api:build` / `pnpm api:start` | Compile to `apps/api/dist` / run compiled API |
| `pnpm lint` / `pnpm typecheck` / `pnpm test` | Turbo-orchestrated checks (unit tests) |
| `pnpm test:integration` | Rebuild `rentok_test` schema, migrate, run `test/*.int-spec.ts` |
| `pnpm openapi:export` | Regenerate `packages/api-contracts/openapi.json` |
| `pnpm openapi:check` | Fail if the committed OpenAPI artifact is stale |
| `bash infra/scripts/dev-infra.sh logs <postgres\|redis\|gotrue>` | Tail service logs |

Runtime state lives **outside the repo** in `~/.local/share/rentok` (`RENTOK_STATE_HOME` overrides):
`pgdata/`, `run/` (sockets, pid files), `logs/`, `redis/`. Binaries/caches live in `.local-infra/`
(gitignored). Keeping PGDATA off OneDrive/drvfs is deliberate.

## 4. Database pipeline (single source of truth)

```
supabase/migrations/0000_extensions.sql              # postgis, pgcrypto, citext, pg_trgm, btree_gist (superuser)
apps/api/prisma/migrations/<ts>_init/migration.sql   # Prisma DDL + raw-SQL addenda (FTS, GIST, CHECKs, exclusion constraint)
supabase/migrations/0001_rls.sql                     # RLS enablement, policies, curated views (all envs)
supabase/migrations/0002_storage.sql                 # Supabase Storage buckets/policies (Supabase envs only)
apps/api/prisma/migrations/20261229000000_listing_moderation_counters/migration.sql  # listings.view_count, listings.requires_review
```

- `infra/scripts/db-migrate.sh [dev|test]` applies `0000` (as superuser), then `prisma migrate deploy`
  (as `rentok_api`), then `0001` (as `rentok_api`). `0002` is skipped on the native stack.
- Prisma Migrate owns table DDL. Objects Prisma cannot express (generated `tsvector` column,
  geography sync trigger, GIN/GIST/trgm indexes, CHECK constraints, partial unique index,
  `tenancies_unit_no_overlap` exclusion constraint) are appended as raw SQL in the migration.
- **Adding a schema change:** edit `apps/api/prisma/schema.prisma`, generate the migration SQL
  (`prisma migrate dev --create-only` on a fast filesystem, or
  `prisma migrate diff --from-schema-datamodel <old> --to-schema-datamodel prisma/schema.prisma --script`),
  append any raw-SQL addenda, then `pnpm db:migrate`. Never edit an already-applied migration.
- RLS is defense-in-depth for direct Supabase clients. The NestJS API connects as the table owner
  (`rentok_api`), bypasses RLS, and is the only write path. `authenticated` gets read-only,
  ownership-scoped visibility; `anon` gets nothing.

## 5. Testing

```bash
pnpm test                 # unit tests (no infrastructure needed)
pnpm test:integration     # needs local infra up; rebuilds rentok_test from scratch first
pnpm openapi:check        # OpenAPI artifact matches controllers/DTOs
```

Integration suites (`apps/api/test/*.int-spec.ts`) run against real Postgres/PostGIS, Redis and
GoTrue using `TEST_DATABASE_URL` (mapped to `DATABASE_URL` by `test/setup-env.ts`):

- `health.int-spec.ts` — HTTP pipeline, `/health/live`, `/health/ready`, error envelope, security headers.
- `database.int-spec.ts` — extensions, 18 tables with RLS enabled, curated views, raw-SQL objects, geography/FTS triggers, CHECK enforcement.
- `rls.int-spec.ts` — `anon` denied; `authenticated` sees only own rows/curated views; no direct writes.
- `gotrue.int-spec.ts` — GoTrue health, service_role JWT minting from `SUPABASE_JWT_SECRET`, admin create + password login.
- `auth.int-spec.ts` — auth + profiles e2e against local GoTrue: register/login/refresh/logout, forgot/reset password via recovery link, phone verification, JIT provisioning, suspension blocks, profile privacy and audit rows.
- `marketplace.int-spec.ts` — listings + units creation/validation/ownership, photo pipeline (magic bytes, 413/415, display-order conflicts, 15-photo limit, WebP variants served publicly and deleted with the row), moderation lifecycle (submit/reject/resubmit/approve/pause/resume/archive, commercial-edit re-review, audit logs), suspended-landlord visibility, availability + delete rules (active tenancy/open application/tenancy history), search (city/type/bedrooms/rent/furnishing/amenities/tenant type/postal/locality/available_from, relevance/FTS, price and distance sorts with keyset cursors, radius filter, invalid combinations, alias, bounded query count), favorites (idempotency, visibility, availability flags, cursor pagination, removal), admin queue pagination/archive.

## 6. Authentication in local development

- `/api/v1/auth/*` proxies Supabase Auth (GoTrue on `127.0.0.1:9999`). Every other route requires
  `Authorization: Bearer <access token>` unless marked `@Public()` (health, docs).
- JWT validation: HS256 with `SUPABASE_JWT_SECRET` locally (GoTrue's local tokens carry no `iss`);
  setting `SUPABASE_JWKS_URL` (with `SUPABASE_JWT_ISSUER`) switches to JWKS RS256/ES256 verification
  with key caching. Only tokens with `role: "authenticated"` are accepted — `service_role` tokens are rejected.
- Accounts are provisioned lazily: if a GoTrue identity has no `users` row (e.g. created via the GoTrue
  admin API), the first authenticated request creates `users` + `profiles` and audits `user.jit_provisioned`.
- Suspended accounts (`users.account_status = 'suspended'`) receive `403 ACCOUNT_SUSPENDED` on login,
  refresh and every authenticated request (the guard checks the DB on each call); the public profile
  endpoint returns 404.
- Rate limits: global `default` 120 req/min/IP; `/auth/*` 10 req/min/IP (both effectively unlimited
  when `NODE_ENV=test`).
- Refresh tokens rotate on every refresh (GoTrue runs with `GOTRUE_SECURITY_REFRESH_TOKEN_ROTATION_ENABLED=true`).
  Clients must always persist the latest refresh token. `POST /auth/logout` revokes the session; until
  then GoTrue may still accept older refresh tokens from the same session (reuse grace), so do not
  treat an old refresh token as a revocation signal.
- Email flows: local GoTrue runs with `GOTRUE_MAILER_AUTOCONFIRM=true` and no SMTP, so registration
  returns a session immediately and `POST /auth/forgot-password` always returns 202 without sending mail.
  To exercise the reset flow, generate a recovery link through GoTrue's admin API:

  ```bash
  bash infra/scripts/local-recovery-link.sh tenant@rentok.local
  ```

  Follow the printed link: GoTrue responds `303` with `#access_token=...` in the `Location` fragment;
  pass that token as `access_token` to `POST /api/v1/auth/reset-password`.
- Phone verification: local GoTrue uses `GOTRUE_SMS_AUTOCONFIRM=true` and has no SMS provider.
  `POST /auth/verify-phone` stores the number on GoTrue (auto-confirmed) and returns 202;
  `POST /auth/verify-phone/confirm` then sets `profiles.phone_verified=true` for that same number.
  Production relies on GoTrue's SMS OTP verification.

## 6.1 Marketplace & storage (Phase 3)

- **Listings** (`/api/v1/listings`, `/api/v1/admin/listings`): public reads return the privacy-safe `PublicListingDto` (3-decimal rounded `approx_latitude`/`approx_longitude`, no `address_line`, no exact coordinates); the owner/admin detail returns `OwnerListingDto` with `address_line`, exact coordinates, `rejection_reason`, `requires_review`, `views_count`, `favorites_count`. Lifecycle: `draft → pending_review → active | rejected`, plus `active ↔ paused`, `resume → pending_review` when `requires_review` is set, and `→ archived`. Commercial edits (type/category/address/coordinates/rent/deposit/maintenance) on an active listing trigger re-review.
- **Photos**: `POST /api/v1/listings/:id/photos` (multipart `file`, optional `display_order`) accepts JPEG/PNG/WebP up to 10 MB, sniffed by magic bytes, processed synchronously with `sharp` into WebP full (≤1600w), medium (≤800w) and thumb (≤400w) variants stored under `listing-photos/{listingId}/{photoId}[_medium|_thumb].webp`. Max 15 photos per listing. Files are served by `GET /api/v1/files/public/{bucket}/{path}` (public buckets `listing-photos`, `avatars`) and `GET /api/v1/files/signed/{bucket}/{path}?expires=&signature=` (private buckets; HMAC-SHA256 for the local driver, `createSignedUrl` for Supabase); these raw binary routes are intentionally excluded from OpenAPI.
- **Storage configuration** (`.env`): `STORAGE_DRIVER=local|supabase` (default `local`), `STORAGE_LOCAL_DIR` (default `.data/storage`, resolved relative to `apps/api`), `STORAGE_SIGNING_SECRET` (min 16 chars; signs private URLs), `STORAGE_PUBLIC_BASE_URL` (default `http://localhost:3000/api/v1/files/public`; the signed base swaps `/public` → `/signed`, so keep it under `/api/v1/files/public`), and `SUPABASE_URL`/`SUPABASE_SERVICE_ROLE_KEY` for the Supabase driver. Integration tests use `STORAGE_DRIVER=local` and `STORAGE_LOCAL_DIR=/tmp/rentok-test-storage` (override with `TEST_STORAGE_LOCAL_DIR`).
- **Search**: `GET /api/v1/search/listings` (and alias `GET /api/v1/listings`) — full-text `q` (`websearch_to_tsquery('simple', …)`), `city`, `locality` (case-insensitive substring + trigram similarity), `postal_code`, `latitude`+`longitude`+`radius_km` (PostGIS `ST_DWithin`), rent range, `property_type`/`bedrooms`/`furnishing`/`amenities` (CSV or repeated params), `available_from` (available on/before date), `tenant_type` (matches listings open to `any`), `sort` (`relevance` requires `q`; `distance` requires coordinates; otherwise `newest`), `limit` (1–50, default 20), `cursor`. Invalid combinations → 400 `VALIDATION_ERROR`; malformed or sort-mismatched cursors → 400 (`invalid_cursor`). Pages are resolved by one raw SQL id query then hydrated with a constant number of Prisma queries.
- **Rate limits**: search alias/routes 60 requests/min, photo upload 20 requests/min, keyed per authenticated user id when a valid token is presented, otherwise per client IP (`AppThrottlerGuard`); limits are raised to 10,000/min when `NODE_ENV=test`.
- **Seed data**: `pnpm db:seed` loads 22 Indian cities (`apps/api/prisma/data/indian-cities.ts`) and 24 demo listings — 3 in Bengaluru plus 21 active listings (one per other city) with deterministic ids `00000000-0000-4000-8000-0000000011xx` (units `…21xx`). Seeded listings have no photos, so `photos: []` is expected.
- **Not yet implemented in this phase**: BullMQ `media` worker (processing is synchronous in-request), thumbnails for avatars, Meilisearch, Redis search caching, Dart api-client regeneration.

## 7. OpenAPI contract

`pnpm openapi:export` boots the Nest app in export mode (`RENTOK_EXPORT=1`, no DB/Redis connections
required) and writes `packages/api-contracts/openapi.json`. `pnpm openapi:check` regenerates and
diffs it; CI fails on drift. The Dart client (`packages/api-client`) will be generated from this
artifact once Flutter/Dart tooling is available.

## 8. Troubleshooting

| Symptom | Cause / fix |
|---|---|
| `pnpm`/`prisma`/`jest` commands take minutes on this machine | The repo sits on OneDrive/drvfs; metadata-heavy tools are slow. Prisma CLI startup alone can take ~1–2 min. Scripts invoke Prisma via `node node_modules/prisma/build/index.js` directly (faster than `pnpm exec`). Keep PGDATA in `~/.local/share/rentok`. |
| `PostgreSQL is not running` from `db:migrate` | `pnpm infra:up` first; check `pnpm infra:status` and `dev-infra.sh logs postgres`. |
| GoTrue exits on start | GoTrue v2.200.0 requires `auth migrate` before `auth serve`; `lib.sh` runs it automatically. Check `dev-infra.sh logs gotrue`. |
| `type "geography" does not exist` | Extensions were not applied to that database: run `pnpm db:migrate` (or `db-migrate.sh test`). |
| Port already in use | Stop other Postgres/Redis/GoTrue instances or override `PG_PORT`, `REDIS_PORT`, `GOTRUE_PORT` (and matching URLs in `.env`). |
| Stale pid files after a crash | `pnpm infra:down` then `pnpm infra:up`; `pg_ctl` in `~/.local/share/rentok/run`. |
| `auth.uid()` missing in a recreated database | The local shim is created by `pg_bootstrap` (`infra/scripts/lib.sh`) and by `test-integration.sh`; re-run `pnpm infra:up` or `pnpm test:integration`. |
| Integration tests fail with permission errors | The test DB schema must be owned by `rentok_api`; `test-integration.sh` recreates it that way. |

## 9. Docker / Supabase CLI stack (unverified on this machine)

`docker-compose.yml`, `infra/docker/api.Dockerfile`, `infra/docker/initdb/01-bootstrap.sql` and
`supabase/config.toml` are provided for Docker-capable machines. They mirror the native stack's
ports, credentials and env variables but **have not been executed here** (no Docker engine).

```bash
docker compose up -d db redis auth-migrate auth
pnpm db:migrate
pnpm db:seed
pnpm api:dev
```

On hosted Supabase, apply `0000_extensions.sql`, Prisma migrations, `0001_rls.sql` and
`0002_storage.sql` (Supabase Storage buckets/policies) in that order, and set the hosted env
variables (`SUPABASE_URL`, `SUPABASE_JWKS_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `STORAGE_DRIVER=supabase`).

## 10. Known limitations on the primary dev machine

- No Docker / Supabase CLI local stack, no `sudo`.
- No Flutter/Dart SDK in WSL (Linux arm64 host SDK does not exist); Windows-side Flutter SDK is the
  approved path for `flutter analyze`/`flutter test` only. No APK/desktop builds.
- FCM, SMS OTP, Sentry and hosted Supabase cannot be exercised locally.
- `packages/api-client` Dart generation is deferred until Flutter/Dart tooling is available; `packages/api-contracts/openapi.json` is the source of truth.
