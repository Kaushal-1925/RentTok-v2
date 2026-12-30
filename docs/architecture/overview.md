# Rentok — Architecture Overview (Phase 0)

## 1. System context

```mermaid
flowchart LR
  subgraph Client["Flutter app (Android, tablets, Windows/macOS/Linux desktop)"]
    UI[Features: auth, discovery, listings, visits,<br/>applications, tenancies, chat, rent records,<br/>landlord, admin]
    APICL[Dio client - packages/api-client<br/>generated from OpenAPI]
    SOCK[Socket.IO client]
  end

  subgraph API["NestJS API (modular monolith, /api/v1)"]
    AUTHM[Auth module<br/>GoTrue proxy + JWT guard]
    BIZ[Marketplace modules<br/>listings, search, visits, applications,<br/>tenancies, rent-records, chat, favorites,<br/>reviews, notifications, reports, admin]
    GATE[Socket.IO gateways<br/>/chat /applications /notifications]
    JOBS[BullMQ workers<br/>push, media, expiry jobs]
  end

  subgraph Infra["Data & infrastructure"]
    PG[(PostgreSQL 18 + PostGIS<br/>Prisma-managed schema, RLS policies)]
    RD[(Redis<br/>cache, queues, socket adapter)]
    ST[(Object storage<br/>local disk dev / Supabase Storage prod)]
    GT[Supabase Auth - GoTrue<br/>identity provider]
  end

  EXT[FCM · SMS provider · Sentry<br/>production only, stubbed locally]

  UI --> APICL --> API
  UI --> SOCK --> GATE
  AUTHM --> GT
  API --> PG
  API --> RD
  API --> ST
  GATE --> RD
  JOBS --> RD
  JOBS --> PG
  BIZ --> EXT
```

## 2. Design principles

1. **One client, one API.** Flutter talks only to NestJS (`/api/v1`) and to Socket.IO for realtime. No direct PostgREST business access. The OpenAPI spec is the single contract; the Dart client is generated.
2. **Supabase Auth is the identity provider, not the business brain.** GoTrue owns credentials, sessions, password reset and token issuance. NestJS proxies `/auth/*`, provisions `users`/`profiles`, validates every JWT and enforces authorization.
3. **Server-side authority.** Every query filters by caller ownership/participation. Roles come from the database, never from client payloads or JWT claims.
4. **Defense in depth.** PostgreSQL RLS and storage policies protect any direct `authenticated`/`anon` access path (PostgREST, storage) even though NestJS uses a service role.
5. **Money never processed.** No payout/payment-gateway code exists anywhere. Rent records are user statements with explicit states and disclaimers.
6. **Persist before broadcast.** Realtime events are emitted only after the DB transaction commits; clients resync missed events from REST.
7. **Truthful verification.** Tests and docs report what actually ran on this machine; unavailable toolchains are flagged, not faked.

## 3. Monorepo components

| Path | Responsibility |
|---|---|
| `apps/api` | NestJS API. Modules: `auth, users, profiles, listings, search, visits, applications, tenancies, conversations, messages, rent-records, favorites, reviews, notifications, reports, admin, common`. Prisma schema + migrations in `apps/api/prisma`. |
| `apps/mobile` | Flutter app (independent Dart package; path-depends on `packages/api-client`). Feature-based `lib/features/*`, `lib/core`, `lib/data`, `lib/domain`, `lib/shared`. |
| `packages/api-contracts` | OpenAPI 3.1 artifact (`openapi.json`) exported from NestJS Swagger at build time + contract diff check. |
| `packages/api-client` | Dart package generated from `openapi.json` (Dio-based), committed, CI verifies regeneration is clean. |
| `packages/config` | Shared TS/ESLint/Prettier presets for JS packages. |
| `supabase` | `config.toml`, extensions bootstrap SQL, RLS + storage policy SQL, `seed.sql` (extension bootstrap only; app seeding is script-driven because GoTrue users must exist first). |
| `infra/docker` | Dockerfiles, docker-compose for the standard (Docker-capable) local stack. |
| `infra/scripts` | Native no-root dev stack scripts for this machine (see local-dev-environment.md), test helpers, checks. |
| `docs` | This documentation set + runbook. |

