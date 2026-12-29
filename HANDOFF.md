# Rentok — Agent Handoff, Change Log & Continuation Guide

This file lets a new model or engineer continue Rentok exactly where the previous work stopped.
It records the current snapshot, architecture/decisions, change log, verification commands/results,
gotchas, and the exact next steps. Pair it with [PROGRESS.md](PROGRESS.md) (done vs remaining
checklist) and [docs/roadmap.md](docs/roadmap.md) (phase scope + exit criteria).

---

## 0. Snapshot

| Item | Value |
|---|---|
| Repository | `https://github.com/Kaushal-1925/RentTok-v2` |
| Branch | `main` (tracking `origin/main`) |
| Latest Phase code commit | `680bde5 feat: add tenancy management (Phase 5)` |
| History | `22c6484` Phase 1 → `5cb3494` Phase 2 → `ef0195a` Phase 3 → `549933c` Phase 4 → `680bde5` Phase 5 |
| Current phase | **Phase 5 complete — awaiting approval to start Phase 6** |
| Working environment | WSL2 Ubuntu 26.04 arm64 on Windows 11 ARM64; repo on `/mnt/c/Users/sharm/OneDrive/Desktop/RentTok` (drvfs/OneDrive — slow I/O) |
| Local infra | Native rootless Postgres 18 + PostGIS 3.6 (`127.0.0.1:54322`), Redis 8 (`127.0.0.1:6379`), GoTrue v2.200.0 (`127.0.0.1:9999`); API on `:3000` |
| Verification baseline | Typecheck + full lint clean; **21 unit suites / 126 tests**; **8 integration suites / 115 tests**; OpenAPI check up to date; `nest build` + compiled smoke passed (2026-12-29) |

**Working rules from the user:**
1. Work phase by phase. Each phase ends with a completion report (Implemented / Files / Architecture / Database / Testing / Current status / Known issues / Next phase) and **stops for approval** before the next phase.
2. Make **small atomic commits** after each completed unit of work and **push to `origin main` every minute** while actively working — the user wants **> 500 commits** in this repo by project end. Never create empty/meaningless commits; keep work genuinely granular (module → DTO → logic → tests → docs).
3. Never commit `.env`, secrets, credentials, `.local-infra/`, `.data/`, build outputs or `node_modules` (already gitignored; only `.env.example` is tracked).
4. Report only what was actually executed/verified on this machine; flag unavailable toolchains honestly.

---

## 1. What Rentok is (one paragraph)

India-first, long-term room/flat rental marketplace: tenants discover listings, chat with landlords, schedule visits, apply for rentals, complete dual-confirmation tenancy agreements and maintain optional rent history; landlords list properties/units/photos and manage moderation, visits, applications and tenancies; admins moderate listings and oversee tenancies/users. **Rentok never collects rent, holds deposits, transfers funds, or verifies payments** — no payment/escrow code exists or should ever be added.

### Non-negotiable product/security rules
- Authorization is enforced server-side on every query; roles are loaded from the database, never from JWT claims or client payloads.
- Exact address + private documents are never public: public listing DTOs have 3-decimal rounded coordinates (`approx_latitude`/`approx_longitude`) and no `address_line`; exact address is revealed only to accepted application participants / tenancy participants (and admins for oversight).
- Non-participants receive `404` (not `403`) on participant-scoped tenancy/application/visit/conversation resources to avoid existence leaks.
- Money = integer paise (`*_paise`; Prisma `BigInt`, converted to `Number` in DTOs; max `1_000_000_000_000` in DTO validation). Timestamps UTC; date-only `YYYY-MM-DD` (`@db.Date`, parsed as UTC midnight).
- Audit rows are written in the same transaction as the mutation; notifications are persisted in the caller's transaction; realtime events publish **after commit** (best-effort; failures logged, never fail requests; skipped when exporting OpenAPI).

---

## 2. Environment, tooling & gotchas

### Verified stack on this machine
- Node **v22.14.0**, pnpm **10.34.10**; NestJS 11.2.15; Prisma 6.19.3; TypeScript 5.9.3; Jest 30.5.2; BullMQ 6.9.5; ioredis 6.2.0; sharp 0.35.6.
- Local infra is portable/rootless (no `sudo`, **no Docker**, **no Flutter/Dart SDK**, no Java/Android SDK). State lives in `~/.local/share/rentok`; binaries in `.local-infra/` (gitignored).
- DBs: `rentok` (dev — migrations already applied, including Phase 5) and `rentok_test` (disposable; rebuilt by `bash infra/scripts/test-integration.sh`, which resets the schema, applies extensions → Prisma migrations → RLS).
- GoTrue local dev: `GOTRUE_MAILER_AUTOCONFIRM=true`, `GOTRUE_SMS_AUTOCONFIRM=true`, HS256 `SUPABASE_JWT_SECRET`; test tokens minted directly with `JwtService({ secret: config.supabaseJwtSecret }).sign({ sub: authUserId, aud: 'authenticated', role: 'authenticated', email }, { expiresIn: '1h' })`.

