# Stage 3C.2 — HTTP Authentication: Implementation Plan

**Project:** Recruitment Management System (RMS)  
**Stage:** Phase 1.4-C — Stage 3C.2 (HTTP Authentication — Implementation Plan, Rev. 2 after PO Authorization)  
**Mode:** Plan Approved (`AUTH-01` – `AUTH-05`); **Stage 3C.2-A ONLY Authorized** (Substages B–F Gated)  
**Date:** 2026-11-19  

---

## 1. Tujuan & Scope

### 1.1 Tujuan
Menyusun rencana implementasi bertahap, terukur, dan dapat direview secara independen untuk **Stage 3C.2 — HTTP Authentication** yang merealisasikan seluruh keputusan desain yang telah disetujui pada:
- **Stage 3C.1**: `PO-01` – `PO-08` & `PO-09 Option A` (Session-based Authentication).
- **Stage 3C.1-B**: `SM-01` – `SM-05` (`user_sessions` schema, strict zero-grace rotation, per-reason F-03 reuse detection, F-04 strict `<` cleanup with `FOR UPDATE SKIP LOCKED`, Web Locks + fail-closed fallback).
- **Stage 2.2 & Stage 3B**: Frozen Domain, Core Ports, Application Use Cases, dan `PrismaUnitOfWork` (`maxWait: 5000ms`, `timeout: 10000ms`, no automatic retry).

### 1.2 Di Dalam Scope Stage 3C.2
1. Prisma model `UserSession` + SQL migration `user_sessions` (eksekusi keputusan **SM-04**).
2. Adapter `PrismaUserSessionRepository` (9 method frozen `IUserSessionRepository`) + DI wiring.
3. Adapter `Rs256TokenService` (`ITokenService`), `Argon2PasswordHasher` (`IPasswordHasher`), dan validasi env RS256.
4. `RefreshSessionTokenUseCase`, `LoginUseCase` *(tergantung persetujuan `AUTH-01`)*, dan `IdentityAccessModule`.
5. Shared HTTP Security Layer (`AccessTokenAuthGuard`, `CsrfOriginGuard`, `PermissionsGuard`, `ZodValidationPipe`, `GlobalExceptionFilter`, decorators, `cookie-parser`, `trust proxy`).
6. `AuthController` (`/api/v1/auth/login`, `/refresh`, `/logout`, `/logout-all`, `/users/:userId/sessions/revoke`) + PostgreSQL-backed HTTP E2E suite.

### 1.3 Di Luar Scope Stage 3C.2
- Access Management HTTP Controllers (`PermissionsController`, `RolesController`, `UserRolesController`) → **Stage 3C.3**.
- Background cleanup worker (`apps/worker`) → tahap worker tersendiri.
- Frontend Next.js Web Locks / `BroadcastChannel` implementation → tahap frontend (kontrak koordinasi sudah final di Stage 3C.1-B F-02).
- `GET /api/v1/auth/me` (`GetCurrentUserUseCase` + `PrismaMenuRepository`) → disarankan ditunda (`AUTH-04`).
- Modifikasi pada Domain, Core Ports, atau Application Use Cases yang sudah frozen.

---

## 2. Target Architecture & Dependency Map

```text
[Stage 3C.2-A] Schema & Migration: user_sessions (SM-04: 1 FK, 4 CHECKs, 7 Indexes)
       │
       ▼
[Stage 3C.2-B] PrismaUserSessionRepository + USER_SESSION_REPOSITORY_PORT + PG Integration Tests (ST-01..13, CT-01..06)
       │
       ▼
[Stage 3C.2-C] Rs256TokenService (ITokenService) + Argon2PasswordHasher (IPasswordHasher) + Env Validator
       │
       ▼
[Stage 3C.2-D] RefreshSessionTokenUseCase + LoginUseCase (AUTH-01) + IdentityAccessModule Wiring
       │
       ▼
[Stage 3C.2-E] Shared HTTP Security Layer (cookie-parser, AccessTokenAuthGuard, CsrfOriginGuard,
               PermissionsGuard, ZodValidationPipe, GlobalExceptionFilter, Decorators, Health @Public)
       │
       ▼
[Stage 3C.2-F] AuthController + Zod HTTP DTOs + Cookie Helper + Full PostgreSQL HTTP E2E Suite
```

---

## 3. Urutan Substage & Rincian Teknis

---

### Substage 3C.2-A — Database Schema & Migration (`user_sessions`) — **COMPLETE (Awaiting Gate 1 Review)**

