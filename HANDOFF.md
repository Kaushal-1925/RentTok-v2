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
| Latest Phase code commit | `0d7bc4e chore(contracts): regenerate OpenAPI spec for Phase 7 endpoints`; Phase 7 completion was pushed in atomic commits `fbcac4c`, `637adaa`, `0d7bc4e`, followed by docs |
| History | `22c6484` Phase 1 → `5cb3494` Phase 2 → `ef0195a` Phase 3 → `549933c` Phase 4 → `680bde5` Phase 5 → Phase 6 (`3202017`, `25a1155`, `c9156f7`, `22fb9d6`) → Phase 7 (`a3b4bb5`, `82ad563`, `68afcb8`, `d683e6c`, `ace90d2`, `84fb038`, `e099ce6`, `10dfe61`, `fbcac4c`, `637adaa`, `0d7bc4e`) |
| Current phase | **Phase 7 complete and fully verified (awaiting approval); Phase 8 blocked on Flutter toolchain; Phase 9 feasible hardening next** |
| Working environment | WSL2 Ubuntu 26.04 arm64 on Windows 11 ARM64; repo on `/mnt/c/Users/sharm/OneDrive/Desktop/RentTok` (drvfs/OneDrive — slow I/O) |
| Local infra | Native rootless Postgres 18 + PostGIS 3.6 (`127.0.0.1:54322`), Redis 8 (`127.0.0.1:6379`), GoTrue v2.200.0 (`127.0.0.1:9999`); API on `:3000` |
| Verification baseline | Phase 7 full gate passed: typecheck clean, full ESLint clean, 29 unit suites / 157 tests, 11 integration suites / 140 tests, OpenAPI check up to date, `nest build` clean, compiled smoke passed (health 200, Phase 7 routes/docs, unauth admin 401, zero level-50 logs) |

**Working rules from the user:**
1. Work phase by phase. Each phase ends with a completion report (Implemented / Files / Architecture / Database / Testing / Current status / Known issues / Next phase) and **stops for approval** before the next phase.
2. Commit strategy: the user explicitly rescinded the >500-commit target ("Dont worry about the commits, no compulsion on 300+ commits just complete remaining works"). Keep work coherent; do not spend time on commit volume.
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
- Full unit Jest: ~4–9 min depending on load (worker-leak warning is benign; suite still passes); targeted integration suite: ~2–4 min; full integration: ~8 min; OpenAPI export: ~1–4 min; `nest build`: ~1–3 min; compiled API can take ~4 min to become ready on slow drvfs (poll at least 5 min).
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
`AuthModule`, `UsersModule`, `ProfilesModule`, `ListingsModule`, `SearchModule`, `FavoritesModule`, `VisitsModule`, `ApplicationsModule`, `ConversationsModule`, `TenanciesModule`, `NotificationsModule` (imports `PushModule`), `RealtimeModule`, `JobsModule`, `AdminModule`, `AuditModule`, `StorageModule`, `HealthModule`, `PrismaModule`, `RedisModule`, `AppConfigModule`, `LoggerModule`; cross-cutting `common/` (`auth`, `config`, `http`, `interactions`, `pagination`, `redis`).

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
- **Notifications:** `GET /notifications`, `GET /notifications/unread-count`, `POST /notifications/:id/read`, `POST /notifications/read-all`, `GET/PATCH /notifications/preferences`, `POST /notifications/device-tokens`, `DELETE /notifications/device-tokens/:token`.
- **Admin:** `GET /admin/listings`, `GET /admin/tenancies`, `POST /admin/listings/:id/approve|reject|archive`.
- **Realtime (Socket.IO):** namespaces `/chat`, `/applications`, `/notifications`; authenticated handshake, `/chat` `conversation:join`/`typing:start`/`typing:stop`; bridge consumes Redis `rentok:realtime:events`.
- **Docs:** `GET /docs`, `GET /docs/openapi.json`.