### drvfs slowness — use these workflows
The repo is on OneDrive mounted into WSL; metadata-heavy tools are very slow. Expect:
- `tsc --noEmit`: ~75 s; full ESLint: several minutes; **run tsc and eslint separately** (combined `&&` once exceeded 400 s).
- Full unit Jest: ~9 min (worker-leak warning is benign; suite still passes); targeted integration suite: ~2–4 min; full integration: ~4–5 min; OpenAPI export: ~1–3 min; `nest build`: ~3 min; compiled API takes ~50 s to become ready.
- Use generous timeouts (e.g. 600000–1800000 ms) for long commands.
- Prefer direct binaries over `pnpm`/`pnpm exec` for speed:
  - `node node_modules/typescript/bin/tsc -p tsconfig.json --noEmit`
  - `node node_modules/eslint/bin/eslint.js .` (or paths)
  - `node node_modules/jest/bin/jest.js --config jest.config.js [paths]`
  - `node node_modules/jest/bin/jest.js --config jest.integration.config.js --runInBand [file]`
  - `node node_modules/@nestjs/cli/bin/nest.js build`
  - `node node_modules/ts-node/dist/bin.js --transpile-only src/scripts/export-openapi.ts`
  - `node node_modules/ts-node/dist/bin.js --transpile-only prisma/seed.ts`
- Root wrappers: `bash infra/scripts/test-integration.sh [jest args]`, `bash infra/scripts/check-openapi.sh`, `bash infra/scripts/dev-infra.sh status|up|down`, `bash infra/scripts/db-migrate.sh [dev|test]`.
- `rg` is not installed — use the grep tool or `grep -rn`.
- Long foreground server: run with `nohup node dist/main.js > /tmp/rentok-api-smoke.log 2>&1 &`; environment comes from root `.env` via `process.loadEnvFile`; kill by PID after smoke.

### Coding/lint constraints in this repo
- TypeScript strict + `noUncheckedIndexedAccess` + `noImplicitOverride`; `strictPropertyInitialization: false`.
- ESLint recommendedTypeChecked: no `any`, no unnecessary type assertions, no unsafe assignment/member-access/return, unused vars must start with `_`, `prefer-const`, `consistent-type-imports`, `require-await`, `no-floating-promises`; Prettier singleQuote, printWidth 110, trailingComma all, semicolons.
- `Object.values(interfaceTypedObject)` yields `any[]` — use explicit arrays/fields; annotate `@Transform` callbacks as `: unknown`; validation DTOs use `@ValidateIf((_o: unknown, v: unknown) => v !== undefined)` for non-nullable optional fields and `@Transform(toPaiseNumber)` instead of `@Type(() => Number)` (which coerces null → 0).
- No comments are added unless necessary (codebase style: minimal comments; prefer self-documenting code).

---

## 3. Implemented modules & API surface

Source root: `apps/api/src`. Modules currently in `AppModule`:
`AuthModule`, `UsersModule`, `ProfilesModule`, `ListingsModule`, `SearchModule`, `FavoritesModule`, `VisitsModule`, `ApplicationsModule`, `ConversationsModule`, `TenanciesModule`, `NotificationsModule`, `RealtimeModule`, `JobsModule`, `AdminModule`, `AuditModule`, `StorageModule`, `HealthModule`, `PrismaModule`, `RedisModule`, `AppConfigModule`, `LoggerModule`; cross-cutting `common/` (`auth`, `config`, `http`, `interactions`, `pagination`, `redis`).

### Implemented routes (from compiled smoke log)
- **Health:** `GET /health/live`, `GET /health/ready` (DB/Redis/storage checks).
- **Auth (`/api/v1/auth`):** `POST register`, `login`, `logout`, `refresh`, `forgot-password`, `reset-password`, `verify-phone`, `verify-phone/confirm`.
- **Profiles:** `GET/PATCH /profiles/me`, `GET /profiles/:id`.
- **Search:** `GET /search/listings` (and alias `GET /listings`).
- **Listings:** `POST/GET /listings`, `GET/PATCH/DELETE /listings/:id`, `GET /listings/:id/availability`, `PATCH /listings/:id/status`, `POST /listings/:id/photos`, `DELETE /listings/:id/photos/:photoId`.
- **Files (raw binary, excluded from OpenAPI):** `GET /api/v1/files/public/:bucket/*path`, `GET /api/v1/files/signed/:bucket/*path?expires=&signature=`.
- **Favorites:** `GET /favorites`, `POST/DELETE /favorites/:listingId`.
- **Visits:** `POST/GET /visits`, `GET/PATCH /visits/:id`, `POST /visits/:id/cancel`.
- **Applications:** `POST/GET /applications`, `GET/PATCH /applications/:id`, `POST /applications/:id/accept|reject|withdraw`.
- **Conversations:** `GET/POST /conversations`, `GET/POST /conversations/:id/messages`, `POST /conversations/:id/read`.
- **Tenancies:** `GET /tenancies`, `GET/PATCH /tenancies/:id`, `POST /tenancies/:id/confirm-terms`, `POST /tenancies/:id/terminate`, `POST /tenancies/:id/complete`.
- **Admin:** `GET /admin/listings`, `GET /admin/tenancies`, `POST /admin/listings/:id/approve|reject|archive`.
- **Docs:** `GET /docs`, `GET /docs/openapi.json`.