JS workspace: `pnpm` + Turborepo (`turbo.json`) for `apps/api` and `packages/*` only. Flutter is not part of pnpm.

## 4. Backend request pipeline

1. **Bootstrap** (`main.ts`): Helmet security headers, strict CORS allowlist from env, body size limits, `/api/v1` global prefix, Swagger at `/docs`, Pino logger, graceful shutdown.
2. **Correlation ID middleware**: accepts/creates `x-request-id`, attaches child logger, echoes response header.
3. **Rate limiting**: `@nestjs/throttler` with Redis storage; stricter buckets for `/auth/*` and upload endpoints.
4. **Auth guard**: extracts `Authorization: Bearer`, verifies Supabase JWT (HS256 shared secret locally, JWKS asymmetric keys for hosted Supabase — config-driven), loads `users` row by `auth_user_id`, rejects suspended/deleted accounts, attaches `{userId, authUserId, role}` to request.
5. **Validation**: global `ValidationPipe` (`whitelist`, `forbidNonWhitelisted`, `transform`) with class-validator DTOs. Query params parsed into typed filter DTOs.
6. **Interceptors/filters**: response envelope `{ data, meta }`; global exception filter mapping domain errors → `{ error: { code, message, details } }` with sanitized messages (no stack traces or internal details to clients in production).
7. **Services** own business logic and transactions (`prisma.$transaction`), write `audit_logs` for sensitive mutations, then emit realtime events via the event bus (Redis pub/sub → gateways).
8. **Repositories**: Prisma client is used inside services; complex spatial/FTS queries use parameterized `$queryRaw` (Prisma.sql) only.

Cross-cutting modules in `common/`: config (zod-validated env), prisma, redis, logger, guards, decorators (`@CurrentUser`, `@Roles`, `@Public`), interceptors, filters, pagination helpers (opaque cursor encode/decode), storage abstraction, events.

## 5. Authentication & session architecture

```mermaid
sequenceDiagram
  participant F as Flutter app
  participant N as NestJS /auth
  participant G as GoTrue (Supabase Auth)
  participant D as PostgreSQL (app tables)

  F->>N: POST /auth/register (email, password, phone, role, profile)
  N->>G: signup via GoTrue API
  G-->>N: auth user + session tokens
  N->>D: TX create users + profiles (auth_user_id)
  N-->>F: session (access, refresh, expires_at)
  F->>F: store session in secure storage
  F->>N: GET /profiles/me (Bearer access_token)
  N->>N: verify JWT signature/exp/aud → load users row
  N-->>F: profile
```

- **Endpoints:** `POST /auth/register`, `/auth/login`, `/auth/logout`, `/auth/refresh`, `/auth/forgot-password`, `/auth/reset-password`, `/auth/verify-phone` (request OTP) and `/auth/verify-phone/confirm` (confirm OTP). All proxy to GoTrue so Flutter has a single API client and never holds the service role key. Flutter stores only the user-level session tokens in `flutter_secure_storage`.
- **Compensation:** if app-row provisioning fails after GoTrue user creation, NestJS deletes the GoTrue user (admin API) and returns an error — no orphaned identities.
- **JIT provisioning:** any authenticated Supabase JWT without a `users` row is provisioned on first authorized call (covers recovery flows); reserved for `role` default `tenant`.
- **Phone:** stored E.164 (`+91XXXXXXXXXX`). Local dev uses GoTrue test-OTP/autoconfirm mode; production requires an SMS provider (documented, not built).
- **Roles:** `users.role ∈ {tenant, landlord, both, admin}` managed via `PATCH /profiles/me` transitions (`tenant → both`, `landlord → both`) and admin actions. Admin role is never self-assignable.
- **Suspension:** `account_status=suspended` blocks login proxying and all authenticated requests (`403 ACCOUNT_SUSPENDED`).

### 5.1 Database roles & RLS

