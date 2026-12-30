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
apps/api/prisma/migrations/20261229010000_phase4_visit_notes/migration.sql  # property_visits.response_note, cancellation_reason, property_visits_open_slot_idx
apps/api/prisma/migrations/20261229020000_phase5_tenancy_completion/migration.sql  # tenancies_end_date_check relaxed for completed early endings
apps/api/prisma/migrations/20261230000000_phase7_verification_and_disputes/migration.sql  # profiles verification document metadata, tenancies.disputed_at/dispute_reason, verification_document_type enum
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
- `interactions.int-spec.ts` — visits (create/validation/duplicate open slot/reapply after cancel/state machine/role checks/reasons/cancel/list filters + cursor/preference-gated notifications/audit), applications (create/expiry window/validations/duplicate + reapply/tenant-pending-only edits/review/withdraw/reject/accept with tenancy snapshot + exact-address reveal + 403 tenant accept + 404 outsider/unit rent override/multi-unit/parallel accepts → one winner one 409 `TENANCY_CONFLICT`/non-overlap acceptance/exclusion-constraint backstop via `isTenancyConflictError`/list + cursor), conversations (find-or-create 201/200, inactive listing rules, previews/unread/NULLS LAST cursor, message validation + notifications, history cursor + `after` resync, partial/full read receipts), expiry service (overdue flip + audit + idempotency + accepted untouched + reapply), notification preference suppression. Currently 23 tests.
- `phase7.int-spec.ts` — rent records (multipart receipt, disclaimer/no `verified` flag, signed URL + expired URL 403, outsider 404, acknowledge/dispute/correct state rules + replacement linkage), reviews (completed-tenancy eligibility, duplicate 409, public listing list), reports (self-report 422, triage state machine), admin users/suspend/GoTrue logout/reactivate/role/audit filter/stats, verification upload/queue/signed URL/review/resubmit 400, and disputed tenancy open/resolve audit. Currently 8 tests.
- `tenancies.int-spec.ts` — tenancy list/filters/cursor + privacy, detail contacts/exact address/admin + outsider 404, dual confirmation + PDF validation (415/413) + signed URL serve/tamper/expiry + notifications/audits/realtime + listing `rented`, document replacement cleanup, activation without document, PATCH no-op/reset/validation/invalid transitions, pending overlap conflicts + DB exclusion backstop, active extension rules (later only, open-ended 422, overlap 409), open-ended pending/active lifecycle, termination (pending cancel/active/multi-unit listing release), completion (today/future start/past planned end), confirmation expiry TTL/idempotency/listing release/audits/notifications/realtime, concurrent confirmations activate exactly once, rent-record summary + `GET /admin/tenancies` (401/403/filter/cursor). Currently 15 tests.
- `notifications.int-spec.ts` — notification list cursor/unread/`after` resync (ascending + conflict/invalid anchor errors), unread count, mark-read ownership/idempotency, read-all, preferences defaults/partial updates/validation errors, device token upsert/reassign/delete scoping, push enqueue isolated in tests. Currently 11 tests.
- `realtime.int-spec.ts` — Socket.IO gateway auth (missing/invalid/expired/suspended handshake rejection), `/chat` join authorization + typing relay + persisted message/read broadcasts, `/notifications` room isolation, direct `RealtimeService` fan-out to `/applications`, reconnect + REST resync via message `after` cursor. Currently 5 tests.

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

## 6.2 Visits, applications, conversations & notifications (Phase 4)