1. **Nama & Tujuan**: Implementasi Prisma model `UserSession` dan SQL migration `user_sessions` sesuai desain **SM-04** yang telah disetujui.
2. **Scope Pekerjaan**:
   - Tambahkan model `UserSession` (`@@map("user_sessions")`) dan relasi `sessions UserSession[]` pada `User` di `schema.prisma`.
   - Buat SQL migration baru yang menambahkan tabel `user_sessions`, 1 FK (`user_sessions_user_id_fkey`, `ON DELETE CASCADE`), 4 CHECK constraints (`chk_user_sessions_token_hash_sha256`, `chk_user_sessions_expiry_bounds`, `chk_user_sessions_revocation_pair`, `chk_user_sessions_revoke_reason`), dan 7 index/constraint entries (PK `id`, UNIQUE `refresh_token_hash`, 5 secondary indexes termasuk `user_sessions_absolute_expires_at_idx` dan partial `user_sessions_revoked_at_idx`).
   - Jalankan `prisma:validate`, `prisma:generate`, dan `prisma migrate deploy` (non-destruktif; tanpa `migrate reset`).
3. **File yang Akan Dibuat**:
   - `apps/api/prisma/migrations/<timestamp>_add_user_sessions/migration.sql`
   - `apps/api/test/database/user-sessions-schema.test.ts` (verifikasi 4 CHECK constraints, FK, UNIQUE hash, dan 7 indexes terhadap PostgreSQL)
4. **File yang Akan Diubah**:
   - `apps/api/prisma/schema.prisma` (additive model `UserSession` + relation field pada `User` saja)
5. **File yang Tidak Boleh Disentuh**:
   - Seluruh migration lama, `apps/api/prisma/seed.ts`, seluruh Domain/Core Ports/Application/Infrastructure source files.
6. **Dependency & Status**: **AUTH-05 telah disetujui Project Owner**; **Stage 3C.2-A sudah selesai dieksekusi** (migration `20261120085800_add_user_sessions` terpasang; menunggu review & persetujuan Gate 1 dari Project Owner sebelum Stage 3C.2-B).
7. **Unit Test**: N/A (schema layer).
8. **Integration Test**: `user-sessions-schema.test.ts` memverifikasi eksistensi tabel, 1 FK, 4 CHECK constraints (negatif test SQLSTATE `23514`), UNIQUE `refresh_token_hash` (`P2002`), dan seluruh 7 index di `pg_indexes`.
9. **E2E Test**: N/A.
10. **Acceptance Criteria**:
    - `pnpm --filter @repo/api prisma:validate` & `prisma:generate` exit 0.
    - Migration terpasang bersih di `mso_recruitment` tanpa kehilangan data atau tabel eksisting.
    - Seluruh **229 existing tests** + schema test baru lulus 100% — **Hasil Terverifikasi**:
      - Existing tests: **229 PASS** sebelum dan sesudah migration (182 unit/contract + 19 PG integration + 28 DB schema).
      - New `user_sessions` schema tests (`user-sessions-schema.test.ts`): **4 PASS**.
      - Total setelah migration: **233 PASS, 0 FAIL, 0 SKIP**.
11. **Risiko & Mitigasi (COR-01 & COR-04 Applied)**: *Risiko*: Drift antara Prisma DDL dan raw SQL CHECK/partial index, atau salah target database. *Mitigasi*:
    - **COR-01 (Controlled SQL Migration)**: Buat file SQL migration baru secara terkontrol (`apps/api/prisma/migrations/<timestamp>_add_user_sessions/migration.sql`) **tanpa** menggunakan `prisma migrate dev --create-only`, **tanpa** mengubah migration lama, review SQL sebelum diterapkan, jalankan `prisma validate` & `prisma generate`, lalu terapkan dengan `prisma migrate deploy` (dilarang `migrate reset`, `DROP DATABASE`, `TRUNCATE`).
    - **COR-04 (Target DB Verification)**: Verifikasi host (`localhost`), port (`5432`), database (`mso_recruitment`), schema (`public`), `inet_server_addr()` (`127.0.0.1`/`::1`), dan environment local development sebelum menjalankan `prisma migrate deploy`.
    - **COR-05 (Test Baseline)**: Catat baseline seluruh existing test suite, typecheck, lint, dan build sebelum migration dan bandingkan setelah migration.

---

### Substage 3C.2-B — `PrismaUserSessionRepository` Adapter & DI Wiring

1. **Nama & Tujuan**: Mengimplementasikan adapter `PrismaUserSessionRepository` untuk seluruh 9 method frozen `IUserSessionRepository` dan mendaftarkannya di NestJS DI.
2. **Scope Pekerjaan**:
   - Implementasi `PrismaUserSessionRepository` menggunakan `resolvePrismaClient(this.prisma, tx)`, `IClockPort`, dan `mapPrismaDatabaseError`.
   - `findByTokenHashForUpdate`: parameterized `Prisma.sql` `SELECT ... FROM user_sessions WHERE refresh_token_hash = ${hash} FOR UPDATE` (wajib `tx`).
   - `revokeSession` / `revokeTokenFamily` / `revokeAllUserSessions`: filter `WHERE revoked_at IS NULL` agar metadata original tidak pernah tertimpa.
   - `deleteExpiredSessions(olderThan)`: loop batch maks 1,000 baris (`SM-03`) dengan CTE `FOR UPDATE SKIP LOCKED` dan predikat strict `<` F-04 (`SM-01` Option A).
   - Tambahkan `USER_SESSION_REPOSITORY_PORT` ke `port.tokens.ts` dan daftarkan di `PersistenceModule`.