### Not yet implemented (Phases 7–9)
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
- `src/notifications/notifications.service.ts`: `create(input, tx)` checks `notification_preferences.prefs[type].in_app` (default true; skipped rows return `null`); `deliver(notification)` emits `notification:new` after commit and enqueues push (use it from all notification producers); REST list/read/preferences/device-token methods + pure helpers in `notification-prefs.ts`; types include `application_created`, `application_updated`, `visit_created`, `visit_updated`, `message_new`, `tenancy_updated`, etc.
- `src/push/`: `PushQueueService` (BullMQ `push`/`send-push`, disabled in tests/export, preference re-check + invalid-token cleanup), `PushDriverService` (FCM when `FCM_SERVICE_ACCOUNT_JSON` valid else log driver), `fcm-push.driver.ts` (HTTP v1 RS256 OAuth caching), `log-push.driver.ts`, `push.types.ts` (`buildPushData`, `asPayloadRecord`, `parseFcmServiceAccount`).
- `src/realtime/realtime.service.ts`: publishes after commit to Redis channel `rentok:realtime:events` as `{ namespace, event, rooms, payload, emitted_at }`; methods incl. `tenancyUpdated(tenancy: object, userIds: string[])`, `notificationNew(notification)`; no-op during `RENTOK_EXPORT=1`. `RentokIoAdapter` (Redis adapter + CORS), `RealtimeBridgeService` (subscriber + validated `.local` fan-out), `RealtimeAuthService` (JWT/suspension socket auth), and gateways `/chat`, `/applications`, `/notifications` live beside it. `configureWebSockets(app)` must run in bootstrap before init/listen.
- `src/storage/`: `StorageService` (`putObject`, `deleteObject`, `getSignedUrl`, `getPublicUrl`, `readObject`), local disk driver with HMAC signed URLs, Supabase driver; private bucket `agreement-documents`, public `listing-photos`, `avatars`.
- `src/jobs/expiry-scheduler.service.ts`: BullMQ scheduler ids `expiry:applications` (`expire-applications`) and `expiry:tenancies` (`expire-tenancies`), each every 10 min (`EXPIRE_*_INTERVAL_MS = 600000`); in-process worker dispatches to `ApplicationsExpiryService.expireOverdueApplications()` / `TenanciesService.expireUnconfirmedTenancies()`; disabled when `config.isTest || config.isOpenApiExport`; `redisConnectionFromUrl` parses `REDIS_URL`.
- `src/admin/admin.controller.ts`: admin role always re-checked from DB (`ForbiddenException` / `FORBIDDEN` via service `assertAdmin`).

---

## 4. Phase 6 messaging, realtime & notifications implementation details (most recent work)

Files: `src/notifications/{notifications.service.ts, notifications.controller.ts, notifications.module.ts, notification-prefs.ts, dto/notifications.dto.ts, *.spec.ts}`, `src/push/{push.types.ts, log-push.driver.ts, fcm-push.driver.ts, push-driver.service.ts, push-queue.service.ts, push.module.ts, *.spec.ts}`, `src/realtime/{realtime.service.ts, realtime.module.ts, realtime-auth.service.ts, realtime-bridge.service.ts, rentok-io.adapter.ts, realtime.types.ts, chat.gateway.ts, applications.gateway.ts, notifications.gateway.ts}`, `src/bootstrap.ts`, `src/main.ts`, `test/{notifications,realtime}.int-spec.ts`.

### Notifications REST (all routes `/api/v1/notifications`, authenticated, caller-scoped)
- DTOs: `NotificationsQueryDto` (limit default 20 max 50, cursor, strict boolean `unread` accepting `true/false/1/0`, `after` uuid), `NotificationDto`, `NotificationPreferenceDto`, `NotificationDeliveryPreferencesDto` (renamed from `NotificationPreferencesDto` to avoid OpenAPI collision with profile response DTO), `UpdateNotificationPreferencesDto`, `UnreadCountDto`, `ReadAllResponseDto`, `RegisterDeviceTokenDto`, `DeviceTokenDto`; platforms `android|ios|web|windows|macos|linux`.
- List: cursor `{t,i}` desc `(created_at DESC, id DESC)`; `after=<id>` ascending resync `{a}`; `unread=true` filter in both directions; `meta { limit, direction: 'desc'|'asc' }`. `after` + `cursor` → 400 field `after` code `conflict`; malformed cursor → `invalid_cursor`; invalid/foreign after/cursor anchor → 400 field `after`/`cursor` code `invalid_after`. Resync pagination must pass cursor only.
- Read endpoints: `GET /unread-count` → `{ count }`; `POST /:id/read` idempotent, 404 unknown/foreign; `POST /read-all` → `{ updated }`; static routes declared before `/:id/read`.
- Preferences: effective `{ defaults, types: { type: { in_app, push } } }` from defaults merged with stored partial flags; PATCH partial merge preserves other flag; `types:{}` is 200 no-op; validation error details codes: unknown type `types.<key>` `unknown_type`, non-object type `invalid_type`, unknown flag `types.<key>.<prop>` `unknown_field`, non-boolean `invalid_type`, empty type object `empty`; unknown stored keys ignored by `applyNotificationPreferencePatch`.
- Device tokens: `POST /device-tokens` upserts by unique token, reassigns owner/platform, 201 new / 200 existing; `DELETE /device-tokens/:token` 204 idempotent caller-scoped.
- `toNotificationDto` maps payload via `asPayloadRecord` (non-object/array → null).

