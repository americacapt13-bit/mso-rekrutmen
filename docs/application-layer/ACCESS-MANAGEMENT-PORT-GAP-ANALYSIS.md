# Access Management Application Layer — Port Gap Analysis (Phase 1.4-C Stage 2.2)

**Project:** Recruitment Management System (RMS)  
**Repository:** `mso-rektrutmen`  
**Phase:** 1.4-C — Stage 2.2 (Access Management)  
**Mode:** DESIGN CORRECTION ONLY — NO PORT OR CODE MODIFICATION  
**Tanggal:** 17 November 2026  

---

## 1. Tujuan & Metode Verifikasi

Dokumen ini memverifikasi kecukupan kontrak Repository Ports dan Service Ports Stage 1 terhadap kebutuhan seluruh Use Case modul **Access Management (RBAC)** pada Stage 2.2, termasuk kebutuhan **shared locking** untuk mencegah *race condition* dan *deadlock*.

Verifikasi dilakukan langsung terhadap deklarasi TypeScript aktual pada:
- [`apps/api/src/application/ports/repositories/access-management.repositories.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/application/ports/repositories/access-management.repositories.ts)
- [`apps/api/src/application/ports/repositories/identity-access.repositories.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/application/ports/repositories/identity-access.repositories.ts)
- [`apps/api/src/application/ports/repositories/cross-cutting.repositories.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/application/ports/repositories/cross-cutting.repositories.ts)
- [`apps/api/src/application/ports/common/unit-of-work.port.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/application/ports/common/unit-of-work.port.ts)
- [`apps/api/src/application/ports/common/actor-context.port.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/application/ports/common/actor-context.port.ts)
- [`apps/api/src/application/ports/common/pagination.types.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/application/ports/common/pagination.types.ts)
- [`apps/api/src/application/ports/services/`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/application/ports/services/index.ts)

---

## 2. Inventaris Port Aktual (Baseline Stage 1)

### 2.1 `IRoleRepository`
- `findById(id: string, tx?: ITransactionContext): Promise<Role | null>`
- `findBySlug(slug: string, tx?: ITransactionContext): Promise<Role | null>`
- `findAll(includeInactive?: boolean): Promise<Role[]>`
- `findActiveRolesByUserId(userId: string, tx?: ITransactionContext): Promise<Role[]>`
- `save(role: Role, tx?: ITransactionContext): Promise<void>`
- `delete(id: string, tx?: ITransactionContext): Promise<void>`
- `assignUserRoles(userId: string, roleIds: readonly string[], tx?: ITransactionContext): Promise<void>`

### 2.2 `IPermissionRepository`
- `findById(id: string): Promise<Permission | null>`
- `findByKey(canonicalKey: string): Promise<Permission | null>`
- `findAll(): Promise<Permission[]>`
- `findByRoleIds(roleIds: readonly string[], tx?: ITransactionContext): Promise<Permission[]>`

### 2.3 Port Pendukung Lainnya
- `IUserRepository.findById(id, tx?)`: Tersedia (belum ada `findByIdForUpdate`).
- `IUnitOfWork`: `execute(work)` dan `acquireAdvisoryLock(key1, key2, tx)` tersedia.
- `IBusinessAuditLogRepository.append(event, tx?)`: Tersedia (menggantikan nama konseptual `IBusinessAuditLogger` pada `USE-CASES.md`).
- `ISecurityEventLogRepository.append(event, tx?)`: Tersedia.
- `IClockPort.now()`: Tersedia.
- `IIdGenerator`: **Belum tersedia** (gap lintas modul dengan Stage 2.1).
- `IUserSessionRepository`: **Tidak diperlukan** pada Stage 2.2 sesuai keputusan Project Owner **OD-03** (perubahan RBAC langsung berlaku pada request berikutnya karena `ActorContext` dievaluasi dari DB setiap request).

---

## 3. Matriks Gap Port per Use Case