3. **File yang Akan Dibuat**:
   - `apps/api/src/infrastructure/repositories/prisma-user-session.repository.ts`
   - `apps/api/test/infrastructure/prisma-user-session.repository.test.ts` (unit tests)
   - `apps/api/test/integration/user-session-postgresql.integration.test.ts` (PostgreSQL integration tests)
4. **File yang Akan Diubah**:
   - `apps/api/src/infrastructure/repositories/index.ts` (export)
   - `apps/api/src/infrastructure/di/port.tokens.ts` (tambah `USER_SESSION_REPOSITORY_PORT`)
   - `apps/api/src/infrastructure/persistence/persistence.module.ts` (wire `PrismaUserSessionRepository`)
   - `apps/api/test/infrastructure/nestjs-di-wiring.test.ts` (verifikasi token baru)
5. **File yang Tidak Boleh Disentuh**:
   - `IUserSessionRepository` (frozen), `UserSession` (frozen), `PrismaUnitOfWork`, 5 repository Stage 3B, `AccessManagementModule`.
6. **Dependency**: Stage 3C.2-A selesai & disetujui.
7. **Unit Test**: Mapping domain, validasi foreign `tx` (`InvalidTransactionContextException`), error mapping `P2002` → `DuplicateResourceException` & `P2025` → `EntityNotFoundException`.
8. **Integration Test**: Seluruh skenario **ST-01 – ST-13** dan boundary cleanup **CT-01 – CT-06** dari Stage 3C.1-B against real PostgreSQL (`mso_recruitment` + `verifyTargetDatabase()` + `FixtureTracker`).
9. **E2E Test**: N/A.
10. **Acceptance Criteria**:
    - 100% pass untuk unit test, DI wiring test, dan seluruh 19 skenario PostgreSQL integration (`ST-01..13`, `CT-01..06`).
    - `pnpm typecheck`, `pnpm lint`, `pnpm --filter @repo/api build` exit 0.
11. **Risiko & Mitigasi**: *Risiko*: `FOR UPDATE` atau CTE batch `SKIP LOCKED` raw SQL mapping kolom salah. *Mitigasi*: Parameterized `Prisma.sql` dengan explicit alias camelCase dan uji deterministik `Deferred` barrier + `pg_locks`.

---

### Substage 3C.2-C — Token Service (`ITokenService`), Password Hasher & Auth Env Config

1. **Nama & Tujuan**: Implementasi adapter kriptografi `Rs256TokenService` (`ITokenService`), `Argon2PasswordHasher` (`IPasswordHasher`), serta validasi environment RS256.
2. **Scope Pekerjaan**:
   - Instalasi dependensi yang disetujui (**AUTH-02**, mis. `jose`, `argon2`).
   - Implementasi `Rs256TokenService`: sign & verify RS256 JWT (TTL 15 menit, `kid`, `sub`, `sid`, `token_use: 'access'`, `iss`, `aud`; algorithm pinning strictly `RS256`), 32-byte CSPRNG opaque refresh/reset tokens (`node:crypto`), dan SHA-256 lowercase 64-char hex digest (`hashToken`).
   - Implementasi `Argon2PasswordHasher` (`hash`, `verify` dengan Argon2id).
   - Perluas `env.validator.ts` & `.env.example` sesuai **AUTH-03** (RS256 key loading tanpa mencetak private key ke log!).
   - Daftarkan `TOKEN_SERVICE_PORT` dan `PASSWORD_HASHER_PORT` di `port.tokens.ts` dan `PersistenceModule`.
3. **File yang Akan Dibuat**:
   - `apps/api/src/infrastructure/services/rs256-token.service.ts`
   - `apps/api/src/infrastructure/services/argon2-password.hasher.ts`
   - `apps/api/test/infrastructure/rs256-token.service.test.ts`
   - `apps/api/test/infrastructure/argon2-password.hasher.test.ts`
4. **File yang Akan Diubah**:
   - `apps/api/package.json` & `pnpm-lock.yaml` (hanya dependensi yang disetujui `AUTH-02`)
   - `apps/api/src/common/config/env.validator.ts` & `apps/api/.env.example`
   - `apps/api/src/infrastructure/services/index.ts`
   - `apps/api/src/infrastructure/di/port.tokens.ts`
   - `apps/api/src/infrastructure/persistence/persistence.module.ts`
5. **File yang Tidak Boleh Disentuh**:
   - Frozen Domain, Core Ports (`ITokenService`, `IPasswordHasher`), Application Use Cases, Prisma schema/migrations.