### Push
- `PushQueueService`: BullMQ queue `push` + job `send-push`; disabled when `config.isTest || config.isOpenApiExport`; job attempts 3, exponential backoff 5000 ms, removeOnComplete/Fail 1000; public `process(job)` re-checks `isPushEnabled` (unknown type treated enabled), fetches device tokens, sends via driver, deletes invalid tokens with `{ userId, token: { in } }`. `NotificationsService.deliver(notification)` calls `realtime.notificationNew` + `push.enqueue`; all notification producers (applications/visits/tenancies/conversations) call `notifications.deliver`.
- `PushDriverService`: uses `FcmPushDriver` when `config.fcmServiceAccountJson` set/valid, else `LogPushDriver`; malformed FCM JSON logs error and falls back to log driver.
- `FcmPushDriver`: service-account validation (`project_id`, `client_email`, `private_key`), `\n` normalization, HTTP v1 `messages:send`, RS256 JWT OAuth token caching with 60 s margin, invalid-token classification (404 / `UNREGISTERED` / `INVALID_ARGUMENT` / message regex); injectable fetch/now for unit tests. `buildPushData` flattens payload to string map then sets `type`/`notification_id`.

### Realtime / Socket.IO
- `RentokIoAdapter` (in `rentok-io.adapter.ts`) overrides `createIOServer` with CORS allow-list from `CORS_ORIGINS` and installs `@socket.io/redis-adapter` using two ioredis clients unless `isOpenApiExport`; marks adapter-managed servers in a `WeakSet` exposed as `isRentokRealtimeServer(server)`. `dispose()` quits pub/sub. `configureWebSockets(app)` in `bootstrap.ts` is synchronous and called in `main.ts` before `enableShutdownHooks`; export script does not call it.
- `RealtimeBridgeService`: namespaces map; subscribes to Redis `rentok:realtime:events` only when `registerNamespace(name, ns, managed=true)` and not export, so existing tests using default IoAdapter do not open subscribers/leak handles; parses/validates `{ namespace, event, rooms, payload }`; emits `namespace.local.to(room).emit(...)`; `waitUntilReady(timeoutMs=5000)` for tests; `onModuleDestroy` quits subscriber.
- `RealtimeAuthService`: namespace middleware extracts token from `handshake.auth.token` (accepts optional `Bearer `) or `handshake.headers.authorization`; verifies via `JwtVerifierService`, requires `role === 'authenticated'`, provisions with `UsersService.ensureProvisioned`, rejects non-active account with `ACCOUNT_SUSPENDED` 403; error carries `data: { code, status }`; `isConversationParticipant(conversationId, userId)` checks Prisma.
- Three gateways in `src/realtime/`: `ChatGateway` (`/chat`), `ApplicationsGateway` (`/applications`), `NotificationsGateway` (`/notifications`). Each applies auth middleware and registers namespace with bridge in `afterInit`; `handleConnection` joins `user:{userId}` and disconnects if user missing. `/applications` and `/notifications` accept no client room joins.
- `/chat`: `conversation:join` validates zod `{ conversationId: uuid }`; DB participant check; ack success `{ ok: true, conversation_id }`; validation error `{ ok: false, error: { code: 'VALIDATION_ERROR', ... } }`; non-participant/unknown `NOT_FOUND`; internal `INTERNAL_ERROR`. `typing:start|stop` validates participation via DB (join not required), emits `{ conversation_id, user_id }` via `socket.to(room).emit` excluding sender. `message:new`/`message:read` arrive via bridge from persisted conversation services.
- Root `/` namespace not explicitly rejected. No schema migration in Phase 6 (tables/RLS already existed from init).