### Not yet implemented (Phases 6–9)
- Socket.IO gateways (`/chat`, `/applications`, `/notifications`), Redis adapter subscription to `rentok:realtime:events`; notification REST endpoints/preferences/device tokens; FCM/log push worker.
- Rent records endpoints, reviews, reports, admin users, verification queue + user verification upload, admin reports queue, admin audit-logs viewer, full admin stats, admin `disputed` tenancy transitions, maintenance queue.
- Flutter app (skeleton only) + generated Dart client (`packages/api-client`).
- Hardening: security audit, rate-limit verification, 10k-listing benchmark, Sentry wiring, backup/restore test, release docs.

### Key shared conventions/files
- `src/common/http`: `AppException` (`badRequest`, `unauthorized`, `forbidden`, `notFound`, `conflict`, `unprocessable`), `AllExceptionsFilter` (maps Multer `LIMIT_FILE_SIZE` → 413 `PAYLOAD_TOO_LARGE`, other Multer → 400 `VALIDATION_ERROR`; sanitized errors), `EnvelopeInterceptor` (`{ data, meta }`), `Paginated(items, nextCursor, extraMeta)`, `RequestId`.
- `src/common/pagination`: `PaginationQueryDto` (`limit` default 20 max 50, `cursor`), opaque base64url cursors with zod schemas (`decodeCursor`, `encodeCursor`, `invalidCursorException`).
- `src/common/date-only.ts`: `parseDateOnly`, `formatDateOnly`, `addDays`, `addMonthsUtc`, `leaseEndDate` (inclusive `start + N months − 1 day`, month-end clamped), `startOfUtcDay`.
- `src/common/input.ts`: `normalizeOptionalText`, `parseRequiredDateOnly`.
- `src/common/interactions/`: `UserCardDto`, `ListingSummaryDto`, `ExactAddressDto`, select constants + mappers (`toUserCard`, `toListingSummary`, `toExactAddress`).
- `src/audit/audit.service.ts`: `record({ actorId, action, resourceType, resourceId, metadata, requestId }, tx?)` — always pass `tx` for in-transaction audit.
- `src/notifications/notifications.service.ts`: `create(input, tx)` checks `notification_preferences.prefs[type].in_app` (default true; skipped rows return `null`); types include `application_created`, `application_updated`, `visit_created`, `visit_updated`, `message_new`, `tenancy_updated`, etc.
- `src/realtime/realtime.service.ts`: publishes after commit to Redis channel `rentok:realtime:events` as `{ namespace, event, rooms, payload, emitted_at }`; methods incl. `tenancyUpdated(tenancy: object, userIds: string[])`, `notificationNew(notification)`; no-op during `RENTOK_EXPORT=1`.
- `src/storage/`: `StorageService` (`putObject`, `deleteObject`, `getSignedUrl`, `getPublicUrl`, `readObject`), local disk driver with HMAC signed URLs, Supabase driver; private bucket `agreement-documents`, public `listing-photos`, `avatars`.
- `src/jobs/expiry-scheduler.service.ts`: BullMQ scheduler ids `expiry:applications` (`expire-applications`) and `expiry:tenancies` (`expire-tenancies`), each every 10 min (`EXPIRE_*_INTERVAL_MS = 600000`); in-process worker dispatches to `ApplicationsExpiryService.expireOverdueApplications()` / `TenanciesService.expireUnconfirmedTenancies()`; disabled when `config.isTest || config.isOpenApiExport`; `redisConnectionFromUrl` parses `REDIS_URL`.
- `src/admin/admin.controller.ts`: admin role always re-checked from DB (`ForbiddenException` / `FORBIDDEN` via service `assertAdmin`).

---

## 4. Phase 5 tenancy implementation details (most recent work)

Files: `src/tenancies/{tenancies.service.ts (~1327 lines), tenancies.controller.ts, tenancies.module.ts, tenancy-state.ts, tenancy-state.spec.ts, agreement-validation.ts, agreement-validation.spec.ts}`, `src/tenancies/dto/tenancies.dto.ts`.