6. **Dependency**: Persetujuan `AUTH-02` & `AUTH-03`. (Independen secara kode dari 3C.2-B, tetapi dieksekusi berurutan agar review terfokus.)
7. **Unit Test**: RS256 sign/verify valid, expired token rejected, wrong algorithm (`HS256`/`none`) rejected, wrong `token_use`/`iss`/`aud` rejected, `kid` header present, 32-byte opaque uniqueness & SHA-256 64-hex match, Argon2id hash/verify + wrong password fails.
8. **Integration Test**: DI wiring test memastikan `TOKEN_SERVICE_PORT` & `PASSWORD_HASHER_PORT` ter-resolve.
9. **E2E Test**: N/A.
10. **Acceptance Criteria**:
    - Seluruh unit tests & DI tests lulus 100%; private key tidak pernah tercetak di log.
    - `typecheck`, `lint`, `build` exit 0.
11. **Risiko & Mitigasi**: *Risiko*: Algorithm confusion attack (mis. JWT `alg: none` atau `HS256`). *Mitigasi*: Pin secara ketat `algorithms: ['RS256']` pada verifikasi dan uji eksplisit pada unit test.

---

### Substage 3C.2-D — Auth Use Cases (`RefreshSessionTokenUseCase` & `LoginUseCase`) & `IdentityAccessModule`

1. **Nama & Tujuan**: Implementasi `RefreshSessionTokenUseCase`, `LoginUseCase` *(sesuai keputusan `AUTH-01`)*, dan wiring `IdentityAccessModule`.
2. **Scope Pekerjaan**:
   - *(Jika `AUTH-01` Option A disetujui)*: Tambahkan port aditif `IUserCredentialRepository` (`findCredentialsByEmail`) + adapter `PrismaUserCredentialRepository` + token `USER_CREDENTIAL_REPOSITORY_PORT` tanpa mengubah frozen `IUserRepository` atau `User`.
   - Implementasi `LoginUseCase`: normalisasi email, verifikasi credential via `IUserCredentialRepository` (`AUTH-01` Option A, constant-time / timing-safe dummy verify jika user tidak ada agar anti-enumeration), `user.ensureCanAuthenticate()`, `UserSession.createInitial(...)`, `create(session, tx)`, `userRepo.updateLastLogin(...)` *(COR-02 verified: sudah tersedia di frozen `IUserRepository` & `PrismaUserRepository`)*, log `AUTH_LOGIN_SUCCESS` / `AUTH_LOGIN_FAILED`, terbitkan access + refresh token.
   - Implementasi `RefreshSessionTokenUseCase`: `findByTokenHashForUpdate(hash, tx)` dalam `IUnitOfWork.execute()`, `switch (session.revokeReason)` sesuai matriks **F-03** (`ROTATED` → `revokeTokenFamily` + `CRITICAL` log + return sentinel agar commit sebelum throw `TokenReuseDetectedException`; `REUSE_DETECTED` → idempotent + `WARN`; `USER_LOGOUT`/`PASSWORD_CHANGED`/`ADMIN_REVOCATION` → throw `SessionRevokedException`), `session.ensureValid(now)`, `user.ensureCanAuthenticate()`, `session.rotate(...)`, `update(old, tx)`, `create(next, tx)`.
   - Buat `IdentityAccessModule` yang me-wire `LoginUseCase`, `RefreshSessionTokenUseCase`, serta 3 frozen use cases (`LogoutCurrentSessionUseCase`, `LogoutAllOwnSessionsUseCase`, `AdminRevokeUserSessionsUseCase`) via `useFactory`, lalu daftarkan di `AppModule`.
3. **File yang Akan Dibuat**:
   - `apps/api/src/application/ports/repositories/user-credential.repository.port.ts` *(additive — hanya jika `AUTH-01` Option A disetujui)*
   - `apps/api/src/infrastructure/repositories/prisma-user-credential.repository.ts` *(jika `AUTH-01` Option A)*
   - `apps/api/src/modules/identity-access/application/use-cases/login.use-case.ts` *(jika `AUTH-01` Option A)*
   - `apps/api/src/modules/identity-access/application/use-cases/refresh-session-token.use-case.ts`
   - `apps/api/src/modules/identity-access/identity-access.module.ts`
   - `apps/api/test/application/auth-use-cases.application.test.ts`
   - `apps/api/test/integration/auth-use-cases-postgresql.integration.test.ts`
4. **File yang Akan Diubah**:
   - `apps/api/src/modules/identity-access/application/dtos/identity-access.dtos.ts` *(additive command/result DTOs untuk Login & Refresh — atau file DTO baru `auth-session.dtos.ts` agar file frozen existing tidak tersentuh!)* → **Gunakan file baru `auth-session.dtos.ts` agar file existing tetap 100% untouched!**
   - `apps/api/src/modules/identity-access/application/index.ts` (export use cases baru)
   - `apps/api/src/app.module.ts` (import `IdentityAccessModule`)
   - `apps/api/src/infrastructure/di/port.tokens.ts` & `persistence.module.ts` *(jika `AUTH-01` Option A)*