### Test/bug notes
- DTO OpenAPI collision caught during `check-openapi.sh`: profile response DTO (`src/profiles/dto/profiles-responses.dto.ts`) also named `NotificationPreferencesDto`; notifications response renamed to `NotificationDeliveryPreferencesDto` (`22fb9d6`), profile schema preserved.
- Integration test sockets use `app.listen(0, '127.0.0.1')`, `configureWebSockets(app)` before init, `waitUntilReady()`, `socket.io-client`, small sleeps after joins/events to avoid flaky listener timing.
- Compile startup on drvfs took ~3.5 min in final smoke; poll `/health/ready` generously (e.g. 5+ min) when smoke-testing compiled API.

## 5. Notifications / realtime / jobs status

- **Notifications:** persistence (`create(input, tx)`) + post-commit `deliver(notification)` (realtime + push enqueue) implemented; REST list/unread/read/read-all/preferences/device-tokens implemented; all producer services use `deliver`.
- **Push:** BullMQ `push` queue/worker implemented with FCM HTTP v1 / log fallback, preference re-check, invalid-token cleanup; disabled in tests/export. Production FCM cloud delivery not exercised locally.
- **Realtime:** Socket.IO gateways `/chat`, `/applications`, `/notifications`, shared JWT/suspension auth, Redis adapter, bridge channel fan-out, `/chat` join/typing authorization implemented. `RealtimeService` remains post-commit publisher; bridge consumes channel. `RENTOK_EXPORT=1` uses default adapter and no bridge subscription.
- **Expiry worker:** queue `expiry` with schedulers `expiry:applications` / `expiry:tenancies` per 10 min unchanged; in-process worker, disabled in tests/export. No `media`/`maintenance` workers yet.
- **Env:** `FCM_SERVICE_ACCOUNT_JSON` already in `.env.example`; push driver falls back to log driver when unset/invalid. Socket CORS uses `CORS_ORIGINS`; Redis URL uses `REDIS_URL`.

## 6. Testing & verification

### Test map / latest verified results (2026-12-30)
- **Unit:** 24 suites / **142 tests passed** (`node node_modules/jest/bin/jest.js --config jest.config.js --runInBand`), ~222 s on this machine; benign worker-leak warning.
  - Specs under `src/**/*.spec.ts`; Phase 6 added `src/push/{push.types,fcm-push.driver,push-queue.service}.spec.ts` and extended `src/notifications/notification-prefs.spec.ts`.
- **Integration:** 10 suites / **131 tests passed** (`bash infra/scripts/test-integration.sh`), ~481 s, real Postgres/PostGIS + Redis + GoTrue:
  - `health.int-spec.ts` 5; `database.int-spec.ts` 5; `rls.int-spec.ts` 10; `gotrue.int-spec.ts` 2; `auth.int-spec.ts` 13; `marketplace.int-spec.ts` 42; `interactions.int-spec.ts` 23; `tenancies.int-spec.ts` 15; `notifications.int-spec.ts` 11; `realtime.int-spec.ts` 5.
- **Typecheck:** `node node_modules/typescript/bin/tsc -p tsconfig.json --noEmit` clean.
- **Lint:** `node node_modules/eslint/bin/eslint.js .` clean.
- **OpenAPI:** `node node_modules/ts-node/dist/bin.js --transpile-only src/scripts/export-openapi.ts` + `bash infra/scripts/check-openapi.sh` → up to date (notification REST + profile schemas; no profile schema collision).
- **Build/smoke:** `node node_modules/@nestjs/cli/bin/nest.js build` clean; compiled `dist/main.js` served `/health/ready` 200, mapped notification routes, logged push worker start, realtime bridge subscription and both expiry schedulers, `/docs/openapi.json` listed all 7 notification paths, unauthenticated `GET /api/v1/notifications` → 401. Startup on drvfs can take ~3.5 min; poll generously.