### Pure helpers
- `tenancy-state.ts`: `TENANCY_STATUSES`, `tenancyRoleFor(tenancy, userId)`, `assertTenancyAction(status, action, role)` (state machine + role authorization), `isTenancyActivationComplete`, `confirmationExpiryCutoff(now, ttlDays)`, `resolveCompletedEndDate(plannedEnd, now)`.
- `agreement-validation.ts`: `AGREEMENT_DOCUMENT_BUCKET='agreement-documents'`, `AGREEMENT_SIGNED_URL_TTL_SECONDS=300`, `MAX_AGREEMENT_BYTES=15MB`, `agreementDocumentPath(tenancyId, docId)` → `{tenancyId}/{uuid}.pdf`, `isPdf(buffer)` (magic `%PDF-`).

### Rules implemented
- **Access:** list/detail participants; `GET /tenancies/:id` allows admin (DB role) — detail sets `counterpart`/`counterpart_contact` to `null` for non-party admins; all mutations/lifecycle require participant (admin non-party → 404). List items are list-shape `TenancyDto` (no address/contacts/agreement URL). Detail adds `exact_address`, `unit {id,label,unit_type}`, `tenant`/`landlord` cards, `counterpart`, `tenant_contact`/`landlord_contact` (`{ phone, email }`), `counterpart_contact`, `agreement_document_url` (signed URL TTL 300 s, `null` if no doc), `rent_record_summary { total_count, total_amount_paise, by_status { reported, acknowledged, disputed, cancelled } }` (sums all rent records incl. cancelled).
- **PATCH:** participant only. Empty body → 400 `VALIDATION_ERROR` field `body`; explicit `null` for non-nullable fields rejected by DTO (`ValidateIf`); `end_date` may be `null` (open-ended). `terms` must be object (arrays rejected) and ≤ 10 KB JSON.
  - `pending_agreement`: validates `end_date > start_date` (if non-null); overlap pre-check against other `pending_agreement|active` tenancies on the same unit (inclusive: `startDate <= nextEndDate` and (`endDate IS NULL` or `endDate >= nextStartDate`), skipping the compare when open-ended) → 409 `TENANCY_CONFLICT` details field `start_date`. Changed-field detection with `isDeepStrictEqual` for terms and numeric comparison; **no-op returns current detail unchanged** (no confirmation reset/audit/notification/realtime). Real changes clear both confirmations, notify counterpart (`Tenancy terms updated`), audit `tenancy.updated` with `changed_fields`, `previous`, `new`, `confirmations_reset: true`, emit realtime `tenancy:updated` to both parties. DB `23P01` mapped to same 409.
  - `active`: only `end_date` allowed; if forbidden fields present or `end_date` missing → 400 `INVALID_STATE_TRANSITION` field `tenancy_status`; `end_date: null` or equal/earlier → 400 `VALIDATION_ERROR` field `end_date`; open-ended active tenancy → 422 `BUSINESS_RULE_VIOLATION` details `{ field: 'end_date', code: 'open_ended' }`; overlap → 409 `TENANCY_CONFLICT` field `end_date`. Does not reset confirmations; notify counterpart (`Tenancy end date extended`), audit `tenancy.updated` `confirmations_reset: false`, realtime.
  - `completed`/`terminated`/`disputed` → 400 `INVALID_STATE_TRANSITION`.