5. **File yang Tidak Boleh Disentuh**:
   - Frozen `IUserRepository`, `IUserSessionRepository`, `User`, `UserSession`, 5 existing Identity-Access use cases, seluruh Access Management module.
6. **Dependency**: Stages 3C.2-B & 3C.2-C selesai + keputusan `AUTH-01`.
7. **Unit Test**: Login valid/invalid/suspended/deactivated/pending, Refresh valid/expired/revoked per semua 5 `SessionRevokeReason` (F-03), verifikasi sentinel commit pada `ROTATED` reuse.
8. **Integration Test**: PostgreSQL integration untuk `LoginUseCase`, `RefreshSessionTokenUseCase` (atomic rotation, concurrent refresh barrier `FOR UPDATE`, reuse detection commit persistence, `USER_LOGOUT` tidak men-trigger family revoke), `LogoutCurrentSessionUseCase`, `LogoutAllOwnSessionsUseCase`, `AdminRevokeUserSessionsUseCase`.
9. **E2E Test**: N/A (HTTP controller di 3C.2-F).
10. **Acceptance Criteria**:
    - Seluruh unit & PostgreSQL integration tests lulus 100%; bukti eksplisit di DB bahwa `revokeTokenFamily` + `CRITICAL` event ter-commit meski `RefreshSessionTokenUseCase` melempar `TokenReuseDetectedException`.
11. **Risiko & Mitigasi**: *Risiko*: Account enumeration pada login error message/timing. *Mitigasi*: Generic `InvalidCredentialsException` untuk email tidak ditemukan maupun password salah + dummy Argon2id verify saat email tidak ditemukan.

---

### Substage 3C.2-E — Shared HTTP Security Layer (Guards, Pipes, Filters, Decorators, Cookie & CSRF)

1. **Nama & Tujuan**: Membangun fondasi HTTP Presentation security lintas-modul sesuai desain Stage 3C.1 (`PO-01` – `PO-08`) & Stage 3C.1-B.
2. **Scope Pekerjaan**:
   - Install `cookie-parser`, `@types/cookie-parser`, dan `zod` di `apps/api/package.json`.
   - Update `main.ts`: register `cookieParser()`, `app.set('trust proxy', 'loopback')`, dan basic security headers.
   - Implementasi `apps/api/src/common/http/`:
     - `decorators/`: `@Public()`, `@AuthenticatedOnly()`, `@CurrentActor()`, `@RequestMetadata()`, `@RequirePermissions()`, `@RequireAnyPermission()`.
       - **Semantik Dekorator Akses (COR-03)**:
         - `@Public()`: tidak memerlukan autentikasi.
         - `@AuthenticatedOnly()`: wajib autentikasi (`AccessTokenAuthGuard` + `CsrfOriginGuard` bila cookie), tanpa permission administratif tambahan (digunakan pada `/api/v1/auth/logout` dan `/api/v1/auth/logout-all`).
         - `@RequirePermissions(...keys)`: wajib autentikasi dan seluruh permission yang diminta.
         - `@RequireAnyPermission(...keys)`: wajib autentikasi dan minimal satu permission yang diminta.
         - Route tanpa deklarasi akses yang valid harus **default-deny** (`403 Forbidden`).
     - `guards/access-token-auth.guard.ts`: Cookie (`access_token`) + Bearer fallback (`PO-02`), RS256 verify, `findById(sid)` (read-only), `session.userId === claims.sub`, `session.ensureValid(now)`, `user.ensureCanAuthenticate()`, live `ActorContext` (`findRolesByUserId` → `RoleAssignmentAggregate.activeRoles` → `findByRoleIds`).
     - `guards/csrf-origin.guard.ts`: `Origin` allowlist + `X-Requested-With: XMLHttpRequest` **khusus** untuk mutasi berbasis cookie (`PO-02`).
     - `guards/permissions.guard.ts`: default-deny canonical permission check (`ALL` / `ANY`).
     - `pipes/zod-validation.pipe.ts` (`PO-01`, `.strict()` unknown property rejection).
     - `filters/global-exception.filter.ts`: mapping seluruh Domain, Application, Infrastructure, Prisma, dan HTTP exceptions ke `ApiErrorResponse` tanpa kebocoran SQL/stack trace (termasuk `PO-05`: `SystemRoleModificationException` → `403`).
     - `helpers/api-response.helper.ts` (`ok`, `created`, `paginated`).
   - Daftarkan global guards & filter via `APP_GUARD` / `APP_FILTER` di `AppModule`.
   - Tambahkan `@Public()` pada `HealthController` agar liveness/readiness tetap dapat diakses publik.
3. **File yang Akan Dibuat**:
   - Seluruh file di `apps/api/src/common/http/` sesuai struktur Stage 3C.1 Section 2.1.
   - `apps/api/test/presentation/http-security-layer.unit.test.ts`
