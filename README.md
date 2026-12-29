# Rentok

India-first long-term room & flat rental marketplace. Tenants discover homes, contact landlords, schedule visits, apply for rentals and manage tenancies. Rent is paid directly between tenant and landlord — Rentok keeps optional rent records, it never processes payments.

**Status:** Phase 4 — visits, inquiries & applications (visit request/accept/reject/reschedule/complete/cancel, applications create/edit/review/accept/reject/withdraw with transactional accept + tenancy creation and `TENANCY_CONFLICT` protection, REST conversations/messages with read receipts and resync, transactional notification persistence, Redis realtime event hooks, BullMQ expiry job; OpenAPI export). Phases 1–3 are complete; notification HTTP endpoints, Socket.IO gateways and FCM push arrive in Phase 6. See [docs/roadmap.md](docs/roadmap.md).

## Stack

| Layer | Technology |
|---|---|
| Mobile / desktop app | Flutter (Dart 3, Material 3, Riverpod, GoRouter, Dio, Freezed), one codebase for Android + Windows/macOS/Linux |
| API | NestJS 11 (TypeScript, REST `/api/v1`, Swagger, Prisma 6) |
| Database | PostgreSQL 18 + PostGIS 3.6 (Supabase Postgres; portable Postgres locally) |
| Auth | Supabase Auth (GoTrue v2.200.0), JWTs validated by NestJS |
| Storage | Supabase Storage in production, local signed-URL driver for development |
| Realtime | Socket.IO + Redis adapter, persistent DB messages |
| Jobs / cache | Redis 8 + BullMQ |
| Push | Firebase Cloud Messaging (production); log driver locally |
| Monitoring | Sentry, Pino structured logs, correlation IDs, health endpoints |

## Quick start (native, rootless — verified on the primary dev machine)

```bash
pnpm install
pnpm infra:up        # Postgres 18 + PostGIS 3.6, Redis 8, GoTrue (downloads portable binaries on first run)
pnpm db:migrate      # extensions -> Prisma migrations -> RLS
pnpm db:seed         # demo accounts + demo listings (idempotent)
pnpm api:dev         # http://localhost:3000  (Swagger UI: /docs, health: /health/live, /health/ready)
```

Full command reference, seed accounts, migration pipeline and troubleshooting: [docs/runbook.md](docs/runbook.md).
Docker/Supabase CLI artifacts (`docker-compose.yml`, `supabase/config.toml`, `infra/docker/`) are provided for Docker-capable machines and are marked unverified on this machine.

## Repository layout

```
rentok/
├── apps/
│   ├── api/                # NestJS API (src/, prisma/, test/)
│   └── mobile/             # Flutter application (skeleton; flutter create pending tooling)
├── packages/
│   ├── api-contracts/      # OpenAPI spec artifact (openapi.json)
│   ├── api-client/         # Generated Dart client + models (from OpenAPI; later phase)
│   └── config/             # Shared TS/ESLint/Prettier presets
├── supabase/               # migrations/ (extensions, RLS, storage), config.toml, seed.sql
├── infra/                  # native scripts (install/up/migrate/test) + docker artifacts
├── docs/                   # architecture, database, api, design, product, runbook, roadmap
├── docker-compose.yml
├── pnpm-workspace.yaml
├── turbo.json
└── .env.example
```

## Documentation

- [Developer runbook](docs/runbook.md)
- [Product requirements](docs/product/requirements.md)
- [Architecture overview](docs/architecture/overview.md)
- [Local development environment & constraints](docs/architecture/local-dev-environment.md)
- [Database design & ER diagram](docs/database/er-diagram.md)
- [API specification](docs/api/specification.md)
- [Design system & UI/UX plan](docs/design/design-system.md)
- [Delivery roadmap](docs/roadmap.md)

## Core rules (non-negotiable)

- Rentok never collects rent, holds deposits, transfers funds or verifies bank payments.
- Authorization is enforced server-side for every query; client-side checks are never trusted.
- Exact residential addresses and private documents are never exposed publicly.
- Monetary values are stored as integer paise; backend timestamps are UTC; display uses IST.
- Every feature ships with backend, database, frontend, validation, authorization, tests and docs.