- **POST confirm-terms:** participant, `pending_agreement` only. Optional multipart field `agreement` (PDF ≤15 MB, non-empty, `isPdf`); wrong type → 415 `UNSUPPORTED_MEDIA_TYPE`; oversized → 413 `PAYLOAD_TOO_LARGE`; empty deemed file → 400 `VALIDATION_ERROR`. Stored privately at `agreement-documents/{tenancyId}/{uuid}.pdf`; replacement deletes previous object after commit; newly written object deleted if tx fails. Sets caller confirmation timestamp. First confirmation (when caller had not confirmed) notifies counterpart `Tenancy terms confirmed`; when both confirmed: `tenancy_status='active'`, `activated_at=now`, `agreement_status='signed'` if a document exists now or previously (else stays `not_uploaded`), listing `→ rented` when all active units locked (`markListingRentedIfUnavailable`). Both parties notified `Tenancy activated` on activation. Audit actions: `tenancy.agreement_uploaded` (if a file was uploaded in this call), `tenancy.terms_confirmed` (always), `tenancy.activated` (if activation occurred). Realtime `tenancy:updated` to both participants + `notification:new` for each notification. Lock order: unit → tenancy → listing. 200.
- **POST terminate:** participant, from `active` or `pending_agreement` (else 400 `INVALID_STATE_TRANSITION`); reason trimmed 3–500 (DTO) → 400 otherwise. Sets `terminated`, `terminated_at=now`, `termination_reason`; calls `releaseListingIfAvailable(tx, listingId, today)` (listing `rented → active` if any active unit free); notifies both parties (`Tenancy terminated` / `Tenancy cancelled` for pending); audit `tenancy.terminated` with reason/previous status/`listing_status_change`; realtime. 200.
- **POST complete:** participant, `active` only; `end_date = LEAST(today UTC, planned end)` or today if open-ended (`resolveCompletedEndDate`); sets `completed`; releases listing; both notified (`Tenancy completed`); audit `tenancy.completed` (previous/end dates, `listing_status_change`); realtime. 200.
- **Expiry:** `expireUnconfirmedTenancies(now = new Date())`: cutoff `now − TENANCY_CONFIRMATION_TTL_DAYS` (default 7, env 1–90); selects `pending_agreement` with `createdAt <= cutoff` and (`tenantConfirmedAt IS NULL` or `landlordConfirmedAt IS NULL`), fetches with `TENANCY_LIST_INCLUDE`; per row conditional `updateMany` (`where id + tenancyStatus = pending_agreement`) → `terminated`, `terminatedAt=now`, `terminationReason='confirmation_expired'`; releases listing per expired row; notifies both parties (`Tenancy confirmation expired`); audit `tenancy.expired` actor null, metadata includes `created_at`, `cutoff`, `listing_status_change`; builds full list-shape `TenancyDto` event and emits realtime after commit; idempotent; returns count.
- **Admin list:** `GET /admin/tenancies` — `assertAdmin` (DB), optional `status`, cursor `(created_at DESC, id DESC)`, returns `Paginated<TenancyDto>`, `meta { limit }`.
- **Overlap nuance:** app pre-checks are inclusive (`[start, end]`) consistent with Phase 4 accept and `docs`; DB exclusion range is `[start, COALESCE(end,'infinity'))` (`[)`), so an adjacent-day pre-check is conservatively rejected while the DB constraint alone would allow it. Deliberate, documented; do not "fix" without revisiting both pre-check and docs.

### Migration
`apps/api/prisma/migrations/20261229020000_phase5_tenancy_completion/migration.sql`:
```sql
ALTER TABLE "tenancies" DROP CONSTRAINT "tenancies_end_date_check";
ALTER TABLE "tenancies"
  ADD CONSTRAINT "tenancies_end_date_check" CHECK (
    "end_date" IS NULL OR "end_date" > "start_date" OR "tenancy_status" = 'completed'
  );
```
Applied to dev DB; test DB rebuild applies it automatically.

### Database pipeline (single source of truth)
```
supabase/migrations/0000_extensions.sql                    # postgis, pgcrypto, citext, pg_trgm, btree_gist (superuser)
apps/api/prisma/migrations/20261228124025_init/            # Prisma DDL + raw SQL (FTS/GIN, GIST, CHECKs, exclusion)
apps/api/prisma/migrations/20261229000000_listing_moderation_counters/
apps/api/prisma/migrations/20261229010000_phase4_visit_notes/
apps/api/prisma/migrations/20261229020000_phase5_tenancy_completion/
supabase/migrations/0001_rls.sql                           # RLS enabled on all tables, policies, curated views
supabase/migrations/0002_storage.sql                       # Supabase buckets/policies (Supabase envs only)
```
Never edit an applied migration. New schema changes: edit `schema.prisma`, create a new migration (`prisma migrate dev --create-only` on fast filesystem, or `prisma migrate diff --from-schema-datamodel ... --script`), append raw SQL addenda, then `bash infra/scripts/db-migrate.sh` (dev/test). `db-migrate.sh` applies extensions → `prisma migrate deploy` → RLS. RLS notes: `tenancies`/`rent_records` SELECT scoped to tenant/landlord via `current_user_id()`; no write policies; `anon` denied everything; curated public views round coordinates.

### Storage buckets/paths
- Public: `listing-photos/{listingId}/{photoId}.webp` (+ `_medium`, `_thumb`), `avatars`.
- Private: `agreement-documents/{tenancyId}/{uuid}.pdf` (Phase 5, implemented; signed URL TTL 300 s), `chat-attachments/{conversationId}/{messageId}/{file}`, `rent-receipts/{tenancyId}/{recordId}/{file}`, `verification-documents/{userId}/{docId}` (planned Phase 6/7 — no endpoints yet except agreement documents).
- Local driver signed URL shape: `http://localhost:3000/api/v1/files/signed/{bucket}/{path}?expires=...&signature=...`; test env sets `STORAGE_PUBLIC_BASE_URL=http://localhost:3000/api/v1/files/public` and `STORAGE_LOCAL_DIR=/tmp/rentok-test-storage`.

---

## 5. Notifications / realtime / jobs status

