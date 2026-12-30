# Rentok — Project Progress Tracker

Phase-wise, stepwise status of the Rentok build. Update this file after every work chunk.

- `[x]` done and verified on this machine (unless a gap is explicitly noted)
- `[ ]` not started / remaining
- `[~]` partially done or deliberately deferred (details in the item)

**Last updated:** 2026-12-30 (Phase 7 complete and verified awaiting approval; Phase 8 toolchain blocked, Phase 9 next)
**Remote:** `https://github.com/Kaushal-1925/RentTok-v2` (`main`, tracking `origin/main`)
**Current phase:** Phase 7 complete awaiting approval — all core code, integration/database/unit tests, docs, OpenAPI and verification gate done
**Verified baseline:** see [HANDOFF.md](HANDOFF.md) §6 — typecheck + full lint clean, 29 unit suites / 157 tests, 11 integration suites / 140 tests, OpenAPI check, build + compiled smoke. Phase 8 has no Flutter/Dart toolchain on this machine; Phase 9 pending.

---

## Phase 0 — Product discovery & planning — COMPLETE

- [x] Product requirements (`docs/product/requirements.md`)
- [x] Architecture overview (`docs/architecture/overview.md`)
- [x] Local development environment assessment + strategy (`docs/architecture/local-dev-environment.md`)
- [x] Database ER design, constraints, RLS matrix (`docs/database/er-diagram.md`)
- [x] API specification (`docs/api/specification.md`)
- [x] Design system + UI/UX plan (`docs/design/design-system.md`)
- [x] Delivery roadmap + cross-phase verification policy (`docs/roadmap.md`)

## Phase 1 — Project foundation — COMPLETE

- [x] `git init`, Conventional Commits, root config (`.gitignore`, `.editorconfig`, `.env.example`, Prettier, ESLint/TS base configs)
- [x] pnpm workspace + Turborepo (`apps/api`, `packages/config`, `packages/api-contracts`)
- [x] Native rootless infra scripts: install/extract pinned PostgreSQL 18 + PostGIS 3.6, Redis 8, GoTrue v2.200.0 into `.local-infra/`; state in `~/.local/share/rentok`
- [x] `dev-infra.sh install|up|down|status|reset-db`, `db-migrate.sh`, `test-integration.sh`, `check-openapi.sh`, `local-recovery-link.sh`, `lib.sh`
- [x] NestJS scaffold: zod-validated env, Pino logging + request IDs, `/api/v1` prefix, envelope interceptor, exception filter, ValidationPipe, Helmet, CORS, throttler (Redis), health endpoints, Swagger + OpenAPI export script
- [x] Prisma schema for the full Phase 0 data model + init migration + raw-SQL addenda (FTS/GIN, GIST, CHECKs, exclusion constraint)
- [x] `supabase/migrations/0000_extensions.sql`, `0001_rls.sql`, `0002_storage.sql`
- [x] Seed skeleton: demo accounts via GoTrue admin API + 22 city reference data + 24 demo listings
- [x] Jest unit + integration configs, test DB reset helper, CI workflow file (`.github/workflows/ci.yml`)
- [x] Docker/Supabase artifacts authored (`docker-compose.yml`, `infra/docker/`, `supabase/config.toml`) — **unverified on this machine (no Docker)**
- [x] Flutter directory skeleton (`apps/mobile/`)
- [ ] `flutter create` + `flutter analyze`/`flutter test` — blocked on Flutter toolchain (no Linux arm64 SDK; Windows-side SDK option documented)
- [ ] Verify GitHub Actions CI on GitHub-hosted runners (workflow authored; GoTrue not provisioned there, so `gotrue.int-spec.ts` self-skips)

## Phase 2 — Authentication & profiles — COMPLETE

