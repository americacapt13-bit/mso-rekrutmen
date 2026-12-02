# Phase 1.4-C Stage 2.2 — Access Management Design Verification & Port Gap Analysis Report

**Project:** Recruitment Management System (RMS)  
**Repository:** `mso-rektrutmen`  
**Phase:** 1.4-C — Stage 2.2 (Access Management)  
**Mode:** DESIGN CORRECTION ONLY — NO IMPLEMENTATION  
**Tanggal:** 17 November 2026  
**Status:** **WAITING FOR FINAL PROJECT OWNER APPROVAL**  

---

## 1. Dokumen SSOT yang Diperiksa

Seluruh desain diverifikasi terhadap dokumen SSOT berikut:
- [`docs/PROJECT.md`](file:///d:/laragon/www/mso-rektrutmen/docs/PROJECT.md)
- [`docs/ARCHITECTURE.md`](file:///d:/laragon/www/mso-rektrutmen/docs/ARCHITECTURE.md)
- [`docs/DATABASE.md`](file:///d:/laragon/www/mso-rektrutmen/docs/DATABASE.md)
- [`docs/RBAC.md`](file:///d:/laragon/www/mso-rektrutmen/docs/RBAC.md)
- [`docs/SECURITY.md`](file:///d:/laragon/www/mso-rektrutmen/docs/SECURITY.md)
- [`docs/PHASE-1.4-B-DESIGN.md`](file:///d:/laragon/www/mso-rektrutmen/docs/PHASE-1.4-B-DESIGN.md)
- [`docs/application-layer/USE-CASES.md`](file:///d:/laragon/www/mso-rektrutmen/docs/application-layer/USE-CASES.md)
- [`docs/application-layer/REPOSITORY-PORTS.md`](file:///d:/laragon/www/mso-rektrutmen/docs/application-layer/REPOSITORY-PORTS.md)
- [`docs/application-layer/AUTHORIZATION.md`](file:///d:/laragon/www/mso-rektrutmen/docs/application-layer/AUTHORIZATION.md)
- [`docs/application-layer/TRANSACTION-BOUNDARIES.md`](file:///d:/laragon/www/mso-rektrutmen/docs/application-layer/TRANSACTION-BOUNDARIES.md)
- [`docs/application-layer/DEPENDENCY-RULES.md`](file:///d:/laragon/www/mso-rektrutmen/docs/application-layer/DEPENDENCY-RULES.md)
- [`docs/reports/PHASE-1.4-C-STAGE-1-IMPLEMENTATION-REPORT.md`](file:///d:/laragon/www/mso-rektrutmen/docs/reports/PHASE-1.4-C-STAGE-1-IMPLEMENTATION-REPORT.md)
- [`docs/reports/PHASE-1.4-C-STAGE-2.1-IMPLEMENTATION-REPORT.md`](file:///d:/laragon/www/mso-rektrutmen/docs/reports/PHASE-1.4-C-STAGE-2.1-IMPLEMENTATION-REPORT.md)

---

## 2. Source Aktual yang Diperiksa

- **Core Ports Stage 1**: `access-management.repositories.ts`, `identity-access.repositories.ts`, `cross-cutting.repositories.ts`, `unit-of-work.port.ts`, `actor-context.port.ts`, `application.exception.ts`, `pagination.types.ts`, `token.service.port.ts`, `clock.port.ts`.
- **Domain Layer Access Management & Identity**: `role.entity.ts`, `permission.entity.ts`, `role-assignment.aggregate.ts`, `role-assignment.policy.ts`, `access-management.exceptions.ts`, `user.entity.ts`.
- **Stage 2.1 Reference Implementation & Schema**: `identity-access.dtos.ts`, `get-current-user.use-case.ts`, `admin-revoke-user-sessions.use-case.ts`, dan `apps/api/prisma/schema.prisma` (baris 237–328).

---

## 3. Keputusan Final Project Owner (OD-01 s.d. OD-04)

1. **OD-01 (`ListRolesUseCase`)**: HR Manager diizinkan mengakses daftar role melalui `roles.assign` untuk kebutuhan assignment; caller yang hanya memiliki `roles.assign` (tanpa `roles.read`) **wajib** dikecualikan dari menerima `super-admin` melalui filter backend (`excludeSlugs: ['super-admin']`). `roles.manage` tidak diberikan kepada HR Manager.
2. **OD-02 (`DeactivateCustomRoleUseCase`)**: Bersifat idempoten (jika role sudah `isActive = false`, no-op sukses tanpa mutasi DB dan tanpa audit event `ROLE_DEACTIVATED` duplikat). `ActivateCustomRoleUseCase` tidak termasuk Stage 2.2.
3. **OD-03 (Session Invalidation)**: Tidak mencabut sesi aktif saat role/permission berubah karena JWT tidak menyimpan permission dan `ActorContext` dievaluasi ulang dari DB pada setiap request. Tidak ada dependency ke `IUserSessionRepository` pada modul ini.
4. **OD-04 (Port Gaps & `IIdGenerator`)**: Seluruh port gaps disetujui secara desain dengan kontrak bersama `IIdGenerator { generateUuid(): string }` lintas Stage 2.1 dan Stage 2.2 (tanpa mengubah kode Stage 2.1 yang sudah diterima sampai persetujuan terpisah).

---

## 4. Daftar Use Case & Pemetaan Port (12 Use Cases)

- **Commands (7)**: `CreateCustomRoleUseCase`, `UpdateCustomRoleUseCase`, `DeactivateCustomRoleUseCase`, `DeleteCustomRoleUseCase`, `UpdateRolePermissionsUseCase`, `AssignUserRolesUseCase`, `RevokeUserRoleUseCase`.
- **Queries (5)**: `ListRolesUseCase`, `GetRoleDetailUseCase`, `ListPermissionsUseCase`, `GetUserRolesUseCase`, `GetUserEffectivePermissionsUseCase`.
- **Port yang Sudah Mencukupi**: `IUnitOfWork`, `ITransactionContext`, `IBusinessAuditLogRepository`, `ISecurityEventLogRepository`, `IClockPort`, `ActorContext`, serta seluruh kebutuhan query `GetRoleDetailUseCase`, `ListPermissionsUseCase`, dan `GetUserEffectivePermissionsUseCase`.

---

## 5. Daftar Port Gap & Perubahan Signature (GAP-01 s.d. GAP-12)

Detail lengkap tersedia pada [`docs/application-layer/ACCESS-MANAGEMENT-PORT-GAP-ANALYSIS.md`](file:///d:/laragon/www/mso-rektrutmen/docs/application-layer/ACCESS-MANAGEMENT-PORT-GAP-ANALYSIS.md):
1. **GAP-01 (`IIdGenerator`)**: `generateUuid(): string` (rekonsiliasi Stage 2.1 & 2.2).
2. **GAP-02 (`IPermissionRepository`)**: `findByKeys(canonicalKeys: readonly string[], tx?: ITransactionContext): Promise<Permission[]>`.
3. **GAP-03 (`IRoleRepository`)**: `syncRolePermissions(roleId: string, permissionIds: readonly string[], tx: ITransactionContext): Promise<void>`.
4. **GAP-04 (`IRoleRepository`)**: `findByIdForUpdate(id: string, tx: ITransactionContext): Promise<Role | null>`.
5. **GAP-05 (`IRoleRepository`)**: `countUsersByRoleId(roleId: string, tx?: ITransactionContext): Promise<number>` *(menghitung seluruh assignment termasuk user nonaktif untuk mencegah `onDelete: Cascade`)*.
6. **GAP-06 (`IRoleRepository`)**: `findPaginated(params: RoleFilterParams): Promise<PaginatedResult<Role>>` *(ditambah `excludeSlugs?: readonly string[]` untuk OD-01)*.
7. **GAP-07 (`IUserRepository`)**: `findByIdForUpdate(id: string, tx: ITransactionContext): Promise<User | null>`.
8. **GAP-08 (`IRoleRepository`)**: `findRolesByUserId(userId: string, tx?: ITransactionContext): Promise<Role[]>`.
9. **GAP-09 & GAP-12 (`IRoleRepository`)**: `findBySlugForShare(slug: string, tx: ITransactionContext): Promise<Role | null>` & `findBySlugsForShare(slugs: readonly string[], tx: ITransactionContext): Promise<Role[]>` *(menggantikan `findBySlugs` tanpa lock untuk mutasi assignment dengan `ORDER BY id ASC FOR SHARE`)*.
10. **GAP-10 (`IRoleRepository`)**: `countActiveUsersByRoleSlug(slug: string, tx: ITransactionContext): Promise<number>` *(wajib dipanggil dalam transaksi yang sama di bawah advisory lock `SUPER_ADMIN_MEMBERSHIP_LOCK_KEY`)*.
11. **GAP-11 (`IRoleRepository`)**: `revokeUserRole(userId: string, roleId: string, tx: ITransactionContext): Promise<boolean>` *(mengembalikan `false` bila assignment tidak ada $\to$ idempotent no-op tanpa audit/security event)*.

---

## 6. Strategi Shared Locking & Urutan Lock Deterministik

1. **Shared Locking pada Baris `roles`**:
   - `UpdateCustomRoleUseCase`, `DeactivateCustomRoleUseCase`, `DeleteCustomRoleUseCase`, dan `UpdateRolePermissionsUseCase` memakai **`FOR UPDATE`** (`findByIdForUpdate(roleId, tx)`).
   - `AssignUserRolesUseCase` dan `RevokeUserRoleUseCase` memakai **`FOR SHARE`** (`findBySlugsForShare` / `findBySlugForShare` dengan **`ORDER BY id ASC`**).
   - Hasil: assignment ke user berbeda tetap paralel (`FOR SHARE` vs `FOR SHARE`), sedangkan assignment dan deaktivasi/penghapusan role yang sama terserialisasi (`FOR SHARE` vs `FOR UPDATE`), menutup celah race pada `countUsersByRoleId()` maupun status `isActive`.
2. **Urutan Lock Konsisten (Menghindari Circular Wait)**:
   - **`AssignUserRolesUseCase`**: (1) Selalu mengambil `SUPER_ADMIN_MEMBERSHIP_LOCK_KEY` (`acquireAdvisoryLock`) sebagai lock pertama; (2) `IUserRepository.findByIdForUpdate(targetUserId, tx)`; (3) baca current roles; (4) `IRoleRepository.findBySlugsForShare` (`ORDER BY id ASC FOR SHARE`); (5) validasi perubahan Super Admin & Last Active Super Admin; (6) assignment & audit/security event.
   - **`RevokeUserRoleUseCase`**: (1) Jika `roleSlug === 'super-admin'`, ambil advisory lock sebagai lock pertama (jika bukan `super-admin`, advisory lock tidak diperlukan); (2) `IUserRepository.findByIdForUpdate(targetUserId, tx)`; (3) baca current roles; (4) `IRoleRepository.findBySlugForShare(roleSlug, tx)`; (5) validasi Last Active Super Admin hanya jika target user berstatus `ACTIVE`, memiliki `super-admin`, dan operasi benar-benar akan mencabutnya; (6) cabut role (jika tidak ada assignment $\to$ idempotent no-op tanpa audit/security event).
   - **Role Mutations** (`UpdateCustomRole`, `DeactivateCustomRole`, `DeleteCustomRole`, `UpdateRolePermissions`): Menggunakan `findByIdForUpdate(roleId, tx)`. Tidak boleh ada proses yang mengambil advisory lock setelah row lock user atau role.
   - **Catatan Deadlock**: Urutan lock yang konsisten dirancang untuk **menghindari *circular wait* pada pola transaksi yang telah dianalisis**. Database masih dapat mendeteksi deadlock akibat transaksi lain atau interaksi lock di luar pola ini, sehingga Infrastructure adapter nantinya harus menangani kegagalan transaksi/deadlock sesuai kebijakan retry yang disetujui (tanpa implementasi retry pada tahap desain ini).

---

## 7. Audit, Security Logging & Validasi Tambahan

- Audit event (`IBusinessAuditLogRepository.append`) hanya dibuat apabila mutasi benar-benar terjadi (bukan pada idempotent no-op).
- Security event `PRIVILEGE_ROLE_MODIFIED` (`WARN`) hanya dicatat ketika keanggotaan `super-admin` pada target user benar-benar berubah (`hadSuperAdmin !== willHaveSuperAdmin`).
- Validasi ketat: HR Manager dilarang menambah/mencabut `super-admin`; `super-admin` role tidak dapat diubah/dikurangi permission-nya; custom role tidak dapat melewati `StageTransitionPolicy`; `DeleteCustomRole` menolak role dengan assignment aktif maupun nonaktif; effective permissions hanya berasal dari `IPermissionRepository` + active roles.

---

## 8. Unresolved Risks

1. **Koordinasi `DeactivateUserUseCase` / `SuspendUserUseCase` (Tahap Mendatang)**: Harus memakai advisory lock `SUPER_ADMIN_MEMBERSHIP_LOCK_KEY` dan `countActiveUsersByRoleSlug('super-admin', tx) > 1` agar Super Admin aktif terakhir tidak dapat dinonaktifkan melalui manajemen user.
2. **Constraint `onDelete: Cascade` di `schema.prisma`**: Proteksi penghapusan role yang masih terpasang pada user sepenuhnya ditegakkan oleh `DeleteCustomRoleUseCase` (`findByIdForUpdate` + `countUsersByRoleId`).
3. **Stage 2.1 Deferred Use Cases**: Tetap menunggu persetujuan terpisah atas perubahan port Stage 1.

---

## 9. Daftar File yang Direvisi & Konfirmasi Batasan

1. [`docs/PHASE-1.4-C-STAGE-2.2-DESIGN.md`](file:///d:/laragon/www/mso-rektrutmen/docs/PHASE-1.4-C-STAGE-2.2-DESIGN.md)
2. [`docs/application-layer/ACCESS-MANAGEMENT-USE-CASES.md`](file:///d:/laragon/www/mso-rektrutmen/docs/application-layer/ACCESS-MANAGEMENT-USE-CASES.md)
3. [`docs/application-layer/ACCESS-MANAGEMENT-PORT-GAP-ANALYSIS.md`](file:///d:/laragon/www/mso-rektrutmen/docs/application-layer/ACCESS-MANAGEMENT-PORT-GAP-ANALYSIS.md)
4. [`docs/reports/PHASE-1.4-C-STAGE-2.2-DESIGN-REPORT.md`](file:///d:/laragon/www/mso-rektrutmen/docs/reports/PHASE-1.4-C-STAGE-2.2-DESIGN-REPORT.md)

**Konfirmasi Kepatuhan**: Tidak ada perubahan pada source code, Domain Layer, Core Ports Stage 1, Stage 2.1, Prisma schema/migration/seed/database, dependencies, controller/guard/endpoint, maupun Git commit/push.

**Status Akhir:** `WAITING FOR FINAL PROJECT OWNER APPROVAL`
