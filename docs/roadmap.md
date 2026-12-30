# Rentok — Delivery Roadmap (Phase 0)

Each phase ends with the Phase Completion Report format (Implemented / Files / Architecture / Database / Testing / Current status / Known issues / Next phase) and stops for approval. A phase is done only when its exit criteria are met and verified; unavailable toolchains on this machine are reported as gaps, never as done.

## Phase 0 — Product discovery & planning — **COMPLETE (approved)**

Deliverables (this doc set): product requirements, architecture overview, local environment assessment, database ER design + migration pipeline, API specification, design system + UI/UX plan, roadmap.

No application code written. No repository scaffolding yet.

## Phase 1 — Project foundation — **COMPLETE (awaiting approval)**

**Scope**
1. `git init`; root `.gitignore`, `.editorconfig`, `.env.example`, `README` updates, Conventional Commits.
2. pnpm workspace + Turborepo for `apps/api`, `packages/config`, `packages/api-contracts`; scripts layout.
3. Native infra scripts (`infra/scripts/`): install/extract portable Postgres 18 + PostGIS 3.6 + Redis 8 + GoTrue (pinned versions, idempotent, cached under `.local-infra/`), start/stop/status, DB bootstrap (roles `rentok_api`, `authenticated`, `anon`, db `rentok`, extensions), GoTrue config (HS256 secret, autoconfirm/test OTP), health checks.
4. NestJS scaffold: `apps/api` with config (zod-validated env), Pino logging + correlation IDs, global prefix `/api/v1`, envelope interceptor, exception filter, ValidationPipe, Helmet, CORS, throttler (Redis), health endpoints (`/health/live`, `/health/ready`), Swagger setup + OpenAPI export script.
5. Prisma: `schema.prisma` for the full Phase 0 data model (all tables, enums, relations); `_init` migration with raw-SQL addenda (FTS column + GIN, GIST, CHECKs, exclusion constraint); extension + RLS SQL files (RLS policies can land fully or base set now, completed/verified in Phase 2).
6. Seed script skeleton (admin/tenant/landlord demo accounts via GoTrue admin API; deterministic ids; test-only passwords from env).
7. Docker artifacts (`docker-compose.yml`, `infra/docker/api.Dockerfile`, `supabase/config.toml`) authored but explicitly marked unverified on this machine.
8. Test infrastructure: Jest (unit + integration config with real DB/Redis/GoTrue), test DB reset helper, CI workflow file (lint, typecheck, unit, integration).
9. Flutter project bootstrap (`apps/mobile`): `flutter create` layout — **only executable where Flutter tooling exists**; meanwhile the full directory skeleton and README run-config are prepared, with the status reported honestly.

**Exit criteria**
- `pnpm infra:up` brings up Postgres 18 + PostGIS 3.6 + Redis 8 + GoTrue on localhost from a clean checkout (no root, no Docker).
- `pnpm db:migrate` applies extensions + Prisma migration cleanly; `pnpm db:seed` idempotent.
- `pnpm --filter api dev` starts; `/health/ready` returns 200 with DB+Redis+storage checks; `/docs` renders.
- Lint, typecheck, unit tests pass; one integration test touches Postgres, Redis and GoTrue.
- OpenAPI export + contract check run in CI pipeline script.

## Phase 2 — Authentication & profiles — **COMPLETE (awaiting approval)**

**Scope:** `/auth/*` proxy endpoints over GoTrue (register/login/logout/refresh/forgot/reset/verify-phone+confirm) with compensating provisioning; JWT guard (HS256 local / JWKS config), suspension handling; JIT provisioning; `users`, `profiles` modules; `GET/PATCH /profiles/me`, `GET /profiles/:id`; role transitions; RLS enabled + `authenticated`/`anon` policies for users/profiles; audit log base.

**Exit criteria:** register → login → refresh → logout journey works end-to-end against local GoTrue; suspended account blocked; RLS integration tests (anon sees nothing; authenticated sees only own row / public view); auth e2e tests; OpenAPI updated; Dart client regenerated (if Flutter tooling available; otherwise api-client regeneration deferred and flagged).