- [x] `/auth/register`, `/auth/login`, `/auth/logout`, `/auth/refresh`, `/auth/forgot-password`, `/auth/reset-password`, `/auth/verify-phone`, `/auth/verify-phone/confirm` proxied to GoTrue with compensating provisioning
- [x] JWT guard: HS256 local / JWKS hosted, suspension & deleted checks, JIT provisioning, audit `user.jit_provisioned`
- [x] `users`, `profiles` modules; `GET/PATCH /profiles/me`, `GET /profiles/:id`
- [x] Role transitions (`tenant`/`landlord`/`both`; `admin` never via API)
- [x] RLS enabled + policies for `users`/`profiles`; curated `public_profiles` view
- [x] Audit log base
- [x] Auth unit tests + integration (`auth.int-spec.ts`, `gotrue.int-spec.ts`)

## Phase 3 — Property marketplace — COMPLETE

- [x] Listings CRUD + rentable units; owner/admin DTOs vs privacy-safe public DTOs (rounded coords, no `address_line`)
- [x] Moderation state machine + admin queue: submit/approve/reject/archive/pause/resume, commercial-edit re-review, audit actions
- [x] Synchronous `sharp` photo pipeline (full/medium/thumb WebP), magic-byte validation, 15-photo limit, display-order conflicts
- [x] Storage abstraction (`local` HMAC-signed URLs / `supabase` driver), public + signed binary serving routes (`files.controller.ts`)
- [x] Search: `GET /search/listings` + `/listings` alias — FTS, trigram locality, PostGIS radius, filters, 5 keyset sorts, bounded query count
- [x] Favorites (idempotent add/remove, cursor list, availability flags)
- [x] RLS policies + curated views with 3-decimal coordinate rounding
- [x] Seed: 22 Indian cities + 24 demo listings (deterministic ids)
- [x] Unit tests + `marketplace.int-spec.ts` + RLS/database assertions

## Phase 4 — Visits, inquiries & applications — COMPLETE

- [x] Visits: create/list/detail/update/cancel with full state machine, reasons (`response_note`, `cancellation_reason`), duplicate open-slot prevention
- [x] Applications: create/list/detail/edit (`pending` only)/`start_review`/accept/reject/withdraw; duplicate prevention (`DUPLICATE_APPLICATION`)
- [x] Transactional accept: unit + application row locks, overlap check, tenancy creation in `pending_agreement` (terms snapshot), `23P01` backstop via `isTenancyConflictError` → 409 `TENANCY_CONFLICT`
- [x] Conversations & messages REST: find-or-create, cursor history + `?after` resync, read receipts, unread counts, 160-char previews
- [x] Notifications persistence (`NotificationsService.create` in caller transaction, in-app preference-gated)
- [x] Realtime hooks (`RealtimeService` → Redis channel `rentok:realtime:events` after commit; skipped in tests/export)
- [x] BullMQ `expiry` queue + scheduler `expiry:applications` / `expire-applications` every 10 min (idempotent, audit `application.expired`)
- [x] Concurrency integration test (parallel accepts → exactly one winner, other 409 `TENANCY_CONFLICT`, DB backstop)
- [x] Unit tests + `interactions.int-spec.ts` (23 tests)
- [x] Phase 4 completion report delivered and committed (`549933c`)

## Phase 5 — Tenancy management — COMPLETE

