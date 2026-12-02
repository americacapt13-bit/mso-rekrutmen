# Stage 3C.2-F.2 — `AuthCookieHelper`, HTTP DTO, `AuthController` & `UserSessionsController` Implementation Report

**Project:** Recruitment Management System (RMS)  
**Stage:** Stage 3C.2-F.2 — Auth HTTP Controllers & Cookie Management  
**Reference Design:** [`docs/STAGE-3C.2-F1-AUTH-HTTP-DESIGN.md`](file:///d:/laragon/www/mso-rektrutmen/docs/STAGE-3C.2-F1-AUTH-HTTP-DESIGN.md)  
**Date:** 2026-11-23  
**Final Status:** `IMPLEMENTED — WAITING FOR PROJECT OWNER REVIEW`

---

## 1. File yang Dibuat & Diubah

### File Baru
1. [`apps/api/src/modules/identity-access/presentation/helpers/auth-cookie.helper.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/modules/identity-access/presentation/helpers/auth-cookie.helper.ts)
2. [`apps/api/src/modules/identity-access/presentation/middleware/auth-no-store.middleware.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/modules/identity-access/presentation/middleware/auth-no-store.middleware.ts) *(Targeted Correction — `Cache-Control: no-store` & `Pragma: no-cache` sebelum global guards & validation pipes)*
3. [`apps/api/src/modules/identity-access/presentation/dtos/auth.http-dto.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/modules/identity-access/presentation/dtos/auth.http-dto.ts)
4. [`apps/api/src/modules/identity-access/presentation/controllers/auth.controller.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/modules/identity-access/presentation/controllers/auth.controller.ts)
5. [`apps/api/src/modules/identity-access/presentation/controllers/user-sessions.controller.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/modules/identity-access/presentation/controllers/user-sessions.controller.ts)
6. [`apps/api/src/modules/identity-access/presentation/index.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/modules/identity-access/presentation/index.ts)
7. [`apps/api/test/presentation/auth-cookie.helper.unit.test.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/test/presentation/auth-cookie.helper.unit.test.ts)
8. [`docs/STAGE-3C.2-F2-IMPLEMENTATION-REPORT.md`](file:///d:/laragon/www/mso-rektrutmen/docs/STAGE-3C.2-F2-IMPLEMENTATION-REPORT.md)

### File Diubah
1. [`apps/api/src/modules/identity-access/identity-access.module.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/modules/identity-access/identity-access.module.ts) — mendaftarkan `controllers: [AuthController, UserSessionsController]`, `AuthCookieHelper` di `providers`, serta `NestModule.configure()` yang memasang `AuthNoStoreMiddleware` khusus untuk `POST /api/v1/auth/login`, `POST /api/v1/auth/refresh`, `POST /api/v1/auth/logout`, dan `POST /api/v1/auth/logout-all`.

---

## 2. Ringkasan Implementasi

Implementasi Stage 3C.2-F.2 mematuhi penuh seluruh keputusan final **OQ-F1 (Option A — Cookie-Only Strict)**, **OQ-F2 (Option A — Two Controllers)**, dan **OQ-F3 (Option A — Generic Invalid Credentials)**:
- **`AuthCookieHelper`**: Mengelola set/clear cookie `access_token` dan `refresh_token` secara terpusat dengan atribut identik saat set dan clear, serta header `Cache-Control: no-store` dan `Pragma: no-cache`, tanpa pernah mencatat token ke log.
- **`auth.http-dto.ts`**: Menyediakan schema Zod `.strict()` untuk login (`LoginRequestSchema` tanpa `.email()`), parameter UUID (`UserIdParamSchema`), dan admin revoke (`AdminRevokeUserSessionsRequestSchema`).
- **`AuthController` (`@Controller('auth')`)**: Menangani `POST /login`, `POST /refresh`, `POST /logout`, dan `POST /logout-all` sebagai lapisan presentasi tipis murni (zero business logic; zero token di JSON body).
- **`UserSessionsController` (`@Controller('users')`)**: Menangani `POST /api/v1/users/:userId/sessions/revoke` dengan `@RequireAnyPermission('users.manage', 'users.deactivate')`, mendelegasikan penuh hierarki Super Admin & revokasi atomik ke `AdminRevokeUserSessionsUseCase`, dan tidak pernah menghapus cookie admin pemanggil.

---

## 3. Mapping Endpoint ke Use Case

| Controller | Method & Route | Access / CSRF Decorators | Use Case | JSON Response `data` | Cookie Action |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `AuthController` | `POST /api/v1/auth/login` | `@Public()` | `LoginUseCase` | `{ user, sessionId, accessTokenExpiresAt }` | Set `access_token` + `refresh_token` |
| `AuthController` | `POST /api/v1/auth/refresh` | `@Public()`, `@RequireCookieCsrf()` | `RefreshSessionTokenUseCase` | `{ sessionId, accessTokenExpiresAt }` | Read `refresh_token` cookie only; Set baru pada sukses; Clear keduanya pada auth/session/reuse error sebelum rethrow |
| `AuthController` | `POST /api/v1/auth/logout` | `@AuthenticatedOnly()` | `LogoutCurrentSessionUseCase` | `{ loggedOut: true }` | Clear keduanya setelah sukses |
| `AuthController` | `POST /api/v1/auth/logout-all` | `@AuthenticatedOnly()` | `LogoutAllOwnSessionsUseCase` | `{ revokedCount }` | Clear keduanya setelah sukses |
| `UserSessionsController` | `POST /api/v1/users/:userId/sessions/revoke` | `@RequireAnyPermission('users.manage', 'users.deactivate')` | `AdminRevokeUserSessionsUseCase` | `{ targetUserId, revokedCount }` | Tidak menyentuh cookie admin |

---

## 4. Cookie Security Attributes

| Cookie | `httpOnly` | `secure` | `sameSite` | `domain` | `path` | `maxAge` |
| :--- | :---: | :---: | :---: | :---: | :--- | :--- |
| `access_token` | `true` | `NODE_ENV === 'production'` | `'lax'` | *omitted* (host-only) | `/api/v1` | `900000` ms (15 menit) |
| `refresh_token` | `true` | `NODE_ENV === 'production'` | `'lax'` | *omitted* (host-only) | `/api/v1/auth/refresh` | `1209600000` ms (14 hari) |

- `clearAuthCookies()` memanggil `res.clearCookie(...)` secara independen untuk kedua cookie dengan `getAccessCookieBaseOptions()` dan `getRefreshCookieBaseOptions()` yang identik dengan saat set.

---

## 5. Validasi Zod

- Menggunakan `ZodValidationPipe` dari Stage E.3 (zero validator baru).
- `LoginRequestSchema`: `email: z.string().trim().min(1).max(255)` (tanpa `.email()`), `password: z.string().min(1).max(1024)`, `.strict()` → input kosong/tipe salah/unknown key menghasilkan `400 VALIDATION_ERROR`; email non-kosong berformat tidak valid diteruskan ke `LoginUseCase` → `401 INVALID_CREDENTIALS`.
- `UserIdParamSchema`: `z.string().uuid('Invalid userId UUID')`.
- `AdminRevokeUserSessionsRequestSchema`: `reason: z.string().trim().min(1).max(500)`, `.strict()`.

---

## 6. Dependency Injection

- Seluruh constructor dependency di `AuthController` (`LoginUseCase`, `RefreshSessionTokenUseCase`, `LogoutCurrentSessionUseCase`, `LogoutAllOwnSessionsUseCase`, `AuthCookieHelper`) dan `UserSessionsController` (`AdminRevokeUserSessionsUseCase`) menggunakan eksplisit `@Inject(...)` agar kompatibel 100% di `nest build` maupun `tsx`.
- Diverifikasi melalui `AppModule` DI boot test pada `auth-use-cases.application.test.ts` dan `nestjs-di-wiring.test.ts` (zero provider duplikat, zero circular dependency).

---

## 7. Unit Test & Regression Test Results

| Suite | Command | Exit Code | PASS | FAIL | SKIP | Status |
| :--- | :--- | :---: | :---: | :---: | :---: | :---: |
| Stage F.2 Unit & No-Store Pipeline Tests (`auth-cookie.helper.unit.test.ts`) | `pnpm --filter @repo/api exec tsx --test test/presentation/auth-cookie.helper.unit.test.ts` | `0` | **10** | **0** | **0** | **PASS** |
| Stage E Regression (`E.1` + `E.2` + `E.3` + `E.4 E2E`) | `pnpm --filter @repo/api exec tsx --test test/presentation/http-foundation.unit.test.ts test/presentation/http-security-guards.unit.test.ts test/presentation/http-pipe-and-filter.unit.test.ts test/e2e/http-security-pipeline.e2e.test.ts` | `0` | **48** | **0** | **0** | **PASS** |
| Auth Application + NestJS DI Wiring Regression | `pnpm --filter @repo/api exec tsx --test test/application/auth-use-cases.application.test.ts test/infrastructure/nestjs-di-wiring.test.ts` | `0` | **14** | **0** | **0** | **PASS** |

### Targeted Correction — `AuthNoStoreMiddleware`
- `AuthNoStoreMiddleware` dipasang melalui `IdentityAccessModule.configure()` khusus untuk `POST /api/v1/auth/login`, `POST /api/v1/auth/refresh`, `POST /api/v1/auth/logout`, dan `POST /api/v1/auth/logout-all` sehingga dieksekusi **sebelum** global guards (`AccessTokenAuthGuard`, `CsrfOriginGuard`, `PermissionsGuard`) dan `ZodValidationPipe`.
- Diverifikasi melalui unit test dan HTTP pipeline test (`AppModule` + `configureHttpApp` + native `fetch()`) bahwa `Cache-Control: no-store` dan `Pragma: no-cache` selalu hadir pada:
  1. Controller success (`POST /api/v1/auth/login` → `200`).
  2. Zod validation pipe rejection (`POST /api/v1/auth/login` → `400`).
  3. Authentication guard rejection (`POST /api/v1/auth/logout` & `/logout-all` → `401`).
  4. CSRF guard rejection (`POST /api/v1/auth/refresh` → `403`).
  5. Route non-auth (`GET /api/v1/health/liveness`) tetap tidak dipengaruhi middleware ini.

*(Dua pre-existing file-count assertion mismatch frozen Stage 2.2 pada `core-ports.test.ts:115` dan `identity-access.application.test.ts:876` tetap tidak diubah.)*

---

## 8. Typecheck, Lint & Build Results

| Check | Command | Exit Code | Status | Detail |
| :--- | :--- | :---: | :---: | :--- |
| Typecheck | `pnpm typecheck` | `0` | **PASS** | 7/7 workspace projects |
| Lint | `pnpm lint` | `0` | **PASS** | 7/7 workspace projects (0 errors, 0 warnings) |
| API Build | `pnpm --filter @repo/api build` | `0` | **PASS** | `nest build` exit code 0 |

---

## 9. Security Review

- **Cookie-Only Strict (OQ-F1)**: `accessToken` dan `refreshToken` tidak pernah muncul pada JSON response body `login` maupun `refresh`.
- **Refresh Cookie-Only Read**: `AuthController.refresh()` membaca token hanya dari `req.cookies['refresh_token']` (mengabaikan body & header `Authorization`), dan membersihkan kedua cookie pada seluruh error autentikasi/session/reuse tanpa mengubah mekanisme commit-before-throw pada `RefreshSessionTokenUseCase`.
- **No-Store Caching**: `Cache-Control: no-store` dan `Pragma: no-cache` diterapkan pada seluruh endpoint `AuthController`.
- **Zero Business Logic in Controllers**: Semua aturan autentikasi, rotasi, reuse detection, ownership, dan hierarki Super Admin tetap 100% di Application/Domain Layer.
- **No `/auth/me`**: Sesuai keputusan AUTH-04.

---

## 10. Scope Protection Confirmation

- **Zero perubahan** pada Domain, Core Ports, Application Use Cases, Infrastructure/Repository Adapters, Stage 3B, Stage 3C.2-A/B/C/D, Stage E.1–E.4 (`GlobalExceptionFilter`, `ZodValidationPipe`, guards, `main.ts`, `app.module.ts`, `HealthController`), Prisma schema/migrations, database, `.env`, packages, maupun Git.
- **Stage 3C.2-F.3 (PostgreSQL-backed HTTP E2E) belum dimulai.**

---

**Final Status: `IMPLEMENTED — WAITING FOR PROJECT OWNER REVIEW`**