| Use Case | Required Port Method | Existing Port Support | Gap | Recommendation |
|---|---|---|---|---|
| `CreateCustomRoleUseCase` | `IIdGenerator.generateUuid()` | Tidak ada port ID generator | **GAP-01**: Tidak ada abstraksi UUID generator | Tambahkan `IIdGenerator` (`apps/api/src/application/ports/services/id-generator.port.ts`) untuk Stage 2.1 & 2.2 |
| `CreateCustomRoleUseCase` | `IRoleRepository.findBySlug(slug, tx)` | Tersedia | Tidak ada | Gunakan kontrak existing |
| `CreateCustomRoleUseCase` | `IPermissionRepository.findByKeys(keys, tx?)` | Hanya `findByKey(key)` tunggal & `findAll()` | **GAP-02**: Tidak ada batch lookup `findByKeys` dengan `tx?` | Tambahkan `findByKeys(canonicalKeys: readonly string[], tx?: ITransactionContext): Promise<Permission[]>` |
| `CreateCustomRoleUseCase` | `IRoleRepository.save(role, tx)` & `syncRolePermissions(roleId, permIds, tx)` | `save(role, tx)` ada; sinkronisasi `role_permissions` tidak eksplisit | **GAP-03**: Ambiguitas sinkronisasi `role_permissions` pada `save()` | Tambahkan `syncRolePermissions(roleId: string, permissionIds: readonly string[], tx: ITransactionContext): Promise<void>` |
| `UpdateCustomRoleUseCase` | `IRoleRepository.findByIdForUpdate(id, tx)` | Hanya `findById(id, tx)` tanpa `FOR UPDATE` | **GAP-04**: Tidak ada exclusive row lock pada `roles` | Tambahkan `findByIdForUpdate(id: string, tx: ITransactionContext): Promise<Role | null>` |
| `DeactivateCustomRoleUseCase` | `IRoleRepository.findByIdForUpdate(id, tx)` | Tidak ada `findByIdForUpdate` | **GAP-04**: Harus serial dengan `AssignUserRoles` (`FOR SHARE`) & mutasi role lain | Gunakan `findByIdForUpdate(id, tx)` (`FOR UPDATE`) |
| `DeleteCustomRoleUseCase` | `IRoleRepository.findByIdForUpdate(id, tx)` & `countUsersByRoleId(roleId, tx)` | Tidak ada `findByIdForUpdate` maupun `countUsersByRoleId` | **GAP-04, GAP-05**: `schema.prisma` memakai `onDelete: Cascade`; `countUsersByRoleId` saja tanpa `FOR UPDATE`/`FOR SHARE` masih rentan race assignment paralel | Gunakan `findByIdForUpdate(roleId, tx)` (serial terhadap `findBySlugsForShare` pada assignment) + `countUsersByRoleId(roleId, tx)` |
| `UpdateRolePermissionsUseCase` | `IRoleRepository.findByIdForUpdate(id, tx)`, `IPermissionRepository.findByRoleIds([id], tx)`, `IPermissionRepository.findByKeys(keys, tx)`, `IRoleRepository.syncRolePermissions(id, permIds, tx)` | Hanya `findByRoleIds` yang tersedia | **GAP-02, GAP-03, GAP-04**: Butuh atomic lock role, batch key lookup, dan sync eksplisit `role_permissions` | Tambahkan `findByIdForUpdate`, `findByKeys`, `syncRolePermissions` |
| `ListRolesUseCase` | `IRoleRepository.findPaginated(params)` | Hanya `findAll(includeInactive?)` | **GAP-06**: Tidak mendukung pagination, `search`, `isSystem`, maupun `excludeSlugs` (wajib untuk **OD-01** agar `totalCount` akurat saat `super-admin` disembunyikan dari HR Manager) | Tambahkan `findPaginated(params: RoleFilterParams): Promise<PaginatedResult<Role>>` dengan dukungan `excludeSlugs` |
| `GetRoleDetailUseCase` | `IRoleRepository.findById(id)` & `IPermissionRepository.findByRoleIds([id])` | Keduanya tersedia | Tidak ada | Gunakan kontrak existing (selalu baca permissions dari `IPermissionRepository`) |
| `ListPermissionsUseCase` | `IPermissionRepository.findAll()` | Tersedia | Tidak ada | Gunakan kontrak existing |
| `AssignUserRolesUseCase` | `IUnitOfWork.acquireAdvisoryLock`, `IUserRepository.findByIdForUpdate(userId, tx)`, `IRoleRepository.findRolesByUserId(userId, tx)`, `IRoleRepository.findBySlugsForShare(slugs, tx)`, `IRoleRepository.countActiveUsersByRoleSlug(slug, tx)` | `acquireAdvisoryLock` & `assignUserRoles` tersedia; method lock & batch lainnya belum ada | **GAP-07, GAP-08, GAP-09/GAP-12, GAP-10**: Perlu serialisasi per-user (`FOR UPDATE` user), shared lock role berurut (`FOR SHARE ORDER BY id ASC`) agar serial dengan deactivate/delete tanpa deadlock, baca semua role existing, dan cek Last Active Super Admin | Tambahkan `findByIdForUpdate` (`IUserRepository`), `findRolesByUserId`, `findBySlugsForShare`, dan `countActiveUsersByRoleSlug` (`IRoleRepository`) |
| `RevokeUserRoleUseCase` | `IUnitOfWork.acquireAdvisoryLock`, `IUserRepository.findByIdForUpdate(userId, tx)`, `IRoleRepository.findRolesByUserId(userId, tx)`, `IRoleRepository.findBySlugForShare(slug, tx)`, `IRoleRepository.countActiveUsersByRoleSlug(slug, tx)`, `IRoleRepository.revokeUserRole(userId, roleId, tx)` | Hanya `acquireAdvisoryLock` & `findBySlug` (tanpa lock) | **GAP-07, GAP-08, GAP-10, GAP-11, GAP-12**: Perlu shared lock pada target role (`FOR SHARE`), exclusive lock pada user (`FOR UPDATE`), cek Last Super Admin, dan hapus 1 baris `user_roles` | Tambahkan `findByIdForUpdate`, `findRolesByUserId`, `findBySlugForShare`, `countActiveUsersByRoleSlug`, dan `revokeUserRole` |
| `GetUserRolesUseCase` | `IUserRepository.findById`, `IRoleRepository.findRolesByUserId` | `findActiveRolesByUserId` tersedia | **GAP-08**: Role non-aktif yang masih menempel di `user_roles` perlu terlihat bila `includeInactive = true` | Tambahkan `findRolesByUserId(userId, tx?)` |
| `GetUserEffectivePermissionsUseCase` | `IUserRepository.findById`, `IRoleRepository.findActiveRolesByUserId`, `IPermissionRepository.findByRoleIds` | Semua tersedia | Tidak ada | Gunakan pola Stage 2.1 (`GetCurrentUserUseCase`) |