- [x] Migration `20261229020000_phase5_tenancy_completion`: relax `tenancies_end_date_check` to allow completed early endings; applied to dev DB; test DB rebuilt cleanly
- [x] `tenancy-state.ts` + `agreement-validation.ts` helpers with unit specs (13 unit tests total)
- [x] `GET /tenancies` — participant list, `role`/`status` filters, keyset cursor, privacy-safe `TenancyDto`
- [x] `GET /tenancies/:id` — participant or admin (DB role): exact address, contacts, counterpart, signed agreement URL (TTL 300 s), rent-record summary; outsider 404
- [x] `PATCH /tenancies/:id` — pending terms edits (no-op short-circuit; real changes reset confirmations + audit/notify/realtime); active end-date extension only (open-ended 422; invalid transitions 400); overlap pre-check + `23P01` backstop (409 `TENANCY_CONFLICT`)
- [x] `POST /tenancies/:id/confirm-terms` — multipart optional PDF (`%PDF-` magic, ≤15 MB; 415/413), private `agreement-documents/{tenancyId}/{uuid}.pdf`, replacement cleanup, error cleanup, dual-confirmation activation, `agreement_status='signed'`, listing → `rented` when all units locked
- [x] `POST /tenancies/:id/terminate` — active or pending_agreement, reason 3–500 chars, listing release, audit/notify/realtime
- [x] `POST /tenancies/:id/complete` — active only, `end_date = LEAST(today, planned end)` / today if open-ended, listing release
- [x] Confirmation-expiry service + BullMQ scheduler `expiry:tenancies` / `expire-tenancies` every 10 min (idempotent, listing release, both parties notified, audit `tenancy.expired`, full-DTO realtime events)
- [x] `GET /admin/tenancies` — read-only admin list (`status` filter, cursor), DB-verified admin role
- [x] Audit actions: `tenancy.updated`, `tenancy.terms_confirmed`, `tenancy.agreement_uploaded`, `tenancy.activated`, `tenancy.terminated`, `tenancy.completed`, `tenancy.expired`
- [x] Notifications (`tenancy_updated`) + realtime `tenancy:updated` to both participants
- [x] RLS assertions in `test/rls.int-spec.ts` (tenancies/rent_records participant scope, no writes, anon denied) + constraint assertion in `test/database.int-spec.ts`
- [x] Integration suite `test/tenancies.int-spec.ts` (15 tests: list/privacy/cursor, detail/admin, dual confirmation + PDF/signed URL, document replacement, no-doc activation, PATCH no-op/reset/validation, conflicts + DB backstop, active extension, open-ended lifecycle, termination, completion, expiry job, concurrent confirmations, rent-record summary + admin list)
- [x] Docs updated (`docs/api/specification.md` §8/§15/§17/§19, `docs/database/er-diagram.md`, `docs/runbook.md` §6.3, `docs/architecture/overview.md`, `docs/roadmap.md`, `README.md`), OpenAPI regenerated + `check-openapi.sh` passed
- [x] Verification: typecheck, full lint, 21 unit suites / 126 tests, 8 integration suites / 115 tests, `nest build`, compiled smoke (health, routes, schedulers, 401 guard)
- [x] Phase 5 committed (`680bde5 feat: add tenancy management (Phase 5)`) and pushed to `RentTok-v2`
- [x] Approval to proceed to Phase 6 (Phase 6 completed below)

---

## Phase 6 — Messaging, realtime & notifications — COMPLETE (awaiting approval)

**Exit criteria:** critical scenario 10 + unauthorized conversation history tested; multi-client integration test (two socket clients, third unauthorized client rejected); reconnect test (missed events recovered via REST); push driver unit test.