### Harness conventions for new tests
- `test/setup-env.ts`: sets `NODE_ENV=test`, silent logs, `DATABASE_URL=TEST_DATABASE_URL`, `STORAGE_DRIVER=local`, `STORAGE_LOCAL_DIR=/tmp/rentok-test-storage`; loaded via Jest `setupFiles`.
- Unit config `jest.config.js`; integration config `jest.integration.config.js` (`testRegex: 'test/.*\.int-spec\.ts$'`, `runInBand`, `clearMocks: true`); integration `jest.setTimeout(120000)`.
- Integration pattern: boot `AppModule` via `Test.createTestingModule`, `configureApp(app)`, `await app.init()`, create HTTP server, mint JWTs via `JwtService` with `config.supabaseJwtSecret` for actors created directly in Prisma; helper functions for requests/parsing envelope (`dataOf`, `errorOf`); cleanup in `afterAll` (delete in FK-safe order: rent records/tenancies/applications/notifications/prefs/device tokens/audit/logs/listings/users; remove storage dirs).
- Socket integration pattern (`test/realtime.int-spec.ts`): `app.listen(0, '127.0.0.1')` after `configureWebSockets(app)`, `await bridge.waitUntilReady()`, `socket.io-client` with `auth: { token }` or `extraHeaders`, wait for `connect`, small event/join synchronization sleeps. Existing tests use default IoAdapter so bridge does not subscribe/leak.
- RLS pattern (`test/rls.int-spec.ts`): `asRole(prisma, 'authenticated'|'anon', claims, fn)` runs `SET LOCAL ROLE ...` + `set_config('request.jwt.claims', JSON.stringify(claims), true)` inside `$transaction`; fixtures include users, listing, unit, photo, favorite, accepted application, active tenancy, rent record; asserts participant visibility, no writes, anon denied.
- Multer errors: `AllExceptionsFilter` maps `LIMIT_FILE_SIZE` → 413 `PAYLOAD_TOO_LARGE` and other Multer errors → 400 `VALIDATION_ERROR`.

### Verification gate before every phase report
1. `node node_modules/typescript/bin/tsc -p tsconfig.json --noEmit` (in `apps/api`, includes tests).
2. `node node_modules/eslint/bin/eslint.js .` (apps/api).
3. Unit jest full.
4. Full integration (`bash infra/scripts/test-integration.sh`).
5. OpenAPI export + `bash infra/scripts/check-openapi.sh`.
6. `nest build` + compiled smoke (start `node dist/main.js`, poll `/health/ready` up to 5 min, check routes/scheduler/bridge/worker logs, kill process).
7. Update docs (`docs/api/specification.md`, `docs/runbook.md`, `docs/database/er-diagram.md` if schema changed, `docs/architecture/overview.md`, `docs/roadmap.md`, `README.md`), `PROGRESS.md`, `HANDOFF.md`; small commits + push.

---

## 7. Change log (newest first — append new entries at the top)

### 2026-12-30 — Phase 7 completion: tests, docs, verification gate (`fbcac4c`, `637adaa`, `0d7bc4e`)
- Added `apps/api/test/phase7.int-spec.ts` (8 integration tests) covering rent records, private receipts + expired signed URL 403 + disclaimer/no `verified` flag, reviews, reports/triage, admin users/suspend/GoTrue logout/reactivate/role/audit/stats, verification upload/queue/review/resubmit, disputed tenancy resolve. Added Phase 7 column/enum assertion in `test/database.int-spec.ts`.
- Regenerated OpenAPI spec (Phase 7 routes/schemas now committed artifact) and fixed pre-existing lint errors in `admin.service.ts`, `maintenance.service.spec.ts`, `tenancies.service.ts`.
- Updated `docs/api/specification.md`, `docs/runbook.md` (Phase 7 §6.5 + pipeline/testing/limitations), `docs/roadmap.md`, `docs/database/er-diagram.md`, `docs/architecture/overview.md`, `PROGRESS.md`, `HANDOFF.md`.
- Verified: typecheck clean, full ESLint clean, 29 unit suites/157 tests, 11 integration suites/140 tests, OpenAPI check, `nest build`, compiled smoke (after applying Phase 7 migration to dev DB; zero error logs).
- Phase 8 remains blocked (no Flutter/Dart toolchain; arm64 host has no native SDK); Phase 9 hardening next.

### 2026-12-30 — Phase 6: Messaging, realtime & notifications (`3202017`, `25a1155`, `c9156f7`, `22fb9d6`)
- Added Socket.IO + Redis adapter deps and `RentokIoAdapter` / `configureWebSockets(app)`; authenticated `/chat`, `/applications`, `/notifications` gateways + `RealtimeAuthService` + `RealtimeBridgeService` consuming `rentok:realtime:events`.
- Added notification REST endpoints (list/unread-count/read/read-all/preferences/device tokens) with DTO validation, preference helpers and ownership scoping.
- Added BullMQ `push` queue/worker, FCM HTTP v1 + log drivers, invalid-token cleanup, `NotificationsService.deliver` wired into all producers.
- Added `test/notifications.int-spec.ts` (11 tests), `test/realtime.int-spec.ts` (5 tests), push/preference unit specs; renamed notification preferences response DTO to avoid profile OpenAPI schema collision.
- Updated docs/spec/runbook/architecture/roadmap; regenerated OpenAPI; verified typecheck, full lint, 24 unit suites/142 tests, 10 integration suites/131 tests, build + compiled smoke.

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

