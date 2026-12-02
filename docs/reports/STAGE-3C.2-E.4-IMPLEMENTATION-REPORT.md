# Stage 3C.2-E.4 — HTTP Global Wiring, `HealthController` & End-to-End Verification Report

**Project:** Recruitment Management System (RMS)  
**Stage:** Stage 3C.2-E.4 — HTTP Global Security Layer Integration  
**Date:** 2026-11-23  
**Final Status:** `TARGETED CORRECTION IMPLEMENTED — WAITING FOR REVIEW`

---

## 1. Pre-Implementation Audit

Audit dilakukan langsung terhadap file aktual sebelum perubahan:
- **[`apps/api/src/main.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/main.ts)**: Sebelumnya hanya memakai `NestFactory.create(AppModule)`, `enableCors({ origin: [env.corsOrigin], credentials: true })`, dan `setGlobalPrefix('api/v1')`. Belum menggunakan `NestExpressApplication`, belum ada `trust proxy`, `cookie-parser`, maupun security headers.
- **[`apps/api/src/app.module.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/app.module.ts)**: Mengimpor `PrismaModule`, `PersistenceModule`, `HealthModule`, `AccessManagementModule`, dan `IdentityAccessModule`. Belum mendaftarkan `ActorContextBuilderService`, `APP_GUARD`, maupun `APP_FILTER`.
- **[`apps/api/src/health/health.controller.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/health/health.controller.ts)** & **[`health.module.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/health/health.module.ts)**: `HealthController` belum memiliki `@Public()`, sehingga akan terblokir `401`/`403` begitu global guards aktif; constructor juga belum memakai eksplisit `@Inject(PrismaService)` untuk kompatibilitas DI di runtime `tsx`.
- **DI Graph Audit**: Seluruh dependensi `AccessTokenAuthGuard`, `CsrfOriginGuard`, `PermissionsGuard`, `ActorContextBuilderService`, dan `GlobalExceptionFilter` berasal dari `@Global() PersistenceModule` + NestJS `Reflector` — **0 provider duplikat dan 0 circular dependency**.

---

## 2. Files Created / Modified

