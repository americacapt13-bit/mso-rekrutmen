# Stage 3C.2-D — Authentication Application Use Cases Report

**Project:** Recruitment Management System (RMS)  
**Stage:** Phase 1.4-C — Stage 3C.2-D: `LoginUseCase`, `RefreshSessionTokenUseCase` & `IdentityAccessModule`  
**Final Status:** **READY FOR GATE 4 REVIEW** (Core Auth Use Cases + `FOR UPDATE` Revalidation + Dummy Argon2id Hardening Verified; 2 Pre-Existing Frozen Stage 2.2 File-Count Assertion Mismatches Flagged) — Awaiting Project Owner Review & Explicit Approval Before Stage 3C.2-E  
**Date:** 2026-11-20  

---

## 1. Ringkasan Implementasi

Stage 3C.2-D mengimplementasikan lapisan Application Use Cases autentikasi beserta port/adapter aditif `IUserCredentialRepository` (sesuai keputusan **AUTH-01 Option A**) dan module wiring `IdentityAccessModule`:
1. **Additive Credential Port & Adapter (`AUTH-01` Option A)**: [`IUserCredentialRepository`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/application/ports/repositories/user-credential.repository.port.ts) dan [`PrismaUserCredentialRepository`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/infrastructure/repositories/prisma-user-credential.repository.ts) membaca `passwordHash` secara terisolasi tanpa memodifikasi frozen `User` atau frozen `IUserRepository`.
2. **`LoginUseCase`**: Normalisasi email (`EmailAddress.create`), **dummy Argon2id verification** (`DUMMY_ARGON2ID_PASSWORD_HASH`, OWASP `m=65536,t=3,p=1`) pada jalur unknown email / missing `passwordHash` untuk mitigasi timing-based account enumeration, verifikasi Argon2id (`IPasswordHasher`) terhadap hash akun asli, **`FOR UPDATE` user status revalidation** (`IUserRepository.findByIdForUpdate` + `lockedUser.ensureCanAuthenticate()`) di dalam `IUnitOfWork` untuk mencegah race condition perubahan status akun mid-login, anti-enumeration (mengembalikan `InvalidCredentialsException` generik), pembuatan `UserSession` (14d sliding / 30d absolute, SHA-256 hash saja), `updateLastLogin`, dan pencatatan `AUTH_LOGIN_SUCCESS` secara atomik dalam satu transaksi, lalu menerbitkan RS256 access token 15m (`sub`, `sid`, `token_use: 'access'`).
3. **`RefreshSessionTokenUseCase`**: SHA-256 hash lookup dengan `findByTokenHashForUpdate(hash, tx)` dalam `IUnitOfWork`, atomic rotation (`ROTATED` parent + child mewarisi `tokenFamilyId` & `absoluteExpiresAt`), penegakan penuh matriks **F-03** (`ROTATED` → family revoke `REUSE_DETECTED` + `CRITICAL` security event **di-commit via sentinel return** sebelum throw `TokenReuseDetectedException`; `REUSE_DETECTED` → idempotent `WARN` `COMPROMISED_FAMILY_REPLAY`; `USER_LOGOUT`/`PASSWORD_CHANGED`/`ADMIN_REVOCATION` → normal `SessionRevokedException` tanpa family revoke/CRITICAL).
4. **`IdentityAccessModule`**: Meng-wire `LoginUseCase`, `RefreshSessionTokenUseCase`, `LogoutCurrentSessionUseCase`, `LogoutAllOwnSessionsUseCase`, dan `AdminRevokeUserSessionsUseCase` via `useFactory` dan mendaftarkannya pada `AppModule`.
5. **Status Pengujian & Gate**: Seluruh test Stage 3C.2-D (`auth-use-cases.application.test.ts` 13/13 PASS), PostgreSQL integration gabungan (33/33 PASS), Database Schema Verification (28/28 PASS), `typecheck` (7/7), `lint` (7/7), dan API `build` berstatus **PASS**. Pada regression glob (`220/222 PASS`), terdapat **2 pre-existing file-count assertion mismatch** dari test frozen Stage 2.2 (`core-ports.test.ts:115` dan `identity-access.application.test.ts:876`) yang dicatat secara transparan di Section 4 dan tidak diubah tanpa persetujuan Project Owner. **Stage 3C.2-E dan Stage 3C.2-F belum dimulai.**

