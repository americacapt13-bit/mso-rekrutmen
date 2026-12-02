# Phase 1.4-C Stage 2.1 Implementation Report — Identity & Authentication Application Use Cases

**Project:** Recruitment Management System (RMS)  
**Repository:** `mso-rektrutmen`  
**Phase:** 1.4-C / Stage 2.1 — Identity & Access Application Use Cases  
**Tanggal:** 17 November 2026  
**Implementer:** Senior Software Architect, Clean Architecture Specialist  
**Status:** **STAGE 2.1 IMPLEMENTATION COMPLETED (WITH DOCUMENTED PORT GAPS) — WAITING FOR PROJECT OWNER REVIEW**  

---

## 1. Executive Summary

Implementasi Application Use Cases untuk modul **Identity & Access** telah dilaksanakan menggunakan Core Ports Stage 1 dan Domain Layer Phase 1.4-A yang telah dibekukan.

Sesuai aturan kepatuhan ketat pada Bagian 7 Direktif (*"Jika menemukan kontrak port yang tidak memadai, hentikan bagian terkait dan laporkan gap-nya. Jangan mengubah kontrak secara sepihak"*):
- **5 Use Case yang Didukung Penuh oleh Ports Stage 1** telah selesai diimplementasikan dan diuji tuntas:
  1. `LogoutCurrentSessionUseCase`
  2. `LogoutAllOwnSessionsUseCase`
  3. `AdminRevokeUserSessionsUseCase`
  4. `RequestPasswordResetUseCase`
  5. `GetCurrentUserUseCase`
- **4 Use Case yang Dihentikan Sementara Akibat Port Contract Gaps pada Stage 1** (dilaporkan pada Bagian 11 untuk otorisasi perubahan port oleh Project Owner):
  1. `LoginUseCase`
  2. `RefreshSessionTokenUseCase`
  3. `ResetPasswordWithTokenUseCase`
  4. `ChangePasswordUseCase`

---

## 2. Daftar File Baru dan Berubah

### A. File Baru (8 File)
1. [`apps/api/src/modules/identity-access/application/dtos/identity-access.dtos.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/modules/identity-access/application/dtos/identity-access.dtos.ts) — Input/Output DTOs untuk Identity & Access Use Cases.
2. [`apps/api/src/modules/identity-access/application/use-cases/logout-current-session.use-case.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/modules/identity-access/application/use-cases/logout-current-session.use-case.ts)
3. [`apps/api/src/modules/identity-access/application/use-cases/logout-all-own-sessions.use-case.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/modules/identity-access/application/use-cases/logout-all-own-sessions.use-case.ts)
4. [`apps/api/src/modules/identity-access/application/use-cases/admin-revoke-user-sessions.use-case.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/modules/identity-access/application/use-cases/admin-revoke-user-sessions.use-case.ts)
5. [`apps/api/src/modules/identity-access/application/use-cases/request-password-reset.use-case.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/modules/identity-access/application/use-cases/request-password-reset.use-case.ts)
6. [`apps/api/src/modules/identity-access/application/use-cases/get-current-user.use-case.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/modules/identity-access/application/use-cases/get-current-user.use-case.ts)
7. [`apps/api/src/modules/identity-access/application/index.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/modules/identity-access/application/index.ts) — Barrel export.
8. [`apps/api/test/application/identity-access.application.test.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/test/application/identity-access.application.test.ts) — Unit tests dan AST purity verification.

### B. File Berubah
- **Tidak ada** file existing (Domain Layer, Core Ports Stage 1, Prisma schema, atau config) yang diubah.

---

## 3. Daftar Use Case yang Diimplementasikan vs Dihentikan Sementara

| No | Use Case | Status | Keterangan |
|:--:|---|:---:|---|
| 1 | `LogoutCurrentSessionUseCase` | ✅ **Diimplementasikan** | Mencabut hanya `actor.sessionId` dari `ActorContext`. |
| 2 | `LogoutAllOwnSessionsUseCase` | ✅ **Diimplementasikan** | Mencabut seluruh sesi milik `actor.userId`. |
| 3 | `AdminRevokeUserSessionsUseCase` | ✅ **Diimplementasikan** | Pencabutan administratif dengan permission, resource scope, dan audit log. |
| 4 | `RequestPasswordResetUseCase` | ✅ **Diimplementasikan** | Token CSPRNG 15 menit (hash SHA-256) + transactional outbox, anti user enumeration. |
| 5 | `GetCurrentUserUseCase` | ✅ **Diimplementasikan** | Profil, role aktif, union effective permissions dari backend, dan accessible menus. |
| 6 | `LoginUseCase` | ⏸️ **Dihentikan (Port Gap)** | Menunggu metode kredensial (`passwordHash`) pada `IUserRepository` dan `IIdGenerator`. |
| 7 | `RefreshSessionTokenUseCase` | ⏸️ **Dihentikan (Port Gap)** | Menunggu `IIdGenerator` untuk alokasi `newSessionId` pada `UserSession.rotate()`. |
| 8 | `ResetPasswordWithTokenUseCase` | ⏸️ **Dihentikan (Port Gap)** | Menunggu metode `updatePasswordHash` pada `IUserRepository`. |
| 9 | `ChangePasswordUseCase` | ⏸️ **Dihentikan (Port Gap)** | Menunggu metode read/update `passwordHash` pada `IUserRepository`. |