| Role | Used by | Rights |
|---|---|---|
| `rentok_api` | NestJS (Prisma) | Owns schema objects; full DML. Authorization enforced in services. |
| `authenticated` | Direct Supabase clients w/ user JWT (defense-in-depth, storage) | RLS-scoped: `SELECT` on own `users/profiles`, own `applications/visits/tenancies/rent_records/conversations/messages/favorites/notifications/reports`, own `rentable_units` via participation; public active-listing data only through a curated view exposing non-private columns. No write policies — all writes go through NestJS. |
| `anon` | Unauthenticated direct access | No table access at all. Storage: read-only on public buckets (`listing-photos`, `avatars`). |
| Storage objects | | Private buckets (`chat-attachments`, `agreement-documents`, `rent-receipts`, `verification-documents`): no `anon`/`authenticated` policies; access only via short-lived signed URLs issued by NestJS after participation checks (local driver implements HMAC-signed URLs identically). |

RLS integration tests run as `authenticated`/`anon` roles to prove policies (see roadmap Phase 2/3/5).

## 6. Storage design

Abstract `StorageService` with two drivers: `local` (dev; files under `.data/storage`, signed URLs via HMAC token with expiry) and `supabase` (prod; service-role uploads, `createSignedUrl` for private buckets, public URLs only for public buckets). Buckets:

| Bucket | Visibility | Path convention | Access |
|---|---|---|---|
| `listing-photos` | public | `{listingId}/{photoId}.webp` (+ `_thumb`, `_medium`) | anyone |
| `avatars` | public | `{userId}/avatar.webp` | anyone |
| `chat-attachments` | private | `{conversationId}/{messageId}/{file}` | conversation participants via signed URL |
| `agreement-documents` | private | `{tenancyId}/{docId}.pdf` | tenancy parties via signed URL |
| `rent-receipts` | private | `{tenancyId}/{recordId}/{file}` | tenancy parties via signed URL |
| `verification-documents` | private | `{userId}/{uuid}.{pdf\|jpg\|png}` | owner upload via `POST /profiles/me/verification`; admin review via 300 s signed URL |

Uploads go through NestJS multipart endpoints: mime sniffing (magic bytes), allowlist (jpeg/png/webp for images; pdf for documents), size limits (images 10 MB, docs 15 MB), random object names. **Phase 3 (implemented):** listing photos are processed synchronously inside the request with `sharp` into three WebP variants (full ≤1600w, medium ≤800w, thumb ≤400w) and stored at `listing-photos/{listingId}/{photoId}[_medium|_thumb].webp`; the upload endpoint is rate limited (20/min per user/IP). Public objects are served by `GET /api/v1/files/public/:bucket/*path`; private objects via `GET /api/v1/files/signed/:bucket/*path?expires=&signature=` (local driver: HMAC-SHA256 signed URLs with expiry; Supabase driver: `createSignedUrl`). Moving image processing to the BullMQ `media` worker remains deferred (see roadmap) — current synchronous processing keeps the API simple for single-photo uploads and is acceptable at this stage. **Phase 5 (implemented):** tenancy agreement PDFs (optional, ≤ 15 MB, `%PDF-` magic check) are uploaded via `POST /tenancies/:id/confirm-terms` and stored at `agreement-documents/{tenancyId}/{uuid}.pdf`; tenancy detail returns a 300 s signed URL to participants/admins only, and replaced documents are removed after commit.

## 7. Search design

