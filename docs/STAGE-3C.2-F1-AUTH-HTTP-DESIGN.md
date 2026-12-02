# Stage 3C.2-F.1 — Auth HTTP Design & Read-Only Audit

**Project:** Recruitment Management System (RMS)  
**Stage:** Stage 3C.2-F.1 — Auth Controller & PostgreSQL-Backed HTTP E2E Design  
**Mode:** READ-ONLY AUDIT & DESIGN ONLY (Rev. 3 — Final PO Decisions OQ-F1, OQ-F2 & OQ-F3 Applied; Zero source code, schema, migration, `.env`, or Git changes)  
**Date:** 2026-11-23  
**Status:** `DESIGN FINALIZED — WAITING FOR PROJECT OWNER APPROVAL BEFORE F.2`

---

## 1. Executive Summary

Audit langsung terhadap seluruh implementasi aktual Stage 3C.2-D (Authentication Application Use Cases) dan Stage 3C.2-E.1..E.4 (HTTP Presentation Security Layer) mengonfirmasi bahwa **seluruh fondasi autentikasi, manajemen session PostgreSQL, RS256/Argon2id, guards, CSRF, Zod validation, dan GlobalExceptionFilter telah siap dan ter-wire penuh** untuk mendukung implementasi `AuthController`, `UserSessionsController` (Stage 3C.2-F.2), serta PostgreSQL-backed HTTP E2E suite (Stage 3C.2-F.3).

### Temuan Utama Audit & Keputusan Final PO
- **Seluruh 5 Auth Use Cases sudah tersedia & ter-wire di `IdentityAccessModule`**: `LoginUseCase`, `RefreshSessionTokenUseCase`, `LogoutCurrentSessionUseCase`, `LogoutAllOwnSessionsUseCase`, dan `AdminRevokeUserSessionsUseCase`. *(Gunakan nama class aktual dari source code, bukan alias informal.)*
- **OQ-F1 (FINAL — OPTION A: COOKIE-ONLY STRICT)**: `access_token` dan `refresh_token` dikirim **eksklusif** melalui HttpOnly cookies. Tidak pernah mengembalikan `accessToken` maupun `refreshToken` pada JSON response body, dan tidak ada mekanisme dual-mode/fallback pengiriman token melalui body.
- **OQ-F2 (FINAL — OPTION A: TWO CONTROLLERS)**: Dipisah menjadi 2 controller terpisah — `AuthController` (`@Controller('auth')`) dan `UserSessionsController` (`@Controller('users')`), keduanya didaftarkan pada `IdentityAccessModule` dan tidak digabung.
- **OQ-F3 (FINAL — OPTION A: GENERIC INVALID CREDENTIALS)**: `POST /api/v1/auth/login` menggunakan Zod `email: z.string().trim().min(1).max(255)` (tanpa `.email()`), `password: z.string().min(1).max(1024)`, `.strict()` — field kosong atau unknown properties menghasilkan `400 VALIDATION_ERROR`, sedangkan email non-kosong berformat tidak valid diteruskan ke `LoginUseCase` untuk menghasilkan `401 INVALID_CREDENTIALS`.
- **Zero perubahan pada frozen layers dibutuhkan** dan **zero open questions tersisa**; desain final siap menunggu persetujuan eksplisit Project Owner untuk memulai Stage 3C.2-F.2.

---

## 2. Existing Authentication Architecture