- `NotificationsService.create(input, tx)` already implemented: checks `notification_preferences.prefs[type].in_app` (default true), inserts `notifications` row with `type`, `title`, `body`, `payload` JSON, returns row or `null`; it does **not** yet enqueue FCM push (Phase 6).
- Realtime hooks already call `RealtimeService`; gateways that subscribe to Redis `rentok:realtime:events` and fan out to Socket.IO rooms do **not** exist yet (Phase 6). Event names/payloads documented in `docs/api/specification.md` §17.
- Expiry worker implementation: queue `expiry`; scheduler ids `expiry:applications`, `expiry:tenancies`; worker process in-process; test/export disable. When adding Phase 6 push queue, keep the same pattern (`upsertJobScheduler`, disabled in test/export, graceful shutdown).
- `RENTOK_EXPORT=1` (OpenAPI export) must not require DB/Redis/network; export script is `apps/api/src/scripts/export-openapi.ts`, output `packages/api-contracts/openapi.json` (deterministic sorted keys; generated via `@nestjs/swagger` CLI plugin in `nest-cli.json`).

---

## 6. Testing & verification

### Test map / latest verified results (2026-12-29)
- **Unit:** 21 suites / **126 tests passed** (`node node_modules/jest/bin/jest.js --config jest.config.js`), ~9 min on drvfs; benign worker-leak warning.
  - Specs under `src/**/*.spec.ts` (state machines, parsers, mappers, storage, config, filters, etc.).
- **Integration:** 8 suites / **115 tests passed** (`bash infra/scripts/test-integration.sh`), real Postgres/PostGIS + Redis + GoTrue:
  - `health.int-spec.ts` 5; `database.int-spec.ts` 5; `rls.int-spec.ts` 10; `gotrue.int-spec.ts` 2; `auth.int-spec.ts` 13; `marketplace.int-spec.ts` 42; `interactions.int-spec.ts` 23; `tenancies.int-spec.ts` 15.
- **Typecheck:** `node node_modules/typescript/bin/tsc -p tsconfig.json --noEmit` clean.
- **Lint:** `node node_modules/eslint/bin/eslint.js .` clean.
- **OpenAPI:** `pnpm openapi:export` + `bash infra/scripts/check-openapi.sh` → up to date.
- **Build/smoke:** `node node_modules/@nestjs/cli/bin/nest.js build` clean; compiled `dist/main.js` served `/health/ready` 200, mapped all routes, logged both expiry schedulers (`expire-applications`, `expire-tenancies`, 600000 ms), `/docs/openapi.json` listed tenancy paths, unauthenticated `GET /api/v1/tenancies` → 401.

### Harness conventions for new tests
- `test/setup-env.ts`: sets `NODE_ENV=test`, silent logs, `DATABASE_URL=TEST_DATABASE_URL`, `STORAGE_DRIVER=local`, `STORAGE_LOCAL_DIR=/tmp/rentok-test-storage`; loaded via Jest `setupFiles`.
- Unit config `jest.config.js`; integration config `jest.integration.config.js` (`testRegex: 'test/.*\\.int-spec\\.ts$'`, `runInBand`, `clearMocks: true`); integration `jest.setTimeout(120000)`.
- Integration pattern: boot `AppModule` via `Test.createTestingModule`, `configureApp(app)`, `await app.init()`, create HTTP server, mint JWTs via `JwtService` with `config.supabaseJwtSecret` for actors created directly in Prisma; helper functions for requests/parsing envelope (`dataOf`, `errorOf`); cleanup in `afterAll` (delete in FK-safe order: rent records/tenancies/applications/notifications/prefs/audit/logs/listings/users; remove storage dirs).
- RLS pattern (`test/rls.int-spec.ts`): `asRole(prisma, 'authenticated'|'anon', claims, fn)` runs `SET LOCAL ROLE ...` + `set_config('request.jwt.claims', JSON.stringify(claims), true)` inside `$transaction`; fixtures include users, listing, unit, photo, favorite, accepted application, active tenancy, rent record; asserts participant visibility, no writes, anon denied.
- Multer errors: `AllExceptionsFilter` maps `LIMIT_FILE_SIZE` → 413 `PAYLOAD_TOO_LARGE` and other Multer errors → 400 `VALIDATION_ERROR`.

### Verification gate before every phase report
1. `node node_modules/typescript/bin/tsc -p tsconfig.json --noEmit` (in `apps/api`, includes tests).
2. `node node_modules/eslint/bin/eslint.js .` (apps/api).
3. Unit jest full.
4. Full integration (`bash infra/scripts/test-integration.sh`).
5. OpenAPI export + `bash infra/scripts/check-openapi.sh`.
6. `nest build` + compiled smoke (start `node dist/main.js`, poll `/health/ready`, check routes/scheduler logs, kill process).
7. Update docs (`docs/api/specification.md`, `docs/runbook.md`, `docs/database/er-diagram.md`, `docs/architecture/overview.md`, `docs/roadmap.md`, `README.md`), `PROGRESS.md`, `HANDOFF.md`; small commits + push.