---

## 4. Spesifikasi Detail & Rekonsiliasi Kontrak Port Gap (GAP-01 s.d. GAP-12)

### GAP-01: `IIdGenerator` (`apps/api/src/application/ports/services/id-generator.port.ts`)
- **Rekonsiliasi Lintas Modul (Stage 2.1 & Stage 2.2)**:
  - Menggunakan satu kontrak bersama sesuai keputusan Project Owner (tidak membuat interface/implementasi duplikat).
  - Stage 2.2 memakainya pada `CreateCustomRoleUseCase`; Stage 2.1 memakainya pada `LoginUseCase` dan `RefreshSessionTokenUseCase` (implementasi Stage 2.1 yang tertunda tetap menunggu persetujuan terpisah).
- **Signature**:
  ```typescript
  export interface IIdGenerator {
    generateUuid(): string;
  }
  ```
- **Transaksi / Locking / Audit**: Tidak memerlukan `tx`, tidak melibatkan lock atau audit.

### GAP-02: `IPermissionRepository.findByKeys`
- **Kebutuhan**: Validasi batch daftar `permissionKeys` pada `CreateCustomRoleUseCase` dan `UpdateRolePermissionsUseCase` di dalam transaksi.
- **Signature**:
  ```typescript
  findByKeys(
    canonicalKeys: readonly string[],
    tx?: ITransactionContext,
  ): Promise<Permission[]>;
  ```
- **Transaksi / Locking**: `tx?: ITransactionContext` (opsional; diisi `tx` di dalam command use case). Read-only.