- **Visits** (`/api/v1/visits`): `POST` (201), `GET` list/detail, `PATCH` action, `POST /:id/cancel` (200). Actions: landlord `accept`, `reject` (optional `reason`), `reschedule` (`proposed_date`, `proposed_time_slot`, optional `note`; date not in past); tenant `accept_reschedule` (adopts proposed date/slot and clears proposed fields); either `complete` on `accepted`. Cancel allowed from `requested`/`accepted`/`rescheduled` with optional `reason`. Reasons are stored in `response_note` (reject/reschedule) and `cancellation_reason`; tenant notes stay in `notes`. Errors: wrong participant role → 403, invalid transition → 400 `INVALID_STATE_TRANSITION`, non-participant → 404, self → 422 `SELF_VISIT`, inactive listing → 422 `LISTING_NOT_ACTIVE`, bad unit → 422 `INVALID_UNIT`, duplicate open request (same tenant+listing+date+slot) → 409 `DUPLICATE_VISIT` (partial unique index `property_visits_open_slot_idx`; re-request after cancel works). Every transition writes audit (`visit.*`) and a preference-gated in-app notification to the counterpart.
- **Applications** (`/api/v1/applications`): `POST` (201; `expires_at = now + APPLICATION_VALIDITY_DAYS`, default 14), `GET` list/detail, `PATCH` (tenant may edit `tenant_message`/`proposed_move_in_date`/`proposed_duration_months`/`proposed_rent_paise` only while `pending`; landlord may send `action: "start_review"` only; both roles enforced with 403/400), `POST /:id/accept|reject|withdraw` (200). Errors: `SELF_APPLICATION`, `LISTING_NOT_ACTIVE`, `UNIT_REQUIRED`, `NO_ACTIVE_UNIT`, `INVALID_UNIT`, `MOVE_IN_DATE_UNAVAILABLE` (422); duplicate active application per tenant+unit → 409 `DUPLICATE_APPLICATION`; overlap → 409 `TENANCY_CONFLICT`; tenant accept/reject → 403; non-participant → 404. `GET /applications/:id` includes `exact_address` only when `accepted` and caller is participant; list items never include it.
- **Accept transaction**: locks the unit row (`FOR UPDATE`) then the application row, re-verifies `pending|under_review`, checks overlapping `pending_agreement|active` tenancies on the unit (`start_date <= end && (end_date IS NULL || end_date >= start)`), marks the application `accepted`, creates the tenancy in `pending_agreement` with `start_date = proposed_move_in_date`, `end_date = leaseEndDate(start, duration)` (inclusive start + N months − 1 day; month-end clamped), rent = unit override ?? listing rent, deposit/maintenance from listing, and `terms = { house_rules, utilities_included, utilities_notes, minimum_stay_months, occupancy_limit, proposed_duration_months }`; audits `application.accepted` + `tenancy.created`; notifies tenant (`application_updated`, `tenancy_updated`); returns `{ application, tenancy }`. The DB exclusion constraint `tenancies_unit_no_overlap` fires as Prisma `PrismaClientUnknownRequestError` containing `23P01` / `tenancies_unit_no_overlap`; `isTenancyConflictError` maps both that and known P2002/P2004/P2010 errors to 409 `TENANCY_CONFLICT`. Other applications are left untouched (they expire or are withdrawn/rejected).
- **Conversations** (`/api/v1/conversations`): `POST` find-or-create by `(listing_id, tenant_id, landlord_id)` → 201 created / 200 existing (existing ignores a new `message`, works even if listing is no longer active); `GET` list with `NULLS LAST` manual keyset cursor, 160-char last-message previews and unread counts; `GET /:id/messages` history descending by default (`meta.direction: "desc"`) or ascending after `?after=<messageId>` resync (`direction: "asc"`; `after` + `cursor` together or unknown anchor → 400); `POST /:id/messages` (201, body-only 1..4000 chars — attachments deferred); `POST /:id/read` marks counterpart messages read (optional `message_id`), returns caller's remaining `{ unread_count }`. Conversation creation is audited (`conversation.created`); messages are not.
- **Notifications**: Phase 4 persistence remains — `NotificationsService.create(input, tx)` runs inside the caller's transaction and skips the row when the recipient's `notification_preferences.prefs[type].in_app` is false (default true). Phase 6 adds `NotificationsService.deliver(notification)` after commit (realtime `notification:new` + push enqueue); see §6.4 for REST endpoints, push and Socket.IO.
- **Realtime hooks**: `RealtimeService` publishes after commit (fire-and-forget, errors logged only, skipped when `RENTOK_EXPORT=1`) to Redis channel `rentok:realtime:events` with payload `{ namespace, event, rooms, payload, emitted_at }` for `visit:updated`, `application:created`, `application:updated`, `tenancy:updated`, `message:new`, `message:read`, `notification:new`. Phase 6 gateways subscribe and fan out (§6.4).
- **Expiry job (BullMQ)**: `src/jobs/` defines queue `expiry`, scheduler id `expiry:applications`, job `expire-applications` every 10 minutes (`upsertJobScheduler`); the worker runs in-process in the API (disabled when `NODE_ENV=test` or `RENTOK_EXPORT=1`) and connects using `REDIS_URL` parsed by `redisConnectionFromUrl`. `ApplicationsExpiryService.expireOverdueApplications(now?)` flips `pending|under_review` applications with `expires_at <= now` to `expired` row-by-row with audit `application.expired` (actor null), is idempotent and returns the count. Phase 5 adds scheduler `expiry:tenancies` / job `expire-tenancies` on the same queue for tenancy confirmation expiry (§6.3).
- **Phase 4 verification on this machine:** unit tests 19 suites / 113 tests; integration tests 7 suites / 99 tests (including `interactions.int-spec.ts` 23 tests); OpenAPI export + `check-openapi.sh` up to date; `nest build` + compiled API smoke (`/health/ready`, `/docs/openapi.json` routes, expiry scheduler scheduled).
- **Deferred in Phase 4**: notification HTTP endpoints + Socket.IO + FCM (Phase 6), chat attachments, tenancy confirmation-expiry job (Phase 5), Dart api-client regeneration (no Flutter toolchain here).