- **Full-text:** generated `tsvector` column on `listings` (title A, locality/city B, description C) with GIN index; query via `websearch_to_tsquery('simple', ...)` (language-agnostic config) combined with trigram index (`pg_trgm`) for locality/autocomplete.
- **Spatial:** `location geography(Point,4326)` + GIST index; `ST_DWithin(location, ST_MakePoint(:lng,:lat)::geography, :radius_m)`.
- **Filters:** city, locality, postal_code, property_type, monthly rent range, bedrooms, furnishing, amenities (array containment `@>` with GIN), available_from, tenant preference compatibility, sort (`relevance`, `newest`, `price_asc`, `price_desc`, `distance`).
- **Keyset pagination:** `(sort_key, id)` opaque cursor, never OFFSET.
- **Privacy:** search/detail responses carry rounded coordinates (3 decimals ≈ 110 m) and locality/landmark only; `address_line`, exact coordinates and PIN-level details are withheld until the caller is an accepted application/tenancy party.
- **Caching:** short-TTL Redis cache for filter-facet aggregates only; listing results not cached initially (correctness first). *Phase 3 status:* no search cache yet; `SearchService` runs one raw-SQL id query (`Prisma.sql`, keyset cursor per sort) plus a constant number of hydration queries (listings + relations, landlord rating summaries) — bounded query count is asserted by integration tests.
- **Meilisearch:** deliberately deferred. Trigger conditions documented: p95 search > 300 ms after index tuning, or typo-tolerant/geo-autocomplete product requirements. Interface isolated in `SearchService` so it can be swapped.

## 8. Realtime design

| Namespace | Rooms | Events |
|---|---|---|
| `/chat` | `conversation:{id}` (join authorized by participant check) | `message:new`, `message:read`, `typing:start`, `typing:stop` |
| `/applications` | `user:{userId}` (personal room, auto-joined after JWT auth) | `application:created`, `application:updated`, `visit:updated`, `tenancy:updated` |
| `/notifications` | `user:{userId}` | `notification:new` |

- Handshake auth: JWT in `auth.token`; invalid/expired tokens rejected; suspension checked. Room joins are always verified server-side against DB participation — a client can never subscribe to another user's room.
- Persist-then-broadcast: message/notification/application rows commit first, then the service publishes to a Redis channel; gateway emits to authorized rooms.
- Redis adapter enables horizontal scaling; `@socket.io/redis-adapter` pub/sub clients.
- Reconnect recovery: clients reconnect with backoff, re-join rooms, then resync via REST (`GET /conversations/:id/messages?after=<lastMessageId>`, `GET /notifications?after=...`, entity GETs). Message delivery is at-least-once; clients de-duplicate by message id.
- Typing indicators are ephemeral (not persisted). Read receipts: `POST /conversations/:id/read` updates `messages.read_at` for the reader's counterpart messages then emits `message:read`.
- Push: notification creation enqueues a BullMQ job; worker respects `notification_preferences` and sends via FCM driver (production) or logs (dev). Device tokens registered via `POST /notifications/device-tokens`.
- **Phase 6 status (implemented):** `RentokIoAdapter` installs `@socket.io/redis-adapter` with ioredis pub/sub clients and shared CORS configuration; `configureWebSockets(app)` is called from bootstrap/main and skipped during OpenAPI export. Authenticated `/chat`, `/applications` and `/notifications` gateways verify JWTs with the HTTP verifier, enforce DB account status (`ACCOUNT_SUSPENDED` for suspended users), auto-join `user:{userId}`, and authorize `/chat` conversation joins/typing against DB participation. `RealtimeBridgeService` validates and consumes Redis channel `rentok:realtime:events` and emits with `.local` to requested rooms so each API instance delivers once through the adapter; `RealtimeService` publishes after commit (best-effort, skipped during export). Message/notification persistence remains transactional before broadcast; reconnect = re-auth → rejoin → REST resync (`after` cursors).

## 9. Notifications

`notifications` row per in-app event (`type`, `title`, `body`, `payload` JSON with deep-link info), plus optional push. Types: `application_created`, `application_updated`, `visit_created`, `visit_updated`, `message_new` (pushed only when socket not connected — simplified: preference-gated push), `tenancy_updated`, `rent_record_updated`, `listing_moderated`, `report_updated`, `account_action`. Preferences: per-type `{in_app, push}` stored in `notification_preferences`; defaults all on except `message_new.push` (on). Read/unread via `read_at`; `read-all` bulk update. All queries scoped to `user_id = caller`. **Phase 6 status (implemented):** persistence remains inside caller transactions (`NotificationsService.create`, skipping when `in_app` is disabled). `NotificationsService.deliver` emits `notification:new` after commit and enqueues a BullMQ `push` job; the worker re-checks per-type `push` preference, sends via FCM HTTP v1 (`FCM_SERVICE_ACCOUNT_JSON`, RS256 OAuth token cache) or the log driver in dev, and removes invalid tokens scoped to the user. REST endpoints cover paginated list with `after` resync, unread count, mark-read/read-all, preference defaults/partial upsert with validation details, and owner-scoped device-token register/delete. Socket.IO `/notifications` fans out `notification:new` to the user's room.