4. **File yang Akan Diubah**:
   - `apps/api/package.json` & `pnpm-lock.yaml` (`cookie-parser`, `@types/cookie-parser`, `zod`)
   - `apps/api/src/main.ts`
   - `apps/api/src/app.module.ts`
   - `apps/api/src/health/health.controller.ts` (tambah `@Public()`)
5. **File yang Tidak Boleh Disentuh**:
   - Seluruh frozen Domain, Core Ports, Application Use Cases, dan Prisma schema/migrations.
6. **Dependency**: Stages 3C.2-B & 3C.2-C selesai.
7. **Unit Test**: `AccessTokenAuthGuard` (cookie, bearer, missing, expired, revoked session, wrong `userId`, suspended user, live permission union), `CsrfOriginGuard` (cookie mutation pass/fail, bearer mutation exempt, GET exempt), `PermissionsGuard` (default-deny, ALL, ANY, `@Public()`), `ZodValidationPipe` (strict unknown field rejected), `GlobalExceptionFilter` (semua exception class + tidak ada kebocoran stack/SQL).
8. **Integration Test**: NestJS DI wiring test dengan global guards & filter terpasang.
9. **E2E Test**: Verifikasi `/api/v1/health/liveness` tetap `200 OK` meski global guards aktif.
10. **Acceptance Criteria**:
    - Seluruh unit tests & DI tests lulus 100%; `HealthController` tetap public; zero leakage pada error responses.
11. **Risiko & Mitigasi**: *Risiko*: Urutan eksekusi `APP_GUARD` salah (mis. `PermissionsGuard` jalan sebelum `AccessTokenAuthGuard`). *Mitigasi*: Daftarkan berurutan: 1) `AccessTokenAuthGuard`, 2) `CsrfOriginGuard`, 3) `PermissionsGuard`, dan uji urutan di test.

---

### Substage 3C.2-F — `AuthController` & Full PostgreSQL-Backed HTTP E2E Suite

1. **Nama & Tujuan**: Mengekspos endpoint HTTP Authentication dan memverifikasi seluruh siklus hidup autentikasi & session end-to-end terhadap PostgreSQL nyata.
2. **Scope Pekerjaan**:
   - Implementasi `apps/api/src/modules/identity-access/presentation/`:
     - `controllers/auth.controller.ts`:
       - `POST /api/v1/auth/login` (`@Public()`) — set `access_token` (`Path=/api/v1`) & `refresh_token` (`Path=/api/v1/auth/refresh`) HttpOnly cookies.
       - `POST /api/v1/auth/refresh` (`@Public()`, dilindungi `CsrfOriginGuard` untuk cookie) — rotate & set cookie baru; clear kedua cookie pada reuse/revoked error.
       - `POST /api/v1/auth/logout` (`@AuthenticatedOnly()`, COR-03) — wajib autentikasi + `CsrfOriginGuard` bila cookie, tanpa permission administratif; panggil `LogoutCurrentSessionUseCase` + clear kedua cookie dengan exact matching `Path`.
       - `POST /api/v1/auth/logout-all` (`@AuthenticatedOnly()`, COR-03) — wajib autentikasi + `CsrfOriginGuard` bila cookie, tanpa permission administratif; panggil `LogoutAllOwnSessionsUseCase` + clear kedua cookie.
       - `POST /api/v1/users/:userId/sessions/revoke` (`@RequireAnyPermission('users.manage', 'users.deactivate')`) — panggil `AdminRevokeUserSessionsUseCase`.
     - `dtos/auth.http-dto.ts` (Zod `.strict()` schemas).
     - `helpers/auth-cookie.helper.ts` (`HttpOnly`, `Secure` di prod, `SameSite=Lax`, host-only, exact `Path` set & clear per RFC 6265).
   - Daftarkan `AuthController` di `IdentityAccessModule`.
   - Implementasi full HTTP E2E suite menggunakan Node 20+ native `fetch()` (`PO-08`), `verifyTargetDatabase()`, dan `E2EFixtureTracker`.
3. **File yang Akan Dibuat**:
   - `apps/api/src/modules/identity-access/presentation/controllers/auth.controller.ts`
   - `apps/api/src/modules/identity-access/presentation/dtos/auth.http-dto.ts`
   - `apps/api/src/modules/identity-access/presentation/helpers/auth-cookie.helper.ts`
   - `apps/api/src/modules/identity-access/presentation/index.ts`
   - `apps/api/test/e2e/http-authentication.e2e.test.ts`
4. **File yang Akan Diubah**:
   - `apps/api/src/modules/identity-access/identity-access.module.ts` (register `AuthController`)
5. **File yang Tidak Boleh Disentuh**:
   - Frozen Domain, Core Ports, Application Use Cases, `seed.ts`, Prisma schema/migrations.
