# Rentok

**India-first long-term room & flat rental marketplace.** Tenants discover homes, contact landlords, schedule visits, apply for rentals and manage tenancies. Rent is paid directly between tenant and landlord — Rentok keeps optional rent records and **never collects rent, holds deposits, transfers funds or verifies bank payments**.

> **Status:** Phase 6 — messaging, realtime & notifications is complete (awaiting approval). Phases 0–6 are implemented and verified on the local backend stack. Phase 7 (rent records, trust & moderation) is next.
> See [PROGRESS.md](PROGRESS.md) for the phase-wise done/remaining checklist and [HANDOFF.md](HANDOFF.md) for the full change log, architecture notes and continuation guide.

## Table of contents

- [What is implemented](#what-is-implemented)
- [Not yet implemented](#not-yet-implemented)
- [Tech stack](#tech-stack)
- [Architecture at a glance](#architecture-at-a-glance)
- [Repository layout](#repository-layout)
- [Quick start (native, rootless — verified)](#quick-start-native-rootless--verified)
- [Local endpoints & demo accounts](#local-endpoints--demo-accounts)
- [Environment configuration](#environment-configuration)
- [Testing & verification](#testing--verification)
- [API & contracts](#api--contracts)
- [Documentation](#documentation)
- [Development workflow](#development-workflow)
- [Core rules (non-negotiable)](#core-rules-non-negotiable)

## What is implemented

| Area | Delivered |
|---|---|
| **Foundation** | pnpm + Turborepo monorepo (`apps/api`, `packages/*`); NestJS 11 scaffold with zod-validated env, Pino structured logging + request IDs, response envelope, error filter, validation pipe, Helmet, CORS, throttler, health checks, Swagger UI at `/docs`; native rootless local infra scripts for PostgreSQL 18 + PostGIS 3.6, Redis 8 and GoTrue v2.200.0; Prisma schema, migrations, extensions/RLS/storage SQL; idempotent seed (demo accounts, 22 Indian cities, 24 demo listings); Jest unit + integration harness; GitHub Actions CI workflow file. |
| **Auth & profiles** | `/auth/*` proxy over GoTrue (`register`, `login`, `logout`, `refresh`, `forgot-password`, `reset-password`, `verify-phone`, `verify-phone/confirm`) with compensating provisioning; JWT guard (HS256 locally, JWKS configurable) + suspension/deleted checks + JIT provisioning; `GET/PATCH /profiles/me`, `GET /profiles/:id`; role transitions; RLS for `users`/`profiles` + `public_profiles` view; audit log base. |
| **Marketplace** | Listings CRUD + rentable units; moderation state machine and admin queue (`submit`, `approve`, `reject`, `pause`, `resume`, `archive`) with commercial-edit re-review; synchronous `sharp` photo pipeline (full/medium/thumb WebP, magic-byte sniffing, 15-photo limit); public and HMAC-signed private file serving (local driver + Supabase driver); search with FTS, trigram locality matching, PostGIS radius, filters, 5 keyset sorts and bounded query counts; favorites; privacy-safe public DTOs (rounded coordinates, no exact address); RLS views. |
| **Visits, applications & messaging** | Visit request lifecycle with full state machine and reasons; rental applications with tenant-pending-only edits, duplicate prevention, `start_review`, transactional accept creating a `pending_agreement` tenancy (unit/application row locks, overlap check, `23P01` exclusion-constraint backstop → 409 `TENANCY_CONFLICT`); REST conversations & messages with find-or-create, cursor history, `?after` resync, read receipts and unread counts; transactional notification persistence (preference-gated in-app); realtime event hooks published after commit to Redis (`rentok:realtime:events`); BullMQ expiry scheduler for overdue applications. |
| **Tenancies (Phase 5)** | `GET /tenancies` (role/status filters, cursor, privacy-safe list DTO); `GET /tenancies/:id` (participants + admin; exact address, contact reveal, 300 s signed agreement URL, rent-record summary); `PATCH /tenancies/:id` (pending terms edits with no-op short-circuit + confirmation reset; active end-date extension only; overlap pre-check + DB backstop); `POST /tenancies/:id/confirm-terms` (dual confirmation activation, optional PDF upload with `%PDF-`/15 MB validation, private `agreement-documents` storage + old-document cleanup, listing → `rented`); `POST /tenancies/:id/terminate`; `POST /tenancies/:id/complete`; confirmation-expiry scheduler `expiry:tenancies` / `expire-tenancies` (every 10 min, idempotent); `GET /admin/tenancies`; audit/notification/realtime hooks. |
| **Messaging, realtime & notifications (Phase 6)** | Notification REST API (cursor list with unread filter + `after` resync, unread count, mark-read/read-all, validated per-type preferences, owner-scoped device tokens); post-commit `NotificationsService.deliver` wired into all producers; BullMQ `push` queue with FCM HTTP v1 + log fallback drivers, preference re-check and invalid-token cleanup; authenticated Socket.IO namespaces `/chat`, `/applications`, `/notifications` with JWT/suspension handshake checks, DB-authorized conversation joins/typing, Redis adapter + validated bridge fan-out, reconnect/REST resync support; notification/realtime integration + push unit tests. |
| **Verification** | Typecheck + full lint clean; 24 unit suites / 142 tests; 10 integration suites / 131 tests against real Postgres/PostGIS, Redis and GoTrue; OpenAPI export + contract check; compiled API smoke test (health, routes, push worker, realtime bridge, schedulers, auth guard). |

## Not yet implemented

- **Phase 7:** Rent-record endpoints (bookkeeping only), reviews, reports, admin users management, verification queue + private document upload, admin reports queue, audit-log viewer, stats, admin `disputed` tenancy transitions, maintenance jobs.
- **Phase 8:** Full Flutter application targeting **Android, iOS and Web** (currently only a directory skeleton; Flutter SDK is not available in this WSL distro) and generated Dart API client (`packages/api-client`). Platform setup requirements: Android Studio/Android SDK, Xcode on macOS for iOS, Chrome/static hosting for Flutter web.
- **Phase 9:** Security audit, rate-limit verification, 10k-listing performance benchmark, Sentry wiring, backup/restore test, release configuration.
- **Local-only gaps:** Docker/Supabase CLI stack artifacts are authored but unverified here (no Docker/sudo); FCM, SMS OTP, Sentry and hosted Supabase cannot be exercised locally.

## Tech stack

| Layer | Technology |
|---|---|
| API | NestJS 11 (TypeScript, REST `/api/v1`, Swagger/OpenAPI 3.1), Prisma 6, class-validator DTOs |
| Database | PostgreSQL 18 + PostGIS 3.6 (Supabase Postgres in production; portable local Postgres for dev), RLS policies, exclusion constraints |
| Auth | Supabase Auth / GoTrue v2.200.0 (JWT verified by NestJS: HS256 local, JWKS hosted) |
| Cache & queues | Redis 8, BullMQ 6 (`expiry` queue with repeating schedulers, `push` queue), Socket.IO Redis adapter |
| Storage | Local disk driver with HMAC-signed URLs (dev); Supabase Storage driver (production) |
| Realtime | Socket.IO gateways `/chat`, `/applications`, `/notifications` + `@socket.io/redis-adapter` + Redis bridge pub/sub; JWT/suspension handshake auth |
| Push & monitoring | BullMQ `push` worker with FCM HTTP v1 (RS256 service account) or log driver fallback, Pino structured logs + request IDs, Sentry env-gated (Phase 9) |
| Mobile / desktop | Flutter (Material 3, Riverpod, GoRouter, Dio, Freezed) — Phase 8; generated Dart client from OpenAPI |
| Tooling | pnpm workspaces, Turborepo, ESLint (type-checked) + Prettier, Jest + Supertest, native rootless infra scripts |

## Architecture at a glance

- **Modular monolith** NestJS API exposing `/api/v1`; Swagger at `/docs`; health at `/health/live` and `/health/ready`.
- **Server-side authority:** roles are loaded from the database on every request (never trusted from JWT claims or payloads); ownership/participation checks live in services; non-participants receive `404` to avoid existence leaks.
- **Defense in depth:** PostgreSQL RLS and storage policies protect direct Supabase client access, while the NestJS API (owner role `rentok_api`) remains the only write path.
- **Money & time:** all money is stored as integer paise (`*_paise` fields); timestamps are UTC; date-only fields are `YYYY-MM-DD` (`@db.Date`).
- **Privacy:** public listing payloads expose 3-decimal-rounded coordinates and no `address_line`; exact address, contact details and private documents are revealed only to participants (and admins for oversight) through tenancy/application detail with signed URLs.
- **Transactions & consistency:** multi-row mutations run in Prisma transactions with deterministic lock order (`unit → tenancy → listing`); tenancy overlap is enforced by the `tenancies_unit_no_overlap` exclusion constraint as a DB backstop; audit rows are written in the same transaction.
- **Persist before broadcast:** notifications are persisted in the caller's transaction; realtime events publish to Redis `rentok:realtime:events` after commit and authenticated Socket.IO gateways fan out to authorized rooms with `.local` adapter delivery (best-effort, skipped during OpenAPI export).
- **Background jobs:** in-process BullMQ workers (disabled in tests/OpenAPI export): `expiry` schedulers every 10 minutes (`expiry:applications`, `expiry:tenancies`) and `push` dispatch with preference re-check and invalid-token cleanup.

```
Flutter app (Phase 8) ──HTTP/WS──▶ NestJS API /api/v1 ──▶ PostgreSQL 18 + PostGIS
                                        │                 (Prisma, RLS, constraints)
                                        ├──▶ Redis 8 (throttler, queues, realtime pub/sub)
                                        ├──▶ GoTrue (Supabase Auth)
                                        ├──▶ Storage (local disk dev / Supabase prod)
                                        └──▶ FCM / Sentry (production; stubbed locally)
```

## Repository layout

```
rentok/
├── apps/
│   ├── api/                    # NestJS API
│   │   ├── prisma/             # schema.prisma, migrations, seed.ts, city data
│   │   ├── src/                # modules: auth, users, profiles, listings, search,
│   │   │                       # visits, applications, tenancies, conversations,
│   │   │                       # favorites, notifications, realtime, jobs, admin,
│   │   │                       # audit, storage, health, common
│   │   ├── test/               # integration suites (*.int-spec.ts) + setup-env.ts
│   │   └── dist/               # build output (gitignored)
│   └── mobile/                 # Flutter app skeleton (Phase 8; flutter create pending)
├── packages/
│   ├── api-contracts/          # OpenAPI artifact: openapi.json (generated, do not hand-edit)
│   └── config/                 # shared ESLint + TypeScript base configs
├── supabase/
│   ├── migrations/             # 0000_extensions.sql, 0001_rls.sql, 0002_storage.sql
│   ├── config.toml
│   └── seed.sql
├── infra/
│   ├── scripts/                # native rootless infra, DB pipeline, tests, OpenAPI checks
│   └── docker/                 # Dockerfile + initdb (authored, unverified here)
├── docs/                       # requirements, architecture, database, API, design, runbook, roadmap
├── docker-compose.yml          # standard Docker stack (authored, unverified here)
├── README.md                   # this file
├── PROGRESS.md                 # phase-wise done / remaining checklist
└── HANDOFF.md                  # change log + continuation guide for a new agent
```

## Quick start (native, rootless — verified)

**Prerequisites:** Node.js ≥ 22.12 (verified on 22.14.0), pnpm 10.34.10, plus `python3`, `curl`, `tar`, `xz`, `apt-get download` and `dpkg-deb` for the rootless binary extraction. Docker is optional (see `docs/runbook.md` §9) and unverified on the primary dev machine.

```bash
pnpm install                 # workspace deps + Prisma client (postinstall)
pnpm infra:up                # Postgres 18 + PostGIS 3.6, Redis 8, GoTrue (downloads binaries on first run)
pnpm db:migrate              # 0000_extensions.sql -> Prisma migrations -> 0001_rls.sql
pnpm db:seed                 # demo accounts + 24 demo listings (idempotent)
pnpm api:dev                 # http://localhost:3000 (Swagger UI at /docs)
```

Verify the API:

```bash
curl http://localhost:3000/health/live
curl http://localhost:3000/health/ready   # 200 when database + redis + storage are healthy
pnpm infra:status
```

`pnpm infra:up` creates `.env` from `.env.example` on first run. Runtime state lives outside the repo in `~/.local/share/rentok`; portable binaries and caches live in the gitignored `.local-infra/`.

## Local endpoints & demo accounts

| Service | Address | Credentials |
|---|---|---|
| PostgreSQL 18 + PostGIS 3.6 | `127.0.0.1:54322` | app role `rentok_api` / `rentok_dev_password`; superuser `postgres` (trust, localhost only) |
| Redis 8 | `127.0.0.1:6379` | none (localhost) |
| Supabase Auth (GoTrue v2.200.0) | `http://127.0.0.1:9999` | HS256 secret = `SUPABASE_JWT_SECRET` in `.env` |
| API | `http://localhost:3000` | Swagger UI `/docs`, OpenAPI JSON `/docs/openapi.json` |

Databases: `rentok` (dev) and `rentok_test` (disposable, rebuilt by integration tests).

Demo accounts (dev/test only, from `.env` `SEED_*`):

| Role | Email | Password |
|---|---|---|
| admin | `admin@rentok.local` | `RentokDemo!Admin1` |
| landlord | `landlord@rentok.local` | `RentokDemo!Landlord1` |
| tenant | `tenant@rentok.local` | `RentokDemo!Tenant1` |
| both | `both@rentok.local` | `RentokDemo!Both1` |

Full command reference and troubleshooting: [docs/runbook.md](docs/runbook.md).

## Environment configuration

Copy `.env.example` to `.env` (done automatically by `pnpm infra:up`). **`.env` is gitignored and must never be committed**; `.env.example` contains dev-only local defaults and no production secrets.

| Group | Variables |
|---|---|
| Runtime | `NODE_ENV`, `API_PORT`, `CORS_ORIGINS`, `LOG_LEVEL`, `LOG_PRETTY` |
| Database | `DATABASE_URL`, `TEST_DATABASE_URL`, `POSTGRES_SUPERUSER_URL`, `DIRECT_DATABASE_URL` |
| Redis | `REDIS_URL` |
| Auth | `SUPABASE_AUTH_URL`, `SUPABASE_JWT_SECRET`, `SUPABASE_JWT_ISSUER`, `SUPABASE_JWT_AUDIENCE`, `SUPABASE_JWKS_URL` (hosted), `SUPABASE_SERVICE_ROLE_KEY` / `SUPABASE_ANON_KEY` (hosted) |
| Storage | `STORAGE_DRIVER=local\|supabase`, `STORAGE_LOCAL_DIR`, `STORAGE_SIGNING_SECRET`, `STORAGE_PUBLIC_BASE_URL`, `SUPABASE_URL` (hosted) |
| Integrations | `SENTRY_DSN`, `FCM_SERVICE_ACCOUNT_JSON` (empty locally) |
| Seed | `SEED_ADMIN_*`, `SEED_LANDLORD_*`, `SEED_TENANT_*`, `SEED_BOTH_*` |
| Business rules | `APPLICATION_VALIDITY_DAYS` (default 14), `TENANCY_CONFIRMATION_TTL_DAYS` (default 7, range 1–90) |

## Testing & verification

```bash
pnpm lint                 # ESLint (type-checked) across the workspace
pnpm typecheck            # TypeScript strict check
pnpm test                 # unit tests (no infrastructure needed)
pnpm test:integration     # rebuilds rentok_test (extensions -> migrations -> RLS), runs *.int-spec.ts
pnpm openapi:export       # regenerate packages/api-contracts/openapi.json
pnpm openapi:check        # fail if the committed OpenAPI artifact is stale
pnpm build                # nest build (api)
```

Integration tests run against real Postgres/PostGIS, Redis and GoTrue (see `apps/api/test/*.int-spec.ts`). Latest verified baseline (2026-12-29):

- TypeScript strict check: clean
- ESLint: clean
- Unit tests: **21 suites / 126 tests passed**
- Integration tests: **8 suites / 115 tests passed**
- OpenAPI export + check: up to date
- `nest build` + compiled API smoke test: `/health/ready` 200, all routes mapped, expiry schedulers scheduled, unauthenticated `/api/v1/tenancies` → 401

> **Primary dev machine note:** the repo lives on OneDrive/drvfs under WSL2, so metadata-heavy tools are slow (Prisma/Jest can take minutes). `docs/runbook.md` §8 documents direct-node command workarounds and timeout expectations.

## API & contracts

- Base path: `/api/v1`; Swagger UI at `/docs`; OpenAPI artifact at `packages/api-contracts/openapi.json` (generated — never edit by hand).
- Success envelope: `{ "data": ..., "meta": ... }`; error envelope: `{ "error": { "code", "message", "details" } }`.
- Pagination is cursor-only (`?limit=` default 20/max 50, `?cursor=` opaque base64url).
- Full endpoint contract: [docs/api/specification.md](docs/api/specification.md). The human-readable spec is updated alongside code; the generated OpenAPI file is authoritative for field-level schemas.
- The Dart client (`packages/api-client`) will be generated from the OpenAPI artifact once Flutter/Dart tooling is available (deferred).

## Documentation

- [PROGRESS.md](PROGRESS.md) — phase-wise, stepwise status (done vs remaining)
- [HANDOFF.md](HANDOFF.md) — change log, architecture notes, gotchas and continuation guide
- [docs/runbook.md](docs/runbook.md) — setup, commands, migrations, storage, jobs, troubleshooting
- [docs/roadmap.md](docs/roadmap.md) — delivery roadmap and phase exit criteria
- [docs/product/requirements.md](docs/product/requirements.md) — product requirements
- [docs/architecture/overview.md](docs/architecture/overview.md) — architecture overview
- [docs/architecture/local-dev-environment.md](docs/architecture/local-dev-environment.md) — machine constraints and local strategy
- [docs/database/er-diagram.md](docs/database/er-diagram.md) — schema, constraints, RLS matrix
- [docs/api/specification.md](docs/api/specification.md) — API contract
- [docs/design/design-system.md](docs/design/design-system.md) — design system + UI/UX plan

## Development workflow

- **Small commits, frequent pushes:** commit each self-contained unit of work (module, DTO, service method, test, doc update) with Conventional Commits and push `main` to `origin` after each crucial work chunk.
- **Keep the trackers current:** after each work chunk update [PROGRESS.md](PROGRESS.md) (step status) and [HANDOFF.md](HANDOFF.md) (change log + handoff context).
- **Contract + docs in the same change:** when API/realtime/storage behavior changes, regenerate OpenAPI (`pnpm openapi:export`) and update the relevant docs (`docs/api/specification.md`, `docs/runbook.md`, `docs/database/er-diagram.md`, architecture overview) plus `check-openapi.sh`.
- **Migrations:** never edit an applied migration; add a new Prisma migration under `apps/api/prisma/migrations/` for schema changes and raw SQL addenda where Prisma cannot express them (runbook §4).
- **No secrets in the repo:** never commit `.env`, credentials, tokens or private keys; `.env.example` is the only tracked env file.
- **Phase reporting:** each phase ends with a completion report (Implemented / Files / Architecture / Database / Testing / Current status / Known issues / Next phase) and waits for approval before the next phase.

## Core rules (non-negotiable)

- Rentok **never collects rent, holds deposits, transfers funds or verifies bank payments**. No payment/escrow code exists or will be added; rent records are user statements only.
- Authorization is enforced server-side for every query; client-side checks and JWT role claims are never trusted.
- Exact residential addresses and private documents are never exposed publicly; signed URLs are short-lived and issued only after participation checks.
- Monetary values are stored as integer paise; backend timestamps are UTC; date-only values are `YYYY-MM-DD`; display uses IST.
- Every feature ships with backend, database, validation, authorization, tests and docs.