## 10. Background jobs (BullMQ)

| Queue | Purpose |
|---|---|
| `media` | Listing photo resize + thumbnail/medium variants; orphan cleanup on failure |
| `push` | FCM dispatch with preference check, token cleanup on invalid registration |
| `expiry` | Expire stale `pending/under_review` applications; expire unconfirmed `pending_agreement` tenancies (release unit lock) — runs via repeating scheduler guarded by a Redis lock |
| `maintenance` | Read-notification retention tidy-up (`maintenance:tidy` / `tidy-up`, hourly; deletes only `read_at` rows older than 90 days) |

**Phase 4/5 status:** the `expiry` queue is implemented with BullMQ (`upsertJobScheduler`): scheduler `expiry:applications` enqueues job `expire-applications` every 10 minutes (flips overdue `pending|under_review` applications to `expired` via `ApplicationsExpiryService.expireOverdueApplications`, audit per application, idempotent), and Phase 5 adds scheduler `expiry:tenancies` enqueuing job `expire-tenancies` every 10 minutes (`TenanciesService.expireUnconfirmedTenancies` terminates unconfirmed `pending_agreement` tenancies after `TENANCY_CONFIRMATION_TTL_DAYS`, releases the listing, audits and notifies, idempotent). The worker runs in-process in the API; the schedulers are disabled when `NODE_ENV=test` or `RENTOK_EXPORT=1`, and Redis connection options are parsed from `REDIS_URL` (`redisConnectionFromUrl`). **Phase 6 status:** the `push` queue is implemented (`send-push` job, queue/worker disabled in tests and export; attempts 3 / exponential 5000 ms backoff; preference re-check, FCM HTTP v1 driver with `FCM_SERVICE_ACCOUNT_JSON` or log fallback, invalid-token cleanup scoped to user). **Phase 7 status:** the `maintenance` queue schedules `maintenance:tidy` → `tidy-up` every hour; `MaintenanceService.tidyUp` deletes only read notifications older than 90 days and is disabled in tests/OpenAPI export. `media` jobs remain for later phases.

## 11. Observability & operations

- **Logging:** Pino JSON logs with `requestId`, `userId` (hashed where appropriate), route, latency; no message bodies, tokens, phone numbers or addresses in logs.
- **Health:** `GET /health/live` (process), `GET /health/ready` (DB + Redis + storage check, no auth, not under `/api/v1`).
- **Sentry:** NestJS + Flutter SDK integration behind `SENTRY_DSN` config; disabled locally when unset. PII scrubbing hooks configured.
- **Audit log:** every admin action, listing status change, application decision, tenancy state change, verification change, account suspension writes `audit_logs` in the same transaction.

## 12. Flutter architecture

- **Layers per feature** (`lib/features/<feature>/{presentation,domain,data}`): Freezed models/entities in domain; repositories in data calling `packages/api-client` (Dio) and Socket.IO gateways; Riverpod providers (`Notifier`/`AsyncNotifier`) in presentation; screens/widgets consume providers.
- **Core:** `core/config` (env: API base URL, WS URL, storage base), `core/network` (Dio interceptors: auth header, 401 refresh with single-flight, correlation ID, error mapping to typed `AppFailure`), `core/storage` (secure session store), `core/router` (GoRouter with auth redirect, role-aware shells, deep links from notifications), `core/design` (tokens, theme, component library), `core/realtime` (socket manager with backoff/resync).
- **State:** Riverpod 2/3 with `autoDispose`, family providers for entity fetches; pagination notifier for cursor lists.
- **Offline behavior:** read-only cached models for current session where reasonable; mutations always online with explicit error states. No fake success.
- **Platforms:** Required targets are **Android (phone/tablet), iOS (iPhone/iPad) and Web** (Flutter web, hosted as the website); optional desktop builds share the same code with adaptive navigation. Flutter web uses HTTPS-only secure storage, browser-safe file uploads, and CORS/WebSocket origins configured on the API. Android/iOS use platform secure storage/keychain; desktop builds use the platform keyring (document per-OS requirement in runbook).
- **Responsive:** breakpoints compact < 600 dp, medium 600–839 dp, expanded ≥ 840 dp. See design doc.