```text
HTTP Request (Browser / API Client)
  │
  ▼
[Express Middleware — configure-http-app.ts]
  - trust proxy ('loopback'), disable('x-powered-by')
  - cookieParser()
  - Security headers (X-Content-Type-Options, X-Frame-Options, Referrer-Policy, X-DNS-Prefetch-Control)
  - CORS explicit allowlist (CORS_ORIGIN, credentials: true, preflightContinue: false -> 204)
  - Global prefix: /api/v1
  │
  ▼
[APP_GUARD #1 — AccessTokenAuthGuard]
  - @Public() -> bypass
  - Cookie `access_token` (prioritas utama; invalid cookie -> 401, TIDAK fallback ke Bearer)
  - Authorization: Bearer <jwt> (fallback hanya saat cookie tidak ada)
  - Rs256TokenService.verifyAccessToken() -> PrismaUserSessionRepository.findById(sid) -> session.ensureValid(now)
  - PrismaUserRepository.findById(sub) -> user.ensureCanAuthenticate() (401 ACCOUNT_UNAVAILABLE)
  - ActorContextBuilderService.build(user, sid) -> live roles (RoleAssignmentAggregate.activeRoles) & permissions (findByRoleIds)
  - Attach trusted request.actor & request.authSource ('cookie' | 'bearer')
  │
  ▼
[APP_GUARD #2 — CsrfOriginGuard]
  - Safe methods (GET, HEAD, OPTIONS) -> exempt
  - @RequireCookieCsrf() dievaluasi SEBELUM Bearer exemption (wajib Origin allowlist + X-Requested-With: XMLHttpRequest)
  - Bearer mutation biasa -> exempt; Cookie mutation -> wajib CSRF; @Public() tanpa @RequireCookieCsrf() (login) -> exempt
  │
  ▼
[APP_GUARD #3 — PermissionsGuard]
  - @Public() -> bypass; @AuthenticatedOnly() -> lulus bila actor valid
  - @RequirePermissions() (ALL) / @RequireAnyPermission() (ANY)
  - Route tanpa metadata akses -> Default-Deny (403 ACCESS_POLICY_NOT_DECLARED)
  │
  ▼
[Route Pipe — ZodValidationPipe] -> validasi body/params (400 VALIDATION_ERROR)
  │
  ▼
[Stage 3C.2-F Controller] -> delegasi murni ke Use Case + AuthCookieHelper + ApiResponseHelper
  │
  ▼
[APP_FILTER — GlobalExceptionFilter] -> ApiErrorResponse standar, 500/503 tersanitasi penuh
```

---

## 3. Use Case Contract Audit (Actual Source Code Signatures)

Seluruh kontrak di bawah diambil langsung dari source code aktual tanpa asumsi:

| Use Case (Actual Class & Path) | Command / Input | Return Type | Transaction & Concurrency | Exceptions yang Dilempar | Audit / Security Events |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **`LoginUseCase`** (`use-cases/login.use-case.ts`) | `LoginCommand`: `{ email, password, ipAddress?, userAgent? }` | `Promise<LoginResult>`: `{ accessToken, accessTokenExpiresAt, refreshToken, sessionId, user: { id, email, name, status, lastLoginAt } }` | Lookup + Argon2id (termasuk dummy Argon2id hash saat email tidak ada) di luar tx; di dalam `IUnitOfWork.execute()`: `userRepo.findByIdForUpdate(userId, tx)` → `ensureCanAuthenticate()` → `session.create` + `updateLastLogin` + `AUTH_LOGIN_SUCCESS` | `InvalidCredentialsException` (generik untuk email tidak ada, password salah, maupun status non-active/race under lock) | `AUTH_LOGIN_SUCCESS` (`INFO`, dalam tx), `AUTH_LOGIN_FAILED` (`WARN`, luar tx) |
| **`RefreshSessionTokenUseCase`** (`use-cases/refresh-session-token.use-case.ts`) | `RefreshSessionTokenCommand`: `{ rawRefreshToken, ipAddress?, userAgent? }` | `Promise<RefreshSessionTokenResult>`: `{ accessToken, accessTokenExpiresAt, refreshToken, sessionId }` | `IUnitOfWork.execute()`: `findByTokenHashForUpdate(hash, tx)` (`FOR UPDATE`) → F-03 matrix → `session.ensureValid(now)` → `user.ensureCanAuthenticate()` → `session.rotate()` → `update` + `create` + `AUTH_SESSION_ROTATED`; sentinel commit-before-throw untuk `ROTATED` & `REUSE_DETECTED` | `InvalidCredentialsException`, `TokenReuseDetectedException` (setelah commit!), `SessionRevokedException` (`USER_LOGOUT`/`PASSWORD_CHANGED`/`ADMIN_REVOCATION`), `SessionExpiredException`, `User*Exception` | `AUTH_SESSION_ROTATED` (`INFO`), `TOKEN_REUSE_DETECTED` (`CRITICAL`, committed), `COMPROMISED_FAMILY_REPLAY` (`WARN`, committed) |
| **`LogoutCurrentSessionUseCase`** (`use-cases/logout-current-session.use-case.ts`) | `LogoutCurrentSessionCommand`: `{ actor: ActorContext, ipAddress?, userAgent? }` | `Promise<void>` | `IUnitOfWork.execute()`: `findById(actor.sessionId, tx)` → ownership check (`session.userId === actor.userId`) → `revokeSession(actor.sessionId, 'USER_LOGOUT', tx)` | `EntityNotFoundException` (bila session tidak ada atau milik user lain) | `AUTH_SESSION_REVOKED_CURRENT` (`INFO`, dalam tx) |
| **`LogoutAllOwnSessionsUseCase`** (`use-cases/logout-all-own-sessions.use-case.ts`) | `LogoutAllOwnSessionsCommand`: `{ actor: ActorContext, ipAddress?, userAgent? }` | `Promise<LogoutAllSessionsResult>`: `{ revokedCount: number }` | `IUnitOfWork.execute()`: `revokeAllUserSessions(actor.userId, 'USER_LOGOUT', tx)` | — (infra errors propagasi ke `GlobalExceptionFilter`) | `AUTH_SESSION_REVOKED_ALL` (`INFO`, dalam tx) |
| **`AdminRevokeUserSessionsUseCase`** (`use-cases/admin-revoke-user-sessions.use-case.ts`) | `AdminRevokeUserSessionsCommand`: `{ actor: ActorContext, targetUserId, reason, ipAddress?, userAgent? }` | `Promise<LogoutAllSessionsResult>`: `{ revokedCount: number }` | `IUnitOfWork.execute()`: `userRepo.findById(targetUserId, tx)` → `roleRepo.findActiveRolesByUserId(targetUserId, tx)` → Super Admin hierarchy check → `revokeAllUserSessions(targetUserId, 'ADMIN_REVOCATION', tx)` | `PermissionDeniedException` (`users.manage` / `super-admin.session_revocation`), `InvalidRevocationReasonException`, `EntityNotFoundException` | Business Audit: `USER_SESSIONS_REVOKED_BY_ADMIN` + Security Event: `AUTH_SESSION_REVOKED_ALL` (`WARN`), keduanya dalam tx |