- [x] Socket.IO + Redis adapter dependencies (`socket.io`, `@socket.io/redis-adapter`, Nest gateways/platform-socket.io, dev `socket.io-client`) and websocket bootstrap (`RentokIoAdapter`, `configureWebSockets(app)` in `bootstrap.ts`/`main.ts`; CORS, graceful dispose, disabled Redis for OpenAPI export/unmanaged test servers)
- [x] Gateway auth: JWT handshake from `auth.token` or `Authorization: Bearer` using the shared HTTP verifier, DB suspension check (`ACCOUNT_SUSPENDED` 403), auto-join `user:{id}`, invalid/expired tokens rejected
- [x] `/chat` namespace: `conversation:join { conversationId }` with DB participation authorization + ack shapes; `typing:start`/`typing:stop` re-check participation and relay to room excluding sender; `message:new`/`message:read` broadcast via bridge
- [x] `/applications` and `/notifications` namespaces: authenticated `user:{id}` rooms; `RealtimeBridgeService` subscribes to Redis `rentok:realtime:events`, validates events and uses `.local` room fan-out so each instance delivers once through the adapter
- [x] REST notifications: `GET /notifications` (cursor `(created_at DESC, id DESC)`, strict-boolean `?unread=true`, `?after=<id>` ascending resync, conflict/invalid anchor errors), `GET /notifications/unread-count`, `POST /notifications/:id/read`, `POST /notifications/read-all`, `GET /notifications/preferences`, `PATCH /notifications/preferences`, `POST /notifications/device-tokens` (upsert, 201/200), `DELETE /notifications/device-tokens/:token` (204 owner-scoped)
- [x] Preferences/defaults contract (`{ defaults, types: { "<type>": { in_app, push } } }`, partial upsert with field-level validation codes `unknown_type`/`invalid_type`/`unknown_field`/`empty`, no-op `types:{}`)
- [x] Push dispatch: BullMQ `push` queue + worker re-checks preferences, FCM HTTP v1 driver (`FCM_SERVICE_ACCOUNT_JSON`, RS256 OAuth token cache) + log driver fallback, invalid token cleanup scoped to user; `NotificationsService.deliver` wired into all notification producers (enqueue disabled in tests/export)
- [x] Tests: `test/notifications.int-spec.ts` (11 tests), `test/realtime.int-spec.ts` (5 tests: multi-client/unauthorized join, typing/read/message broadcasts, room isolation, applications fan-out, reconnect REST resync, suspension handshake rejection); push unit specs (`push.types.spec.ts`, `fcm-push.driver.spec.ts`, `push-queue.service.spec.ts`) + preference helper tests; no schema migration required
- [x] Docs updated (`docs/api/specification.md` §10/§13/§17, `docs/runbook.md` §5/§6.2/§6.4, `docs/architecture/overview.md` §8–§10, `docs/roadmap.md` Phase 6), OpenAPI regenerated + `check-openapi.sh` passed, DTO schema name collision fixed (`NotificationDeliveryPreferencesDto`)
- [x] Verification: typecheck clean, full lint clean, 24 unit suites / 142 tests, 10 integration suites / 131 tests, `nest build` clean, compiled smoke passed (`/health/ready`, OpenAPI notification routes, unauthenticated notifications 401, bridge/worker/schedulers logged)
- [x] Phase 6 committed (`3202017` deps, `25a1155` notifications REST + push, `c9156f7` realtime gateways, `22fb9d6` DTO schema fix) and pushed to `RentTok-v2`
- [x] Approval to proceed to Phase 7

## Phase 7 — Rent records, trust & moderation — COMPLETE (awaiting approval)

**Exit criteria:** critical scenarios 6, 7, 8 tested; review eligibility tests; admin authorization tests (non-admin 403, admin mutations audited); signed URL expiry tests; rent-record state machine tests.