## Phase 3 — Property marketplace — **COMPLETE (awaiting approval)**

**Delivered:** listings CRUD + rentable units + moderation state machine + admin queue (approve/reject/archive/list) with audit logs; synchronous `sharp` WebP photo pipeline (3 variants, public file serving via local/Supabase storage drivers with HMAC-signed URLs for private buckets); search (`GET /search/listings` + `GET /listings` alias: FTS, trigram locality, PostGIS radius, filters, 5 keyset sorts, bounded query count); favorites (idempotent add/remove, cursor list, availability flags); privacy DTOs; RLS view rounding to 3 decimals + tests; 22-city seed data + demo listings across cities; unit + integration tests, OpenAPI refreshed. Deferred/flagged: BullMQ media worker (photo processing is synchronous in Phase 3), Dart api-client regeneration (no Flutter/Dart toolchain on this machine), Meilisearch (not needed yet).

**Scope:** listings CRUD + units + photo upload pipeline (validation, local storage driver, signed URLs, thumbnail worker with sharp), listing status machine + admin moderation endpoints (approve/reject/archive), search module (FTS + PostGIS + filters + keyset pagination + privacy rounding), favorites, saved search-ready DTOs, RLS for listings/favorites + storage buckets, seed cities/states master data + demo listings.

**Exit criteria:** integration tests for listing lifecycle, ownership (landlord cannot touch another's listing), upload validation, privacy DTO (no address_line/exact coords publicly), search filters/radius/sort/pagination correctness and query-count bounds, favorites idempotency. Admin moderation tested. OpenAPI + client regenerated.

## Phase 4 — Visits, inquiries & applications — **COMPLETE (awaiting approval)**

**Delivered:** visit request/list/detail/update/cancel with the full state machine (`accept`, `reject`, `reschedule`, `accept_reschedule`, `complete`, cancel) and `response_note`/`cancellation_reason` columns plus partial unique index `property_visits_open_slot_idx` (409 `DUPLICATE_VISIT`); applications create/list/detail/edit/start_review/accept/reject/withdraw with tenant-pending-only edits and duplicate prevention (partial unique index + pre-check, 409 `DUPLICATE_APPLICATION`); transactional accept with unit-row + application-row locks, overlap conflict check (409 `TENANCY_CONFLICT`), tenancy creation in `pending_agreement` snapshotting rent/deposit/maintenance/terms, and exclusion-constraint (`23P01`) backstop mapping; REST conversations/messages find-or-create, cursor history + `?after` resync, read receipts, unread counts and 160-char previews; notifications persistence (`NotificationsService.create` in caller transaction, in-app preference check); realtime publication hooks (`RealtimeService` publishes after commit to Redis channel `rentok:realtime:events`); BullMQ `expiry` queue scheduler (`expiry:applications` / `expire-applications` every 10 min) expiring overdue applications with audit logs; concurrency integration test (parallel accepts → exactly one winner, other 409 `TENANCY_CONFLICT`, non-overlap and DB-backstop asserts). Deferred/flagged: notification HTTP endpoints, Socket.IO gateways and FCM push land in Phase 6; chat attachments deferred (body-only messages); tenancy confirmation expiry job lands with Phase 5; Dart api-client regeneration deferred (no Flutter/Dart toolchain on this machine).

**Scope:** visits endpoints + state transitions + notifications; conversations/messages core (REST persistence + read receipts; Socket.IO lands in Phase 6, REST must stand alone now); applications endpoints incl. duplicate prevention (partial unique index), accept/reject/withdraw, accept transaction (unit lock, conflict check, tenancy creation with pending_agreement), 409 mapping of exclusion violations; realtime event publication hooks; concurrency integration test (parallel accepts → exactly one winner); expiry job (BullMQ).

**Exit criteria:** critical scenarios 1, 3, 5, 9 tested green; state machine tests for visits/applications; notifications rows created transactionally; audit logs verified.

## Phase 5 — Tenancy management — **COMPLETE (awaiting approval)**

**Delivered:** `GET /tenancies` (role/status filters, cursor), `GET /tenancies/:id` (participants or admin; exact address, counterpart/contact reveal, signed agreement URL TTL 300 s, rent-record summary), `PATCH /tenancies/:id` (`pending_agreement` terms edits with no-op short-circuit and confirmation reset on real changes; `active` end-date extension only; inclusive overlap pre-check + exclusion-constraint backstop → 409 `TENANCY_CONFLICT`), multipart `POST /tenancies/:id/confirm-terms` (dual confirmation activation, optional PDF with `%PDF-` magic check → 415/413, private `agreement-documents/{tenancyId}/{uuid}.pdf` storage with old-document cleanup, listing → `rented` once all active units are locked), `POST /tenancies/:id/terminate` (active or pending; reason 3–500 chars; listing release), `POST /tenancies/:id/complete` (`end_date = LEAST(today, planned end)`, or today when open-ended; listing release), confirmation-expiry service + BullMQ scheduler `expiry:tenancies` / `expire-tenancies` every 10 min (idempotent, audit `tenancy.expired`, listing release, both parties notified), audit actions (`tenancy.updated|terms_confirmed|agreement_uploaded|activated|terminated|completed|expired`), `tenancy_updated` notifications and realtime `tenancy:updated` hooks to both participants, `GET /admin/tenancies` read-only oversight, migration relaxing `tenancies_end_date_check` for completed early endings, RLS assertions for tenancies/rent_records, and a 15-test integration suite. Deferred/flagged: no e-sign provider (PDF upload is optional); `disputed` admin transitions and rent-record endpoints land in Phase 7; Dart api-client regeneration deferred (no Flutter/Dart toolchain on this machine).

**Scope:** tenancies GET/PATCH, confirm-terms (dual confirmation, terms change resets confirmations), agreement upload to private bucket + signed URLs, activation transaction (exclusion constraint backstop, listing/unit state), terminate/complete, tenancy detail privacy rules (exact address reveal, contact reveal), confirmation-expiry job, rent-history read endpoints later in Phase 7, RLS for tenancies + storage policies, admin tenancy oversight.

**Exit criteria:** critical scenario 4 (document access) tested; dual-confirmation gating tested; conflicting activation concurrency retested at tenancy layer; lifecycle e2e test; audit log of term changes.

## Phase 6 — Messaging, realtime & notifications — **COMPLETE (awaiting approval)**

**Delivered:** notification REST API (`GET /notifications` cursor + unread + `after` resync, unread count, mark-read/read-all, preference defaults + validated partial PATCH, device-token upsert/delete), post-commit `NotificationsService.deliver` wired into all notification producers, BullMQ `push` queue with FCM HTTP v1 + log drivers, preference re-check and invalid-token cleanup, socket JWT handshake auth with suspension rejection, `/chat`, `/applications` and `/notifications` Socket.IO namespaces with DB-backed conversation/typing authorization, Redis adapter + `RealtimeBridgeService` channel fan-out, reconnect/REST resync support, and notification/realtime integration + push unit tests. Deferred/flagged: FCM cloud delivery not exercised locally; Dart client regeneration still unavailable.

**Scope:** Socket.IO gateways `/chat`, `/applications`, `/notifications` with JWT handshake, Redis adapter, server-side room authorization, typing indicators, read receipt broadcast, reconnect resync support, persistence-before-broadcast; notifications module (list, read, read-all, unread count, preferences, device tokens), FCM driver (prod) + log driver (dev) through BullMQ `push` queue; report endpoints (create/list own) since they depend on notifications little — moved to Phase 7 per spec.

**Exit criteria:** critical scenario 10 + unauthorized conversation history tested; multi-client integration test (two socket clients, third unauthorized client rejected); reconnect test (missed events recovered via REST); push driver unit test.

## Phase 7 — Rent records, trust & moderation — IN PROGRESS

**Delivered (2026-12-30):** Phase 7 migration (`20261230000000_phase7_verification_and_disputes`); rent-records state machine/endpoints with private receipts, disclaimer, notifications, realtime, audit and unit tests; reviews create/listing/user listings with eligibility/duplicate rules; reports create/my/admin triage; admin users list/detail/suspend/reactivate/role (`POST`, `PATCH` alias), GoTrue logout on suspend, audit viewer, stats; verification upload/resubmit + private admin queue/review with 300 s signed URLs; admin tenancy dispute/resolve transitions with overlap/listing-release rules; maintenance BullMQ `maintenance:tidy`/`tidy-up` deleting only read notifications older than 90 days; docs/API contract alignment and progress/handoff updates. Remaining: Phase 7 integration/RLS tests, full lint/OpenAPI/build verification and completion report.

**Scope:** rent-records endpoints (create with optional receipt upload, list, get, acknowledge, dispute, correct) with state machine + role rules; disclaimer copy enforced in DTO/docs; reviews (create with eligibility rules, listing/user review lists); reports (create, admin queue/update); admin users management (suspend/reactivate/role change), verification queue + private document upload/review; audit-log viewer; stats; `admin` module guards + tests; `maintenance` jobs tidy-up.

**Exit criteria:** critical scenarios 6, 7, 8 tested; review eligibility tests; admin authorization tests (non-admin gets 403, admin mutations audited); signed URL expiry tests; state machine tests for every rent-record transition.

## Phase 8 — Flutter application completion

**Scope:** design system implementation + component tests; router/shells (compact/medium/expanded, tenant/landlord mode switch, deep links); auth flows; home, search, filters, map view (with graceful no-API-key fallback), listing detail + gallery, landlord profile, favorites; visit flows; application form/tracking/review; tenancy details + confirmations + agreement upload; rent history UI incl. disclaimer; chat with Socket.IO + reconnection UI; tenant dashboard; landlord dashboard, property wizard, property management; notifications + preferences; profile/settings; admin area; offline/error/empty states; accessibility pass; generated Dart client wired via `packages/api-client`. Required build targets: **Android, iOS and Web** (`flutter create --platforms=android,ios,web,...`), with platform configs (CORS, `--dart-define` API/WS URLs, HTTPS-only web APIs, secure storage per platform).

**Exit criteria:** unit + widget tests for reducers/providers/key widgets; widget-based responsive layout tests at 360×800, 800×1280, 1440×900; navigation tests; API integration tests against running local API where Flutter tooling available; Android/iOS/Web build and run instructions verified where toolchains exist. Device/store builds (APK/AAB, IPA, web bundle) require external toolchains and accounts — status reported honestly, artifacts not claimed on this machine.

## Phase 9 — Hardening & release

**Scope:** security audit against §12 checklist + IDOR sweep; rate-limit verification; performance benchmark (seed 10k listings; measure search/detail p95 vs targets; EXPLAIN ANALYZE hot queries; fix N+1/index gaps); responsive verification on target sizes; error monitoring wiring (Sentry env-gated, PII scrubbing test); backup/restore runbook + tested dump/restore; release configuration docs (Android signing, desktop packaging prerequisites, env matrix); final runbook.

**Exit criteria:** security checklist all green or documented exceptions; benchmark numbers recorded; backup restore executed once; release documentation complete; known issues list explicit.

## Cross-phase verification policy

- Backend: runnable and tested on this machine (Node, Postgres/PostGIS, Redis, GoTrue are available natively).
- Flutter: analysis/tests depend on the Windows-side SDK option (see local-dev-environment.md). If declined, Flutter phases deliver code + tests unexecuted here, clearly reported as unverified until run on a Flutter-capable machine.
- Docker/Supabase CLI configs: authored, not executable here; marked "unverified on this machine" in reports.
- No phase report claims a test passed unless it was executed in that phase.

## Immediate next step (on approval)

Execute **Phase 1** in the order: repo/workspace scaffold → native infra scripts (get Postgres+PostGIS+Redis+GoTrue running and proven first — it is the riskiest foundation) → NestJS skeleton with health/config/logging → Prisma schema + initial migration + raw SQL addenda → seed skeleton → tests/CI → report.