**Catatan Penting**: `GET /api/v1/auth/me` (`GetCurrentUserUseCase`) **ditunda** sesuai keputusan **AUTH-04** karena `PrismaMenuRepository` belum tersedia.

---

## 4. Auth Endpoint Design

Sesuai keputusan final **OQ-F2 (Option A)**, endpoint diorganisasikan ke dalam **2 controller terpisah** di bawah prefix global `/api/v1` (seluruh auth endpoints mengembalikan header `Cache-Control: no-store` dan `Pragma: no-cache`). Sesuai keputusan final **OQ-F1 (Option A — Cookie-Only Strict)**, tidak ada `accessToken` maupun `refreshToken` yang pernah dikembalikan di dalam JSON response body.

### Controller A — `AuthController` (`@Controller('auth')`)

#### 1) `POST /api/v1/auth/login`
- **Decorators**: `@Public()`, `@Post('login')`, `@HttpCode(HttpStatus.OK)`
- **Auth / Authz / CSRF**: Public / None / Exempt (login berbasis kredensial, bukan cookie-authenticated).
- **Use Case**: `LoginUseCase.execute({ email, password, ipAddress, userAgent })`
- **Cookies**: Menulis `access_token` (`Path=/api/v1`) dan `refresh_token` (`Path=/api/v1/auth/refresh`) secara eksklusif via HttpOnly cookies.
- **Response (`200 OK`)**: `ApiResponseHelper.ok({ user, sessionId, accessTokenExpiresAt }, 'Login successful')` — **hanya** memuat `user`, `sessionId`, dan `accessTokenExpiresAt` (tanpa `accessToken`, tanpa `refreshToken`, tanpa `passwordHash`).

#### 2) `POST /api/v1/auth/refresh`
- **Decorators**: `@Public()`, `@RequireCookieCsrf()`, `@Post('refresh')`, `@HttpCode(HttpStatus.OK)`
- **Auth / Authz / CSRF**: Public terhadap `AccessTokenAuthGuard` (access JWT mungkin sudah expired) / None / **WAJIB CSRF** (`@RequireCookieCsrf()` memaksa validasi `Origin` allowlist + `X-Requested-With: XMLHttpRequest` bahkan jika ada header Bearer).
- **Cookies Read**: Membaca `req.cookies['refresh_token']`. Jika tidak ada/kosong → lempar `InvalidCredentialsException('Invalid refresh token.')` (`401`).
- **Use Case**: `RefreshSessionTokenUseCase.execute({ rawRefreshToken, ipAddress, userAgent })`
- **Cookies Written / Cleared**:
  - **Sukses**: Set cookie baru `access_token` (`Path=/api/v1`) dan `refresh_token` (`Path=/api/v1/auth/refresh`) secara eksklusif via HttpOnly cookies.
  - **Gagal (`TokenReuseDetectedException`, `SessionRevokedException`, `SessionExpiredException`, `InvalidCredentialsException`, `User*Exception`)**: **Clear kedua cookie** (`access_token` & `refresh_token`) dengan exact matching attributes sebelum melempar ulang exception ke `GlobalExceptionFilter`.
