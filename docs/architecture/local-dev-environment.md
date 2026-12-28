# Local Development Environment — Assessment & Strategy

Inspected before any implementation (Phase 0). Facts below are from direct probing of the machine on 2026-12-28.

## 1. Machine facts

| Item | Finding |
|---|---|
| Host | Windows 11 ARM64 (build 26300), WSL2 |
| Distro | Ubuntu 26.04.1 LTS (Resolute), **aarch64**, systemd as PID 1 |
| Resources | 8 vCPU, 7.5 GiB RAM, ~524 GB free on `C:` |
| Working dir | `/mnt/c/Users/sharm/OneDrive/Desktop/RentTok` (repo empty, not a git repo) |
| Shell tools | git 2.53, python3 3.14, curl, unzip, xz, tar, `apt-get download`, `dpkg-deb` (user-space extraction works) |
| Node | v22.14.0 + npm 10.9.2 in `~/.local`; **pnpm 10.34.10 installed** into `~/.local` during inspection |
| Network | npm registry, Google storage, Maven Central, GitHub API all reachable |
| Windows interop | `cmd.exe` invokable from WSL; `C:` mounted |

## 2. Missing tools and why

| Tool | Status | Consequence |
|---|---|---|
| `sudo` | Requires interactive password (not available to the agent) | Cannot `apt-get install` system packages or install Docker Engine |
| Docker / Docker Desktop | Not installed (no Docker Desktop on Windows either) | `supabase start` (Docker-based) and `docker compose` cannot run on this machine |
| Supabase CLI | Not installed (npm package `supabase` 3.8.0 is installable, but its local stack requires Docker) | Use native components instead on this machine; keep `supabase/` config for Docker-capable machines |
| Flutter / Dart SDK | Not installed. **Flutter publishes no Linux arm64 host SDK** (only `flutter_linux_<ver>-stable.tar.xz`, x64). WSL2 does not emulate Linux x64 ELF | Flutter tooling cannot run natively in this WSL distro |
| Java / Android SDK / Android Studio | Not installed (Linux or Windows) | No APK/AAB build or emulator on this machine |
| C/C++ toolchain (gcc/clang/cmake/ninja/GTK3 dev) | Not installed, cannot install without sudo | No native Linux desktop Flutter build here regardless of SDK |
| Visual Studio (C++ workload) | Not installed on Windows | No Windows desktop Flutter build here |

## 3. Component compatibility matrix

| Component | Available locally without root? | Approach |
|---|---|---|
| NestJS API (Node 22 arm64) | Yes | Native `pnpm` scripts |
| PostgreSQL 18 | Yes | `apt-get download postgresql-18 …` + `dpkg-deb -x` into `.local-infra/` (user-space), initdb + run as current user |
| PostGIS 3.6 | Likely yes | Extract `postgresql-18-postgis-3` + shared-lib deps (`libgeos`, `libproj`, `libprotobuf-c`, `libjson-c`, `libxml2`, `libsfcgal` etc.), verify with `ldd`. **Fallback:** run without PostGIS locally (documented haversine query) — schema/search keep PostGIS path for Docker/Supabase environments |
| Redis 8 | Yes | Extract `redis-server` + `redis-tools` debs, run on localhost |
| Supabase Auth (GoTrue) | Yes | Official release binary `auth-v2.200.0-arm64.tar.gz` (linux arm64) run as a user process against local Postgres; issues Supabase-compatible JWTs (HS256 local secret) |
| Supabase Storage | No (service is container/Node app requiring infra) | NestJS `StorageService` with **local disk driver + HMAC signed URLs** (explicitly allowed by spec); `supabase` driver for production |
| Socket.IO + Redis adapter, BullMQ | Yes | Native Node |
| FCM / SMS / Sentry | External cloud services | Dev drivers: log-only push, GoTrue test-OTP/autoconfirm, Sentry disabled without DSN |
| Flutter SDK | **No native path.** Windows-side Flutter SDK x64 zip (1.87 GB) can run under Windows ARM64 x64 emulation and be invoked from WSL via interop | Optional, needs approval: `flutter analyze`, `flutter test` (unit/widget) on Windows-side SDK. Device builds remain impossible here (no JDK/Android SDK/Visual Studio) |
| Docker / Supabase CLI local stack | No | Full `docker-compose.yml` + `supabase/config.toml` still shipped for standard machines; documented as the standard path elsewhere |