---

## 7. Change log (newest first — append new entries at the top)

### 2026-12-29 — Repository handoff docs
- Rewrote root `README.md` (proper project readme: features, stack, architecture, layout, quick start, env, testing, docs, workflow, core rules).
- Created `PROGRESS.md` (phase-wise, stepwise done/remaining tracker through Phase 9).
- Created `HANDOFF.md` (this file: snapshot, architecture/decisions, change log, verification, gotchas, continuation guide).
- Configured `origin` → `https://github.com/Kaushal-1925/RentTok-v2` and pushed Phases 0–5 history (`main` tracking `origin/main`, including `680bde5`).

### 2026-12-29 — Phase 5: Tenancy management (`680bde5 feat: add tenancy management (Phase 5)`)
- Added `src/tenancies/` module (state machine + agreement validation helpers/specs, DTOs, service, controller), registered in `AppModule`.
- Added migration `20261229020000_phase5_tenancy_completion` (relaxed `tenancies_end_date_check` for completed early endings).
- Added `GET /admin/tenancies` to `AdminController`/`AdminModule` (imports `TenanciesModule`).
- Extended `ExpirySchedulerService`/`JobsModule`: scheduler `expiry:tenancies` / job `expire-tenancies` every 10 min; dispatches to `TenanciesService.expireUnconfirmedTenancies()`; listing release + full-DTO realtime events.
- Hardened `UpdateTenancyDto` (`ValidateIf` for non-nullable optional fields, `toPaiseNumber` transform), removed unused initial role var, fixed lint in test.
- Wrote `test/tenancies.int-spec.ts` (15 tests); extended `test/rls.int-spec.ts` (participant scope for tenancies/rent_records, no writes, anon denied) and `test/database.int-spec.ts` (relaxed check constraint definition).
- Updated docs (`docs/api/specification.md` §8/§15/§17/§19, `docs/database/er-diagram.md`, `docs/runbook.md` §4/§5/§6.2/§6.3, `docs/architecture/overview.md` §6/§8/§9/§10, `docs/roadmap.md`, `README.md`) and regenerated `packages/api-contracts/openapi.json`.
- Verified: typecheck, full eslint, 21 unit suites/126 tests, 8 integration suites/115 tests, OpenAPI check, `nest build`, compiled smoke.

### 2026-12-29 — Phase 4: Visits, inquiries & applications (`549933c`)
- Visits module + state machine + `response_note`/`cancellation_reason` migration + partial unique open-slot index.
- Applications module + transactional accept creating tenancy + `isTenancyConflictError` + overlap conflict protection.
- Conversations/messages REST with read receipts and `?after` resync; notification persistence; realtime Redis hooks; BullMQ `expiry:applications` job.
- Integration suite `interactions.int-spec.ts` (23 tests), docs/OpenAPI updates.

### 2026-12-29 — Phase 3: Property marketplace (`ef0195a`)
- Listings CRUD/units/moderation/admin queue, `view_count`/`requires_review` migration, synchronous sharp photo pipeline, storage drivers + signed file serving, search (FTS/trigram/PostGIS/filters/sorts/cursors), favorites, curated RLS views, seed cities/listings, tests + docs/OpenAPI.

### 2026-12-29 — Phase 2: Authentication & profiles (`5cb3494`)
- GoTrue proxy auth endpoints, JWT verifier/guard, JIT provisioning, suspension, profiles me/public, role transitions, RLS users/profiles, audit base, auth/gotrue integration tests.

### 2026-12-28 — Phase 1: Foundation (`22c6484`)
- Monorepo scaffold, native rootless infra scripts, NestJS bootstrap/common modules, Prisma schema + init migration + extensions/RLS/storage SQL, seed skeleton, Jest harness, CI workflow, Docker/Supabase artifacts, Flutter skeleton, Phase 1 docs.

### Phase 0 (docs — included in initial commits)
- Requirements, architecture overview, local env assessment, ER design, API spec, design system, roadmap.

---

## 8. Next steps — start here when approved for Phase 6