- [x] Rent records: `POST /tenancies/:id/rent-records` (multipart optional receipt PDF/JPG/PNG, private `rent-receipts` bucket, `amount_paise > 0`, period/payment date validation, active|completed tenancy), `GET /tenancies/:id/rent-records` (cursor + status filter), `GET /rent-records/:id` (signed receipt URL), `POST /rent-records/:id/acknowledge` (non-reporter, reported|disputed → acknowledged), `POST /rent-records/:id/dispute` (note required, reported → disputed), `POST /rent-records/:id/correct` (reporter only; original cancelled + replacement with `replaces_record_id`)
- [x] Enforce disclaimer semantics in DTOs/docs/tests: no `verified` flag, `acknowledgement_status` only; Rentok never verifies payments
- [x] Notifications (`rent_record_updated`), audit logs, realtime hooks for rent-record actions
- [x] Reviews: `POST /reviews` (participant of completed tenancy, reviewee derived server-side, duplicate 409, not completed 422), `GET /listings/:id/reviews`, `GET /users/:id/reviews`
- [x] Reports: `POST /reports` (listing and/or user, not self, reason enum, description 10–2000), `GET /reports/me`
- [x] Admin users: `GET /admin/users` (filters role/status/q, cursor), `GET /admin/users/:id` (detail + recent audit), `POST /admin/users/:id/suspend` (not self/other admins; kill GoTrue sessions + block API), `POST /admin/users/:id/reactivate`, `POST /admin/users/:id/role` (eligible roles only; never admin; `PATCH` alias)
- [x] Verification: user `POST /profiles/me/verification` (multipart private doc to `verification-documents`, masked id number, status pending); admin `GET /admin/verifications`, `POST /admin/verifications/:userId/review` (decision + note, signed URLs only)
- [x] Admin reports queue: `GET /admin/reports`, `PATCH /admin/reports/:id` (status transitions, resolution note)
- [x] Admin audit viewer `GET /admin/audit-logs` (filters actor_id/resource_type/resource_id/action/from/to, cursor) and complete `GET /admin/stats` (users/listings/applications/tenancies/reports/new_7d)
- [x] Admin `disputed` tenancy transitions/resolution (`active|completed → disputed`; resolve to `active|terminated|completed`; audited)
- [x] Maintenance jobs tidy-up (BullMQ `maintenance` queue, `tidy-up` scheduled hourly; deletes only read notifications older than 90 days)
- [x] Database coverage for Phase 7 columns/enum and existing RLS assertions for all 18 tables; private `rent-receipts`/`verification-documents` buckets already defined in `0002_storage.sql`
- [x] Integration coverage: `test/phase7.int-spec.ts` (8 tests — rent-record state machine/disclaimer/no `verified` flag/private receipt signed URL + expired URL 403/outsider 404, reviews eligibility/duplicate/public list, reports targets/triage, admin users/suspend API block/reactivate/role/audit/stats, verification upload/signed URL/review/resubmit 400, disputed tenancy open/resolve)
- [x] Fixed pre-existing lint errors found by Phase 7 gate (`admin.service.ts` unnecessary assertion, `maintenance.service.spec.ts` unsafe `any`, `tenancies.service.ts` useless assignment)
- [x] Docs/OpenAPI: regenerated `packages/api-contracts/openapi.json` + `check-openapi.sh`; updated `docs/api/specification.md`, `docs/runbook.md` (§4/§5/§6.5), `docs/roadmap.md`, `docs/database/er-diagram.md`, `docs/architecture/overview.md`, `PROGRESS.md`, `HANDOFF.md`
- [x] Verification gate: typecheck clean, full ESLint clean, 29 unit suites / 157 tests, 11 integration suites / 140 tests, OpenAPI check up to date, `nest build` clean, compiled smoke (`/health/ready` 200, admin route mapped, `/docs/openapi.json` Phase 7 paths, unauthenticated admin 401, zero error-level logs); applied Phase 7 migration to dev DB
- [x] Phase 7 completion report delivered and pushed in atomic commits (`fbcac4c` lint fixes, `637adaa` integration tests, `0d7bc4e` OpenAPI, docs commit)

## Phase 8 — Flutter application completion — BLOCKED (no Flutter/Dart toolchain; no x64 emulation on arm64 host)

**Required targets:** Android, iOS and Web (Flutter web as the website), plus optional desktop. **Exit criteria:** unit + widget tests for reducers/providers/key widgets; responsive layout tests at 360×800, 800×1280, 1440×900; navigation tests; API integration tests where Flutter tooling available; platform build/run instructions verified where toolchains exist. Device/store artifacts require external toolchains/accounts (Android Studio/SDK, Xcode + Apple Developer, web hosting) — report honestly, do not claim artifacts.