## 6.3 Tenancy management (Phase 5)

- **Endpoints** (`/api/v1/tenancies`): `GET` list (`role=tenant|landlord`, `status`, cursor `(created_at DESC, id DESC)`, default 20/max 50), `GET /:id` detail (participant or admin; admin gets contacts/exact address with `counterpart`/`counterpart_contact` = `null`, non-party non-admin → 404), `PATCH /:id` (pending terms edit or active end-date extension, empty body → 400, explicit `null` on non-nullable fields → 400), `POST /:id/confirm-terms` (200; JSON/empty body or multipart `agreement` PDF ≤ 15 MB, `%PDF-` magic sniff; wrong type → 415, too large → 413), `POST /:id/terminate` (200; `{ reason }` 3–500 chars), `POST /:id/complete` (200; active only). There is no `POST /tenancies`; tenancies are created by `POST /applications/:id/accept`.
- **Detail privacy**: `TenancyDetailDto` adds `exact_address`, `unit`, `tenant`/`landlord` cards, `counterpart`, `tenant_contact`/`landlord_contact` (email + phone revealed to participants/admins once a tenancy exists), `agreement_document_url` (signed URL TTL 300 s; objects live under private bucket `agreement-documents/{tenancyId}/{uuid}.pdf`), and `rent_record_summary` (`total_count`, `total_amount_paise`, `by_status` counts). List items and realtime payloads use list-shape `TenancyDto` (never addresses/contacts/agreement URLs).
- **PATCH rules**: `pending_agreement` accepts `start_date`, `end_date` (date or `null` for open-ended; must be after `start_date`), `monthly_rent_paise`, `security_deposit_paise`, `maintenance_charge_paise`, `maintenance_frequency`, `terms` (object ≤ 10 KB). Only real value changes take effect: no-ops return the current detail unchanged (no reset/audit/notification/realtime); real changes clear both confirmations, notify the counterpart (`Tenancy terms updated`), audit `tenancy.updated`, emit realtime. `active` accepts only a later non-null `end_date` (open-ended → 422 `BUSINESS_RULE_VIOLATION` field `end_date` code `open_ended`; other fields → 400 `INVALID_STATE_TRANSITION` field `tenancy_status`); confirmations are preserved. Overlap with another `pending_agreement|active` tenancy on the unit → 409 `TENANCY_CONFLICT` (inclusive check, details field `start_date` for pending edits / `end_date` for extensions; DB `23P01` backstop mapped to the same error).
- **Confirmation & activation**: first `confirm-terms` sets the caller's confirmation timestamp, notifies the counterpart (`Tenancy terms confirmed`); when both parties have confirmed the tenancy becomes `active`, `activated_at` is set, `agreement_status` becomes `signed` when a PDF exists (uploaded now or earlier; otherwise remains `not_uploaded`), and the listing becomes `rented` when all active units are locked. Audits `tenancy.terms_confirmed`, `tenancy.agreement_uploaded`, `tenancy.activated`; realtime `tenancy:updated` to both parties; re-uploading an agreement replaces the stored object (old one deleted after commit; new one deleted if the transaction fails).
- **Terminate / complete**: terminate works from `active` (`Tenancy terminated`) or `pending_agreement` (cancel; `Tenancy cancelled`) and always records a 3–500 char reason; complete works from `active` only and sets `end_date = LEAST(today UTC, planned end)` (or today when open-ended; the migration allows completed rows to end on/before `start_date`). Both release the listing `rented → active` when at least one active unit is free, notify both parties, audit (`tenancy.terminated` / `tenancy.completed`) and emit realtime.
- **Confirmation expiry**: `TenanciesService.expireUnconfirmedTenancies(now?)` runs via BullMQ scheduler `expiry:tenancies` / job `expire-tenancies` every 10 minutes. It selects `pending_agreement` tenancies created at least `TENANCY_CONFIRMATION_TTL_DAYS` (default 7, env range 1–90) ago with either confirmation missing, flips them to `terminated` with `termination_reason='confirmation_expired'`, releases the listing if available, notifies both parties (`Tenancy confirmation expired`), audits `tenancy.expired` (actor null; metadata `cutoff`, `listing_status_change`) and emits realtime after commit. Idempotent via conditional `updateMany`; returns the expired count.
- **Admin**: `GET /api/v1/admin/tenancies` (admin DB-verified; non-admin → 403) — read-only, optional `status` filter, cursor `(created_at DESC, id DESC)`, list-shape `TenancyDto` items.
- **Deferred in Phase 5**: `disputed` admin transitions, rent-record endpoints (Phase 7), e-sign provider (PDF upload is optional), Dart api-client regeneration (no Flutter toolchain here).