6. **Dependency**: Stages 3C.2-D & 3C.2-E selesai & disetujui.
7. **Unit Test**: `auth-cookie.helper.ts` (verifikasi `Set-Cookie` flags, `Path=/api/v1`, `Path=/api/v1/auth/refresh`, `HttpOnly`, `SameSite=Lax`, `Secure`, host-only, exact clear headers).
8. **Integration Test**: Sudah tercakup di 3C.2-B & 3C.2-D.
9. **E2E Test**: Seluruh 16 kategori wajib di Section 4 di bawah terhadap PostgreSQL nyata (`mso_recruitment`).
10. **Acceptance Criteria**:
    - 100% E2E test pass dengan 0 leftover fixture di DB.
    - `pnpm typecheck`, `pnpm lint`, `pnpm --filter @repo/api build`, seluruh unit/integration/E2E tests lulus.
11. **Risiko & Mitigasi**: *Risiko*: Endpoint `/auth/logout` dan `/auth/logout-all` terblokir default-deny `PermissionsGuard` karena tidak membutuhkan admin permission. *Mitigasi*: Sediakan decorator eksplisit `@AuthenticatedOnly()` (atau `@AllowAnyAuthenticated()`) yang tetap mewajibkan `AccessTokenAuthGuard` + `CsrfOriginGuard`, namun secara eksplisit menyatakan tidak butuh canonical admin permission (tetap default-deny untuk route tanpa decorator!).

---

## 4. Test Strategy Matrix (16 Mandatory Categories)

| # | Skenario Pengujian | Unit Test | PG Integration Test | HTTP E2E Test (`fetch()`) |
| :-: | :--- | :---: | :---: | :---: |
| 1 | **Login berhasil & gagal** (password salah, email tidak ada, anti-enumeration) | ✅ (`LoginUseCase`) | ✅ (`3C.2-D`) | ✅ (`POST /auth/login` → `200`/`401`) |
| 2 | **Access token valid, invalid, expired** (algorithm pinning `RS256`, `kid`, tampered claims) | ✅ (`Rs256TokenService` & `AccessTokenAuthGuard`) | — | ✅ (`200` / `401`) |
| 3 | **Session tidak ditemukan atau sudah dicabut** (`sid` revoked/missing/wrong `userId`) | ✅ (`AccessTokenAuthGuard`) | ✅ (`ST-08`) | ✅ (`401` immediate revocation) |
| 4 | **User tidak aktif / tidak dapat autentikasi** (`SUSPENDED`, `DEACTIVATED`, `PENDING_VERIFICATION`, soft-deleted) | ✅ (`AccessTokenAuthGuard` & `LoginUseCase`) | ✅ (`ST-12`) | ✅ (`401` on login, refresh, & API) |
| 5 | **Refresh token valid & atomic rotation** (`S1 → ROTATED`, `S2` created, same `token_family_id` & `absolute_expires_at`) | ✅ (`RefreshSessionTokenUseCase`) | ✅ (`ST-05`) | ✅ (`POST /auth/refresh` sets new cookies) |
| 6 | **Refresh token reuse detection (`ROTATED` replay)** (`revokeTokenFamily`, `CRITICAL` event committed before throw) | ✅ (`RefreshSessionTokenUseCase`) | ✅ (`ST-07`) | ✅ (`401` + family killed + cookies cleared) |
| 7 | **Reuse detection idempotency & per-reason F-03** (`REUSE_DETECTED` → `WARN`; `USER_LOGOUT`/`PASSWORD_CHANGED`/`ADMIN_REVOCATION` → `401 SESSION_REVOKED`, no family revoke/CRITICAL) | ✅ (`RefreshSessionTokenUseCase`) | ✅ (`3C.2-D`) | ✅ (`401`, DB reason preserved) |
| 8 | **Multi-tab / concurrent refresh concurrency** (backend `FOR UPDATE` serialization; frontend Web Locks blueprint `FE-01`–`FE-05`) | — | ✅ (`ST-06` `Deferred` barrier + `pg_locks`) | ✅ (concurrent `Promise.all` refresh requests) |
| 9 | **Logout satu session** (`LogoutCurrentSessionUseCase`, ownership check, device lain tetap aktif) | ✅ (existing) | ✅ (`ST-08`) | ✅ (`POST /auth/logout` + cookie clear) |
| 10 | **Logout seluruh session** (`LogoutAllOwnSessionsUseCase`, semua device user dicabut, user lain aman) | ✅ (existing) | ✅ (`ST-10`) | ✅ (`POST /auth/logout-all`) |
| 11 | **Admin session revocation** (`AdminRevokeUserSessionsUseCase`, permission & Super Admin hierarchy, audit + security logs) | ✅ (existing) | ✅ (`ST-10`) | ✅ (`POST /users/:id/sessions/revoke`) |
| 12 | **Cookie flags & cookie path** (`HttpOnly`, `Secure` prod, `SameSite=Lax`, host-only, `/api/v1` vs `/api/v1/auth/refresh`, RFC 6265 clear) | ✅ (`auth-cookie.helper`) | — | ✅ (inspect `Set-Cookie` headers) |
| 13 | **CSRF untuk cookie-authenticated mutations** (`Origin` + `X-Requested-With` wajib pada cookie mutation; Bearer exempt `PO-02`) | ✅ (`CsrfOriginGuard`) | — | ✅ (`403 CSRF_VALIDATION_FAILED` vs `200`) |
| 14 | **Authorization berdasarkan permission aktif** (`PermissionsGuard` default-deny, `ALL`/`ANY`, live `ActorContext`) | ✅ (`PermissionsGuard`) | — | ✅ (`403 PERMISSION_DENIED` vs `200`) |
| 15 | **Perubahan permission berlaku langsung tanpa session baru** (OD-03: revoke/add role langsung efek pada JWT eksisting) | — | — | ✅ (revoke role in DB → immediate `403` with same valid JWT) |
| 16 | **Cleanup session seluruh kategori & batas waktu** (unrevoked expired, `ROTATED` gated `absolute_expires_at < $1`, terminal non-`ROTATED`, `<` vs `=` boundary, `SKIP LOCKED`) | — | ✅ (`ST-11`, `CT-01` – `CT-06`) | — |