### File Baru
1. [`apps/api/src/common/http/configure-http-app.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/common/http/configure-http-app.ts) — shared Express HTTP setup helper (`trust proxy`, `cookie-parser`, security headers, explicit CORS allowlist, `api/v1` prefix) agar `main.ts` dan HTTP E2E test memakai konfigurasi 100% identik.
2. [`apps/api/test/e2e/http-security-pipeline.e2e.test.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/test/e2e/http-security-pipeline.e2e.test.ts) — HTTP E2E verification suite menggunakan real NestJS HTTP server + Node native `fetch()`.
3. [`docs/reports/STAGE-3C.2-E.4-IMPLEMENTATION-REPORT.md`](file:///d:/laragon/www/mso-rektrutmen/docs/reports/STAGE-3C.2-E.4-IMPLEMENTATION-REPORT.md)

### File Dimodifikasi
1. [`apps/api/src/main.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/main.ts) — menggunakan `NestExpressApplication` dan `configureHttpApp(app, env.corsOrigin)`.
2. [`apps/api/src/app.module.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/app.module.ts) — mendaftarkan `ActorContextBuilderService`, 3 global `APP_GUARD` berurutan, dan `APP_FILTER` (`GlobalExceptionFilter`).
3. [`apps/api/src/health/health.controller.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/health/health.controller.ts) — menambahkan `@Public()` di level controller dan `@Inject(PrismaService)` pada constructor.

---

## 3. Global Middleware, Guard & Filter Registration Order

Urutan eksekusi aktual pada setiap HTTP request:
1. **Express Middleware (`configureHttpApp`)**: `trust proxy` (`'loopback'`), disable `x-powered-by`, `cookieParser()`, security headers (`X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, `X-DNS-Prefetch-Control: off`), CORS explicit allowlist (`credentials: true`, wildcard `*` dibuang), global prefix `api/v1`.
2. **`APP_GUARD` #1 — `AccessTokenAuthGuard`**: Memeriksa `@Public()`, menegakkan precedence Cookie > Bearer (tanpa fallback saat cookie invalid), memverifikasi RS256 JWT, memvalidasi session & user status, dan mengisi `request.actor` + `request.authSource`.
3. **`APP_GUARD` #2 — `CsrfOriginGuard`**: Mengecualikan safe methods (`GET`/`HEAD`/`OPTIONS`), mengevaluasi `@RequireCookieCsrf()` sebelum pengecualian Bearer, dan mewajibkan `Origin` allowlist + `X-Requested-With: XMLHttpRequest` pada cookie mutations & `@RequireCookieCsrf()`.
4. **`APP_GUARD` #3 — `PermissionsGuard`**: Menegakkan `@Public()`, `@AuthenticatedOnly()`, `@RequirePermissions()` (ALL), `@RequireAnyPermission()` (ANY), dan **default-deny** (`403 ACCESS_POLICY_NOT_DECLARED`) untuk route tanpa metadata akses.
5. **Route Pipe (`ZodValidationPipe`)**: Validasi payload per endpoint (HTTP `400 VALIDATION_ERROR`).
6. **`APP_FILTER` — `GlobalExceptionFilter`**: Memetakan semua exception ke `@repo/shared-types` `ApiErrorResponse` dengan sanitasi penuh error 500/503 dan zero sensitive leakage.

---

## 4. DI Wiring Explanation

- `ActorContextBuilderService` didaftarkan sebagai provider di `AppModule` dan menerima `ROLE_REPOSITORY_PORT` & `PERMISSION_REPOSITORY_PORT` dari `@Global() PersistenceModule`.
- Seluruh 3 guard (`AccessTokenAuthGuard`, `CsrfOriginGuard`, `PermissionsGuard`) dan `GlobalExceptionFilter` di-instantiate sepenuhnya oleh NestJS DI container via `useClass` (tidak ada `new` manual).
- Diverifikasi oleh existing DI test (`nestjs-di-wiring.test.ts` + `auth-use-cases.application.test.ts`) dan real NestJS HTTP bootstrap pada E2E suite.

---

## 5. `main.ts` Configuration

- Menggunakan `NestFactory.create<NestExpressApplication>(AppModule)`.
- `app.set('trust proxy', 'loopback')` — hanya mempercayai loopback reverse proxy.
- `app.disable('x-powered-by')` + header keamanan standar.
- `app.use(cookieParser())`.
- `parseCorsAllowlist(env.corsOrigin)` memisahkan origin eksplisit dan membuang wildcard `*` agar tidak pernah terjadi wildcard CORS dengan `credentials: true`.
- Tidak mengubah `.env`, tidak menambah secret, dan mempertahankan cookie policy (HttpOnly, Secure prod, SameSite=Lax, host-only, `/api/v1`, `/api/v1/auth/refresh`).

---

## 6. `HealthController` Changes

- Ditambahkan `@Public()` pada `HealthController`, sehingga `GET /api/v1/health`, `GET /api/v1/health/liveness`, dan `GET /api/v1/health/readiness` tetap dapat diakses tanpa autentikasi meskipun global guards aktif.
- Ditambahkan `@Inject(PrismaService)` pada constructor agar resolusi DI konsisten di `nest build` maupun `tsx`.
- Ketika `prismaService.ping()` mengembalikan `false`, HTTP `503` yang dilempar oleh `getReadiness()` ditangkap oleh `GlobalExceptionFilter` dan dikembalikan sebagai response `503 SERVICE_UNAVAILABLE` yang telah disanitasi tanpa detail internal.

---

## 7. E2E Test Scenarios & Results (`http-security-pipeline.e2e.test.ts`)

Seluruh skenario dijalankan melalui **real NestJS Express HTTP server** (`app.listen(0, '127.0.0.1')`) menggunakan **Node native `fetch()`** dan real `Rs256TokenService` (RSA-2048 ephemeral keypair), dengan test-only `E2eSecurityProbeController` (zero endpoint production baru):

- **A. Public routes & HealthController**: `GET /api/v1/health/liveness` (`200` + security headers + zero `x-powered-by`), `GET /api/v1/health/readiness` (`200` healthy / sanitized `503` unhealthy), `@Public()` route (`200`).
- **B. Authentication**: Missing token (`401 UNAUTHORIZED`), invalid cookie (`401`), invalid cookie + valid Bearer (`401 INVALID_ACCESS_TOKEN`, **no fallback**), valid Bearer (`200`, `authSource='bearer'`), valid Cookie (`200`, `authSource='cookie'`), revoked session (`401 SESSION_REVOKED`), expired session (`401 SESSION_EXPIRED`), suspended user (`401 ACCOUNT_UNAVAILABLE`).
- **C. CSRF**: Cookie mutation tanpa Origin (`403`), disallowed Origin (`403`), valid Origin tanpa `X-Requested-With` (`403`), valid Origin + `X-Requested-With: XMLHttpRequest` (`200`), Bearer mutation biasa tanpa CSRF (`200`), `@RequireCookieCsrf()` dengan Bearer tanpa CSRF (`403`) & dengan CSRF valid (`200`), serta seluruh **safe HTTP methods** dengan valid access cookie tanpa `Origin` dan tanpa `X-Requested-With` (sesuai keputusan **Opsi A**):
  - `GET /e2e-probe/authenticated` (`200`) dan `HEAD /e2e-probe/authenticated` (`200`) pada aplikasi `configureHttpApp()`.
  - **Production browser CORS preflight (`configureHttpApp()`)**: `OPTIONS /e2e-probe/authenticated` dengan `Origin: http://localhost:3000`, `Access-Control-Request-Method: POST`, dan `Access-Control-Request-Headers: content-type,x-requested-with` ditangani oleh Express CORS middleware (`preflightContinue: false`) sebelum NestJS guards dengan status `204 No Content`, `Access-Control-Allow-Origin: http://localhost:3000`, `Access-Control-Allow-Credentials: true`, dan bukan `403 CSRF_VALIDATION_FAILED`.
  - **Isolated NestJS security pipeline (test-only app tanpa CORS short-circuit, dengan `AppModule` + `cookieParser()` + `api/v1`)**: `OPTIONS /e2e-probe/authenticated` tanpa cookie menghasilkan `401` (membuktikan `AccessTokenAuthGuard` berjalan), dan dengan cookie RS256 valid tanpa `Origin`/tanpa `X-Requested-With` menghasilkan `200 OK` dengan body `{ method: 'OPTIONS', handlerReached: true, userId: 'usr-admin', authSource: 'cookie' }` — membuktikan `AccessTokenAuthGuard` → `CsrfOriginGuard` (exempt) → `PermissionsGuard` (`@AuthenticatedOnly()`) → `authenticatedOptions()` benar-benar dieksekusi.
- **D. Authorization**: ALL satisfied (`200`) vs unsatisfied (`403 PERMISSION_DENIED`), ANY satisfied (`200`) vs unsatisfied (`403`), unannotated route default-deny (`403 ACCESS_POLICY_NOT_DECLARED`).
- **E & F. Exception Handling & Contract**: `ZodValidationPipe` (`400 VALIDATION_ERROR` + `errors` + zero `stack`), unexpected `Error` (`500 INTERNAL_SERVER_ERROR` sanitized), `ServiceUnavailableException` (`503 SERVICE_UNAVAILABLE` sanitized), seluruh error mengikuti `ApiErrorResponse`.

---

## 8. Regression Test Results

| Check / Suite | Command | Exit Code | PASS | FAIL | SKIP | Status |
| :--- | :--- | :---: | :---: | :---: | :---: | :---: |
| Stage E.4 HTTP E2E Pipeline (Native `fetch`) | `pnpm --filter @repo/api exec tsx --test test/e2e/http-security-pipeline.e2e.test.ts` | `0` | **8** | **0** | **0** | **PASS** |
| Stage E.1 + E.2 Presentation Regression | `pnpm --filter @repo/api exec tsx --test test/presentation/http-security-guards.unit.test.ts test/presentation/http-foundation.unit.test.ts` | `0` | **31** | **0** | **0** | **PASS** |
| Stage E.3 Pipe & Filter Regression | `pnpm --filter @repo/api exec tsx --test test/presentation/http-pipe-and-filter.unit.test.ts` | `0` | **9** | **0** | **0** | **PASS** |
| Auth Application + NestJS DI Wiring Regression | `pnpm --filter @repo/api exec tsx --test test/application/auth-use-cases.application.test.ts test/infrastructure/nestjs-di-wiring.test.ts` | `0` | **14** | **0** | **0** | **PASS** |

---

## 9. Typecheck, Lint & Build Results

| Check | Command | Exit Code | Status | Detail |
| :--- | :--- | :---: | :---: | :--- |
| Typecheck | `pnpm typecheck` | `0` | **PASS** | 7/7 workspace projects |
| Lint | `pnpm lint` | `0` | **PASS** | 7/7 workspace projects (0 errors, 0 warnings) |
| API Build | `pnpm --filter @repo/api build` | `0` | **PASS** | `nest build` exit code 0 |

---

## 10. Scope Protection Confirmation

- **Zero perubahan** pada Domain, Core Ports, Application Use Cases, Infrastructure & Repository Adapters, Stage 3B, Stage 3C.2-A/B/C/D, Stage E.1, Stage E.2, Stage E.3, Prisma schema/migrations, `.env`, maupun frozen Stage 2.2 tests.
- Tidak ada endpoint production baru yang ditambahkan (`E2eSecurityProbeController` hanya berada di dalam file test E2E).
- Zero operasi database destruktif dan zero Git commit/push.

---

## 11. Known Limitations & Unresolved Issues

- Endpoint HTTP autentikasi produksi (`POST /api/v1/auth/login`, `/refresh`, `/logout`, `/logout-all`, `/users/:userId/sessions/revoke`) serta PostgreSQL-backed Auth HTTP E2E penuh berada pada **Stage 3C.2-F** (belum dimulai). Oleh karena itu, pada Stage E.4 verifikasi HTTP pipeline menggunakan test-only `E2eSecurityProbeController` dengan in-memory repository overrides di atas `AppModule` nyata.
- Dua pre-existing frozen Stage 2.2 file-count assertion mismatch (`core-ports.test.ts:115` dan `identity-access.application.test.ts:876`) tetap dibiarkan tidak diubah sesuai keputusan **E4**.

---

**Final Status: `TARGETED CORRECTION IMPLEMENTED — WAITING FOR REVIEW`**