### GAP-03: `IRoleRepository.syncRolePermissions`
- **Kebutuhan**: Persistensi relasi `role_permissions` secara eksplisit dan atomik, terpisah dari `save(role, tx)` agar tidak bergantung pada state `Role._permissions` yang berpotensi stale.
- **Signature**:
  ```typescript
  syncRolePermissions(
    roleId: string,
    permissionIds: readonly string[],
    tx: ITransactionContext,
  ): Promise<void>;
  ```
- **Transaksi / Locking / Audit**: `tx: ITransactionContext` **wajib**. Dijalankan di bawah `findByIdForUpdate(roleId, tx)` dan wajib diikuti `IBusinessAuditLogRepository.append(..., tx)`.

### GAP-04: `IRoleRepository.findByIdForUpdate`
- **Kebutuhan**: Exclusive row lock (`SELECT ... FROM roles WHERE id = $1 FOR UPDATE`) pada `UpdateCustomRoleUseCase`, `DeactivateCustomRoleUseCase`, `DeleteCustomRoleUseCase`, dan `UpdateRolePermissionsUseCase`.
- **Signature**:
  ```typescript
  findByIdForUpdate(
    id: string,
    tx: ITransactionContext,
  ): Promise<Role | null>;
  ```
- **Transaksi / Locking**: `tx: ITransactionContext` **wajib**. Serial terhadap `FOR UPDATE` lain dan terhadap `FOR SHARE` (`findBySlugsForShare` / `findBySlugForShare`) pada `AssignUserRoles` / `RevokeUserRole`.

### GAP-05: `IRoleRepository.countUsersByRoleId`
- **Kebutuhan**: Memastikan tidak ada baris `user_roles` yang masih merujuk ke `roleId` sebelum `DeleteCustomRoleUseCase` memanggil `delete(roleId, tx)` (mencegah `onDelete: Cascade` di `schema.prisma` menghapus relasi user secara diam-diam). **Wajib menghitung seluruh assignment pada `user_roles`, termasuk user berstatus nonaktif (`SUSPENDED` / `DEACTIVATED` / `PENDING_VERIFICATION`).**
- **Signature**:
  ```typescript
  countUsersByRoleId(
    roleId: string,
    tx?: ITransactionContext,
  ): Promise<number>;
  ```
- **Transaksi / Locking**: Di dalam `DeleteCustomRoleUseCase`, **wajib** dipanggil setelah `findByIdForUpdate(roleId, tx)` agar `AssignUserRolesUseCase` (`FOR SHARE`) tidak dapat menyisipkan assignment baru setelah pemeriksaan count.

### GAP-06: `IRoleRepository.findPaginated`
- **Kebutuhan**: Paginasi, pencarian (`search`), filter `includeInactive` / `isSystem`, serta **`excludeSlugs`** untuk menegakkan **OD-01** di backend (menyembunyikan `super-admin` dari HR Manager yang hanya memiliki `roles.assign` tanpa merusak `totalCount` dan ukuran halaman).
- **Signature**:
  ```typescript
  export interface RoleFilterParams extends PaginationParams {
    readonly includeInactive?: boolean;
    readonly isSystem?: boolean;
    readonly search?: string;
    readonly excludeSlugs?: readonly string[];
  }

  // pada IRoleRepository:
  findPaginated(params: RoleFilterParams): Promise<PaginatedResult<Role>>;
  ```
- **Transaksi / Locking**: Read-only query; tanpa `tx`.

### GAP-07: `IUserRepository.findByIdForUpdate`
- **Kebutuhan**: Exclusive row lock (`SELECT ... FROM users WHERE id = $1 FOR UPDATE`) pada `AssignUserRolesUseCase` dan `RevokeUserRoleUseCase` untuk menserialisasi dua assignment paralel pada user yang sama dan mencegah race terhadap mutasi status user.
- **Signature**:
  ```typescript
  findByIdForUpdate(
    id: string,
    tx: ITransactionContext,
  ): Promise<User | null>;
  ```
- **Transaksi / Locking**: `tx: ITransactionContext` **wajib**. Diakuisisi pada Level 2 (sebelum lock `roles` Level 3).