---

## 5. Risk Register

| Risk ID | Risiko | Dampak | Mitigasi |
| :-: | :--- | :---: | :--- |
| **R-01** | `LoginUseCase` tidak dapat membaca `passwordHash` dari frozen `IUserRepository` | Tinggi (Blocker) | Selesaikan via keputusan **AUTH-01** (additive `IUserCredentialRepository` tanpa menyentuh frozen port). |
| **R-02** | Rollback transaksi pada reuse detection menghapus `revokeTokenFamily` & `CRITICAL` log | Kritis | Gunakan pola sentinel return di dalam `IUnitOfWork.execute()` dan throw `TokenReuseDetectedException` setelah commit; verifikasi via PG integration test. |
| **R-03** | Global `APP_GUARD` memblokir `HealthController` atau `/auth/logout` | Tinggi | Tandai `HealthController`, `/auth/login`, `/auth/refresh` dengan `@Public()`; tandai `/auth/logout` & `/auth/logout-all` dengan `@AuthenticatedOnly()`. |
| **R-04** | Kebocoran private key RS256 atau SQL/Prisma internals pada error response | Kritis | `env.validator.ts` tidak pernah mencetak nilai key; `GlobalExceptionFilter` menyensor seluruh error DB/unexpected ke pesan generik aman. |
| **R-05** | Test E2E meninggalkan data fixture atau merusak `mso_recruitment` | Tinggi | Wajib `verifyTargetDatabase()` (fail-closed) dan `E2EFixtureTracker` dalam `try/finally`; dilarang keras `migrate reset` / `TRUNCATE`. |

---

## 6. Approval Gates per Substage

Setiap substage berhenti untuk review & persetujuan eksplisit Project Owner sebelum substage berikutnya dimulai:

| Gate | Substage | Prasyarat Masuk | Bukti Keluar (Exit Gate) |
| :-: | :--- | :--- | :--- |
| **Gate 1** | **3C.2-A** (`user_sessions` Schema & Migration) — **COMPLETE (Awaiting PO Review)** | Persetujuan Plan + **AUTH-05** (APPROVED; SM-04 APPROVED) | Migration `20261120085800_add_user_sessions` terpasang, `prisma:validate`/`generate` pass, schema test (`4 CHECKs`, `1 FK`, `7 indexes`) pass, **233 PASS / 0 FAIL / 0 SKIP** (`229` existing + `4` new). |
| **Gate 2** | **3C.2-B** (`PrismaUserSessionRepository` & DI) | Gate 1 disetujui | Unit test + 19 PG integration tests (`ST-01..13`, `CT-01..06`) + DI wiring test pass. |
| **Gate 3** | **3C.2-C** (`Rs256TokenService`, `Argon2PasswordHasher`, Env) | Gate 2 + **AUTH-02** & **AUTH-03** disetujui | Unit tests RS256 & Argon2id pass, DI wiring pass, zero secret logging. |
| **Gate 4** | **3C.2-D** (`LoginUseCase`, `RefreshSessionTokenUseCase`, `IdentityAccessModule`) | Gate 3 + **AUTH-01** disetujui | Unit + PG integration tests (termasuk concurrent `FOR UPDATE` & sentinel commit) pass. |
| **Gate 5** | **3C.2-E** (Shared HTTP Security Layer) | Gate 4 disetujui | Unit tests guards/pipes/filters pass, `HealthController` `@Public()` verified. |
| **Gate 6** | **3C.2-F** (`AuthController` & HTTP E2E Suite) | Gate 5 disetujui | Seluruh 16 kategori E2E pass terhadap PostgreSQL nyata, 0 leftover fixtures, `typecheck`/`lint`/`build` exit 0. |