- [ ] Obtain/approve Flutter toolchain (Windows-side Flutter SDK via WSL interop, or another Flutter-capable machine); run `flutter create --platforms=android,ios,web,linux,windows,macos` in `apps/mobile`
- [ ] Configure platform compatibility: per-platform `--dart-define` API_URL/WS_URL, CORS/WebSocket origins, HTTPS-only web storage, Android/iOS/web push registration, file upload/web download behavior, deep links (app links/universal links/web SPA rewrite)
- [ ] Generate Dart client `packages/api-client` from `packages/api-contracts/openapi.json` (openapi-generator-cli dart-dio; build_runner) and wire repositories
- [ ] Design system implementation (Material 3 tokens/theme/components) + component tests
- [ ] Router/shells: compact/medium/expanded, tenant/landlord mode switch, deep links, auth redirect
- [ ] Auth flows: register/login/refresh single-flight/logout/forgot/reset/phone verification; secure session storage
- [ ] Home, search, filters, map view with graceful no-API-key fallback, listing detail + gallery, landlord profile, favorites
- [ ] Visit flows: request, list/tracking, detail actions, cancel, reschedule responses
- [ ] Application form, tracking, tenant/landlord review views
- [ ] Tenancy detail with confirmations, agreement PDF upload, lifecycle actions, rent history UI with disclaimer
- [ ] Chat UI with Socket.IO + reconnect/resync; notifications list + preferences + unread badges
- [ ] Tenant dashboard; landlord dashboard, property wizard, property/units/photos management; admin area (users, verifications, listings, reports, audit logs, stats, tenancies)
- [ ] Profile/settings; offline/error/empty states; accessibility pass
- [ ] Unit + widget tests, responsive layout tests (360×800, 800×1280, 1440×900), navigation tests, API integration tests where possible
- [ ] Web release build + hosting instructions (Firebase Hosting/Vercel/Netlify/Cloudflare Pages, SPA rewrite, HTTPS, CORS); Android/iOS build & signing instructions (setup belongs to the user at the end)
- [ ] Report platform build gaps honestly (no APK/AAB/IPA/web artifacts without JDK/Android SDK/Xcode/Flutter toolchain)

## Phase 9 — Hardening & release — pending

**Exit criteria:** security checklist all green or documented exceptions; benchmark numbers recorded; backup restore executed once; release documentation complete; known issues list explicit.

- [ ] Security audit against §12 checklist + IDOR sweep
- [ ] Rate-limit verification (global/auth/upload/search buckets)
- [ ] Performance benchmark: seed 10k listings; measure search/detail p95 vs targets (search < 300 ms, detail < 150 ms); `EXPLAIN ANALYZE` hot queries; fix N+1/index gaps
- [ ] Responsive verification on target sizes
- [ ] Error monitoring wiring (Sentry env-gated, PII scrubbing test)
- [ ] Backup/restore runbook + tested dump/restore on local stack
- [ ] Release configuration docs (Android signing, desktop packaging prerequisites, env matrix)
- [ ] Final runbook + explicit known-issues list
- [ ] Final phase completion report

---

## Cross-cutting / repository operations — ongoing

- [x] Remote configured and initial push: `origin` → `https://github.com/Kaushal-1925/RentTok-v2`, `main` tracking `origin/main` (Phases 0–5 history)
- [x] Proper root `README.md` rewritten (overview, features, stack, quick start, env, testing, docs links)
- [x] `PROGRESS.md` (this file) created — phase-wise/stepwise done + pending
- [x] `HANDOFF.md` created — change log, architecture/decisions, gotchas, continuation guide
- [ ] Keep `PROGRESS.md` + `HANDOFF.md` updated after every work chunk
- [~] Commit strategy: user rescinded the >500-commit target; do not spend time on commit volume
- [ ] Re-run the full verification gate (typecheck, full lint, unit, full integration, OpenAPI check, build + smoke) before each phase completion report
- [ ] Verify `.github/workflows/ci.yml` on GitHub-hosted runners when possible (currently authored, unrun; GoTrue self-skip documented)