- **Response (`200 OK`)**: `ApiResponseHelper.ok({ sessionId, accessTokenExpiresAt }, 'Session refreshed')` — **hanya** memuat `sessionId` dan `accessTokenExpiresAt` (tanpa `accessToken`, tanpa `refreshToken`).

#### 3) `POST /api/v1/auth/logout`
- **Decorators**: `@AuthenticatedOnly()`, `@Post('logout')`, `@HttpCode(HttpStatus.OK)`
- **Auth / Authz / CSRF**: Wajib autentikasi (`AccessTokenAuthGuard`) / `@AuthenticatedOnly()` (tanpa admin permission) / Wajib CSRF bila `authSource === 'cookie'`, exempt bila `authSource === 'bearer'`.
- **Use Case**: `LogoutCurrentSessionUseCase.execute({ actor, ipAddress, userAgent })`
- **Cookies Cleared**: Clear `access_token` (`Path=/api/v1`) dan `refresh_token` (`Path=/api/v1/auth/refresh`) pada sukses.
- **Response (`200 OK`)**: `ApiResponseHelper.ok({ loggedOut: true }, 'Logged out successfully')`.

#### 4) `POST /api/v1/auth/logout-all`
- **Decorators**: `@AuthenticatedOnly()`, `@Post('logout-all')`, `@HttpCode(HttpStatus.OK)`
- **Auth / Authz / CSRF**: Wajib autentikasi / `@AuthenticatedOnly()` (hanya boleh mengeksekusi terhadap `actor.userId`) / Wajib CSRF bila `authSource === 'cookie'`, exempt bila `authSource === 'bearer'`.
- **Use Case**: `LogoutAllOwnSessionsUseCase.execute({ actor, ipAddress, userAgent })`
- **Cookies Cleared**: Clear `access_token` (`Path=/api/v1`) dan `refresh_token` (`Path=/api/v1/auth/refresh`).
- **Response (`200 OK`)**: `ApiResponseHelper.ok({ revokedCount }, 'All sessions revoked')`.

### Controller B — `UserSessionsController` (`@Controller('users')`)

#### 5) `POST /api/v1/users/:userId/sessions/revoke`
- **Decorators**: `@RequireAnyPermission('users.manage', 'users.deactivate')`, `@Post(':userId/sessions/revoke')`, `@HttpCode(HttpStatus.OK)`
- **Auth / Authz / CSRF**: Wajib autentikasi / `ANY('users.manage', 'users.deactivate')` + Super Admin hierarchy check di `AdminRevokeUserSessionsUseCase` / Wajib CSRF bila `authSource === 'cookie'`, exempt bila `authSource === 'bearer'`.
- **Use Case**: `AdminRevokeUserSessionsUseCase.execute({ actor, targetUserId, reason, ipAddress, userAgent })`
- **Cookies**: Tidak menulis/menghapus cookie admin pemanggil; seluruh session milik `targetUserId` dicabut di PostgreSQL (`ADMIN_REVOCATION`).
- **Response (`200 OK`)**: `ApiResponseHelper.ok({ targetUserId, revokedCount }, 'User sessions revoked')`.

---

## 5. DTO & Validation Design (Zod `.strict()`)

Seluruh schema menggunakan `ZodValidationPipe` dari Stage E.3 (menolak unknown properties dengan HTTP `400 VALIDATION_ERROR`):

| Endpoint | Target | Zod Schema |
| :--- | :--- | :--- |
| `POST /auth/login` | `@Body` | `z.object({ email: z.string().trim().min(1).max(255), password: z.string().min(1).max(1024) }).strict()` — **OQ-F3 Final (Option A)**: tanpa `.email()`; email/password kosong atau unknown properties → `400 VALIDATION_ERROR`; email non-kosong berformat tidak valid diteruskan ke `LoginUseCase` → `401 INVALID_CREDENTIALS` |
| `POST /auth/refresh` | Cookie only | Tidak memerlukan body; baca `req.cookies[REFRESH_TOKEN_COOKIE_NAME]` |
| `POST /auth/logout` | — | Tanpa body; identitas diambil eksklusif dari `@CurrentActor()` |
| `POST /auth/logout-all` | — | Tanpa body; identitas diambil eksklusif dari `@CurrentActor()` |
| `POST /users/:userId/sessions/revoke` | `@Param('userId')` + `@Body` | Param: `z.string().uuid('Invalid userId UUID')`; Body: `z.object({ reason: z.string().trim().min(1, 'Revocation reason is required').max(500) }).strict()` |