1. Read `PROGRESS.md` §Phase 6 and `docs/roadmap.md` Phase 6 for full scope/exit criteria; check `docs/api/specification.md` §10/§13/§17 for contract details.
2. Add Socket.IO + `@socket.io/redis-adapter` (verify package versions support NestJS 11; prefer NestJS gateway or standalone `socket.io` server attached to HTTP server). Keep OpenAPI export bootable without sockets/DB (check `config.isOpenApiExport`).
3. Implement gateways with the shared JWT verifier + DB user/suspension checks; authenticate handshake; auto-join `user:{id}`; authorize `conversation:join` via DB participation.
4. Bridge Redis `rentok:realtime:events` channel to Socket.IO rooms (subscribe via a dedicated ioredis connection; parse `{ namespace, event, rooms, payload }`; map `applications` namespace to room events).
5. Add notification REST module (currently only persistence exists): list/unread-count/read/read-all/preferences/device-tokens with participant scoping, cursor pagination, preference defaults/upsert.
6. Add BullMQ `push` queue + worker: enqueue on `NotificationsService.create` (when preference `push` enabled), FCM driver (env `FCM_SERVICE_ACCOUNT_JSON`) + log driver in dev; invalid-token cleanup; unit test for driver/preference logic.
7. Add integration tests: multi-client Socket.IO (authorized + unauthorized third client rejected), typing/read-receipt broadcasts, reconnect REST resync, notification endpoints, preferences suppression; update RLS/database tests if new tables/objects.
8. Follow the repo workflow: small atomic commits after each unit, push every minute; regenerate OpenAPI + run full verification gate; update docs/PROGRESS/HANDOFF; deliver Phase 6 completion report and stop for approval.

**Commit/push reminder:** user explicitly wants > 500 commits by project end — commit each file/module/test/doc increment as a meaningful small commit (Conventional Commits) and push `main` frequently (every minute while working). Do not squash phase work into one commit going forward.

---

## 9. Known issues / deferred items

- **Disputed tenancy transitions** (`active → disputed → active|terminated|completed`) are not implemented (Phase 7 admin tooling).
- **No e-sign provider:** agreement PDF upload is optional; `agreement_status` uses `not_uploaded | uploaded | signed` where `signed` is set automatically on activation when a document exists.
- **Overlap pre-check inclusive vs DB `[)` range** — adjacent-day conflicts are conservatively rejected by app pre-check (consistent with Phase 4 accept + docs; deliberate).
- **No notification HTTP endpoints / Socket.IO / FCM yet** (Phase 6); only persistence + Redis hooks exist.
- **No Flutter/Dart toolchain** on this machine → no `flutter analyze`/`flutter test`, no Dart client generation, no APK/desktop builds.
- **Docker/Supabase CLI stack unverified** (no Docker/sudo); `.github/workflows/ci.yml` authored but not yet run on GitHub Actions (GoTrue not provisioned there; `gotrue.int-spec.ts` self-skips when unreachable).
- **drvfs slowness** causes long test/build times; Jest prints a benign worker-leak warning; use generous timeouts and direct node binaries.
- **Test DB** is reset by `test-integration.sh`; dev DB already has all four Prisma migrations applied (Phase 5 migration applied via `db-migrate.sh`).
- **`.env.example` tracked, `.env` ignored** — `SUPABASE_JWT_SECRET`/`STORAGE_SIGNING_SECRET` in `.env.example` are dev-only placeholders; never reuse in production.
- **OpenAPI/Dart client:** `packages/api-client` does not exist yet; Dart generation is deferred until tooling exists.

---

## 10. Quick command reference

```bash
# from repo root
bash infra/scripts/dev-infra.sh status          # postgres/redis/gotrue
bash infra/scripts/dev-infra.sh up              # start infra (creates .env from .env.example on first run)
bash infra/scripts/db-migrate.sh                # extensions -> prisma migrate deploy -> RLS (dev)
bash infra/scripts/test-integration.sh          # reset rentok_test + migrate + RLS + run all *.int-spec.ts
bash infra/scripts/test-integration.sh test/tenancies.int-spec.ts
bash infra/scripts/check-openapi.sh

# from apps/api (faster direct binaries on drvfs)
node node_modules/typescript/bin/tsc -p tsconfig.json --noEmit
node node_modules/eslint/bin/eslint.js .
node node_modules/jest/bin/jest.js --config jest.config.js
node node_modules/jest/bin/jest.js --config jest.integration.config.js --runInBand test/tenancies.int-spec.ts
node node_modules/@nestjs/cli/bin/nest.js build
node node_modules/ts-node/dist/bin.js --transpile-only src/scripts/export-openapi.ts
node dist/main.js                               # compiled API; needs infra up + .env

# git flow
git status --short
git add <specific paths>
git commit -m "feat: <small unit of work>"
git push origin main
```

Demo accounts (dev/test only): admin@rentok.local / RentokDemo!Admin1, landlord@rentok.local / RentokDemo!Landlord1, tenant@rentok.local / RentokDemo!Tenant1, both@rentok.local / RentokDemo!Both1.

For deeper detail: `docs/runbook.md`, `docs/api/specification.md`, `docs/database/er-diagram.md`, `docs/architecture/overview.md`, `docs/roadmap.md`.