---

## 4. Pemetaan Use Case ke Repository & Service Ports

| Use Case | Repository Ports yang Digunakan | Service Ports yang Digunakan |
|---|---|---|
| `LogoutCurrentSessionUseCase` | `IUnitOfWork`, `IUserSessionRepository`, `ISecurityEventLogRepository` | — |
| `LogoutAllOwnSessionsUseCase` | `IUnitOfWork`, `IUserSessionRepository`, `ISecurityEventLogRepository` | — |
| `AdminRevokeUserSessionsUseCase` | `IUnitOfWork`, `IUserRepository`, `IRoleRepository`, `IUserSessionRepository`, `IBusinessAuditLogRepository`, `ISecurityEventLogRepository` | — |
| `RequestPasswordResetUseCase` | `IUnitOfWork`, `IUserRepository`, `IPasswordResetTokenRepository`, `IEmailOutboxRepository`, `ISecurityEventLogRepository` | `ITokenService`, `IClockPort` |
| `GetCurrentUserUseCase` | `IUserRepository`, `IRoleRepository`, `IPermissionRepository`, `IMenuRepository` | — |

---

## 5. Penjelasan Transaction Boundaries

1. **`LogoutCurrentSessionUseCase`**: Single interactive transaction via `IUnitOfWork.execute(tx)` yang membungkus `findById(tx)`, `revokeSession(tx)`, dan pencatatan `ISecurityEventLogRepository.append(tx)`.
2. **`LogoutAllOwnSessionsUseCase`**: Single interactive transaction untuk `revokeAllUserSessions(tx)` dan `ISecurityEventLogRepository.append(tx)`.
3. **`AdminRevokeUserSessionsUseCase`**: Single interactive transaction untuk verifikasi user/roles target, pencabutan sesi `ADMIN_REVOCATION`, pencatatan `IBusinessAuditLogRepository.append(tx)`, serta pencatatan `ISecurityEventLogRepository.append(tx)`.
4. **`RequestPasswordResetUseCase`**: Pencarian user dan pembuatan token CSPRNG dilakukan di luar transaksi; penyimpanan record `password_reset_tokens`, enqueue `email_outbox`, dan pencatatan `security_event_logs` dilakukan secara atomik di dalam satu `IUnitOfWork.execute(tx)`.
5. **`GetCurrentUserUseCase`**: Query read-only tanpa mutasi dan tanpa transaksi tulis.

---

## 6. Penjelasan Security Controls

1. **Trusted `ActorContext`**: Seluruh command dan query terautentikasi membaca `actor.userId`, `actor.sessionId`, `actor.activeRoles`, dan `actor.effectivePermissions` dari objek `ActorContext` yang dibentuk backend, bukan dari request body.
2. **Pemisahan Logout vs Admin Revocation**:
   - `LogoutCurrentSessionUseCase` memverifikasi kepemilikan sesi (`session.userId === actor.userId`) sehingga bahkan Super Admin tidak dapat mencabut sesi orang lain melalui endpoint logout current session.
   - `AdminRevokeUserSessionsUseCase` mewajibkan izin `users.manage` atau `users.deactivate`, mewajibkan alasan non-empty, dan menegakkan resource scope (non-Super Admin dilarang mencabut sesi Super Admin).
3. **Anti User Enumeration**: `RequestPasswordResetUseCase` langsung return tanpa error dan tanpa enqueue email apabila email tidak ditemukan atau user berstatus non-`ACTIVE`.
4. **Pencegahan Kebocoran Rahasia di Log**: Raw reset token (`rawToken`) hanya dikirim ke `email_outbox` dan **tidak pernah** dicatat ke `security_event_logs` atau `password_reset_tokens` (yang hanya menyimpan `tokenHash`).
5. **Backend Effective Permissions**: `GetCurrentUserUseCase` menghitung ulang union permissions dari `RoleAssignmentAggregate` + `IPermissionRepository.findByRoleIds()` dari store backend (bukan dari klaim JWT atau input klien).

---

## 7. Test Scenarios dan Hasil Aktual

```powershell
pnpm --filter @repo/api exec tsx --test test/application/identity-access.application.test.ts
```

