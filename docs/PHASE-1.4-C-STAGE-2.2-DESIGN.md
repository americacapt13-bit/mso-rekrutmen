# Phase 1.4-C Stage 2.2 — Access Management Application Layer Design

**Project:** Recruitment Management System (RMS)  
**Repository:** `mso-rektrutmen`  
**Phase:** 1.4-C — Stage 2.2 (Access Management)  
**Mode:** DESIGN CORRECTION ONLY — NO IMPLEMENTATION  
**Tanggal:** 17 November 2026  

---

## 1. Ringkasan Eksekutif & Ruang Lingkup

Dokumen ini memverifikasi desain final Application Layer untuk modul **Access Management (`apps/api/src/modules/access-management/application/`)** setelah mengintegrasikan seluruh keputusan Project Owner dan koreksi mekanisme *shared locking* & *concurrency*.

### Cakupan Stage 2.2
1. **Role Management**: `CreateCustomRoleUseCase`, `UpdateCustomRoleUseCase`, `DeactivateCustomRoleUseCase`, `DeleteCustomRoleUseCase`, `GetRoleDetailUseCase`, `ListRolesUseCase`.
2. **Permission Management**: `ListPermissionsUseCase`, `UpdateRolePermissionsUseCase`, `GetUserEffectivePermissionsUseCase` (serta pemetaan permission pada `GetRoleDetailUseCase`).
3. **User Role Assignment**: `AssignUserRolesUseCase`, `RevokeUserRoleUseCase`, `GetUserRolesUseCase`.
4. **Authorization, Concurrency & Audit**: Penegakan 12 Frozen Business Rules, `RoleAssignmentPolicy`, shared locking dengan urutan lock konsisten, proteksi Last Active Super Admin, serta pencatatan `business_audit_logs`.

### Di Luar Ruang Lingkup Stage 2.2
- Manajemen akun user internal (`CreateUserUseCase`, `UpdateUserUseCase`, `SuspendUserUseCase`, `DeactivateUserUseCase`, `ListUsersUseCase`, `GetUserDetailUseCase`).
- Manajemen hierarki menu dinamis (`ConfigureMenuHierarchyUseCase`, `GetNavigationMenuUseCase`).
- `ActivateCustomRoleUseCase` (sesuai keputusan **OD-02**).

---

## 2. Keputusan Final Project Owner (OD-01 s.d. OD-04)