---

## 2. Daftar File Baru & File Dimodifikasi

### File Baru
1. [`apps/api/src/application/ports/repositories/user-credential.repository.port.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/application/ports/repositories/user-credential.repository.port.ts)
2. [`apps/api/src/infrastructure/repositories/prisma-user-credential.repository.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/infrastructure/repositories/prisma-user-credential.repository.ts)
3. [`apps/api/src/modules/identity-access/application/dtos/auth-session.dtos.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/modules/identity-access/application/dtos/auth-session.dtos.ts)
4. [`apps/api/src/modules/identity-access/application/use-cases/login.use-case.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/modules/identity-access/application/use-cases/login.use-case.ts)
5. [`apps/api/src/modules/identity-access/application/use-cases/refresh-session-token.use-case.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/modules/identity-access/application/use-cases/refresh-session-token.use-case.ts)
6. [`apps/api/src/modules/identity-access/identity-access.module.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/modules/identity-access/identity-access.module.ts)
7. [`apps/api/test/application/auth-use-cases.application.test.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/test/application/auth-use-cases.application.test.ts)
8. [`apps/api/test/integration/auth-use-cases-postgresql.integration.test.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/test/integration/auth-use-cases-postgresql.integration.test.ts)
9. [`docs/STAGE-3C.2-D-AUTHENTICATION-USE-CASES-REPORT.md`](file:///d:/laragon/www/mso-rektrutmen/docs/STAGE-3C.2-D-AUTHENTICATION-USE-CASES-REPORT.md)

### File Dimodifikasi
1. [`apps/api/src/application/ports/repositories/index.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/application/ports/repositories/index.ts) (export additive `user-credential.repository.port`)
2. [`apps/api/src/infrastructure/repositories/index.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/infrastructure/repositories/index.ts) (export `PrismaUserCredentialRepository`)
3. [`apps/api/src/infrastructure/di/port.tokens.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/infrastructure/di/port.tokens.ts) (tambah `USER_CREDENTIAL_REPOSITORY_PORT`)
4. [`apps/api/src/infrastructure/persistence/persistence.module.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/infrastructure/persistence/persistence.module.ts) (registrasi & export `PrismaUserCredentialRepository`)
5. [`apps/api/src/modules/identity-access/application/index.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/modules/identity-access/application/index.ts) (export `auth-session.dtos`, `LoginUseCase`, `RefreshSessionTokenUseCase`)
6. [`apps/api/src/app.module.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/app.module.ts) (import `IdentityAccessModule`)

---

## 3. Penjelasan Desain: Transaction Boundary, Rotation, Reuse Detection, Concurrency & Audit

- **Transaction Boundary**:
  - `LoginUseCase`: `userSessionRepo.create(session, tx)` + `userRepo.updateLastLogin(userId, now, tx)` + `securityEventLogger.append(AUTH_LOGIN_SUCCESS, tx)` berjalan dalam satu `IUnitOfWork.execute()`; RS256 access token diterbitkan setelah commit.
  - `RefreshSessionTokenUseCase`: `findByTokenHashForUpdate(hash, tx)` + validasi + `update(parent, tx)` + `create(child, tx)` + `securityEventLogger.append(AUTH_SESSION_ROTATED, tx)` berjalan dalam satu `IUnitOfWork.execute()`; tidak ada fallback ke global Prisma client dan tidak ada automatic deadlock retry.
- **Sentinel Commit Invariant (F-03 Reuse Detection)**:
  - Saat `session.revokeReason === 'ROTATED'`, callback transaksi memanggil `revokeTokenFamily(..., 'REUSE_DETECTED', tx)` + `securityEventLogger.append(TOKEN_REUSE_DETECTED, 'CRITICAL', tx)` lalu mengembalikan `{ kind: 'REUSE_DETECTED' }` agar `PrismaUnitOfWork` melakukan **COMMIT** sebelum use case melempar `TokenReuseDetectedException`.
  - Saat `session.revokeReason === 'REUSE_DETECTED'`, callback hanya mencatat `COMPROMISED_FAMILY_REPLAY` (`WARN`) tanpa mengulang `revokeTokenFamily` atau `CRITICAL` alert, commit, lalu melempar `TokenReuseDetectedException`.
  - Saat `USER_LOGOUT` / `PASSWORD_CHANGED` / `ADMIN_REVOCATION`, melempar `SessionRevokedException` tanpa family revoke dan mempertahankan alasan asli.
- **Concurrency Handling**:
  - Serialisasi dilakukan mutlak di PostgreSQL melalui `findByTokenHashForUpdate` (`FOR UPDATE`), tanpa in-memory mutex dan tanpa grace period.
  - Dibuktikan pada PostgreSQL nyata dengan 2 koneksi independen (`ctxA`, `ctxB`) menggunakan `pg_stat_activity`, `pg_blocking_pids`, dan `pg_locks` (`granted = false`) bahwa `RefreshSessionTokenUseCase` pada `ctxB` benar-benar menunggu row lock `txA`, lalu setelah `txA` commit rotation, `ctxB` membaca `ROTATED`, mencabut child session `S2` dengan `REUSE_DETECTED`, dan men-commit event `CRITICAL`.
- **Audit & Secret Hygiene**:
  - Zero plaintext password, raw refresh token, token hash, access token, atau private key pada `security_event_logs` maupun error response.

---

## 4. Hasil Pengujian, Typecheck, Lint, Build & DB Verification

Hasil di bawah ini mencerminkan eksekusi aktual terbaru setelah `FOR UPDATE` revalidation dan Targeted Security Hardening Dummy Argon2id Verification. Masing-masing baris dilaporkan per command secara terpisah (tidak dijumlahkan lintas suite yang tumpang tindih):

| Check / Suite | Command | Status | Detail |
| :--- | :--- | :---: | :--- |
| `auth-use-cases.application.test.ts` (Unit + `AppModule` DI) | `pnpm --filter @repo/api exec tsx --test test/application/auth-use-cases.application.test.ts` | **PASS** | **13/13 PASS** (0 FAIL, 0 SKIP) — mencakup LoginUseCase, `FOR UPDATE` race revalidation, dummy Argon2id hardening (3 test baru + real `Argon2PasswordHasher` check), RefreshSessionTokenUseCase, seluruh F-03 reasons, rollback, & `IdentityAccessModule` DI |
| PostgreSQL Integration Gabungan | `pnpm --filter @repo/api exec tsx --test test/integration/auth-use-cases-postgresql.integration.test.ts test/integration/user-session-postgresql.integration.test.ts test/integration/postgresql-integration.test.ts` | **PASS** | **33/33 PASS** (0 FAIL, 0 SKIP) — mencakup Stage 3C.2-D (5/5, termasuk `pg_stat_activity`/`pg_locks` lock-wait proof untuk refresh & concurrent login race), Stage 3C.2-B `user-session` (ST-01..ST-13 & CT-01..CT-06), dan Stage 3B.5 PostgreSQL integration |
| Database Schema Verification | `pnpm --filter @repo/api test:db` | **PASS** | **28/28 PASS** (0 FAIL, 0 SKIP) |
| Regression Glob (Unit + Contract + DI + `user-sessions-schema`) | `pnpm --filter @repo/api exec tsx --test test/domain/*.test.ts test/application/*.test.ts test/infrastructure/*.test.ts test/database/user-sessions-schema.test.ts` | **220/222 PASS** | **220 PASS / 2 pre-existing FAIL / 0 SKIP** — hanya mencakup file pada glob tersebut (termasuk `auth-use-cases.application.test.ts`, bukan total seluruh project); lihat rincian 2 pre-existing failure di bawah |
| `pnpm typecheck` | `pnpm typecheck` | **PASS** | 7/7 workspace projects (exit code 0) |
| `pnpm lint` | `pnpm lint` | **PASS** | 7/7 workspace projects (exit code 0, 0 errors, 0 warnings) |
| API Build | `pnpm --filter @repo/api build` | **PASS** | `nest build` exit code 0 |
| Database Target Verification (`verifyTargetDatabase()`) | Dijalankan otomatis pada PG integration suite | **PASS** | `mso_recruitment` / `public` / `localhost:5432` / `inet_server_addr() = ::1/128` / `NODE_ENV=development` |

### Catatan Transparansi — 2 Pre-Existing Frozen Stage 2.2 Failures pada Regression Glob

Dua failure pada command regression glob (`220/222 PASS`) merupakan **pre-existing file-count assertion mismatch dari frozen Stage 2.2** (bukan regresi dari hardening dummy Argon2id karena hardening ini menambah 0 file):

1. [`apps/api/test/application/core-ports.test.ts:115`](file:///d:/laragon/www/mso-rektrutmen/apps/api/test/application/core-ports.test.ts#L115): `Expected exact count of 24 port files, but found 25` — disebabkan oleh 1 file port aditif Stage 3C.2-D (`user-credential.repository.port.ts`, sesuai keputusan AUTH-01 Option A).
2. [`apps/api/test/application/identity-access.application.test.ts:876`](file:///d:/laragon/www/mso-rektrutmen/apps/api/test/application/identity-access.application.test.ts#L876): `Expected exactly 47 Application Layer files, found 51` — disebabkan oleh 4 file Application Layer aditif Stage 3C.2-D (`user-credential.repository.port.ts`, `auth-session.dtos.ts`, `login.use-case.ts`, `refresh-session-token.use-case.ts`).

Kedua file test frozen Stage 2.2 tersebut **tidak diubah** tanpa persetujuan eksplisit Project Owner.

---

## 5. Frozen-Layer Protection Audit & Catatan

- **Frozen Layers Untouched**: Zero perubahan pada Domain (`User`, `UserSession`, `EmailAddress`), frozen Core Ports (`IUserRepository`, `IUserSessionRepository`, `ITokenService`, `IPasswordHasher`), 12 Access Management Use Cases, 5 existing Identity-Access Use Cases, `identity-access.dtos.ts`, Stage 3B Transaction Foundation & 5 Repository Adapters, `PrismaUserSessionRepository`, `Rs256TokenService`, `Argon2PasswordHasher`, Prisma schema, SQL migrations, `seed.ts`, package dependencies, dan `.env`.
- **No HTTP layer code implemented**: Zero controllers, guards, cookies, pipes, atau `/auth/me`.
- **No destructive DB operations** dan **no Git commit/push**.
- **Technical Note**: Pada `LoginUseCase`, kegagalan `AUTH_LOGIN_FAILED` dicatat di luar transaksi login sukses (agar tetap tercatat meski login ditolak). Pada Stage 3C.2-E/F, HTTP presentation layer akan memetakan `InvalidCredentialsException`, `TokenReuseDetectedException`, `SessionRevokedException`, dan `SessionExpiredException` ke HTTP `401` + cookie clearing.
- **Status Akhir Stage 3C.2-D**: **READY FOR GATE 4 REVIEW** (termasuk `FOR UPDATE` status revalidation dan dummy Argon2id hardening; 2 pre-existing frozen Stage 2.2 file-count assertion mismatch dilaporkan transparan di Section 4). **BERHENTI di Gate 4** — Stage 3C.2-E dan Stage 3C.2-F **belum dimulai**.

---

## 6. Targeted Correction — Login User Status Revalidation Under `FOR UPDATE` Lock (Post-Review)

### Perubahan yang Diterapkan
- **[`apps/api/src/modules/identity-access/application/use-cases/login.use-case.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/modules/identity-access/application/use-cases/login.use-case.ts)**:
  - Mempertahankan lookup credential (`IUserCredentialRepository.findCredentialsByEmail`) dan verifikasi Argon2id (`IPasswordHasher.verify`) di luar transaksi.
  - Di dalam `IUnitOfWork.execute(async (tx) => ...)`, membaca ulang user melalui **`IUserRepository.findByIdForUpdate(credential.user.id, tx)`** (row lock eksklusif `FOR UPDATE`).
  - Jika user tidak ditemukan atau `lockedUser.ensureCanAuthenticate()` gagal (`SUSPENDED`, `DEACTIVATED`, `PENDING_VERIFICATION`, soft-deleted), transaksi otomatis **roll back** (tidak membuat `UserSession`, tidak memperbarui `lastLoginAt`, tidak mencatat `AUTH_LOGIN_SUCCESS`).
  - Di luar transaksi setelah rollback, mencatat `AUTH_LOGIN_FAILED` (`WARN`) dan melempar `InvalidCredentialsException` generik agar status akun tidak terungkap.
  - Hanya jika revalidasi under lock berhasil, mengeksekusi `userSessionRepo.create(session, tx)`, `userRepo.updateLastLogin(lockedUser.id, now, tx)`, dan `securityEventLogger.append(AUTH_LOGIN_SUCCESS, tx)` dalam satu `tx` yang sama.
- `RefreshSessionTokenUseCase`, `IUserRepository`, Domain `User`, dan seluruh kontrak frozen tetap **100% tidak diubah**.

### Test Baru & Hasil Verifikasi
- **Unit Tests ([`auth-use-cases.application.test.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/test/application/auth-use-cases.application.test.ts))**: **10/10 PASS** — termasuk test race condition `ACTIVE → SUSPENDED`, `ACTIVE → DEACTIVATED`, `ACTIVE → missing` under `findByIdForUpdate` (membuktikan rollback, `0` session, `0` `updateLastLogin`, `0` `AUTH_LOGIN_SUCCESS`, `1` `AUTH_LOGIN_FAILED`, dan `tx` tunggal untuk semua write).
- **PostgreSQL Integration Tests ([`auth-use-cases-postgresql.integration.test.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/test/integration/auth-use-cases-postgresql.integration.test.ts))**: **5/5 PASS** — termasuk skenario **10** pada 2 koneksi independen (`ctxA` menahan `FOR UPDATE` pada user `ACTIVE` lalu memanggil `deactivate()`; `ctxB` menjalankan `LoginUseCase`, terbukti menunggu lock via `pg_stat_activity` + `pg_blocking_pids` + `pg_locks`, lalu setelah `ctxA` commit, `ctxB` membaca `DEACTIVATED`, rollback, menolak dengan `InvalidCredentialsException`, `0` sessions, `lastLoginAt === null`, `0` `AUTH_LOGIN_SUCCESS`, `1` `AUTH_LOGIN_FAILED`).
- **Catatan Historis & Status Terbaru**: Snapshot hasil pengujian pada tahap koreksi ini telah digantikan oleh hasil eksekusi aktual terbaru setelah Targeted Security Hardening Dummy Argon2id Verification (lihat **Section 4** dan **Section 7**).
- **Typecheck / Lint / Build**: `pnpm typecheck` **PASS (7/7)**, `pnpm lint` **PASS (7/7)**, `pnpm --filter @repo/api build` **PASS (exit 0)**.
- **Scope Audit**: Zero perubahan pada frozen Domain, Core Ports, Stage 3B, Stage 3C.2-A/B/C, `RefreshSessionTokenUseCase`, Prisma schema, migrations, `.env`, packages, atau Git.

---

## 7. Targeted Security Hardening — Dummy Argon2id Verification

### File yang Berubah
- [`apps/api/src/modules/identity-access/application/use-cases/login.use-case.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/modules/identity-access/application/use-cases/login.use-case.ts)
- [`apps/api/test/application/auth-use-cases.application.test.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/test/application/auth-use-cases.application.test.ts)
- Zero file baru; zero perubahan pada `Argon2PasswordHasher`, `RefreshSessionTokenUseCase`, frozen Stage 2.2, Stage 3B, Stage 3C.2-A/B/C, Prisma schema/migrations, `.env`, maupun packages.

### Implementasi & Invarian Keamanan
- **Pre-Computed Dummy Argon2id Hash**: diekspor sebagai konstanta statis `DUMMY_ARGON2ID_PASSWORD_HASH` di `login.use-case.ts`, dibuat satu kali menggunakan `Argon2PasswordHasher` dari placeholder non-akun dengan parameter OWASP Argon2id yang identik (`v=19, m=65536, t=3, p=1`). Tidak di-generate per request, tidak memerlukan secret pada `.env`, dan menjaga Application Layer bebas dari import `argon2` maupun NestJS.
- **Unknown Email & Missing `passwordHash`**: ketika `!credential || !credential.passwordHash`, `LoginUseCase` menjalankan `await this.passwordHasher.verify(command.password, DUMMY_ARGON2ID_PASSWORD_HASH)` untuk menyamakan beban komputasi Argon2id dan mengurangi timing discrepancy account enumeration.
- **Wrong Password pada Akun Nyata**: akun yang ditemukan dengan `passwordHash` tetap diverifikasi terhadap `credential.passwordHash` (hash akun asli) dan tetap mempertahankan alur `findByIdForUpdate` + `ensureCanAuthenticate()` pada Section 6.
- **Fail-Safe Rejection**: baik ketika dummy `verify()` melempar error internal maupun seandainya hasher mengembalikan `true`, hasil dummy verification diabaikan dan error ditelan di blok `try/catch` sehingga `LoginUseCase` selalu mencatat `AUTH_LOGIN_FAILED` (`WARN`) lalu melempar `InvalidCredentialsException` generik.
- **Zero Side Effects pada Unknown Email / Missing `passwordHash`**: tidak ada transaksi `IUnitOfWork`, tidak ada `findByIdForUpdate`, tidak ada pembuatan `UserSession`, tidak ada pembaruan `lastLoginAt`, dan tidak ada `AUTH_LOGIN_SUCCESS`.

### Verifikasi Unit Tests & `Argon2PasswordHasher` Nyata
- **`auth-use-cases.application.test.ts`**: **13/13 PASS** (termasuk 3 unit test baru):
  1. Unknown email dan `passwordHash: null` memanggil `passwordHasher.verify` **tepat 1 kali** dengan `(command.password, DUMMY_ARGON2ID_PASSWORD_HASH)`, menghasilkan `InvalidCredentialsException` identik dengan wrong password, serta `0` session, `0` `updateLastLogin`, `0` `findByIdForUpdate`, dan `0` `AUTH_LOGIN_SUCCESS` (sementara wrong password tetap memverifikasi hash akun asli).
  2. Error internal pada dummy `verify()` tetap ditangani aman dan menghasilkan `InvalidCredentialsException` generik + `1` `AUTH_LOGIN_FAILED` (`WARN`).
  3. Validasi langsung dengan `Argon2PasswordHasher` nyata membuktikan `DUMMY_ARGON2ID_PASSWORD_HASH` berawalan `$argon2id$v=19$m=65536,t=3,p=1$`, mengeksekusi komputasi Argon2id penuh (`128.67ms`), dan mengembalikan `false` tanpa parse error.

### Trade-Off & Catatan Hardening Lanjutan
- **Trade-Off**: error internal pada jalur dummy verification sengaja ditelan (`catch`) agar respons autentikasi tetap generik (`InvalidCredentialsException`) dan tidak membocorkan kondisi internal atau menimbulkan perbedaan perilaku yang dapat dimanfaatkan untuk account enumeration.
- **Hardening Lanjutan**: penambahan monitoring/observability internal (structured error telemetry atau alerting saat kegagalan eksekusi Argon2 terjadi, tanpa mengekspos plaintext password maupun hash) dicatat sebagai kandidat peningkatan pada tahap lanjutan.
- **Gate Status**: **BERHENTI — menunggu review Project Owner. Stage 3C.2-E dan Stage 3C.2-F belum dimulai.**