## 13. Architecture decision records (summary)

| # | Decision | Rationale / alternative rejected |
|---|---|---|
| ADR-01 | Modular monolith NestJS, single deployable | Matches spec; microservices rejected as over-engineering for initial scale |
| ADR-02 | GoTrue as IdP; NestJS proxies auth endpoints | Keeps single OpenAPI client and server-side provisioning; avoids duplicate credential handling |
| ADR-03 | `rentable_units` table added | Required for non-overlapping tenancy invariant across rooms/flats (spec §9.1) |
| ADR-04 | Money as BIGINT paise named `*_paise` | Spec requires integer paise; suffix removes ambiguity |
| ADR-05 | Prisma Migrate owns DDL; `supabase/migrations` holds extensions + RLS/storage SQL | Prisma cannot model RLS/policies; ordered pipeline documented in database doc |
| ADR-06 | Exclusion constraint on `(unit_id, daterange)` where status in (`pending_agreement`,`active`) | DB-level guarantee against conflicting tenancies; app-level lock gives friendly errors |
| ADR-07 | Local storage driver for dev, Supabase Storage for prod | Spec allows local storage service; enables fully offline localhost dev |
| ADR-08 | Native no-root local infra (portable Postgres/PostGIS/Redis/GoTrue) in addition to Docker/Supabase configs | This machine has no Docker/sudo; standard machines keep standard workflow |
| ADR-09 | OpenAPI-generated Dart client as a path package | Prevents contract drift between API and Flutter |
| ADR-10 | RLS/scoped roles as defense-in-depth with no direct write policies | NestJS is sole write path; direct PostgREST/storage leaks are blocked |
| ADR-11 | FTS + PostGIS + keyset pagination; Meilisearch deferred | Meets requirements without extra infrastructure |

## 14. Performance targets (to be verified by benchmark in Phase 9, not claims)

- Search API p95 < 300 ms for 10,000 seeded listings on this machine; listing detail p95 < 150 ms.
- Feed payload: thumbnail/medium image URLs only; images lazy-loaded and cached (`cached_network_image`).
- No N+1: Prisma `include`/select projections reviewed; integration test asserts bounded query counts for list endpoints.
- Flutter: 60 fps scrolling target on mid-range Android; `ListView.builder`/slivers, `RepaintBoundary` on cards, image cache width set from layout.

## 15. Security controls map

| Control | Where |
|---|---|
| JWT validation (signature, exp, aud), JWKS/HS256 config | `common/guards/jwt-auth.guard.ts` |
| Ownership/participation checks per endpoint | every service method; shared `assertParticipant` helpers |
| RLS + storage policies | `supabase/migrations`, tested as `authenticated`/`anon` |
| Rate limiting | throttler global + auth/upload buckets |
| DTO validation / whitelisting | global ValidationPipe + class-validator |
| Parameterized queries | Prisma; `Prisma.sql` tagged templates for raw |
| Upload validation | magic-byte sniff, size, type allowlist, randomized paths |
| Signed short-lived URLs for private docs | storage service |
| Secret management | zod-validated env, `.env.example` only, no secrets in repo/logs |
| CORS allowlist, Helmet headers, body limits | `main.ts` |
| Error sanitization | exception filter |
| Audit logging | services + admin module |
| IDOR test suite | backend integration tests (critical scenarios list) |

Details: `docs/api/specification.md`, `docs/database/er-diagram.md`, `docs/architecture/local-dev-environment.md`.