## 6.4 Messaging, realtime & notifications (Phase 6)

- **Notifications REST** (`/api/v1/notifications`, all auth-scoped to caller): `GET` cursor list `(created_at DESC, id DESC)` default 20/max 50 with strict-boolean `unread=true` and `after=<id>` ascending resync (`meta.direction: "asc"`; `after`+`cursor` → 400 `conflict` field `after`; invalid/foreign anchor → `invalid_after`); resync pages must advance using only `cursor`. `GET /unread-count` → `{ count }`; `POST /:id/read` idempotent, unknown/foreign → 404; `POST /read-all` → `{ updated }`; `GET/PATCH /preferences` (`{ defaults, types }`; PATCH partial merge preserves other flag; validation codes `unknown_type`/`invalid_type`/`unknown_field`/`empty`; `types:{}` is a 200 no-op); `POST /device-tokens` upsert by token (reassigns owner/platform; platforms `android|ios|web|windows|macos|linux`; 201 new / 200 existing); `DELETE /device-tokens/:token` 204 idempotent owner-scoped. `NotificationsService.deliver(notification)` emits `notification:new` and enqueues push after commit.
- **Push**: BullMQ queue `push`, job `send-push` (`PUSH_QUEUE_NAME`, attempts 3, exponential backoff 5000 ms; disabled in tests and OpenAPI export). Worker re-checks recipient `push` preference for known types (unknown types allowed), sends to device tokens via `FcmPushDriver` when `FCM_SERVICE_ACCOUNT_JSON` is valid (HTTP v1, RS256 OAuth token cache 60 s margin; malformed config logs and falls back) else `LogPushDriver`; validates HTTP responses and deletes invalid tokens (`404`/`UNREGISTERED`/`INVALID_ARGUMENT`) scoped to the user. Unit tests cover payload flattening, FCM JWT/classification and queue job handling.
- **Socket.IO**: `configureWebSockets(app)` (called in `bootstrap.ts`; CI export uses default adapter) installs `RentokIoAdapter` with CORS from `CORS_ORIGINS` and `@socket.io/redis-adapter` pub/sub clients; gateways `/chat`, `/applications`, `/notifications`. Handshake requires JWT in `auth.token` (or `Authorization: Bearer`), validated by the same verifier as HTTP; suspended accounts get `ACCOUNT_SUSPENDED` (403); each socket auto-joins `user:{userId}`. `/chat` handles `conversation:join` (UUID, DB participant check, ack `{ ok: true, conversation_id }` or `{ ok: false, error }`), `typing:start|stop` (DB participation re-check, broadcast excluding sender). `RealtimeBridgeService` subscribes to Redis channel `rentok:realtime:events` only for adapter-managed servers and emits each validated event to authorized rooms (`namespace.local.to(room)`); `RealtimeService` is the only publisher; message history/read resync remains REST.
- **Test limitations**: FCM and Redis-adapter multi-instance delivery are not exercised against real cloud/external brokers locally; push queue disabled under tests and socket integration uses real local Redis over TCP/WebSocket.

