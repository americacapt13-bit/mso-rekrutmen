# Phase 1.4-C Stage 2.2 — Implementation Preparation Report (Access Management)

**Project:** Recruitment Management System (RMS)  
**Repository:** `mso-rektrutmen`  
**Phase:** 1.4-C — Stage 2.2 (Access Management Application Layer)  
**Mode:** AUDIT & IMPLEMENTATION PREPARATION ONLY — NO SOURCE CODE CHANGES  
**Tanggal:** 17 November 2026  
**Final Recommendation:** **READY WITH BLOCKERS**  

---

## 1. Executive Summary

Audit kesiapan implementasi untuk **12 Use Cases** modul **Access Management** (`7 Commands` + `5 Queries`) telah dilakukan terhadap kondisi aktual repository, mengacu pada 4 dokumen SSOT Stage 2.2 yang telah disetujui dan dibekukan:
- [`docs/PHASE-1.4-C-STAGE-2.2-DESIGN.md`](file:///d:/laragon/www/mso-rektrutmen/docs/PHASE-1.4-C-STAGE-2.2-DESIGN.md)
- [`docs/application-layer/ACCESS-MANAGEMENT-USE-CASES.md`](file:///d:/laragon/www/mso-rektrutmen/docs/application-layer/ACCESS-MANAGEMENT-USE-CASES.md)
- [`docs/application-layer/ACCESS-MANAGEMENT-PORT-GAP-ANALYSIS.md`](file:///d:/laragon/www/mso-rektrutmen/docs/application-layer/ACCESS-MANAGEMENT-PORT-GAP-ANALYSIS.md)
- [`docs/reports/PHASE-1.4-C-STAGE-2.2-DESIGN-REPORT.md`](file:///d:/laragon/www/mso-rektrutmen/docs/reports/PHASE-1.4-C-STAGE-2.2-DESIGN-REPORT.md)

**Temuan Utama**:
- **Domain Layer (`access-management/domain` dan `identity-access/domain`)**: **100% Siap** tanpa modifikasi.
- **Core Infrastructure Ports (`IUnitOfWork`, `ITransactionContext`, `ActorContext`, `IBusinessAuditLogRepository`, `ISecurityEventLogRepository`, `IClockPort`, `ApplicationException`)**: **Siap**.
- **3 Query Use Cases (`GetRoleDetailUseCase`, `ListPermissionsUseCase`, `GetUserEffectivePermissionsUseCase`)**: **Siap diimplementasikan langsung** menggunakan kontrak port Stage 1 yang tersedia.
- **9 Use Cases Lainnya (`7 Commands` + `ListRolesUseCase` + `GetUserRolesUseCase` untuk mode inactive)**: **Terblokir oleh `GAP-01` s.d. `GAP-12`** pada Core Ports Stage 1 (yang saat ini belum boleh diubah tanpa otorisasi implementasi port dari Project Owner).
- **Rekomendasi Akhir**: **READY WITH BLOCKERS** — Implementasi penuh Stage 2.2 siap dieksekusi segera setelah Project Owner mengizinkan pembaruan kontrak Core Ports (`GAP-01` s.d. `GAP-12`) serta penyesuaian daftar file eksplisit pada test AST purity Stage 1/2.1.

---

## 2. Source Code Inventory

### A. Core Ports Stage 1 (`apps/api/src/application/ports/`) — 23 File Aktual
- **Common (`common/`)**:
  - [`unit-of-work.port.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/application/ports/common/unit-of-work.port.ts) (`ITransactionContext`, `IUnitOfWork`)
  - [`actor-context.port.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/application/ports/common/actor-context.port.ts) (`ActorContext`)
  - [`pagination.types.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/application/ports/common/pagination.types.ts) (`PaginationParams`, `PaginatedResult<T>`)
  - [`application.exception.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/application/ports/common/application.exception.ts) (`ApplicationException`, `EntityNotFoundException`, `DuplicateResourceException`, dll.)
  - [`index.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/application/ports/common/index.ts)
- **Repositories (`repositories/`)**:
  - [`access-management.repositories.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/application/ports/repositories/access-management.repositories.ts) (`IRoleRepository`, `IPermissionRepository`, `IMenuRepository`, `MenuRecord`)
  - [`identity-access.repositories.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/application/ports/repositories/identity-access.repositories.ts) (`IUserRepository`, `IUserSessionRepository`, `IPasswordResetTokenRepository`)
  - [`cross-cutting.repositories.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/application/ports/repositories/cross-cutting.repositories.ts) (`IBusinessAuditLogRepository`, `ISecurityEventLogRepository`, `BusinessAuditLogEntry`, `SecurityEventLogEntry`)
  - Port modul lain (`candidate`, `vacancy`, `application`, `interview-evaluation`, `index.ts`)
- **Services (`services/`)**:
  - [`clock.port.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/application/ports/services/clock.port.ts) (`IClockPort`)
  - [`token.service.port.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/application/ports/services/token.service.port.ts), [`password-hasher.port.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/application/ports/services/password-hasher.port.ts), [`file-storage.port.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/application/ports/services/file-storage.port.ts), [`mailer.service.port.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/application/ports/services/mailer.service.port.ts), [`antivirus-scanner.port.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/application/ports/services/antivirus-scanner.port.ts), [`application-number-generator.port.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/application/ports/services/application-number-generator.port.ts), [`request-fingerprint.port.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/application/ports/services/request-fingerprint.port.ts), [`index.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/application/ports/services/index.ts)
  - **Catatan**: `id-generator.port.ts` belum ada.

### B. Domain Layer (`apps/api/src/modules/access-management/domain/` & `identity-access/domain/`)
- [`role.entity.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/modules/access-management/domain/entities/role.entity.ts) — `Role` entity (`SUPER_ADMIN_SLUG`, `isSuperAdmin()`, `hasPermission()`, `updatePermissions()`, `deactivate()`, `activate()`, `updateDetails()`, `delete()`)
- [`permission.entity.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/modules/access-management/domain/entities/permission.entity.ts) — `Permission` entity (`key`, `resource`, `action`, `fromKey()`, `create()`)
- [`role-assignment.aggregate.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/modules/access-management/domain/entities/role-assignment.aggregate.ts) — `RoleAssignmentAggregate` (`activeRoles`, `getEffectivePermissions()`, `hasPermission()`, `removeRole()`)
- [`role-assignment.policy.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/modules/access-management/domain/policies/role-assignment.policy.ts) — `RoleAssignmentPolicy` (`canAssignRole()`, `assertCanAssignRole()`, `RoleAssignmentActor`)
- [`access-management.exceptions.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/modules/access-management/domain/exceptions/access-management.exceptions.ts) — `SystemRoleModificationException`, `CannotAssignSuperAdminException`, `RoleAssignmentUnauthorizedException`, `PermissionDeniedException`, `InvalidPermissionKeyException`
- [`user.entity.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/modules/identity-access/domain/entities/user.entity.ts) — `User` (`USER_STATUS`, `isActive()`, `ensureCanAuthenticate()`)
- **Direktori Application Access Management**: Belum ada (`apps/api/src/modules/access-management/application/` belum dibuat).

### C. Identity & Access Application Layer (`apps/api/src/modules/identity-access/application/`) — Stage 2.1
- 7 file aktual (`dtos/identity-access.dtos.ts`, 5 use case files, `index.ts`), termasuk pola acuan [`get-current-user.use-case.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/modules/identity-access/application/use-cases/get-current-user.use-case.ts) dan [`admin-revoke-user-sessions.use-case.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/modules/identity-access/application/use-cases/admin-revoke-user-sessions.use-case.ts).

### D. Unit Test & AST Audit Utilities (`apps/api/test/application/`)
- [`core-ports.test.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/test/application/core-ports.test.ts) — Mengandung `EXPECTED_PORT_FILES` (daftar eksplisit 23 file port) dan `FakeUnitOfWork` dengan staging state.
- [`identity-access.application.test.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/test/application/identity-access.application.test.ts) — Mengandung `FakeUnitOfWork`, `FakeUserRepository`, `FakeRoleRepository`, `FakePermissionRepository`, `FakeBusinessAuditLogRepository`, `FakeSecurityEventLogRepository`, serta `expectedApplicationFiles` (30 file eksplisit) pada AST purity audit.

---

## 3. Kondisi Aktual Setiap Dependency

| Dependency | File Aktual | Kondisi & Catatan Teknis |
|---|---|---|
| `IRoleRepository` | `access-management.repositories.ts:16-35` | Tersedia: `findById`, `findBySlug`, `findAll(includeInactive?)`, `findActiveRolesByUserId`, `save`, `delete`, `assignUserRoles`. **Belum tersedia**: `syncRolePermissions`, `findByIdForUpdate`, `countUsersByRoleId`, `findPaginated`, `findRolesByUserId`, `findBySlugForShare`, `findBySlugsForShare`, `countActiveUsersByRoleSlug`, `revokeUserRole`. |
| `IPermissionRepository` | `access-management.repositories.ts:37-45` | Tersedia: `findById`, `findByKey`, `findAll`, `findByRoleIds`. **Belum tersedia**: `findByKeys(canonicalKeys, tx?)`. |
| `IUserRepository` | `identity-access.repositories.ts:13-30` | Tersedia: `findById`, `findByEmail`, `findByUsername`, `save`, `updateLastLogin`, `findPaginated`. **Belum tersedia**: `findByIdForUpdate(id, tx)`. |
| `IUnitOfWork` & `ITransactionContext` | `unit-of-work.port.ts:6-30` | **Tersedia lengkap**: `execute(work)` dan `acquireAdvisoryLock(key1, key2, tx)`. |
| `ActorContext` | `actor-context.port.ts:6-11` | **Tersedia lengkap**: `userId`, `sessionId`, `activeRoles`, `effectivePermissions`. |
| `IBusinessAuditLogRepository` | `cross-cutting.repositories.ts:67-72` | **Tersedia lengkap**: `append(event: BusinessAuditLogEntry, tx?: ITransactionContext)`. |
| `ISecurityEventLogRepository` | `cross-cutting.repositories.ts:85-90` | **Tersedia lengkap**: `append(event: SecurityEventLogEntry, tx?: ITransactionContext)`. |
| `IClockPort` | `clock.port.ts:4-6` | **Tersedia lengkap**: `now(): Date`. |
| `IIdGenerator` | — | **Belum tersedia** (`services/id-generator.port.ts` belum dibuat). |
| `Role` & `Permission` Domain | `access-management/domain/` | **Tersedia lengkap**: `Role.updateDetails`, `Role.deactivate`, `Role.delete`, `Role.updatePermissions` (otomatis blokir `super-admin`), `RoleAssignmentPolicy.assertCanAssignRole`, `RoleAssignmentAggregate`. |
| Application Exceptions Baru | `application.exception.ts` / module | `InvalidRoleInputException`, `RoleInUseException`, `InactiveRoleAssignmentException`, `LastSuperAdminProtectedException` perlu didefinisikan di `access-management/application` (meng-extend `ApplicationException` seperti `InvalidRevocationReasonException` di Stage 2.1), sedangkan `DuplicateResourceException` & `EntityNotFoundException` sudah ada di `application.exception.ts`. |

---

## 4. GAP-01 sampai GAP-12 Readiness Matrix

| Gap ID | Kebutuhan Khusus | Status Aktual | Bukti Source Code & Kesenjangan |
|---|---|---|---|
| **GAP-01** | Shared `IIdGenerator` (`generateUuid(): string`) | **MISSING** | Tidak ada di `apps/api/src/application/ports/services/index.ts`. |
| **GAP-02** | Permission lookup berdasarkan canonical keys (`findByKeys`) | **PARTIAL** | `IPermissionRepository` (`access-management.repositories.ts:39`) hanya memiliki `findByKey(canonicalKey)` tunggal tanpa `tx?` dan `findAll()`. |
| **GAP-03** | Role-permission synchronization dalam transaksi (`syncRolePermissions`) | **PARTIAL** | `IRoleRepository.save(role, tx)` (`access-management.repositories.ts:24`) ada, tetapi tidak memiliki kontrak eksplisit untuk menyinkronkan junction `role_permissions`; `syncRolePermissions` belum ada. |
| **GAP-04** | Role locking menggunakan `FOR UPDATE` (`findByIdForUpdate`) | **MISSING** | `IRoleRepository` (`access-management.repositories.ts:17`) hanya memiliki `findById(id, tx?)` tanpa `findByIdForUpdate(id, tx)`. |
| **GAP-05** | Penghitungan seluruh user-role assignments termasuk user tidak aktif (`countUsersByRoleId`) | **MISSING** | Tidak ada di `IRoleRepository`. **Kritis**: `apps/api/prisma/schema.prisma:276` memakai `onDelete: Cascade` pada `user_roles.role_id` (bukan `RESTRICT`), sehingga pengecekan wajib ada di Application Layer. |
| **GAP-06** | Pagination role dengan filter dan `excludeSlugs` (`findPaginated`) | **PARTIAL** | `IRoleRepository` (`access-management.repositories.ts:19`) hanya memiliki `findAll(includeInactive?: boolean)` tanpa pagination, `search`, `isSystem`, maupun `excludeSlugs` (wajib untuk **OD-01**). |
| **GAP-07** | User locking menggunakan `FOR UPDATE` (`findByIdForUpdate`) | **MISSING** | `IUserRepository` (`identity-access.repositories.ts:14`) hanya memiliki `findById(id, tx?)` tanpa `findByIdForUpdate(id, tx)`. |
| **GAP-08** | Pembacaan seluruh role assignment user termasuk role tidak aktif (`findRolesByUserId`) | **PARTIAL** | `IRoleRepository` (`access-management.repositories.ts:20-23`) hanya memiliki `findActiveRolesByUserId(userId, tx?)`. |
| **GAP-09** | Batch lookup role & shared locking `FOR SHARE` (`findBySlugsForShare`) | **PARTIAL** | `IRoleRepository` (`access-management.repositories.ts:18`) hanya memiliki `findBySlug(slug, tx?)` tunggal tanpa lock. |
| **GAP-10** | Penghitungan Super Admin aktif di bawah advisory lock (`countActiveUsersByRoleSlug(slug, tx)`) | **PARTIAL** | `IUnitOfWork.acquireAdvisoryLock` (`unit-of-work.port.ts:25-29`) **AVAILABLE**, tetapi `IRoleRepository.countActiveUsersByRoleSlug(slug, tx)` **MISSING**. |
| **GAP-11** | Idempotent revoke user-role (`revokeUserRole(): Promise<boolean>`) | **PARTIAL** | `IRoleRepository` (`access-management.repositories.ts:30-34`) hanya memiliki `assignUserRoles` (replace all), belum ada `revokeUserRole(userId, roleId, tx): Promise<boolean>`. |
| **GAP-12** | Shared locking satu role dengan `FOR SHARE` (`findBySlugForShare`) | **MISSING** | `IRoleRepository` belum memiliki `findBySlugForShare(slug, tx)` maupun `findBySlugsForShare(slugs, tx)` (`ORDER BY id ASC FOR SHARE`). |

> **Status Tambahan**: `IUnitOfWork`, `ITransactionContext`, `ActorContext`, `IBusinessAuditLogRepository`, `ISecurityEventLogRepository`, `IClockPort`, dan `Permission`/`Role` domain entities seluruhnya berstatus **AVAILABLE**.

---

## 5. Business Invariants Readiness

| No | Business Invariant | Kesiapan Implementasi | Bukti & Catatan |
|:--:|---|---|---|
| 1 | Last Active Super Admin Protection | **Blocked by GAP-10** | Membutuhkan `countActiveUsersByRoleSlug('super-admin', tx)` di bawah `SUPER_ADMIN_MEMBERSHIP_LOCK_KEY`. |
| 2 | HR Manager dilarang assign/revoke `super-admin` | **READY (Domain)** | `RoleAssignmentPolicy.assertCanAssignRole` (`role-assignment.policy.ts:47-65`) sudah menegakkan `CannotAssignSuperAdminException`. Harus dipanggil untuk role yang ditambah maupun dicabut. |
| 3 | System role dilarang dihapus, diganti nama, atau dinonaktifkan | **READY (Domain)** | `Role.delete()`, `Role.updateDetails()`, `Role.deactivate()` (`role.entity.ts:141-167`) melempar `SystemRoleModificationException`. |
| 4 | Super Admin dilarang mengurangi permission `super-admin` | **READY (Domain)** | `Role.updatePermissions()` (`role.entity.ts:130-139`) melempar `SystemRoleModificationException` bila `isSystem && isSuperAdmin()`. |
| 5 | Effective permissions hanya dari active roles | **READY** | `RoleAssignmentAggregate.activeRoles` + `findActiveRolesByUserId`. |
| 6 | Effective permissions dihitung dari `IPermissionRepository`, bukan stale `Role` | **READY** | Pola sudah terbukti di [`get-current-user.use-case.ts:46-58`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/modules/identity-access/application/use-cases/get-current-user.use-case.ts#L46-L58). |
| 7 | Audit hanya dicatat jika terjadi perubahan state | **READY** | Diatur oleh logic diff di Application Layer (`DeactivateCustomRole` no-op, `AssignUserRoles` diff, `RevokeUserRole` return `boolean`). |
| 8 | Deactivate role yang sudah inactive = no-op | **READY** | Pengecekan `!role.isActive` sebelum `role.deactivate(now)` dan `save()`. |
| 9 | Delete custom role ditolak jika masih punya assignment (termasuk user nonaktif) | **Blocked by GAP-04 & GAP-05** | Membutuhkan `findByIdForUpdate` + `countUsersByRoleId`. |
| 10 | HR Manager tanpa `roles.read` tidak melihat `super-admin` (termasuk `totalCount`) | **Blocked by GAP-06** | Membutuhkan `findPaginated({ ..., excludeSlugs: ['super-admin'] })`. |
| 11 | Perubahan assignment dan audit konsisten dalam 1 transaksi | **READY** | `IUnitOfWork.execute(tx)` + `IBusinessAuditLogRepository.append(..., tx)`. |

---

## 6. Locking & Transaction Readiness

- **Mekanisme yang sudah tersedia di Stage 1**: `IUnitOfWork.execute(tx)` dan `IUnitOfWork.acquireAdvisoryLock(key1, key2, tx)`.
- **Mekanisme yang belum tersedia di Port**: `IRoleRepository.findByIdForUpdate`, `IRoleRepository.findBySlugsForShare` (`ORDER BY id ASC FOR SHARE`), `IRoleRepository.findBySlugForShare`, dan `IUserRepository.findByIdForUpdate`.
- **Verifikasi Urutan Lock Desain Final**:
  - `AssignUserRolesUseCase`: `1. SUPER_ADMIN_MEMBERSHIP_LOCK_KEY` $\to$ `2. User FOR UPDATE` $\to$ `3. Read currentRoles` $\to$ `4. Role FOR SHARE (ORDER BY id ASC)` $\to$ `5. Validasi Last Active Super Admin` $\to$ `6. Assign & Audit`.
  - `RevokeUserRoleUseCase`: `1. SUPER_ADMIN_MEMBERSHIP_LOCK_KEY (hanya jika roleSlug === 'super-admin')` $\to$ `2. User FOR UPDATE` $\to$ `3. Read currentRoles` $\to$ `4. Role FOR SHARE` $\to$ `5. Validasi Last Active Super Admin (hanya jika target user ACTIVE, punya super-admin, dan akan dicabut)` $\to$ `6. Revoke & Audit (jika mutasi terjadi)`.
  - `Role Mutations`: `IRoleRepository.findByIdForUpdate(roleId, tx)` tanpa pernah mengakuisisi advisory lock setelah row lock.
  - Konsisten menghindari *circular wait* pada pola transaksi yang dianalisis.

---

## 7. Unit Testing Strategy

1. **Test Suite Baru**: Buat `apps/api/test/application/access-management.application.test.ts` (menggunakan `node:test` + `tsx --test` agar konsisten dengan Stage 1 & Stage 2.1).
2. **Fake Repositories dengan Simulasi Lock & Transaksi**:
   - Gunakan pola `FakeUnitOfWork` dengan **staging state & rollback** (seperti pada `core-ports.test.ts`, bukan hanya callback kosong) agar rollback transaksi terbukti membuang mutasi `roles`, `role_permissions`, dan `user_roles`.
   - Fake repositories (`FakeRoleRepository`, `FakePermissionRepository`, `FakeUserRepository`, `FakeBusinessAuditLogRepository`, `FakeSecurityEventLogRepository`, `FakeClock`, `FakeIdGenerator`) mencatat urutan panggilan lock (`acquireAdvisoryLock`, `findByIdForUpdate`, `findBySlugsForShare`) untuk menguji **lock ordering** dan **idempotent no-op** (memastikan `append` audit/security log = 0 saat no-op).
3. **AST Purity & Completeness Audit**:
   - Perbarui `EXPECTED_PORT_FILES` di `core-ports.test.ts` (23 $\to$ 24 file saat `id-generator.port.ts` ditambahkan) dan `expectedApplicationFiles` di `identity-access.application.test.ts` (30 $\to$ 30 + file baru Stage 2.2) agar seluruh file `apps/api/src/modules/access-management/application/` diverifikasi bebas Prisma, NestJS, Node built-ins, dan `Buffer`.
4. **Cakupan Skenario Wajib**:
   - Seluruh skenario unit test per use case di `ACCESS-MANAGEMENT-USE-CASES.md`, termasuk: HR Manager blocked on `super-admin` (list, assign, revoke), Last Active Super Admin protection (active vs inactive user), `DeleteCustomRole` blocked saat ada assignment user nonaktif, `DeactivateCustomRole` idempotent no-op, `RevokeUserRole` missing-assignment no-op, dan `UpdateRolePermissions` blocked pada `super-admin`.

---

## 8. Implementation Sequence (Setelah Port Gaps Disetujui)

### Tahap 0 — Prasyarat Port & Test Foundation *(Blocker)*
- Tambahkan `IIdGenerator` (`GAP-01`) dan method `GAP-02` s.d. `GAP-12` pada `access-management.repositories.ts` & `identity-access.repositories.ts`.
- Perbarui `core-ports.test.ts` (`EXPECTED_PORT_FILES`) dan fake implementations yang mengimplementasikan `IRoleRepository` / `IPermissionRepository` / `IUserRepository` pada `identity-access.application.test.ts`.

### Tahap A — Query Use Cases
1. `ListPermissionsUseCase` *(tidak ada blocker port)*
2. `GetRoleDetailUseCase` *(tidak ada blocker port)*
3. `ListRolesUseCase` *(butuh `GAP-06`: `findPaginated` + `excludeSlugs`)*
4. `GetUserRolesUseCase` *(butuh `GAP-08`: `findRolesByUserId`)*
- **Risiko & Uji**: Uji filter backend `excludeSlugs: ['super-admin']` untuk HR Manager (`OD-01`), validasi pagination bounds, dan default-deny `PermissionDeniedException`.

### Tahap B — Custom Role Management
1. `CreateCustomRoleUseCase` *(butuh `GAP-01`, `GAP-02`, `GAP-03`)*
2. `UpdateCustomRoleUseCase` *(butuh `GAP-04`)*
3. `DeactivateCustomRoleUseCase` *(butuh `GAP-04`)*
4. `DeleteCustomRoleUseCase` *(butuh `GAP-04`, `GAP-05`)*
- **Risiko & Uji**: Uji `SystemRoleModificationException` pada 5 system roles, idempotensi `DeactivateCustomRole` (no-op tanpa audit duplikat), penolakan `DeleteCustomRole` jika `countUsersByRoleId > 0` (termasuk user nonaktif).

### Tahap C — Role Permission Management
1. `UpdateRolePermissionsUseCase` *(butuh `GAP-02`, `GAP-03`, `GAP-04`)*
- **Risiko & Uji**: Uji `super-admin` diblokir oleh `Role.updatePermissions()`, staff system role & custom role berhasil diupdate, `payloadBefore`/`payloadAfter` akurat, rollback saat ada canonical key invalid.

### Tahap D — User Role Assignment
1. `AssignUserRolesUseCase` *(butuh `GAP-07`, `GAP-08`, `GAP-09`, `GAP-10`)*
2. `RevokeUserRoleUseCase` *(butuh `GAP-07`, `GAP-08`, `GAP-10`, `GAP-11`, `GAP-12`)*
- **Risiko & Uji**: Uji urutan lock (`advisoryLock -> User FOR UPDATE -> Role FOR SHARE ORDER BY id ASC`), HR Manager diblokir menambah/mencabut `super-admin`, Last Active Super Admin protection (active vs inactive user), missing assignment idempotent no-op, dan `PRIVILEGE_ROLE_MODIFIED` hanya saat `super-admin` berubah.

### Tahap E — Effective Permission Resolution
1. `GetUserEffectivePermissionsUseCase` *(tidak ada blocker port)*
- **Risiko & Uji**: Uji mathematical union lintas multi-role aktif, pengabaian role `isActive = false`, dan pembacaan langsung dari `IPermissionRepository.findByRoleIds` (konsisten dengan `GetCurrentUserUseCase`).

---

## 9. Risks & Blockers

1. **Blocker Utama — Port Gaps Stage 1 (`GAP-01` s.d. `GAP-12`)**:
   - 9 dari 12 use case tidak dapat diimplementasikan tanpa melanggar kontrak Stage 1 sebelum Project Owner menyetujui modifikasi file di `apps/api/src/application/ports/`.
2. **Dampak Kompilasi pada Test Existing (`identity-access.application.test.ts` & `core-ports.test.ts`)**:
   - Menambahkan method baru pada `IRoleRepository`, `IPermissionRepository`, dan `IUserRepository` akan membuat class `FakeRoleRepository`, `FakePermissionRepository`, dan `FakeUserRepository` di `identity-access.application.test.ts` gagal kompilasi TypeScript sampai ikut diperbarui.
   - Menambahkan file di `apps/api/src/application/ports/` atau `apps/api/src/modules/access-management/application/` akan memicu kegagalan pada `EXPECTED_PORT_FILES` (`core-ports.test.ts`) dan `expectedApplicationFiles` (`identity-access.application.test.ts`) jika daftar file eksplisit tersebut tidak ikut diperbarui.
3. **Risiko Lintas Tahap (Out of Scope Stage 2.2)**:
   - `DeactivateUserUseCase` / `SuspendUserUseCase` di tahap mendatang harus tetap dikoordinasikan dengan `SUPER_ADMIN_MEMBERSHIP_LOCK_KEY` dan `countActiveUsersByRoleSlug('super-admin', tx)` agar Last Active Super Admin tidak dapat dinonaktifkan lewat manajemen user.

---

## 10. Final Recommendation

**Status: `READY WITH BLOCKERS`**

Desain Stage 2.2, Domain Layer, dan strategi pengujian sudah sepenuhnya matang dan konsisten. Namun **implementasi penuh Stage 2.2 belum dapat dimulai** sebelum Project Owner memberikan persetujuan eksplisit untuk:
1. Membuka kunci dan memperbarui kontrak Core Ports Stage 1 (`GAP-01` s.d. `GAP-12`).
2. Memperbarui implementasi fake repositories pada `identity-access.application.test.ts` serta daftar file wajib pada `core-ports.test.ts` & `identity-access.application.test.ts` seiring penambahan port dan use case baru.

*(Tidak ada source code, port, Domain Layer, Prisma schema, migration, seed, database, dependencies, controller, guard, maupun Git yang diubah pada tahap persiapan ini.)*