---

## 6. Cookie Lifecycle

Kebijakan cookie yang telah disepakati (dikelola terpusat melalui `AuthCookieHelper` di `presentation/helpers/auth-cookie.helper.ts`):

| Cookie | `HttpOnly` | `Secure` | `SameSite` | `Domain` | `Path` | `Max-Age` |
| :--- | :---: | :---: | :---: | :---: | :--- | :--- |
| `access_token` | `true` | `NODE_ENV === 'production'` | `'lax'` | *omitted* (host-only) | `/api/v1` | `15 * 60` s (15 menit) |
| `refresh_token` | `true` | `NODE_ENV === 'production'` | `'lax'` | *omitted* (host-only) | `/api/v1/auth/refresh` | `14 * 24 * 60 * 60` s (14 hari) |

### Matriks Siklus Hidup Cookie
- **Login berhasil**: Set `access_token` + `refresh_token`.
- **Refresh berhasil**: Overwrite `access_token` + `refresh_token` dengan token hasil rotasi.
- **Refresh gagal (reuse detected / revoked / expired / invalid / user unavailable)**: Clear `access_token` (`Path=/api/v1`) + clear `refresh_token` (`Path=/api/v1/auth/refresh`) via `res.clearCookie(name, matchingOptions)` (RFC 6265 exact path match!) sebelum melempar ulang error.
- **Logout & Logout-All**: Clear kedua cookie dengan exact matching options.
- **Admin Revoke**: Tidak mengubah cookie admin; session target dicabut di PostgreSQL sehingga request target berikutnya langsung ditolak `401 SESSION_REVOKED`.
- **Invalid/Expired Access Cookie pada Protected Route**: Ditolak `401` oleh `AccessTokenAuthGuard` (tanpa fallback ke Bearer).

---

## 7. Authentication & Authorization Matrix

| Endpoint | `AccessTokenAuthGuard` | `PermissionsGuard` | Resource / Domain Scope |
| :--- | :--- | :--- | :--- |
| `POST /api/v1/auth/login` | `@Public()` (bypass) | `@Public()` (bypass) | `LoginUseCase` (Argon2id + dummy verify + `FOR UPDATE` status check) |
| `POST /api/v1/auth/refresh` | `@Public()` (bypass) | `@Public()` (bypass) | `RefreshSessionTokenUseCase` (`FOR UPDATE` + F-03 matrix) |
| `POST /api/v1/auth/logout` | Wajib (`cookie` > `bearer`) | `@AuthenticatedOnly()` | Session ownership (`session.userId === actor.userId`) |
| `POST /api/v1/auth/logout-all` | Wajib (`cookie` > `bearer`) | `@AuthenticatedOnly()` | Strictly `actor.userId` |
| `POST /api/v1/users/:userId/sessions/revoke` | Wajib (`cookie` > `bearer`) | `@RequireAnyPermission('users.manage', 'users.deactivate')` | Non-Super-Admin tidak dapat mencabut session Super Admin |

---

## 8. CSRF Matrix

| Endpoint | Cookie Auth | Bearer Auth | Keterangan |
| :--- | :---: | :---: | :--- |
| `POST /api/v1/auth/login` | Exempt | Exempt | `@Public()` tanpa `@RequireCookieCsrf()` |
| `POST /api/v1/auth/refresh` | **WAJIB CSRF** (`Origin` + `X-Requested-With`) | **WAJIB CSRF** (`@RequireCookieCsrf()` dievaluasi sebelum Bearer exemption per koreksi E.2) | Mencegah cross-site refresh & token family poisoning |
| `POST /api/v1/auth/logout` | **WAJIB CSRF** | Exempt | Dilindungi `CsrfOriginGuard` |
| `POST /api/v1/auth/logout-all` | **WAJIB CSRF** | Exempt | Dilindungi `CsrfOriginGuard` |
| `POST /api/v1/users/:userId/sessions/revoke` | **WAJIB CSRF** | Exempt | Dilindungi `CsrfOriginGuard` |