| ID | Topik | Keputusan Final Project Owner | Dampak Desain |
|---|---|---|---|
| **OD-01** | `ListRolesUseCase` untuk HR Manager | HR Manager boleh mengakses daftar role melalui permission `roles.assign` untuk kebutuhan assignment. Caller dengan `roles.read` melihat seluruh role sesuai filter; caller yang hanya punya `roles.assign` **wajib** dikecualikan dari melihat role `super-admin` di backend. Jangan berikan `roles.manage` kepada HR Manager. | `ListRolesUseCase` mengizinkan `roles.read \|\| roles.assign`, dan jika tidak punya `roles.read` menyisipkan `excludeSlugs: ['super-admin']` ke `IRoleRepository.findPaginated` (GAP-06) agar `items` dan `totalCount` akurat. |
| **OD-02** | `DeactivateCustomRoleUseCase` & Re-aktivasi | `DeactivateCustomRoleUseCase` bersifat **idempoten**: jika role sudah `isActive === false`, kembalikan sukses (no-op), jangan lakukan mutasi DB yang tidak perlu, dan jangan membuat audit event `ROLE_DEACTIVATED` duplikat. `ActivateCustomRoleUseCase` **tidak termasuk** Stage 2.2. | Diimplementasikan pada `DeactivateCustomRoleUseCase`. |
| **OD-03** | Session Invalidation | Tidak perlu mencabut sesi aktif hanya karena role atau permission berubah karena JWT tidak menyimpan permission dan effective permissions dievaluasi ulang dari DB pada setiap request. | Tidak ada dependency ke `IUserSessionRepository` pada modul Access Management. |
| **OD-04** | Port Gaps | Seluruh kebutuhan port gaps (`GAP-01` s.d. `GAP-11` ditambah `GAP-12` hasil koreksi concurrency) disetujui secara konseptual dengan rekonsiliasi kontrak bersama `IIdGenerator` (`generateUuid(): string`) lintas Stage 2.1 dan Stage 2.2 tanpa mengubah kode Stage 2.1 saat ini. | Terdokumentasi pada [`ACCESS-MANAGEMENT-PORT-GAP-ANALYSIS.md`](file:///d:/laragon/www/mso-rektrutmen/docs/application-layer/ACCESS-MANAGEMENT-PORT-GAP-ANALYSIS.md). |

---

## 3. Verifikasi Kepatuhan terhadap 12 Frozen Business Rules

| No | Frozen Business Rule | Mekanisme Penegakan pada Stage 2.2 |
|:--:|---|---|
| 1 | System roles tidak boleh dihapus | `Role.delete()` melempar `SystemRoleModificationException` jika `isSystem === true` (`DeleteCustomRoleUseCase`). |
| 2 | System roles tidak boleh diubah nama/detail | `Role.updateDetails()` melempar `SystemRoleModificationException` jika `isSystem === true`; `slug` immutable (`UpdateCustomRoleUseCase`). |
| 3 | System roles tidak boleh dinonaktifkan | `Role.deactivate()` melempar `SystemRoleModificationException` jika `isSystem === true` (`DeactivateCustomRoleUseCase`). |
| 4 | Super Admin dapat mengubah permission role staf & custom roles | `UpdateRolePermissionsUseCase` mengizinkan actor berizin `roles.manage` memodifikasi non-Super-Admin system roles dan custom roles. |
| 5 | Super Admin tidak boleh menghapus permission `super-admin` miliknya | `Role.updatePermissions()` melempar `SystemRoleModificationException` jika `isSystem && isSuperAdmin()`. |
| 6 | HR Manager tidak boleh memberikan atau mencabut `super-admin` | `RoleAssignmentPolicy.assertCanAssignRole` dievaluasi untuk **setiap role yang ditambah maupun dicabut** (`AssignUserRolesUseCase`, `RevokeUserRoleUseCase`). |
| 7 | Custom roles tidak boleh melewati `StageTransitionPolicy` atau resource scope | Otorisasi berbasis permission & domain policy di backend, bukan nama/slug role. |
| 8 | Satu user dapat memiliki beberapa role | `AssignUserRolesUseCase` mendukung array `roleSlugs` pada `user_roles`. |
| 9 | Effective permissions = union dari permission semua active roles | `RoleAssignmentAggregate.activeRoles` + `IPermissionRepository.findByRoleIds(activeRoleIds)` (selaras `GetCurrentUserUseCase` Stage 2.1). |
| 10 | Backend adalah sumber otorisasi; menu visibility hanya UX | Validasi `ActorContext` & policy dilakukan mutlak di Use Case / Domain. |
| 11 | Default-deny berlaku untuk authorization | Setiap use case melempar `PermissionDeniedException` jika permission yang dipersyaratkan tidak ada. |
| 12 | Setiap perubahan akses relevan menghasilkan audit log | Audit log (`IBusinessAuditLogRepository.append`) hanya dicatat di dalam transaksi ketika **mutasi benar-benar terjadi**. |

---

## 4. Matriks Otorisasi Stage 2.2

| Use Case | Required Permission | Super Admin | HR Manager | Recruiter / Interviewer / Management | Scope / Kebijakan Khusus |
|---|---|:---:|:---:|:---:|---|
| `CreateCustomRoleUseCase` | `roles.manage` | ✅ | ❌ | ❌ | `isSystem` dipaksa `false` |
| `UpdateCustomRoleUseCase` | `roles.manage` | ✅ | ❌ | ❌ | Ditolak jika `role.isSystem === true` |
| `DeactivateCustomRoleUseCase` | `roles.manage` | ✅ | ❌ | ❌ | Ditolak jika `isSystem === true`; idempoten bila sudah non-aktif |
| `DeleteCustomRoleUseCase` | `roles.manage` | ✅ | ❌ | ❌ | Ditolak jika `isSystem === true` atau `countUsersByRoleId > 0` (termasuk user nonaktif) |
| `UpdateRolePermissionsUseCase` | `roles.manage` | ✅ | ❌ | ❌ | Ditolak jika target `super-admin` |
| `AssignUserRolesUseCase` | `roles.assign` | ✅ | ⚠️ | ❌ | HRM dilarang menambah/mencabut `super-admin`; Last Super Admin dilindungi |
| `RevokeUserRoleUseCase` | `roles.assign` | ✅ | ⚠️ | ❌ | HRM dilarang mencabut `super-admin`; Last Super Admin dilindungi |
| `ListRolesUseCase` | `roles.read` atau `roles.assign` | ✅ | ⚠️ *(OD-01)* | ❌ | Caller tanpa `roles.read` hanya menerima non-`super-admin` (filtered di backend) |
| `GetRoleDetailUseCase` | `roles.read` | ✅ | ❌ | ❌ | Permissions selalu dimuat dari `IPermissionRepository` |
| `ListPermissionsUseCase` | `permissions.read` | ✅ | ❌ | ❌ | Read-only 41 canonical permissions |
| `GetUserRolesUseCase` | `roles.read` / `roles.assign` / `users.read` | ✅ | ✅ | ❌ | HRM perlu membaca role user saat melakukan assignment |
| `GetUserEffectivePermissionsUseCase` | `roles.read` / `users.read` | ✅ | ✅ | ❌ | Hanya role `isActive = true` yang dihitung |

---

## 5. Transaction Boundaries & Shared Locking Strategy (Koreksi Concurrency)

### 5.1 Mengapa Lock Terpisah Tidak Cukup
Jika `AssignUserRolesUseCase` hanya mengunci `users` (`FOR UPDATE`) lalu membaca `roles` tanpa lock, sementara `DeactivateCustomRoleUseCase` / `DeleteCustomRoleUseCase` hanya mengunci `roles` (`FOR UPDATE`), terjadi dua *race condition*:
1. **Assignment vs Deactivation**: Assignment membaca `role.isActive === true`, lalu deactivate mengubah `is_active = false` dan commit, lalu assignment menyisipkan `user_roles` ke role yang sudah nonaktif.
2. **Assignment vs Deletion**: Delete mengecek `countUsersByRoleId(roleId) === 0`, lalu sebelum delete commit, assignment menyisipkan `user_roles` baru (atau gagal FK secara tidak deterministik). **`countUsersByRoleId()` saja tidak mencegah insert paralel.**

### 5.2 Mekanisme Shared Locking (`FOR UPDATE` vs `FOR SHARE`)
Seluruh mutasi pada role dan assignment menggunakan **lock bersama pada baris tabel `roles`**:
- **Mutasi Definisi/Status/Hapus Role** (`UpdateCustomRole`, `DeactivateCustomRole`, `DeleteCustomRole`, `UpdateRolePermissions`):
  - Mengakuisisi **Exclusive Row Lock (`FOR UPDATE`)** melalui `IRoleRepository.findByIdForUpdate(roleId, tx)`.
- **Mutasi Assignment pada User** (`AssignUserRoles`, `RevokeUserRole`):
  - Mengakuisisi **Shared Row Lock (`FOR SHARE`)** pada seluruh target role melalui `IRoleRepository.findBySlugsForShare(slugs, tx)` atau `findBySlugForShare(slug, tx)` yang dieksekusi dengan **`ORDER BY id ASC FOR SHARE`**.

**Sifat Matematis Shared Locking ini**:
1. `FOR SHARE` kompatibel dengan `FOR SHARE`: dua `AssignUserRolesUseCase` ke user *berbeda* dengan role sama (mis. `recruiter`) tetap berjalan paralel tanpa saling memblokir.
2. `FOR SHARE` **saling memblokir** dengan `FOR UPDATE`:
   - **Assignment vs Deactivate**: Jika Deactivate memperoleh `FOR UPDATE` lebih dulu, Assignment menunggu hingga Deactivate commit lalu membaca `isActive === false` dan menolak (`InactiveRoleAssignmentException`). Jika Assignment memperoleh `FOR SHARE` lebih dulu, assignment selesai bersih dengan role aktif sebelum Deactivate menonaktifkan role.
   - **Assignment vs Delete**: Jika Delete memperoleh `FOR UPDATE` lebih dulu dan `countUsersByRoleId === 0`, role dihapus dan Assignment yang menunggu melihat `EntityNotFoundException`. Jika Assignment memperoleh `FOR SHARE` lebih dulu dan menyisipkan `user_roles`, Delete yang menunggu lalu menjalankan `countUsersByRoleId(roleId, tx)` melihat `count >= 1` dan menolak (`RoleInUseException`).
   - **UpdateRolePermissions**: Menggunakan `findByIdForUpdate(roleId, tx)` sehingga dua perubahan permission paralel pada role yang sama terserialisasi dan `payloadBefore`/`payloadAfter` akurat.

### 5.3 Final Lock Ordering Decision (Menghindari Circular Wait)

Seluruh transaksi wajib mengakuisisi lock mengikuti urutan deterministik berikut:

#### A. `AssignUserRolesUseCase`
1. Selalu mengambil `SUPER_ADMIN_MEMBERSHIP_LOCK_KEY` (`IUnitOfWork.acquireAdvisoryLock`) sebagai lock pertama di dalam transaksi. Advisory lock ini wajib diambil meskipun `roleSlugs` baru tidak memuat `super-admin`, karena operasi penggantian seluruh daftar role dapat mencabut `super-admin` yang sudah dimiliki user.
2. Mengambil `IUserRepository.findByIdForUpdate(targetUserId, tx)` (menserialisasi mutasi paralel pada user yang sama).
3. Membaca current roles setelah user terkunci (`IRoleRepository.findRolesByUserId(targetUserId, tx)`).
4. Mengambil shared lock seluruh target roles menggunakan `IRoleRepository.findBySlugsForShare(uniqueSlugs, tx)` dengan urutan `ORDER BY id ASC FOR SHARE`.
5. Memvalidasi perubahan keanggotaan Super Admin dan Last Active Super Admin (`IRoleRepository.countActiveUsersByRoleSlug('super-admin', tx)`).
6. Melakukan assignment dan mencatat audit/security event dalam transaksi yang sama.

#### B. `RevokeUserRoleUseCase`
1. Jika `roleSlug === 'super-admin'`, ambil advisory lock `SUPER_ADMIN_MEMBERSHIP_LOCK_KEY` sebagai lock pertama. (Jika bukan `super-admin`, advisory lock tidak diperlukan.)
2. Ambil `IUserRepository.findByIdForUpdate(targetUserId, tx)`.
3. Baca current roles (`IRoleRepository.findRolesByUserId(targetUserId, tx)`).
4. Ambil `IRoleRepository.findBySlugForShare(roleSlug, tx)`.
5. Validasi Last Active Super Admin **hanya** apabila target user berstatus `ACTIVE` (`deletedAt === null`), saat ini memiliki role `super-admin`, dan operasi benar-benar akan mencabut role tersebut.
6. Cabut role (`revokeUserRole(): Promise<boolean>`) dan catat audit/security event dalam transaksi yang sama (hanya jika mutasi benar-benar terjadi; jika user tidak memiliki assignment tersebut, operasi berhasil sebagai idempotent no-op tanpa audit/security event).

#### C. Role Mutations (`UpdateCustomRole`, `DeactivateCustomRole`, `DeleteCustomRole`, `UpdateRolePermissions`)
- Menggunakan `IRoleRepository.findByIdForUpdate(roleId, tx)`.
- **Aturan Mutlak**: Tidak boleh ada proses yang mengambil advisory lock setelah row lock user atau role.

#### D. Catatan Penanganan Deadlock
Urutan lock yang konsisten (`Advisory Lock -> User FOR UPDATE -> Role FOR SHARE ORDER BY id ASC`, serta single `Role FOR UPDATE` pada mutasi role) dirancang untuk **menghindari *circular wait* pada pola transaksi yang telah dianalisis**. Meskipun demikian:
- Database masih dapat mendeteksi deadlock akibat transaksi lain atau interaksi lock di luar pola ini.
- Infrastructure adapter nantinya harus menangani kegagalan transaksi/deadlock sesuai kebijakan retry yang disetujui.
- Tidak ada implementasi retry pada tahap desain ini.

### 5.4 Koordinasi Last Active Super Admin
- Di bawah Level 1 Advisory Lock (`SUPER_ADMIN_MEMBERSHIP_LOCK_KEY`) + Level 2 `User FOR UPDATE`:
  1. Baca `currentRoles = await roleRepo.findRolesByUserId(targetUserId, tx)`.
  2. Jika user target saat ini memiliki `super-admin` dan masih berstatus `ACTIVE`, serta mutasi akan menghilangkan `super-admin` darinya:
     - Jalankan `activeSuperAdmins = await roleRepo.countActiveUsersByRoleSlug('super-admin', tx)`.
     - Jika `activeSuperAdmins <= 1`, batalkan transaksi dengan `LastSuperAdminProtectedException` (HTTP 409).
- Karena `SUPER_ADMIN_MEMBERSHIP_LOCK_KEY` menserialisasi seluruh transaksi yang dapat menambah/menghapus keanggotaan `super-admin`, dua request paralel yang mencoba mencabut dua Super Admin terakhir tidak dapat mengalami *write skew*.

---

## 6. Rekonsiliasi `IIdGenerator` Lintas Stage 2.1 & Stage 2.2

- Kontrak bersama yang digunakan:
  ```typescript
  export interface IIdGenerator {
    generateUuid(): string;
  }
  ```
- Lokasi port saat disetujui implementasi: `apps/api/src/application/ports/services/id-generator.port.ts` (di-export melalui `services/index.ts` dan `ports/index.ts`).
- **Stage 2.2**: Digunakan oleh `CreateCustomRoleUseCase`.
- **Stage 2.1**: Digunakan oleh `LoginUseCase` dan `RefreshSessionTokenUseCase` (implementasi Stage 2.1 yang sebelumnya dihentikan tidak diubah pada tahap ini sampai otorisasi terpisah).

---

## 7. Kebutuhan Audit & Security Logging (Hanya Saat Mutasi Terjadi)

- Audit event (`IBusinessAuditLogRepository.append(..., tx)`) **hanya dicatat jika state database benar-benar berubah**:
  - `ROLE_CREATED`, `ROLE_UPDATED`, `ROLE_DEACTIVATED` *(tidak dicatat bila role sudah non-aktif / idempotent no-op)*, `ROLE_DELETED`, `ROLE_PERMISSIONS_UPDATED`, `USER_ROLES_MODIFIED` *(tidak dicatat bila himpunan role tidak berubah)*, `USER_ROLE_REVOKED` *(tidak dicatat bila user memang tidak memegang role tersebut)*.
- Security event (`ISecurityEventLogRepository.append(..., tx)` dengan `eventType: 'PRIVILEGE_ROLE_MODIFIED'`, `severity: 'WARN'`) **hanya dicatat ketika keanggotaan role `super-admin` pada target user benar-benar berubah** (`hadSuperAdmin !== willHaveSuperAdmin`).

---

## 8. Unresolved Risks

1. **Koordinasi Masa Depan dengan `DeactivateUserUseCase` / `SuspendUserUseCase` (User Management Stage)**:
   - Saat ini `DeactivateUserUseCase` dan `SuspendUserUseCase` berada di luar cakupan Stage 2.2. Saat tahap tersebut dirancang/diimplementasikan nanti, keduanya **wajib** ikut mengakuisisi Level 1 `SUPER_ADMIN_MEMBERSHIP_LOCK_KEY` dan memeriksa `countActiveUsersByRoleSlug('super-admin', tx) > 1` agar Super Admin aktif terakhir tidak dapat dinonaktifkan/dibekukan melalui manajemen user.
2. **Constraint Database `onDelete: Cascade` pada `user_roles.role_id`**:
   - [`apps/api/prisma/schema.prisma`](file:///d:/laragon/www/mso-rektrutmen/apps/api/prisma/schema.prisma#L276) baris 276 masih menggunakan `onDelete: Cascade`. Selama skema dibekukan, proteksi bergantung pada `DeleteCustomRoleUseCase` (`findByIdForUpdate` + `countUsersByRoleId`).
3. **Implementasi Stage 2.1 yang Masih Tertunda**:
   - `LoginUseCase`, `RefreshSessionTokenUseCase`, `ResetPasswordWithTokenUseCase`, dan `ChangePasswordUseCase` tetap berada dalam status *deferred* hingga Project Owner mengotorisasi perubahan port Stage 1 (`IIdGenerator` dan method kredensial `IUserRepository`).