### GAP-08: `IRoleRepository.findRolesByUserId`
- **Kebutuhan**: Mengambil seluruh role yang terpasang di `user_roles` untuk `userId` (termasuk role custom yang berstatus `isActive = false`), guna keakuratan `payloadBefore` audit log, deteksi perubahan pada `AssignUserRolesUseCase`, dan `GetUserRolesUseCase`.
- **Signature**:
  ```typescript
  findRolesByUserId(
    userId: string,
    tx?: ITransactionContext,
  ): Promise<Role[]>;
  ```
- **Transaksi / Locking**: `tx?: ITransactionContext` (diisi `tx` di dalam transaksi mutasi setelah `findByIdForUpdate`).

### GAP-09 & GAP-12: `IRoleRepository.findBySlugsForShare` & `findBySlugForShare` *(Koreksi Concurrency)*
- **Kebutuhan**: Menggantikan kebutuhan `findBySlugs` biasa pada alur mutasi assignment (`AssignUserRolesUseCase` & `RevokeUserRoleUseCase`). Menggunakan PostgreSQL `FOR SHARE` dengan pengurutan deterministik **`ORDER BY id ASC`** untuk:
  1. Memastikan seluruh target role tetap aktif dan belum dihapus sampai `user_roles` selesai di-commit.
  2. Menserialisasi assignment terhadap `DeactivateCustomRoleUseCase` (`FOR UPDATE`) dan `DeleteCustomRoleUseCase` (`FOR UPDATE`).
  3. Tetap mengizinkan konkurensi antar assignment ke user yang berbeda (`FOR SHARE` kompatibel dengan `FOR SHARE`).
  4. Menghindari *circular wait* antar multi-role assignment pada pola transaksi yang dianalisis karena urutan akuisisi lock selalu `id ASC`.
- **Signature**:
  ```typescript
  findBySlugForShare(
    slug: string,
    tx: ITransactionContext,
  ): Promise<Role | null>;

  findBySlugsForShare(
    slugs: readonly string[],
    tx: ITransactionContext,
  ): Promise<Role[]>;
  ```
- **Transaksi / Locking**: `tx: ITransactionContext` **wajib**. Implementasi repository wajib mengeksekusi query dengan `ORDER BY id ASC FOR SHARE`.

### GAP-10: `IRoleRepository.countActiveUsersByRoleSlug`
- **Kebutuhan**: Menghitung jumlah user berstatus `ACTIVE` (`deleted_at IS NULL`) yang memegang role tertentu (khususnya `super-admin`) untuk menegakkan perlindungan **Last Active Super Admin**.
- **Signature**:
  ```typescript
  countActiveUsersByRoleSlug(
    slug: string,
    tx: ITransactionContext,
  ): Promise<number>;
  ```
- **Transaksi / Locking**: `tx: ITransactionContext` **wajib**. Pemanggilan harus selalu berada di dalam transaksi yang sama dengan advisory lock `SUPER_ADMIN_MEMBERSHIP_LOCK_KEY` (`IUnitOfWork.acquireAdvisoryLock`) yang diakuisisi sebagai **lock pertama** di dalam transaksi (`AssignUserRolesUseCase` selalu mengambilnya di awal transaksi; `RevokeUserRoleUseCase` mengambilnya di awal transaksi jika `roleSlug === 'super-admin'`). Tidak boleh ada proses yang mengambil advisory lock setelah row lock user atau role.

### GAP-11: `IRoleRepository.revokeUserRole`
- **Kebutuhan**: Menghapus satu baris `(userId, roleId)` dari `user_roles` secara atomik dan mengembalikan `boolean` (`true` jika baris memang ada dan terhapus, `false` jika tidak ada — sehingga audit log hanya dibuat bila mutasi benar-benar terjadi).
- **Signature**:
  ```typescript
  revokeUserRole(
    userId: string,
    roleId: string,
    tx: ITransactionContext,
  ): Promise<boolean>;
  ```
- **Transaksi / Locking / Audit**: `tx: ITransactionContext` **wajib**. Dijalankan di bawah lock Level 1 (bila `super-admin`), Level 2 (`User FOR UPDATE`), dan Level 3 (`Role FOR SHARE`). Catat `USER_ROLE_REVOKED` hanya jika return value `true`.