---

## 9. Error Mapping (via Approved `GlobalExceptionFilter` E.3)

Tidak ada perubahan pada `GlobalExceptionFilter`; seluruh exception dari 5 Auth Use Cases sudah terpetakan:
- `ZodValidationPipe` / `InvalidRevocationReasonException` → `400 VALIDATION_ERROR` / `INVALID_REVOCATION_REASON`
- `InvalidCredentialsException` → `401 INVALID_CREDENTIALS`
- `TokenReuseDetectedException` → `401 TOKEN_REUSE_DETECTED` (commit-before-throw terjaga!)
- `SessionRevokedException` → `401 SESSION_REVOKED` (sanitized)
- `SessionExpiredException` → `401 SESSION_EXPIRED`
- `UserSuspended/Deactivated/Pending/Deleted/NotActiveException` → `401 ACCOUNT_UNAVAILABLE` (Decision E3)
- `CsrfOriginGuard` → `403 CSRF_VALIDATION_FAILED`
- `PermissionDeniedException` (termasuk Super Admin hierarchy) → `403 PERMISSION_DENIED`
- `EntityNotFoundException` (`targetUserId` tidak ditemukan) → `404 RESOURCE_NOT_FOUND`

---

## 10. PostgreSQL-Backed HTTP E2E Test Plan

### Database Target & Safety Guardrails
- **Target disetujui**: `localhost:5432`, DB `mso_recruitment`, schema `public`, `NODE_ENV=development`.
- **Fail-Closed Verification**: Wajib memanggil `verifyTargetDatabase()` sebelum fixture dibuat.
- **Zero Destructive Ops**: Dilarang `prisma migrate reset`, `DROP DATABASE`, `TRUNCATE`, atau mengubah data seed eksisting.
- **Isolation & Cleanup**: Semua user/role/session dibuat dengan UUID/email unik (`e2e-auth-<uuid>@rms.test`) dan dibersihkan di `finally` hanya untuk ID yang dicatat oleh tracker.

### 13+ Skenario E2E Wajib (Real NestJS Server + Native `fetch()` + Real PostgreSQL)
1. **Login berhasil**: `POST /auth/login` → `200`, `Set-Cookie` berisi `access_token` (`Path=/api/v1`, `HttpOnly`, `SameSite=Lax`) & `refresh_token` (`Path=/api/v1/auth/refresh`, `HttpOnly`, `SameSite=Lax`), row `user_sessions` & `last_login_at` + `AUTH_LOGIN_SUCCESS` tersimpan di PostgreSQL.
2. **Login gagal (generic error)**: Password salah & email tidak ada → sama-sama `401 INVALID_CREDENTIALS`, zero session dibuat.
3. **Login user inactive**: User `SUSPENDED` / `DEACTIVATED` → `401 INVALID_CREDENTIALS`, zero session dibuat.
4. **Refresh berhasil & token rotation**: `POST /auth/refresh` dengan `refresh_token` cookie + valid CSRF headers → `200`, `Set-Cookie` baru, di PostgreSQL `S1.revoke_reason = 'ROTATED'`, `S2` aktif dengan `token_family_id` & `absolute_expires_at` identik.
5. **Refresh token reuse**: Replay `S1` yang sudah `ROTATED` → `401 TOKEN_REUSE_DETECTED`, kedua cookie di-clear (`Max-Age=0` / expired), di PostgreSQL `S2` ikut tercabut (`REUSE_DETECTED`) & `TOKEN_REUSE_DETECTED` (`CRITICAL`) ter-commit!
6. **Logout current session**: Login 2 device (`S1`, `S2`) → `POST /auth/logout` dengan `S1` + CSRF → `200`, cookie cleared, `S1` tercabut (`USER_LOGOUT`), `S2` tetap aktif di PostgreSQL.
7. **Logout-all sessions**: `POST /auth/logout-all` + CSRF → `200` (`revokedCount >= 2`), semua session user tercabut, session user lain tidak tersentuh.
8. **Admin revoke session**: Admin (`users.manage` / `users.deactivate`) memanggil `POST /users/:targetId/sessions/revoke` dengan `{ reason }` → `200`, semua session target tercabut (`ADMIN_REVOCATION`), `business_audit_logs` + `security_event_logs` tercatat atomik.
9. **Request menggunakan revoked session**: Akses endpoint terautentikasi dengan access JWT dari session yang baru saja di-logout/di-revoke → `401 SESSION_REVOKED` langsung meski JWT belum expired.
10. **Request menggunakan expired session**: Akses endpoint dengan access JWT valid yang session-nya expired di PostgreSQL → `401 SESSION_EXPIRED`.
11. **Refresh tanpa CSRF**: `POST /auth/refresh` dengan cookie `refresh_token` valid tanpa `Origin` atau tanpa `X-Requested-With` → `403 CSRF_VALIDATION_FAILED`, session di PostgreSQL tidak berubah.
12. **Authorization untuk admin revoke**: User tanpa `users.manage`/`users.deactivate` → `403 PERMISSION_DENIED`; non-Super-Admin mencoba revoke Super Admin → `403 PERMISSION_DENIED`.
13. **Cookie lifecycle & clearing**: Verifikasi atribut `HttpOnly`, `SameSite=Lax`, host-only (tanpa `Domain=`), exact `Path=/api/v1` vs `Path=/api/v1/auth/refresh`, serta header clear cookie saat logout & refresh reuse failure.
14. *(Bonus concurrency)*: 2 concurrent `POST /auth/refresh` dengan token sama (`Promise.all`) terhadap PostgreSQL nyata → tepat 1 sukses (`200`) dan 1 gagal (`401 TOKEN_REUSE_DETECTED`) + family revoked.