## 6.5 Rent records, reviews, reports, admin & trust (Phase 7)

- **Rent records** (`/api/v1/tenancies/:id/rent-records`, `/api/v1/rent-records/:id`): participants of an `active|completed` tenancy only; outsider → 404. `POST` accepts JSON or multipart with optional `receipt` (PDF/JPG/PNG ≤ 15 MB at `rent-receipts/{tenancyId}/{uuid}.{ext}`); `amount_paise > 0`, date-only period/payment validation (payment not future). Response always contains the verbatim self-reported disclaimer and `acknowledgement_status`; there is no `verified` flag. `receipt_url` is a 300 s signed URL. Acknowledge/dispute are non-reporter only (`reported|disputed → acknowledged`; `reported → disputed` with required note). Correction is reporter-only, requires `notes`, cancels the original and creates a replacement linked by `replaces_record_id` (POST returns 200). Actions audit, notify (`rent_record_updated`), and emit realtime after commit.
- **Reviews** (`/api/v1/reviews`, `/api/v1/listings/:id/reviews`, `/api/v1/users/:id/reviews`): tenant or landlord reviews the other party of a `completed` tenancy once (server-derived `reviewee_id`; duplicate → 409 `DUPLICATE_REVIEW`; non-completed → 422 `BUSINESS_RULE_VIOLATION`). Public listing review cards shorten reviewer names (`first name + last initial`) and include tenancy duration months.
- **Reports** (`/api/v1/reports`, `/api/v1/reports/me`, `/api/v1/admin/reports`, `PATCH /api/v1/admin/reports/:id`): report a listing and/or user (description 10–2000, reason enum, not self); admin triage only `open → under_review → resolved|dismissed` with optional resolution note. Direct `open → resolved` is 400 `INVALID_STATE_TRANSITION`.
- **Admin users/stats/audit** (`/api/v1/admin/users`, `/admin/users/:id`, `/admin/users/:id/suspend|reactivate|role`, `/admin/stats`, `/admin/audit-logs`): every admin route re-checks `role='admin'` and `account_status='active'` from the DB. Suspend rejects self/other admins, calls GoTrue admin logout (missing GoTrue user is non-fatal), blocks API access with 403 `ACCOUNT_SUSPENDED`, audits and notifies. Role changes accept `POST` and `PATCH`, allow only `tenant|landlord|both` (never `admin`). Admin user DTO includes `auth_user_id` for support. `GET /admin/stats` returns user/listing/application/tenancy/report counters plus 7-day new users/listings. Audit logs filter by `actor_id`, `resource_type`, `resource_id`, `action`, `from`, `to` with cursor pagination.
- **Verification** (`POST /api/v1/profiles/me/verification`, `GET /api/v1/admin/verifications`, `POST /api/v1/admin/verifications/:userId/review`): user submits multipart `document_type` + private document (+ optional document number; only last 4 stored), status becomes `pending`; resubmitting once `verified` → 400. Admin pending queue is oldest-first and returns 300 s signed URLs; review decision `verified|rejected` with optional note, audit/notify. Private bucket `verification-documents` is never publicly readable.
- **Disputed tenancies** (`POST /api/v1/admin/tenancies/:id/dispute|resolve`): admin opens dispute on `active|completed` with required reason (stores `disputed_at`/`dispute_reason`); resolves only from `disputed` to `active|completed|terminated` (restoring `active` re-checks overlap and occupancy; `completed|terminated` release listing). Audits `tenancy.disputed`/`tenancy.resolved`, notifies both parties and emits realtime.
- **Maintenance job**: BullMQ queue `maintenance`, scheduler `maintenance:tidy` / job `tidy-up` every hour (`MaintenanceSchedulerService`, disabled in tests/OpenAPI export); `MaintenanceService.tidyUp(now?, retentionDays=90)` deletes only read notifications (`read_at IS NOT NULL`) older than the retention cutoff. Unit tested in `maintenance.service.spec.ts`.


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
- FCM, SMS OTP, hosted Supabase and real Sentry ingestion cannot be exercised locally (the Sentry reporter is env-gated and unit-tested with a mocked transport).
- `packages/api-client` Dart generation is deferred until Flutter/Dart tooling is available; `packages/api-contracts/openapi.json` is the source of truth.