**Hasil Aktual:** **11 PASS / 0 FAIL across 6 suites** (durasi: 711.22 ms):
- **AST Dependency & Purity Check**: 0 Prisma, 0 NestJS, 0 Infrastructure, 0 Node built-ins, 0 `Buffer`.
- **`LogoutCurrentSessionUseCase` (2 tests)**: Mencabut hanya `actor.sessionId`; menolak sesi milik user lain.
- **`LogoutAllOwnSessionsUseCase` (1 test)**: Mencabut seluruh sesi `actor.userId` tanpa mengganggu user lain.
- **`AdminRevokeUserSessionsUseCase` (4 tests)**: Verifikasi izin `users.manage`/`users.deactivate`, pemblokiran non-Super Admin terhadap target Super Admin, validasi alasan non-empty, serta verifikasi audit & security logs.
- **`RequestPasswordResetUseCase` (2 tests)**: Pembuatan token 15 menit (hanya hash tersimpan) + enqueue email outbox + log aman; silent return untuk email tidak ada atau user non-aktif.
- **`GetCurrentUserUseCase` (1 test)**: Mengembalikan profil, active roles, backend-computed effective permissions union (mengabaikan role non-aktif dan mengabaikan `actor.effectivePermissions` mentah), serta accessible menus.

### Seluruh Test Regression Suite:
- **Core Ports + Identity & Access Application Tests** (`test/application/*.test.ts` + `test/domain/*.test.ts`): **106 PASS / 0 FAIL across 42 suites** (durasi: 1037.59 ms).
- **Database Baseline Phase 1.2-C Tests** (`pnpm --filter @repo/api test:db`): **28 PASS / 0 FAIL across 9 suites** (durasi: 5483.03 ms).

---

## 8. Typecheck, Lint, dan Build Results

| Pemeriksaan | Perintah Eksekusi | Hasil Aktual | Status |
|---|---|---|:---:|
| **Monorepo Static Typecheck** | `pnpm typecheck` | `Scope: 7 of 8 workspace projects` (**CODE 0**, 5 proyek TS lolos `tsc --noEmit`) | ✅ Lolos |
| **Monorepo Lint** | `pnpm lint` | **CODE 0** (0 errors, 0 warnings) | ✅ Lolos |
| **API Build** | `pnpm --filter @repo/api build` | `nest build` selesai tanpa error (**CODE 0**) | ✅ Lolos |

---

## 9. Dependency Audit

Pemeriksaan AST berbasis TypeScript Compiler API pada `apps/api/src/modules/identity-access/application/` mengonfirmasi:
- `@prisma/client` / `prisma`: **0**
- `@nestjs/*`: **0**
- `express` / `pg` / `node:*`: **0**
- `Buffer` Node.js: **0**

---

## 10. Konfirmasi Integritas

- **Domain Layer Phase 1.4-A**: Tidak diubah (44 file domain dan 88 pengujian tetap utuh).
- **Stage 1 Core Ports**: Tidak diubah secara sepihak.
- **Prisma Schema / Migrations / Seed / Database**: Tidak diubah dan tidak di-reset.
- **Dependencies & Git**: Tidak ada penambahan dependencies dan tidak ada perintah `git commit` / `git push`.

---

## 11. Known Issues & Port Contract Gaps (Membutuhkan Persetujuan Owner)

Sesuai aturan Bagian 7 Direktif, implementasi untuk `LoginUseCase`, `RefreshSessionTokenUseCase`, `ResetPasswordWithTokenUseCase`, dan `ChangePasswordUseCase` dihentikan sementara dan dilaporkan gap kontrak port berikut:

1. **Gap 1 — `IUserRepository` Credential Read & Write Methods**:
   - *Temuan*: `User` Domain Entity (Phase 1.4-A, frozen) sengaja tidak menyimpan `passwordHash`. Sementara itu, `IUserRepository` pada Stage 1 (`REPOSITORY-PORTS.md`) belum menyediakan metode untuk membaca `passwordHash` saat login/ganti password maupun memperbarui `passwordHash` saat reset/ganti password.
   - *Usulan untuk Persetujuan Owner*: Menambahkan metode pada `IUserRepository`:
     - `findAuthCredentialsByEmail(normalizedEmail: string, tx?: ITransactionContext): Promise<{ user: User; passwordHash: string | null } | null>`
     - `findAuthCredentialsById(userId: string, tx?: ITransactionContext): Promise<{ user: User; passwordHash: string | null } | null>`
     - `updatePasswordHash(userId: string, passwordHash: string, passwordChangedAt: Date, tx: ITransactionContext): Promise<void>`
2. **Gap 2 — `IIdGenerator` Service Port untuk UUID Sesi & Token Family**:
   - *Temuan*: `UserSession.createInitial({ id, userId, tokenFamilyId, ... })` dan `UserSession.rotate(newSessionId, ...)` pada Domain Layer mewajibkan UUID dari luar Domain. Application Layer dilarang mengimpor `node:crypto` secara langsung, dan Stage 1 belum mendefinisikan `IIdGenerator` port.
   - *Usulan untuk Persetujuan Owner*: Menambahkan port `IIdGenerator` (`generate(): string`) pada `apps/api/src/application/ports/services/`.

---

```
STAGE 2.1 IMPLEMENTATION COMPLETED — WAITING FOR PROJECT OWNER REVIEW
```