---

## 11. Security Considerations

- **Cookie-Only Strict Token Delivery (OQ-F1 Final)**: Baik `access_token` maupun `refresh_token` dikirim eksklusif melalui HttpOnly cookies dan **tidak pernah** muncul pada JSON response body, log, maupun error payload; tidak ada mekanisme dual-mode/fallback body delivery. Header `Cache-Control: no-store` dan `Pragma: no-cache` wajib dipasang pada auth endpoints.
- **Exact RFC 6265 Cookie Clearing**: `clearCookie` wajib menyertakan `path`, `httpOnly`, `sameSite`, `secure` yang identik dengan saat set cookie.
- **No Business Logic in Controllers**: `AuthController` dan `UserSessionsController` hanya mengekstrak input tervalidasi (`ZodValidationPipe`), `@CurrentActor()`, `@RequestMetadata()`, memanggil Use Case, dan mengatur HTTP cookie/response.
- **Explicit `@Inject(...)` on Controllers**: Wajib pada seluruh constructor dependency controller agar 100% kompatibel dengan `tsx` maupun `nest build`.

---

## 12. Dependency & DI Requirements

- **Zero package baru dibutuhkan** (seluruh dependensi `jose`, `argon2`, `cookie-parser`, `zod` sudah terpasang).
- `IdentityAccessModule` sudah menyediakan & mengekspor semua 5 Use Cases; pada F.2 cukup mendaftarkan `AuthController` dan `UserSessionsController` pada array `controllers: [AuthController, UserSessionsController]` di `IdentityAccessModule`.

---

## 13. Implementation File Plan (Untuk Stage 3C.2-F.2 & F.3 — Belum Dikerjakan)

| File | Action | Layer | Menyentuh Frozen Layer? |
| :--- | :---: | :--- | :---: |
| `apps/api/src/modules/identity-access/presentation/helpers/auth-cookie.helper.ts` | Create | Presentation | Tidak |
| `apps/api/src/modules/identity-access/presentation/dtos/auth.http-dto.ts` | Create | Presentation | Tidak |
| `apps/api/src/modules/identity-access/presentation/controllers/auth.controller.ts` | Create (`@Controller('auth')`) | Presentation | Tidak |
| `apps/api/src/modules/identity-access/presentation/controllers/user-sessions.controller.ts` | Create (`@Controller('users')`) | Presentation | Tidak |
| `apps/api/src/modules/identity-access/presentation/index.ts` | Create | Presentation | Tidak |
| `apps/api/src/modules/identity-access/identity-access.module.ts` | Modify (`controllers: [AuthController, UserSessionsController]` only) | Module Wiring | Tidak |
| `apps/api/test/presentation/auth-cookie.helper.unit.test.ts` | Create | Unit Test | Tidak |
| `apps/api/test/e2e/http-authentication-postgresql.e2e.test.ts` | Create | PG HTTP E2E | Tidak |

---

## 14. Finalized Decisions & Verification Findings