## 4. Chosen local strategy

**Two supported local workflows sharing one codebase and one migration source:**

1. **Native no-root stack (this machine, default here)** — `infra/scripts/dev-infra.sh`
   - Extracts pinned debs/binaries into `.local-infra/` (gitignored): Postgres 18 + PostGIS 3.6, Redis 8, GoTrue arm64.
   - Initializes cluster in `~/.local/share/rentok/pgdata` (state kept off OneDrive/drvfs), creates roles `rentok_api`, `authenticated`, `anon`, database `rentok`, extensions.
   - Runs GoTrue with local config: `GOTRUE_JWT_SECRET` (HS256, shared with API), autoconfirm/test OTP for dev, site URL `http://localhost:3000`, mailer captured to local log/table.
   - Commands: `infra:up`, `infra:down`, `infra:status`, `db:migrate`, `db:seed`, `db:reset`, `api:dev`, `test:integration`.
2. **Docker / Supabase CLI stack (standard for Docker-capable machines)** — `docker-compose.yml`, `supabase/config.toml`, same migrations applied through `prisma migrate deploy` + `supabase db push` equivalents. Documented in README/runbook; cannot be executed/verified on this machine and will be labelled as such.

Storage: local driver in both workflows is acceptable for dev; production uses Supabase Storage.

## 5. Risks and mitigations

| Risk | Mitigation |
|---|---|
| PostGIS deb dependency chain is fiddly under user-space extraction | Resolve iteratively via `ldd`/`apt-cache depends`; scripted and idempotent. Fallback: local Postgres without PostGIS + service-level distance fallback guarded by a capability check; PostGIS migration still canonical |
| Prisma engine vs OpenSSL on Ubuntu 26.04 arm64 | Verify on first `prisma generate`/migrate; Prisma ships `linux-arm64-openssl-3.0.x`; if OpenSSL detection warns, pin `binaryTargets` explicitly |
| GoTrue local config drift across versions | Pin exact release (v2.200.0); config in `infra/scripts` version-controlled; integration tests hit register/login/refresh |
| `postgres` refuses to run as root — irrelevant here (we are non-root `kaushal`) | Runs as current user |
| 7.5 GiB RAM with Postgres + Redis + GoTrue + NestJS + Flutter-tests | All lightweight; no containers; swappiness fine |
| Windows-side Flutter via interop is slow/emulated | Only used for analyze/unit/widget tests; integration tests on device deferred and flagged |
| Repo lives on OneDrive/DrvFs (`/mnt/c`) — slow file IO, symlink/permission quirks | Keep build dirs out of sync churn where possible; note in runbook; do not rely on POSIX permissions in repo |

## 6. Verification performed (evidence)

- `flutter` releases JSON contains no arm64 Linux archive (checked all entries).
- `flutter_windows_3.50.4-stable.zip` exists (1,874,685,287 bytes).
- `apt-cache policy postgresql-18 postgresql-18-postgis-3 redis-server` → candidates 18.7 / 3.6.2 / 8.0.5.
- `apt-get download redis-tools` succeeded without root.
- Maven Central: `embedded-postgres-binaries-linux-arm64v8` 17.x available (backup option; no PostGIS).
- GitHub `supabase/auth` v2.200.0 → `auth-v2.200.0-arm64.tar.gz` (24.6 MB) asset.
- `corepack` pnpm 12.31 shim was broken on this host; resolved by `npm i -g pnpm@10` → pnpm 10.34.10 verified.
- Flutter stable current: 3.50.4 (Dart 3.14.4) per releases JSON.
- No Docker binary; no Docker Desktop; `sudo -n` fails.

## 7. What cannot be verified on this machine (will be reported honestly per phase)

- `flutter analyze` / `flutter test` unless the Windows-side Flutter SDK option is approved.
- Any Android/desktop *build artifact* (APK, Windows/Linux/macOS bundles) — toolchains absent.
- `docker compose up` / `supabase start` path.
- FCM, SMS OTP, Sentry delivery, hosted Supabase.

Backend is fully verifiable here: unit tests, integration tests against real Postgres/PostGIS/Redis/GoTrue, API e2e via Supertest, OpenAPI export, and Flutter Dart-client compile checks are only possible if Flutter/Dart tooling is available (Dart standalone SDK arm64 exists but cannot resolve `package:flutter`; it can however analyze/test pure-Dart packages like `packages/api-client`).
