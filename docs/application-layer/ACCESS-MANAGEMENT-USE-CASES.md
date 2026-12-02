# Access Management Application Layer — Use Cases Specification (Phase 1.4-C Stage 2.2)

**Project:** Recruitment Management System (RMS)  
**Repository:** `mso-rektrutmen`  
**Phase:** 1.4-C — Stage 2.2 (Access Management)  
**Mode:** DESIGN ONLY — NO IMPLEMENTATION  
**Tanggal:** 17 November 2026  

Dokumen ini merinci spesifikasi desain untuk seluruh Use Case modul **Access Management (RBAC)** pada Application Layer (`apps/api/src/modules/access-management/application/`). Referensi silang ke SSOT:
- Matriks Role & Permission: [`docs/RBAC.md`](file:///d:/laragon/www/mso-rektrutmen/docs/RBAC.md)
- Kebijakan Otorisasi Tiga Lapis: [`docs/application-layer/AUTHORIZATION.md`](file:///d:/laragon/www/mso-rektrutmen/docs/application-layer/AUTHORIZATION.md)
- Kontrak Port & Gap: [`docs/application-layer/ACCESS-MANAGEMENT-PORT-GAP-ANALYSIS.md`](file:///d:/laragon/www/mso-rektrutmen/docs/application-layer/ACCESS-MANAGEMENT-PORT-GAP-ANALYSIS.md)

> **Catatan Ruang Lingkup**: Manajemen User (`CreateUser`, `UpdateUser`, `SuspendUser`, `DeactivateUser`, `ListUsers`, `GetUserDetail`) dan Manajemen Menu Dinamis (`ConfigureMenuHierarchy`, `GetNavigationMenu`) tidak termasuk dalam ruang lingkup Stage 2.2 ini.

---

## Ringkasan Daftar Use Case Stage 2.2

| No | Use Case | Tipe | Required Permission | Status Port Stage 1 |
|:--:|---|---|---|:-:|
| 1 | `CreateCustomRoleUseCase` | Command | `roles.manage` | Butuh GAP-01, GAP-02, GAP-03 |
| 2 | `UpdateCustomRoleUseCase` | Command | `roles.manage` | Butuh GAP-04 |
| 3 | `DeactivateCustomRoleUseCase` | Command | `roles.manage` | Butuh GAP-04 |
| 4 | `DeleteCustomRoleUseCase` | Command | `roles.manage` | Butuh GAP-04, GAP-05 |
| 5 | `UpdateRolePermissionsUseCase` | Command | `roles.manage` | Butuh GAP-02, GAP-03, GAP-04 |
| 6 | `AssignUserRolesUseCase` | Command | `roles.assign` | Butuh GAP-07, GAP-08, GAP-09/12, GAP-10 |
| 7 | `RevokeUserRoleUseCase` | Command | `roles.assign` | Butuh GAP-07, GAP-08, GAP-10, GAP-11, GAP-12 |
| 8 | `ListRolesUseCase` | Query | `roles.read` atau `roles.assign` *(OD-01)* | Butuh GAP-06 (pagination, search, `excludeSlugs`) |
| 9 | `GetRoleDetailUseCase` | Query | `roles.read` | Siap (Port Stage 1 cukup) |
| 10 | `ListPermissionsUseCase` | Query | `permissions.read` | Siap (Port Stage 1 cukup) |
| 11 | `GetUserRolesUseCase` | Query | `roles.read` atau `users.read` atau `roles.assign` | Butuh GAP-08 (opsional jika include inactive) |
| 12 | `GetUserEffectivePermissionsUseCase` | Query | `roles.read` atau `users.read` | Siap (Port Stage 1 cukup) |

---

## 1. Command Use Cases

### 1.1 `CreateCustomRoleUseCase`
- **Purpose**: Membuat custom role baru (`isSystem = false`) beserta pemetaan awal canonical permissions.
- **Actor & Required Permission**: Authenticated internal user (Super Admin) dengan permission `roles.manage`.
- **Input DTO**:
  ```typescript
  export interface CreateCustomRoleCommand {
    readonly actor: ActorContext;
    readonly name: string;
    readonly slug: string;
    readonly description: string | null;
    readonly permissionKeys: readonly string[];
    readonly ipAddress?: string | null;
    readonly userAgent?: string | null;
  }
  ```
- **Output/Result**:
  ```typescript
  export interface RoleDetailResult {
    readonly id: string;
    readonly name: string;
    readonly slug: string;
    readonly description: string | null;
    readonly isSystem: boolean;
    readonly isActive: boolean;
    readonly permissions: readonly PermissionDto[];
    readonly createdAt: Date;
    readonly updatedAt: Date;
  }
  ```
- **Precondition**: `actor` memiliki `roles.manage` dalam `actor.effectivePermissions`.
- **Business Validation**:
  - `name` wajib non-kosong setelah trim (maks 100 karakter sesuai `roles.name`).
  - `slug` wajib non-kosong, dinormalisasi lowercase + trim, dan cocok format slug (`^[a-z0-9]+(?:-[a-z0-9]+)*$`, maks 50 karakter).
  - `slug` tidak boleh bentrok dengan role yang sudah ada (`findBySlug(normalizedSlug, tx) === null`).
  - Seluruh `permissionKeys` (yang dinormalisasi lowercase + trim & dideduplikasi) harus ada pada katalog `permissions` (`foundPermissions.length === uniqueKeys.length`).
- **Domain Method**:
  - `new Role({ id, name, slug, description, isSystem: false, isActive: true, permissions: foundPermissions, createdAt: now, updatedAt: now })`
- **Repository & Service Ports**: `IUnitOfWork`, `IRoleRepository`, `IPermissionRepository`, `IBusinessAuditLogRepository`, `IIdGenerator`, `IClockPort`.
- **Transaction Boundary**: Single interactive transaction via `IUnitOfWork.execute(tx)` yang membungkus `findBySlug(tx)`, `findByKeys(tx)`, `save(role, tx)`, `syncRolePermissions(role.id, permIds, tx)`, dan `businessAuditLogger.append(..., tx)`.
- **Audit Event**: `action: 'ROLE_CREATED'`, `resourceType: 'Role'`, `resourceId: role.id`, `payloadAfter: { name, slug, isSystem: false, isActive: true, permissionKeys }`.
- **Error/Exception Mapping**:
  - Kurang izin $\to$ `PermissionDeniedException('roles.manage')` (403)
  - Input nama/slug tidak valid $\to$ `InvalidRoleInputException` (400)
  - Slug sudah digunakan $\to$ `DuplicateResourceException('DUPLICATE_ROLE_SLUG', ...)` (409)
  - Ada permission key tidak dikenal $\to$ `EntityNotFoundException('Permission', missingKey)` atau `InvalidPermissionKeyException` (400/404)
- **Security Considerations**:
  - `actor.userId` berasal dari `ActorContext` (zero client trust).
  - `isSystem` dipaksa `false` oleh backend; klien tidak dapat membuat system role.
  - Custom role tetap tunduk pada `StageTransitionPolicy` dan resource scope (`RBAC.md` Bagian 3.B).
- **Unit Test Scenarios**:
  1. Sukses membuat custom role dengan permission valid dan mencatat audit `ROLE_CREATED`.
  2. Gagal 403 bila actor tidak memiliki `roles.manage`.
  3. Gagal 409 bila `slug` sudah terdaftar (case-insensitive / whitespace-trimmed).
  4. Gagal bila ada `permissionKeys` yang tidak ada di katalog.
  5. Gagal bila `name` atau `slug` kosong/invalid; memastikan tidak ada record tersimpan saat rollback.

---

### 1.2 `UpdateCustomRoleUseCase`
- **Purpose**: Memperbarui metadata (`name`, `description`) pada custom role.
- **Actor & Required Permission**: Authenticated user dengan permission `roles.manage`.
- **Input DTO**:
  ```typescript
  export interface UpdateCustomRoleCommand {
    readonly actor: ActorContext;
    readonly roleId: string;
    readonly name: string;
    readonly description: string | null;
    readonly ipAddress?: string | null;
    readonly userAgent?: string | null;
  }
  ```
- **Output/Result**: `RoleSummaryResult` / `RoleDetailResult` (dengan `updatedAt` terbaru).
- **Precondition**: `actor` memiliki `roles.manage`; role dengan `roleId` ada di database.
- **Business Validation**:
  - `name` tidak boleh kosong setelah trim.
  - Role dengan `isSystem = true` **dilarang** diubah nama maupun detail identitasnya (`Role.updateDetails` melempar `SystemRoleModificationException`).
  - `slug` bersifat immutable (tidak dapat diubah melalui DTO).
- **Domain Method**: `role.updateDetails(trimmedName, description, now)`.
- **Repository & Service Ports**: `IUnitOfWork`, `IRoleRepository` (`findByIdForUpdate`, `save`), `IPermissionRepository` (`findByRoleIds`), `IBusinessAuditLogRepository`, `IClockPort`.
- **Transaction Boundary**: Single transaction via `IUnitOfWork.execute(tx)` dengan row lock `findByIdForUpdate(roleId, tx)`.
- **Audit Event**: `action: 'ROLE_UPDATED'`, `resourceType: 'Role'`, `resourceId: role.id`, `payloadBefore: { name, description }`, `payloadAfter: { name, description }`.
- **Error/Exception Mapping**:
  - Kurang izin $\to$ `PermissionDeniedException('roles.manage')` (403)
  - Role tidak ditemukan $\to$ `EntityNotFoundException('Role', roleId)` (404)
  - Target adalah system role $\to$ `SystemRoleModificationException` (403)
  - Nama kosong $\to$ `InvalidRoleInputException` (400)
- **Security Considerations**: Proteksi mutlak terhadap 5 system roles (`isSystem = true`); `findByIdForUpdate` mencegah race condition update paralel.
- **Unit Test Scenarios**:
  1. Sukses update `name` dan `description` custom role + audit `ROLE_UPDATED` mencatat before/after.
  2. Gagal `SystemRoleModificationException` saat mencoba update system role (`super-admin`, `hr-manager`, dll.).
  3. Gagal `EntityNotFoundException` bila `roleId` tidak ada.
  4. Gagal `PermissionDeniedException` bila tanpa `roles.manage`.

---

### 1.3 `DeactivateCustomRoleUseCase`
- **Purpose**: Menonaktifkan custom role (`isActive = false`) sehingga izinnya otomatis dikecualikan dari perhitungan `effectivePermissions` pengguna tanpa menghapus histori relasi.
- **Actor & Required Permission**: Authenticated user dengan permission `roles.manage`.
- **Input DTO**:
  ```typescript
  export interface DeactivateCustomRoleCommand {
    readonly actor: ActorContext;
    readonly roleId: string;
    readonly reason?: string | null;
    readonly ipAddress?: string | null;
    readonly userAgent?: string | null;
  }
  ```
- **Output/Result**: `{ readonly roleId: string; readonly slug: string; readonly isActive: false; readonly updatedAt: Date }`.
- **Precondition**: `actor` memiliki `roles.manage`.
- **Business Validation**:
  - System role (`isSystem = true`) dilarang dinonaktifkan (`Role.deactivate()` melempar `SystemRoleModificationException`).
  - **Idempotensi (OD-02)**: Jika custom role sudah berstatus `isActive = false`, kembalikan sukses (no-op) tanpa memanggil `save()` dan tanpa mencatat audit event `ROLE_DEACTIVATED` duplikat.
- **Domain Method**: `role.deactivate(now)`.
- **Repository & Service Ports**: `IUnitOfWork`, `IRoleRepository` (`findByIdForUpdate`, `save`), `IBusinessAuditLogRepository`, `IClockPort`.
- **Transaction Boundary**: Single transaction via `IUnitOfWork.execute(tx)` dengan `findByIdForUpdate(roleId, tx)` (`FOR UPDATE` menserialisasi terhadap `AssignUserRoles` yang memakai `FOR SHARE`).
- **Audit Event**: Hanya dicatat jika status benar-benar berubah dari `true` ke `false`: `action: 'ROLE_DEACTIVATED'`, `resourceType: 'Role'`, `resourceId: role.id`, `payloadBefore: { isActive: true }`, `payloadAfter: { isActive: false, reason }`.
- **Error/Exception Mapping**:
  - Kurang izin $\to$ `PermissionDeniedException('roles.manage')` (403)
  - Role tidak ditemukan $\to$ `EntityNotFoundException('Role', roleId)` (404)
  - Target adalah system role $\to$ `SystemRoleModificationException` (403)
- **Security Considerations**: Karena `GetCurrentUserUseCase` dan guard backend hanya mengambil `findActiveRolesByUserId`, menonaktifkan role langsung mencabut izin efektif dari seluruh user pemegang role tersebut pada request berikutnya (tanpa perlu invalidasi sesi, sesuai **OD-03**).
- **Unit Test Scenarios**:
  1. Sukses menonaktifkan custom role aktif dan mencatat audit `ROLE_DEACTIVATED`.
  2. Idempoten no-op ketika custom role sudah `isActive = false` (tidak memanggil `save` dan tidak membuat audit event duplikat).
  3. Gagal `SystemRoleModificationException` untuk setiap system role.
  4. Gagal `EntityNotFoundException` jika `roleId` tidak ditemukan.
  5. Gagal `PermissionDeniedException` jika actor tidak memiliki `roles.manage`.

---

### 1.4 `DeleteCustomRoleUseCase`
- **Purpose**: Menghapus custom role yang tidak lagi digunakan dan tidak memiliki user yang ditugaskan.
- **Actor & Required Permission**: Authenticated user dengan permission `roles.manage`.
- **Input DTO**:
  ```typescript
  export interface DeleteCustomRoleCommand {
    readonly actor: ActorContext;
    readonly roleId: string;
    readonly ipAddress?: string | null;
    readonly userAgent?: string | null;
  }
  ```
- **Output/Result**: `{ readonly deletedRoleId: string; readonly slug: string }`.
- **Precondition**: `actor` memiliki `roles.manage`.
- **Business Validation**:
  - System role (`isSystem = true`) dilarang dihapus (`Role.delete()` melempar `SystemRoleModificationException`).
  - Role yang masih memiliki penugasan di `user_roles` (`countUsersByRoleId(roleId, tx) > 0`, **termasuk penugasan kepada user nonaktif/suspended/deactivated**) **wajib ditolak** (`RoleInUseException`), mengingat `schema.prisma` menggunakan `onDelete: Cascade` pada `user_roles.role_id`.
- **Domain Method**: `role.delete()`.
- **Repository & Service Ports**: `IUnitOfWork`, `IRoleRepository` (`findByIdForUpdate`, `countUsersByRoleId`, `delete`), `IBusinessAuditLogRepository`.
- **Transaction Boundary**: Single transaction via `IUnitOfWork.execute(tx)` dengan `findByIdForUpdate(roleId, tx)` (`FOR UPDATE`). Lock ini menserialisasi delete terhadap `AssignUserRoles` / `RevokeUserRole` (`FOR SHARE`), sehingga tidak ada assignment baru yang dapat masuk setelah pemeriksaan `countUsersByRoleId()`.
- **Audit Event**: `action: 'ROLE_DELETED'`, `resourceType: 'Role'`, `resourceId: role.id`, `payloadBefore: { name, slug, isSystem: false, isActive }`.
- **Error/Exception Mapping**:
  - Kurang izin $\to$ `PermissionDeniedException('roles.manage')` (403)
  - Role tidak ditemukan $\to$ `EntityNotFoundException('Role', roleId)` (404)
  - System role $\to$ `SystemRoleModificationException` (403)
  - Masih digunakan oleh user $\to$ `RoleInUseException` (409 Conflict)
- **Security Considerations**: Mencegah *silent cascade deletion* pada `user_roles`.
- **Unit Test Scenarios**:
  1. Sukses menghapus custom role yang `countUsersByRoleId === 0` + audit `ROLE_DELETED`.
  2. Gagal `SystemRoleModificationException` untuk system role.
  3. Gagal `RoleInUseException` (409) jika `countUsersByRoleId > 0`.
  4. Gagal `EntityNotFoundException` jika `roleId` tidak ada.

---

### 1.5 `UpdateRolePermissionsUseCase`
- **Purpose**: Mengganti matriks canonical permissions pada custom role maupun non-Super-Admin system role (`hr-manager`, `recruiter`, `interviewer`, `management`).
- **Actor & Required Permission**: Authenticated user dengan permission `roles.manage` (Super Admin).
- **Input DTO**:
  ```typescript
  export interface UpdateRolePermissionsCommand {
    readonly actor: ActorContext;
    readonly roleId: string;
    readonly permissionKeys: readonly string[];
    readonly ipAddress?: string | null;
    readonly userAgent?: string | null;
  }
  ```
- **Output/Result**: `RoleDetailResult` (dengan daftar permissions terbaru).
- **Precondition**: `actor` memiliki `roles.manage`.
- **Business Validation**:
  - Role target harus ada.
  - Jika target adalah `super-admin` (`role.isSuperAdmin()`), modifikasi/pencabutan permission **diblokir mutlak** oleh `Role.updatePermissions()` (`SystemRoleModificationException`), melindungi Super Admin dari self-lockout maupun pengurangan wewenang sistem.
  - Seluruh `permissionKeys` (setelah normalisasi & deduplikasi) wajib valid di katalog `IPermissionRepository`.
- **Domain Method**: `role.updatePermissions(targetPermissions, now)`.
- **Repository & Service Ports**: `IUnitOfWork`, `IRoleRepository` (`findByIdForUpdate`, `save`, `syncRolePermissions`), `IPermissionRepository` (`findByRoleIds`, `findByKeys`), `IBusinessAuditLogRepository`, `IClockPort`.
- **Transaction Boundary**: Single transaction via `IUnitOfWork.execute(tx)` dengan `findByIdForUpdate(roleId, tx)`, pembacaan `previousPermissions` via `findByRoleIds([role.id], tx)`, validasi domain `role.updatePermissions(...)`, `syncRolePermissions(role.id, permIds, tx)`, `save(role, tx)` (untuk `updatedAt`), dan `businessAuditLogger.append(..., tx)`.
- **Audit Event**: `action: 'ROLE_PERMISSIONS_UPDATED'`, `resourceType: 'Role'`, `resourceId: role.id`, `payloadBefore: { permissionKeys: previousKeys }`, `payloadAfter: { permissionKeys: newKeys }`.
- **Error/Exception Mapping**:
  - Kurang izin $\to$ `PermissionDeniedException('roles.manage')` (403)
  - Role tidak ditemukan $\to$ `EntityNotFoundException('Role', roleId)` (404)
  - Target `super-admin` $\to$ `SystemRoleModificationException` (403)
  - Permission key tidak valid $\to$ `EntityNotFoundException('Permission', missingKey)` (404/400)
- **Security Considerations**:
  - Memenuhi Aturan Beku #4 & #5 (Super Admin dapat mengubah permission staff system roles & custom roles, namun dilarang menghapus permission Super Admin miliknya sendiri).
  - Perubahan permission langsung efektif karena backend menghitung `effectivePermissions` dari DB pada setiap request (bukan dari JWT).
- **Unit Test Scenarios**:
  1. Sukses update permissions pada custom role dan pada staff system role (mis. `recruiter`) + audit log before/after.
  2. Gagal `SystemRoleModificationException` saat mencoba mengubah permissions role `super-admin`.
  3. Gagal bila terdapat permission key yang tidak terdaftar di katalog.
  4. Gagal `PermissionDeniedException` bila actor tidak memiliki `roles.manage`.

---

### 1.6 `AssignUserRolesUseCase`
- **Purpose**: Menetapkan (mengganti himpunan) role yang dimiliki oleh seorang internal user pada `user_roles`.
- **Actor & Required Permission**: Authenticated user (Super Admin atau HR Manager) dengan permission `roles.assign`.
- **Input DTO**:
  ```typescript
  export interface AssignUserRolesCommand {
    readonly actor: ActorContext;
    readonly targetUserId: string;
    readonly roleSlugs: readonly string[];
    readonly ipAddress?: string | null;
    readonly userAgent?: string | null;
  }
  ```
- **Output/Result**:
  ```typescript
  export interface UserRolesResult {
    readonly userId: string;
    readonly roles: readonly RoleSummaryDto[];
  }
  ```
- **Precondition**: `actor` memiliki `roles.assign`.
- **Business Validation**:
  1. Target user harus ada, tidak terhapus (`deletedAt === null`), dan berstatus `ACTIVE` (tidak `SUSPENDED` / `DEACTIVATED` / `PENDING_VERIFICATION` — dicek via `targetUser.ensureCanAuthenticate()`).
  2. Seluruh `roleSlugs` target (dinormalisasi & dideduplikasi) harus ditemukan di `IRoleRepository.findBySlugsForShare` dan berstatus `isActive === true`.
  3. **Hierarchical Authority (`RoleAssignmentPolicy`)**:
     - Bentuk `RoleAssignmentActor` dari `actor`: `{ id: actor.userId, isSuperAdmin: actor.activeRoles.includes('super-admin'), isHRManager: actor.activeRoles.includes('hr-manager') }`.
     - Jalankan `RoleAssignmentPolicy.assertCanAssignRole(roleActor, slug)` untuk **setiap role yang ditambahkan MAUPUN setiap role yang dicabut** (diff antara `currentRoles` dan `targetRoles`). Dengan demikian HR Manager **dilarang keras** menambahkan `super-admin` DAN **dilarang keras** mencabut `super-admin` dari user yang sudah memilikinya (`CannotAssignSuperAdminException`).
  4. **Last Active Super Admin Protection**:
     - Jika user target sebelumnya memiliki `super-admin` dan daftar `roleSlugs` baru tidak lagi memuat `super-admin`, pastikan `countActiveUsersByRoleSlug('super-admin', tx) > 1`. Jika hanya tersisa 1 Super Admin aktif, tolak operasi (`LastSuperAdminProtectedException`).
- **Domain Method**: `RoleAssignmentPolicy.assertCanAssignRole(roleActor, slug)`, `targetUser.ensureCanAuthenticate()`, `RoleAssignmentAggregate` (validasi/representasi).
- **Repository & Service Ports**: `IUnitOfWork`, `IUserRepository` (`findByIdForUpdate`), `IRoleRepository` (`findRolesByUserId`, `findBySlugsForShare`, `countActiveUsersByRoleSlug`, `assignUserRoles`), `IBusinessAuditLogRepository`, `ISecurityEventLogRepository`.
- **Transaction Boundary**: Single transaction via `IUnitOfWork.execute(tx)` dengan urutan lock konsisten untuk menghindari *circular wait*:
  1. Selalu mengambil `SUPER_ADMIN_MEMBERSHIP_LOCK_KEY` (`IUnitOfWork.acquireAdvisoryLock`) sebagai lock pertama di dalam transaksi (wajib diambil meskipun `roleSlugs` baru tidak memuat `super-admin`, karena penggantian seluruh daftar role dapat mencabut `super-admin` yang sudah dimiliki user).
  2. Mengambil `IUserRepository.findByIdForUpdate(targetUserId, tx)` (`FOR UPDATE` menserialisasi mutasi paralel pada user yang sama).
  3. Membaca current roles setelah user terkunci (`IRoleRepository.findRolesByUserId(targetUserId, tx)`).
  4. Mengambil shared lock seluruh target roles melalui `IRoleRepository.findBySlugsForShare(uniqueSlugs, tx)` dengan urutan `ORDER BY id ASC FOR SHARE`.
  5. Memvalidasi perubahan keanggotaan Super Admin dan Last Active Super Admin (`IRoleRepository.countActiveUsersByRoleSlug('super-admin', tx)`).
  6. Melakukan assignment (`assignUserRoles`) dan mencatat audit/security event dalam transaksi yang sama. (Tidak ada proses yang boleh mengambil advisory lock setelah row lock user atau role.)
- **Audit Event**:
  - Jika himpunan role target tidak berubah (no-op), jangan catat audit/security event.
  - Jika berubah: catat `IBusinessAuditLogRepository.append` (`action: 'USER_ROLES_MODIFIED'`, `resourceType: 'User'`, `resourceId: targetUserId`, `payloadBefore: { roleSlugs: previousSlugs }`, `payloadAfter: { roleSlugs: nextSlugs }`).
  - **Security Event**: Catat `ISecurityEventLogRepository.append` (`PRIVILEGE_ROLE_MODIFIED`, severity `WARN`) **hanya jika keanggotaan `super-admin` benar-benar berubah** (`hadSuperAdmin !== willHaveSuperAdmin`).
- **Error/Exception Mapping**:
  - Kurang izin `roles.assign` $\to$ `PermissionDeniedException('roles.assign')` (403)
  - HR Manager menyentuh `super-admin` $\to$ `CannotAssignSuperAdminException` (403)
  - Actor bukan SA/HRM $\to$ `RoleAssignmentUnauthorizedException` (403)
  - User/Role tidak ditemukan $\to$ `EntityNotFoundException` (404)
  - User suspended/deactivated $\to$ `UserSuspendedException` / `UserDeactivatedException` (403)
  - Role tidak aktif $\to$ `InactiveRoleAssignmentException` (400)
  - Mencabut Super Admin terakhir $\to$ `LastSuperAdminProtectedException` (409 Conflict)
- **Security Considerations**: Mencegah eskalasi hak akses horizontal/vertikal oleh HR Manager atau role lain; mencegah hilangnya Super Admin aktif terakhir; mencegah assignment ke role non-aktif.
- **Unit Test Scenarios**:
  1. Super Admin sukses menugaskan multiple roles (mis. `recruiter` + `interviewer`) ke user aktif.
  2. HR Manager sukses menugaskan staff roles & custom roles.
  3. HR Manager ditolak `CannotAssignSuperAdminException` saat menugaskan `super-admin` atau saat mengganti roles milik user yang sedang memegang `super-admin`.
  4. Non-SA/Non-HRM (meski punya izin buatan) ditolak `RoleAssignmentUnauthorizedException`.
  5. Ditolak bila salah satu target role berstatus `isActive = false`.
  6. Ditolak bila target user berstatus `SUSPENDED` / `DEACTIVATED`.
  7. Ditolak bila operasi akan menghapus role `super-admin` dari satu-satunya Super Admin aktif di sistem.

---

### 1.7 `RevokeUserRoleUseCase`
- **Purpose**: Mencabut satu role spesifik dari seorang user tanpa memengaruhi role lain yang dimiliki user tersebut.
- **Actor & Required Permission**: Authenticated user (Super Admin atau HR Manager) dengan permission `roles.assign`.
- **Input DTO**:
  ```typescript
  export interface RevokeUserRoleCommand {
    readonly actor: ActorContext;
    readonly targetUserId: string;
    readonly roleSlug: string;
    readonly ipAddress?: string | null;
    readonly userAgent?: string | null;
  }
  ```
- **Output/Result**: `UserRolesResult`.
- **Precondition**: `actor` memiliki `roles.assign`.
- **Business Validation**:
  - Target user dan target role harus ada (`EntityNotFoundException` jika `targetUser` atau `targetRole` tidak ditemukan).
  - `RoleAssignmentPolicy.assertCanAssignRole(roleActor, targetRole.slug)` wajib lolos (HR Manager dilarang mencabut `super-admin`).
  - **Missing Assignment (Idempotent No-Op)**: Jika `targetUser` dan `targetRole` ditemukan, tetapi user saat ini tidak memiliki assignment role tersebut (`revokeUserRole` mengembalikan `false` / tidak ada dalam `currentRoles`), operasi berhasil sebagai **idempotent no-op** tanpa mengubah daftar role dan tanpa mencatat business audit log maupun security event.
  - **Last Active Super Admin**: Pemeriksaan `countActiveUsersByRoleSlug('super-admin', tx) > 1` di bawah advisory lock **hanya dilakukan apabila target user berstatus `ACTIVE` (`deletedAt === null`), saat ini memiliki role `super-admin`, dan operasi benar-benar akan mencabut role tersebut**.
- **Domain Method**: `RoleAssignmentPolicy.assertCanAssignRole`, `RoleAssignmentAggregate.removeRole`.
- **Repository & Service Ports**: `IUnitOfWork`, `IUserRepository` (`findByIdForUpdate`), `IRoleRepository` (`findBySlugForShare`, `findRolesByUserId`, `countActiveUsersByRoleSlug`, `revokeUserRole`), `IBusinessAuditLogRepository`, `ISecurityEventLogRepository`.
- **Transaction Boundary**: Single transaction via `IUnitOfWork.execute(tx)` dengan urutan lock konsisten:
  1. Jika `roleSlug === 'super-admin'`, ambil advisory lock `SUPER_ADMIN_MEMBERSHIP_LOCK_KEY` sebagai lock pertama. (Jika bukan `super-admin`, advisory lock tidak diperlukan.)
  2. Ambil `IUserRepository.findByIdForUpdate(targetUserId, tx)`.
  3. Baca current roles (`IRoleRepository.findRolesByUserId(targetUserId, tx)`).
  4. Ambil `IRoleRepository.findBySlugForShare(roleSlug, tx)`.
  5. Validasi Last Active Super Admin hanya jika target user berstatus `ACTIVE`, memiliki role `super-admin`, dan operasi benar-benar akan mencabut role tersebut.
  6. Cabut role (`revokeUserRole(): Promise<boolean>`); catat audit/security event hanya jika `revokeUserRole` mengembalikan `true`. (Tidak boleh mengambil advisory lock setelah row lock user atau role.)
- **Audit Event**: Hanya dicatat jika `revokeUserRole` mengembalikan `true` (mutasi benar-benar terjadi): `action: 'USER_ROLE_REVOKED'`, `resourceType: 'User'`, `resourceId: targetUserId`, `payloadBefore: { roleSlugs: previousSlugs }`, `payloadAfter: { revokedRoleSlug, roleSlugs: remainingSlugs }`. Jika `revokedRoleSlug === 'super-admin'` dan mutasi terjadi (`true`), catat juga `ISecurityEventLogRepository` (`PRIVILEGE_ROLE_MODIFIED`, severity `WARN`).
- **Error/Exception Mapping**: Sama seperti `AssignUserRolesUseCase` (`EntityNotFoundException` jika `targetUser` atau `targetRole` tidak ada; jika user tidak memiliki assignment role tersebut, berhasil sebagai idempotent no-op).
- **Security Considerations**: Perlindungan Last Active Super Admin dan larangan HR Manager mencabut Super Admin.
- **Unit Test Scenarios**:
  1. Sukses mencabut satu role dari user multi-role dan mempertahankan role lainnya.
  2. Idempotent no-op ketika user dan role valid tetapi user tidak memiliki assignment tersebut (tidak ada audit/security event).
  3. HR Manager ditolak `CannotAssignSuperAdminException` saat mencabut `super-admin`.
  4. Ditolak `LastSuperAdminProtectedException` bila mencabut `super-admin` dari satu-satunya Super Admin berstatus `ACTIVE`.
  5. Pencabutan `super-admin` dari user berstatus nonaktif (`SUSPENDED`/`DEACTIVATED`) tidak memblokir bila masih ada Super Admin `ACTIVE`.

---

## 2. Query Use Cases

### 2.1 `ListRolesUseCase`
- **Purpose**: Mengambil daftar role sistem dan custom roles dengan dukungan pencarian teks dan filter status aktif.
- **Actor & Required Permission**: Authenticated user dengan `roles.read` atau `roles.assign` (**OD-01**).
- **Input DTO**:
  ```typescript
  export interface ListRolesQuery {
    readonly actor: ActorContext;
    readonly includeInactive?: boolean;
    readonly isSystem?: boolean;
    readonly search?: string;
    readonly skip?: number;
    readonly take?: number;
  }
  ```
- **Output/Result**: `PaginatedResult<RoleSummaryDto>`.
- **Precondition**: `actor` memiliki `roles.read` atau `roles.assign`.
- **Business Validation**:
  - Normalisasi parameter paginasi (`skip >= 0`, `1 <= take <= 100`).
  - **Filter Scope Backend (OD-01)**: Jika caller memiliki `roles.read`, semua role yang cocok filter dikembalikan. Jika caller **hanya** memiliki `roles.assign` (tanpa `roles.read`), backend **wajib** meneruskan `excludeSlugs: ['super-admin']` ke `IRoleRepository.findPaginated` agar `super-admin` tidak pernah muncul di hasil maupun `totalCount`.
- **Domain Method**: Representasi properti `Role`.
- **Repository Ports**: `IRoleRepository` (`findPaginated`).
- **Transaction Boundary**: Read-only (tanpa transaksi tulis).
- **Audit Event**: Tidak ada.
- **Error/Exception Mapping**: Kurang izin $\to$ `PermissionDeniedException('roles.read')` (403).
- **Security Considerations**: Default-deny; pembatasan `super-admin` bagi HR Manager ditegakkan mutlak di backend (bukan hanya disembunyikan di UI).
- **Unit Test Scenarios**:
  1. Caller dengan `roles.read` menerima daftar role lengkap termasuk `super-admin`.
  2. Caller yang hanya punya `roles.assign` (HR Manager) menerima daftar role non-`super-admin` dan `totalCount` tidak menyertakan `super-admin`.
  3. Gagal 403 bila tanpa `roles.read` maupun `roles.assign`.

---

### 2.2 `GetRoleDetailUseCase`
- **Purpose**: Mengambil detail lengkap satu role beserta seluruh canonical permissions yang dipetakan kepadanya.
- **Actor & Required Permission**: Authenticated user dengan `roles.read`.
- **Input DTO**:
  ```typescript
  export interface GetRoleDetailQuery {
    readonly actor: ActorContext;
    readonly roleId: string;
  }
  ```
- **Output/Result**: `RoleDetailResult`.
- **Precondition**: `actor` memiliki `roles.read`.
- **Business Validation**: Role dengan `roleId` harus ada.
- **Domain Method**: Properti `Role` & `Permission`.
- **Repository Ports**: `IRoleRepository` (`findById`), `IPermissionRepository` (`findByRoleIds([role.id])`).
- **Transaction Boundary**: Read-only.
- **Audit Event**: Tidak ada.
- **Error/Exception Mapping**:
  - Kurang izin $\to$ `PermissionDeniedException('roles.read')` (403)
  - Role tidak ada $\to$ `EntityNotFoundException('Role', roleId)` (404)
- **Security Considerations**: Selalu membaca permissions dari `IPermissionRepository.findByRoleIds([role.id])` sebagai SSOT agar konsisten dengan Stage 2.1.
- **Unit Test Scenarios**:
  1. Sukses mengembalikan detail role dan daftar permission-nya.
  2. Gagal 404 bila `roleId` tidak ditemukan.
  3. Gagal 403 bila tanpa `roles.read`.

---

### 2.3 `ListPermissionsUseCase`
- **Purpose**: Mengambil katalog seluruh canonical permissions sistem (41 permissions).
- **Actor & Required Permission**: Authenticated user dengan `permissions.read`.
- **Input DTO**:
  ```typescript
  export interface ListPermissionsQuery {
    readonly actor: ActorContext;
    readonly resource?: string;
  }
  ```
- **Output/Result**: `{ readonly items: readonly PermissionDto[] }` (diurutkan deterministik berdasarkan `key`).
- **Precondition**: `actor` memiliki `permissions.read`.
- **Business Validation**: Jika `resource` diisi, filter berdasarkan `perm.resource === resource.trim().toLowerCase()`.
- **Domain Method**: `Permission` entity properties (`id`, `resource`, `action`, `key`, `description`).
- **Repository Ports**: `IPermissionRepository` (`findAll`).
- **Transaction Boundary**: Read-only.
- **Audit Event**: Tidak ada.
- **Error/Exception Mapping**: Kurang izin $\to$ `PermissionDeniedException('permissions.read')` (403).
- **Security Considerations**: Default-deny; katalog permission bersifat read-only.
- **Unit Test Scenarios**:
  1. Sukses mengembalikan seluruh 41 permissions terurut.
  2. Sukses memfilter berdasarkan `resource`.
  3. Gagal 403 bila tanpa `permissions.read`.

---

### 2.4 `GetUserRolesUseCase`
- **Purpose**: Mengambil daftar role yang saat ini ditugaskan kepada seorang user target.
- **Actor & Required Permission**: Authenticated user dengan salah satu dari `roles.read`, `roles.assign`, atau `users.read`.
- **Input DTO**:
  ```typescript
  export interface GetUserRolesQuery {
    readonly actor: ActorContext;
    readonly targetUserId: string;
    readonly includeInactive?: boolean;
  }
  ```
- **Output/Result**: `UserRolesResult` (menyertakan `id`, `name`, `slug`, `isSystem`, `isActive`).
- **Precondition**: `actor` memiliki izin yang dipersyaratkan.
- **Business Validation**: `targetUserId` harus valid dan user ada di `IUserRepository`.
- **Domain Method**: `RoleAssignmentAggregate`.
- **Repository Ports**: `IUserRepository` (`findById`), `IRoleRepository` (`findRolesByUserId` / `findActiveRolesByUserId`).
- **Transaction Boundary**: Read-only.
- **Audit Event**: Tidak ada.
- **Error/Exception Mapping**:
  - Kurang izin $\to$ `PermissionDeniedException` (403)
  - User tidak ada $\to$ `EntityNotFoundException('User', targetUserId)` (404)
- **Security Considerations**: Mengizinkan HR Manager (`users.read` + `roles.assign`) melihat role staf tanpa memberinya `roles.manage`.
- **Unit Test Scenarios**:
  1. Sukses mengembalikan daftar role milik user multi-role.
  2. Gagal 404 jika `targetUserId` tidak ditemukan.
  3. Gagal 403 jika actor tidak memiliki `roles.read` / `roles.assign` / `users.read`.

---

### 2.5 `GetUserEffectivePermissionsUseCase`
- **Purpose**: Menghitung dan mengembalikan gabungan matematis (*set union*) effective permissions dari seluruh role **aktif** milik seorang user target.
- **Actor & Required Permission**: Authenticated user dengan `roles.read` atau `users.read`.
- **Input DTO**:
  ```typescript
  export interface GetUserEffectivePermissionsQuery {
    readonly actor: ActorContext;
    readonly targetUserId: string;
  }
  ```
- **Output/Result**:
  ```typescript
  export interface UserEffectivePermissionsResult {
    readonly userId: string;
    readonly activeRoleSlugs: readonly string[];
    readonly effectivePermissions: readonly string[];
  }
  ```
- **Precondition**: `actor` memiliki `roles.read` atau `users.read`.
- **Business Validation**: User target harus ada; role yang berstatus `isActive = false` **wajib diabaikan** dari union.
- **Domain Method**: `RoleAssignmentAggregate` (`activeRoles`).
- **Repository Ports**: `IUserRepository` (`findById`), `IRoleRepository` (`findActiveRolesByUserId`), `IPermissionRepository` (`findByRoleIds`).
- **Transaction Boundary**: Read-only.
- **Audit Event**: Tidak ada.
- **Error/Exception Mapping**:
  - Kurang izin $\to$ `PermissionDeniedException` (403)
  - User tidak ada $\to$ `EntityNotFoundException('User', targetUserId)` (404)
- **Security Considerations**: Konsisten 100% dengan `GetCurrentUserUseCase` Stage 2.1 — effective permissions selalu dihitung dari `IPermissionRepository.findByRoleIds` untuk `activeRoles` saja (tidak pernah menggabungkan permissions dari objek `Role` yang berpotensi stale).
- **Unit Test Scenarios**:
  1. Union dari 2 role aktif menghasilkan deduplikasi permission yang tepat dan terurut.
  2. Role dengan `isActive = false` tidak menyumbang permission apa pun.
  3. User tanpa role aktif mengembalikan `effectivePermissions: []`.
  4. Gagal 403 / 404 sesuai skenario otorisasi dan eksistensi user.