### Keputusan Project Owner (FINAL — Zero Open Questions)
1. **OQ-F1 — APPROVED: OPTION A (COOKIE-ONLY STRICT)**:
   - `access_token` dan `refresh_token` hanya dikirim melalui HttpOnly cookies.
   - `POST /api/v1/auth/login` hanya mengembalikan `{ user, sessionId, accessTokenExpiresAt }`.
   - `POST /api/v1/auth/refresh` hanya mengembalikan `{ sessionId, accessTokenExpiresAt }`.
   - Tidak ada `accessToken`/`refreshToken` di JSON body dan tidak ada fallback dual-mode.
2. **OQ-F2 — APPROVED: OPTION A (TWO CONTROLLERS)**:
   - `AuthController` (`@Controller('auth')`) untuk `login`, `refresh`, `logout`, `logout-all`.
   - `UserSessionsController` (`@Controller('users')`) untuk `POST /api/v1/users/:userId/sessions/revoke`.
   - Keduanya didaftarkan terpisah pada `IdentityAccessModule`.
3. **OQ-F3 — APPROVED: OPTION A (GENERIC INVALID CREDENTIALS)**:
   - `POST /api/v1/auth/login` menggunakan `email: z.string().trim().min(1).max(255)` (tanpa `.email()`), `password: z.string().min(1).max(1024)`, dan `.strict()`.
   - Email kosong, password kosong, atau unknown properties menghasilkan `400 VALIDATION_ERROR`.
   - Email non-kosong dengan format tidak valid diteruskan ke `LoginUseCase` dan menghasilkan `401 INVALID_CREDENTIALS`.

### Verification Finding — `AdminRevokeUserSessionsUseCase` Permission & Hierarchy Audit
Audit langsung terhadap [`admin-revoke-user-sessions.use-case.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/modules/identity-access/application/use-cases/admin-revoke-user-sessions.use-case.ts#L49-L82) dan [`actor-context.port.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/application/ports/common/actor-context.port.ts):
- **Permission aktual yang diperiksa Use Case (L49–L55)**:
  `actor.effectivePermissions.includes('users.manage') || actor.effectivePermissions.includes('users.deactivate')` (ANY semantics); jika tidak terpenuhi melempar `PermissionDeniedException('users.manage')`.
- **Super Admin hierarchy check aktual (L68–L81)**:
  Mengambil active roles target melalui `roleRepo.findActiveRolesByUserId(targetUserId, tx)` dan membandingkan `targetIsSuperAdmin` terhadap `actor.activeRoles.includes(Role.SUPER_ADMIN_SLUG)` (`'super-admin'`). Jika target Super Admin dan actor bukan Super Admin, melempar `PermissionDeniedException('super-admin.session_revocation')` (`403`).
- **Kesesuaian `ActorContext`**: `ActorContext` yang dibangun oleh `ActorContextBuilderService` menyediakan `activeRoles` (slug aktif) dan `effectivePermissions` (canonical keys terkini), sehingga sepenuhnya memenuhi kebutuhan Use Case.
- **Kesimpulan Decorator Controller**: `@RequireAnyPermission('users.manage', 'users.deactivate')` pada `UserSessionsController` **100% sesuai** dengan kontrak `AdminRevokeUserSessionsUseCase`, sementara pengecekan hierarki Super Admin tetap ditangani oleh Application Layer tanpa duplikasi logika bisnis di controller.

---

## 15. Recommendation for Stage 3C.2-F.2

Seluruh keputusan desain (**OQ-F1**, **OQ-F2**, **OQ-F3**) dan hasil audit kontrak Use Case telah final tanpa open questions tersisa. **Desain SIAP masuk ke Stage 3C.2-F.2** begitu Project Owner memberikan otorisasi eksplisit:
- **F.2**: Implementasi `AuthCookieHelper` (+ unit tests), `auth.http-dto.ts`, `AuthController`, `UserSessionsController`, dan registrasi keduanya di `IdentityAccessModule`.
- **F.3**: Implementasi full PostgreSQL-backed HTTP E2E suite (`http-authentication-postgresql.e2e.test.ts`) terhadap `mso_recruitment` dengan `verifyTargetDatabase()` + cleanup fixture terisolasi.

---

**Scope Protection Confirmation (Stage 3C.2-F.1):**
- Zero perubahan pada source code, tests, frozen layers, Prisma schema, SQL migrations, database, `.env`, maupun Git.
- Hanya 1 file desain dibuat: `docs/STAGE-3C.2-F1-AUTH-HTTP-DESIGN.md`.
- **STOP — menunggu review & persetujuan eksplisit Project Owner sebelum memulai F.2.**