## 8. Next steps — Phase 8 (blocked) + Phase 9

Phase 7 is complete and verified (awaiting approval). Recommended order:
1. **Phase 8 (blocked on toolchain):** install a Flutter/Dart SDK on an x86_64 machine (or Windows-side Flutter with platform toolchains), then `flutter create --platforms=android,ios,web` in `apps/mobile`, generate Dart client from `packages/api-contracts/openapi.json`, implement app + tests per `docs/roadmap.md`. Do not fabricate/claim app artifacts on this arm64 host.
2. **Phase 9 (feasible now):** security audit/IDOR sweep + checklist, rate-limit verification (buckets: global 120/min, auth 10/min, search 60/min, uploads 20/min), 10k-listing benchmark + `EXPLAIN ANALYZE` + index/N+1 fixes, env-gated Sentry reporter with PII scrubbing test, backup/restore scripts + tested local dump/restore, release/env matrix + final runbook/known issues.

## 9. Known issues / deferred items

- **No e-sign provider:** agreement PDF upload is optional; `agreement_status` uses `not_uploaded | uploaded | signed` where `signed` is set automatically on activation when a document exists.
- **Overlap pre-check inclusive vs DB `[)` range** — adjacent-day conflicts are conservatively rejected by app pre-check (consistent with Phase 4 accept + docs; deliberate).
- **FCM cloud delivery not exercised locally:** push unit tests use injectable fetch/now and log-driver fallback; real `FCM_SERVICE_ACCOUNT_JSON` credentials and multi-instance Redis adapter fan-out are unverified in production-like environment.
- **Socket.IO root namespace** is not explicitly rejected; only `/chat`, `/applications`, `/notifications` have gateways. Clients authenticate per namespace; `/chat` join/typing authorization is DB-checked.
- **No Flutter/Dart toolchain** on this machine (aarch64 WSL; official Linux SDK is x64-only, no qemu-x86_64, Windows interop has no Flutter) → Phase 8 blocked; no `flutter analyze`/`flutter test`, no Dart client generation, no APK/IPA/web/desktop builds.
- **Docker/Supabase CLI stack unverified** (no Docker/sudo); `.github/workflows/ci.yml` authored but not yet run on GitHub Actions (GoTrue not provisioned there; `gotrue.int-spec.ts` self-skips when unreachable).
- **drvfs slowness** causes long test/build/startup times (compiled API can take ~3.5–4 min to listen); Jest prints a benign worker-leak warning; use generous timeouts and direct node binaries.
- **Test DB** is reset by `test-integration.sh`; dev DB has all five Prisma migrations applied (`20261230000000_phase7_verification_and_disputes` applied during Phase 7 verification).
- **`.env.example` tracked, `.env` ignored** — `SUPABASE_JWT_SECRET`/`STORAGE_SIGNING_SECRET` in `.env.example` are dev-only placeholders; never reuse in production.
- **OpenAPI/Dart client:** `packages/api-client` does not exist yet; Dart generation is deferred until tooling exists. Phase 7 spec is regenerated and checked.
- **No `media` BullMQ worker** yet (photo processing remains synchronous); `maintenance` queue now schedules `tidy-up` for read-notification retention.

## 10. Quick command reference

```bash
# from repo root
bash infra/scripts/dev-infra.sh status          # postgres/redis/gotrue
bash infra/scripts/dev-infra.sh up              # start infra (creates .env from .env.example on first run)
bash infra/scripts/db-migrate.sh                # extensions -> prisma migrate deploy -> RLS (dev)
bash infra/scripts/test-integration.sh          # reset rentok_test + migrate + RLS + run all *.int-spec.ts
bash infra/scripts/test-integration.sh test/notifications.int-spec.ts
bash infra/scripts/check-openapi.sh

# from apps/api (faster direct binaries on drvfs)
node node_modules/typescript/bin/tsc -p tsconfig.json --noEmit
node node_modules/eslint/bin/eslint.js .
node node_modules/jest/bin/jest.js --config jest.config.js
node node_modules/jest/bin/jest.js --config jest.integration.config.js --runInBand test/notifications.int-spec.ts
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
