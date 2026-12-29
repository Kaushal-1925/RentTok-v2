# Rentok mobile app (Flutter) — bootstrap status

**Status: directory skeleton prepared; `flutter create` pending Flutter tooling.**

The primary development machine is WSL2 on Windows 11 ARM64. Flutter publishes no Linux arm64
host SDK, so the approved strategy is a **Windows-side Flutter SDK** (`C:\Users\sharm\flutter`)
invoked from WSL through interop for `flutter analyze` / `flutter test` only. Device/desktop
build artifacts cannot be produced on this machine (no JDK/Android SDK/Visual Studio), see
`docs/architecture/local-dev-environment.md`.

## Once the Windows-side Flutter SDK is available

```bash
# from WSL (interop) or Windows shell, repository root
flutter --version                       # confirm 3.50.x stable
cd apps/mobile
flutter create --org com.rentok --project-name rentok_mobile \
  --platforms=android,ios,web,linux,windows,macos .
flutter pub get
flutter analyze
flutter test
```

`flutter create` must run in this directory and will fill in platform folders (`android/`,
`ios/`, etc.) around the existing `lib/` skeleton. Do not hand-edit platform folders before the
first `flutter create`.

## Planned structure (Phases 3–8, see docs/roadmap.md)

```
apps/mobile/
  lib/
    main.dart
    app.dart
    core/
      config/        # --dart-define environment config (API_URL, WS_URL, ...)
      network/       # Dio client + interceptors (auth refresh single-flight, correlation id)
      storage/       # flutter_secure_storage session store
      router/        # GoRouter with auth redirect + role-aware shells
      design/        # Material 3 theme, tokens, shared widgets
      realtime/      # Socket.IO client with backoff/resync
    features/        # auth, profiles, listings, search, visits, applications,
                     # tenancies, messages, rent_records, notifications, admin
  test/
  assets/
```

## Packages (locked in Phase 0)

Flutter (Material 3, Riverpod, GoRouter, Dio, Freezed), `packages/api-client` generated from
`packages/api-contracts/openapi.json`. The Flutter app stays outside the pnpm workspace.

## Verification status on this machine

- `flutter analyze` / `flutter test`: **not run** (Flutter SDK not installed in WSL; Linux arm64 host SDK does not exist).
- Android/desktop builds: **not possible** (missing JDK/Android SDK/Visual Studio/C++ toolchain).
