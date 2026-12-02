# Phase 1.4-C — Stage 3A: Infrastructure Design & Audit

**Project:** Recruitment Management System (RMS)  
**Repository:** `mso-rektrutmen`  
**Phase:** 1.4-C — Stage 3A (Infrastructure Design & Audit)  
**Mode:** DESIGN AND AUDIT ONLY — NO IMPLEMENTATION  
**Tanggal:** 19 November 2026  

---

## 1. Executive Summary

Dokumen ini menyajikan hasil audit repository aktual dan desain arsitektur **Infrastructure Layer (Prisma + PostgreSQL)** untuk mendukung seluruh kontrak Core Ports dan 12 Access Management Use Cases Stage 2.2 yang telah dibekukan.

Setiap temuan pada dokumen ini diklasifikasikan secara eksplisit menjadi:
- **`[VERIFIED]`**: Dikonfirmasi langsung dari source code, Prisma schema, atau SQL migration aktual.
- **`[PROPOSED]`**: Desain arsitektur adapter yang diusulkan untuk Stage 3B (belum diimplementasikan).
- **`[GAP]`**: Kekurangan atau prasyarat yang belum tersedia di repository saat ini.
- **`[DECISION REQUIRED]`**: Keputusan teknis/operasional yang memerlukan persetujuan eksplisit Project Owner sebelum Stage 3B.

### Temuan Kritis Hasil Audit
1. **`[VERIFIED]`** Core Ports saat ini berjumlah **24 file** (`common`: 5, `repositories`: 8, `services`: 10, root barrel: 1), termasuk `IIdGenerator` (`services/id-generator.port.ts`) dan kontrak `GAP-01` s.d. `GAP-12`.
2. **`[VERIFIED]`** Infrastructure Layer saat ini hanya berisi **3 file** (`apps/api/src/infrastructure/database/{index.ts, prisma.module.ts, prisma.service.ts}`). Belum ada `UnitOfWork` maupun repository adapter konkret.
3. **`[GAP]` (KRITIS)** Tabel **`business_audit_logs`** dan **`security_event_logs`** (beserta tabel pendukung modul lain seperti `user_sessions`, `password_reset_tokens`, `idempotency_records`, `email_outbox`) **belum ada** di [`apps/api/prisma/schema.prisma`](file:///d:/laragon/www/mso-rektrutmen/apps/api/prisma/schema.prisma) maupun di 6 file migration yang sudah ada! Pembuatan model + migration untuk `business_audit_logs` dan `security_event_logs` adalah **prasyarat mutlak** sebelum adapter `IBusinessAuditLogRepository` dan `ISecurityEventLogRepository` dapat diimplementasikan dan diuji terhadap PostgreSQL nyata.
4. **`[VERIFIED]`** Rekonsiliasi nama port:
   - Tidak ada interface terpisah `IAdvisoryLock`; advisory lock tersedia sebagai `IUnitOfWork.acquireAdvisoryLock(key1, key2, tx)`.
   - Tidak ada `IAuditLogRepository` / `ISecurityEventRepository`; nama port aktual adalah `IBusinessAuditLogRepository` dan `ISecurityEventLogRepository`.

---

## 2. Actual Repository Inventory

### 2.1 Struktur Monorepo & Package Versions `[VERIFIED]`
- **Root**: [`package.json`](file:///d:/laragon/www/mso-rektrutmen/package.json) (`pnpm@12.11.2`, `typescript ~5.7.3`, `node >=20.0.0`, `pnpm >=9.0.0`).
- **Apps**:
  - `apps/api` ([`apps/api/package.json`](file:///d:/laragon/www/mso-rektrutmen/apps/api/package.json)): `@nestjs/common ^10.4.15`, `@nestjs/core ^10.4.15`, `@nestjs/platform-express ^10.4.15`, `@prisma/client 6.19.3`, `prisma 6.19.3`, `tsx ^4.23.15`.
  - `apps/web` (Next.js frontend) & `apps/worker` (background worker).
- **Packages**: `packages/api-contracts`, `packages/eslint-config`, `packages/shared-types`, `packages/tsconfig`.

### 2.2 Prisma Schema, Konfigurasi PostgreSQL & Seed `[VERIFIED]`
- **Schema**: [`apps/api/prisma/schema.prisma`](file:///d:/laragon/www/mso-rektrutmen/apps/api/prisma/schema.prisma) (`provider = "postgresql"`, `url = env("DATABASE_URL")`, `generator client { provider = "prisma-client-js" }`).
- **Model Aktual (15 Models)**: `User`, `CandidateProfile`, `Department`, `JobVacancy`, `JobApplication`, `CandidateDocument`, `ApplicationStageHistory`, `Interview`, `InterviewFeedback`, `Role`, `Permission`, `UserRole`, `RolePermission`, `Menu`, `MenuPermission`.
- **Konfigurasi Env**: [`apps/api/.env.example`](file:///d:/laragon/www/mso-rektrutmen/apps/api/.env.example) (`PORT_API=4000`, `DATABASE_URL="postgresql://postgres:postgres@localhost:5432/mso_recruitment?schema=public"`).
- **Seed**: [`apps/api/prisma/seed.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/prisma/seed.ts) — Menginisialisasi 5 system roles (`super-admin`, `hr-manager`, `recruiter`, `interviewer`, `management`).

### 2.3 Database Migrations Aktual (6 Migrations) `[VERIFIED]`
1. `apps/api/prisma/migrations/20261106083354_init_identity_schema/migration.sql`
2. `apps/api/prisma/migrations/20261106085200_cleanup_identity_schema/migration.sql`
3. `apps/api/prisma/migrations/20261106090300_update_email_check_constraint/migration.sql`
4. `apps/api/prisma/migrations/20261106095900_init_rbac_schema/migration.sql`
5. `apps/api/prisma/migrations/20261110110000_init_recruitment_schema/migration.sql`
6. `apps/api/prisma/migrations/20261110113000_drop_redundant_document_fk/migration.sql`

### 2.4 Core Ports (24 Files) `[VERIFIED]`
- **Common (5)**: `unit-of-work.port.ts`, `actor-context.port.ts`, `pagination.types.ts`, `application.exception.ts`, `index.ts`.
- **Repositories (8)**: `identity-access.repositories.ts`, `access-management.repositories.ts`, `candidate.repositories.ts`, `vacancy.repositories.ts`, `application.repositories.ts`, `interview-evaluation.repositories.ts`, `cross-cutting.repositories.ts`, `index.ts`.
- **Services (10)**: `token.service.port.ts`, `password-hasher.port.ts`, `file-storage.port.ts`, `mailer.service.port.ts`, `antivirus-scanner.port.ts`, `clock.port.ts`, `id-generator.port.ts`, `application-number-generator.port.ts`, `request-fingerprint.port.ts`, `index.ts`.
- **Top Barrel (1)**: `apps/api/src/application/ports/index.ts`.

### 2.5 Infrastructure & Test Files Aktual `[VERIFIED]`
- **Infrastructure (3)**: `apps/api/src/infrastructure/database/{index.ts, prisma.module.ts, prisma.service.ts}` (`PrismaService extends PrismaClient`, global `PrismaModule`). Belum ada repository adapter atau `UnitOfWork`.
- **Test Suites (12)**:
  - Application (3): `core-ports.test.ts`, `identity-access.application.test.ts`, `access-management.application.test.ts` (semua memakai in-memory fakes).
  - Database (1): `apps/api/test/database/schema-verification.test.ts` (`node:test` + `PrismaClient` langsung ke PostgreSQL via `pnpm --filter @repo/api test:db`).
  - Domain (8): `*.domain.test.ts` & `domain-purity-ast.test.ts`.

---

## 3. Core Port to Adapter Mapping

| Core Port (`VERIFIED`) | Proposed Adapter Class (`PROPOSED`) | Prisma Model (`VERIFIED` / `GAP`) | Transaction & Locking | Query Strategy & Error Mapping |
|---|---|---|---|---|
| `IUnitOfWork` & `ITransactionContext` (`unit-of-work.port.ts`) | `PrismaUnitOfWork` & `PrismaTransactionContext` | N/A (`PrismaService.$transaction`) | Membungkus `Prisma.TransactionClient` di dalam `PrismaTransactionContext`; `acquireAdvisoryLock` memakai `$executeRaw` `SELECT pg_advisory_xact_lock($1::int4, $2::int4)` | Mengelola lifecycle transaksi interaktif & rollback otomatis; memetakan deadlock/lock timeout (`40P01`, `55P03`). Integration test wajib membuktikan 1 tx client bersama. |
| `IUserRepository` (`identity-access.repositories.ts`) | `PrismaUserRepository` | `User` (`users`) | Opsional `tx?` pada `findById`; **wajib** `tx` pada `findByIdForUpdate` (`SELECT ... FROM users WHERE id = $1::uuid FOR UPDATE`) | ORM `prisma.user` untuk query standar; `$queryRaw` parameterized untuk `FOR UPDATE`. Mapping `User` domain via `EmailAddress.create`. |
| `IRoleRepository` (`access-management.repositories.ts`) | `PrismaRoleRepository` | `Role` (`roles`), `UserRole` (`user_roles`), `RolePermission` (`role_permissions`) | Wajib `tx` pada `findByIdForUpdate` (`FOR UPDATE`), `findBySlugForShare` (`FOR SHARE`), `findBySlugsForShare` (`ORDER BY id ASC FOR SHARE`), `syncRolePermissions`, `countActiveUsersByRoleSlug`, `revokeUserRole` | ORM untuk `findById`, `findBySlug`, `findPaginated` (`excludeSlugs: { notIn }`), `save`, `delete`, `assignUserRoles`; `$queryRaw` untuk `FOR UPDATE` / `FOR SHARE`. P2002 `roles_slug_key` $\to$ `DuplicateResourceException('DUPLICATE_ROLE_SLUG')`. |
| `IPermissionRepository` (`access-management.repositories.ts`) | `PrismaPermissionRepository` | `Permission` (`permissions`), `RolePermission` (`role_permissions`) | Opsional `tx?` pada `findByKeys` dan `findByRoleIds` | `findMany` dengan `where: { key: { in: normalizedKeys } }` dan join `rolePermissions: { some: { roleId: { in: roleIds } } }`. |
| `IBusinessAuditLogRepository` (`cross-cutting.repositories.ts`) *(catatan: tidak ada `IAuditLogRepository`)* | `PrismaBusinessAuditLogRepository` | **`[GAP]`** Model `BusinessAuditLog` (`business_audit_logs`) belum ada di `schema.prisma` | Opsional `tx?` (wajib diisi `tx` oleh semua Command Use Cases) | `insert` append-only ke `business_audit_logs` menggunakan client dari `resolveClient(tx)`. Kegagalan insert menggagalkan seluruh transaksi. |
| `ISecurityEventLogRepository` (`cross-cutting.repositories.ts`) *(catatan: tidak ada `ISecurityEventRepository`)* | `PrismaSecurityEventLogRepository` | **`[GAP]`** Model `SecurityEventLog` (`security_event_logs`) belum ada di `schema.prisma` | Opsional `tx?` (wajib diisi `tx` pada `AssignUserRoles` / `RevokeUserRole`) | `insert` append-only ke `security_event_logs` dengan `severity` (`INFO` / `WARN` / `CRITICAL`). |
| `IIdGenerator` (`services/id-generator.port.ts`) | `CryptoIdGenerator` | N/A | Tidak transaksional | Menggunakan `node:crypto` `randomUUID()` (UUIDv4 CSPRNG) di Infrastructure Layer. |

*(Catatan: `IAdvisoryLock` tidak ada sebagai port terpisah; fungsinya sudah dipenuhi oleh `IUnitOfWork.acquireAdvisoryLock`.)*

---

## 4. Prisma Transaction Architecture `[PROPOSED]`

### 4.1 `PrismaTransactionContext` & `PrismaUnitOfWork`
- **Penciptaan Transaction Client**: `PrismaUnitOfWork.execute(work)` memanggil `this.prisma.$transaction(async (txClient) => { ... }, { timeout: ..., maxWait: ... })`.
- **Propagasi Context**: `txClient` (`Prisma.TransactionClient`) dibungkus ke dalam class internal Infrastructure `PrismaTransactionContext implements ITransactionContext` dengan `readonly transactionId: string` (UUID per transaksi) dan `readonly client: Prisma.TransactionClient` (bersifat internal Infrastructure, tidak pernah bocor ke Application Port).
- **Resolusi Client pada Repository (`resolveClient(tx?)`)**:
  - Setiap repository menerima `PrismaService` dan helper bersama `resolvePrismaClient(prisma: PrismaService, tx?: ITransactionContext): PrismaClientOrTx`:
    - Jika `tx === undefined`: kembalikan `this.prisma` (global client).
    - Jika `tx !== undefined`: validasi `tx instanceof PrismaTransactionContext` (bila bukan, lempar error konfigurasi internal secara eksplisit — jangan fallback diam-diam ke global `this.prisma`!) dan kembalikan `tx.client`.
- **Pencegahan Kebocoran Global Client di Dalam Transaksi**:
  - Method port yang wajib transaksional (`findByIdForUpdate`, `findBySlugForShare`, `findBySlugsForShare`, `syncRolePermissions`, `countActiveUsersByRoleSlug`, `revokeUserRole`) memiliki parameter `tx: ITransactionContext` (non-optional) sehingga compiler TypeScript mencegah pemanggilan tanpa `tx`.
  - Seluruh repository method dilarang memanggil `this.prisma` secara langsung; wajib melalui `this.resolveClient(tx)`.
- **Nested Transaction Calls**:
  - `PrismaUnitOfWork.execute` tidak mendukung nested `$transaction`. Jika `IUnitOfWork` tidak dirancang menerima parent `tx`, setiap Use Case memanggil `unitOfWork.execute` sekali pada boundary terluar (`Application Layer`).
- **Lifecycle, Failure & Partisipasi Audit/Security**:
  - `Prisma.$transaction` otomatis melakukan `ROLLBACK` jika `work(tx)` melempar error (termasuk kegagalan `IBusinessAuditLogRepository.append(..., tx)` atau `ISecurityEventLogRepository.append(..., tx)`), dan melakukan `COMMIT` hanya bila seluruh callback selesai tanpa error.

---

## 5. PostgreSQL Locking Strategy `[PROPOSED]`

Seluruh raw query dieksekusi melalui `tx.client.$queryRaw` / `$executeRaw` dengan **Prisma tagged template literals** (parameterized query penuh, nol string concatenation).

### 5.1 Advisory Lock (`PrismaUnitOfWork.acquireAdvisoryLock`)
```sql
SELECT pg_advisory_xact_lock(${key1}::int4, ${key2}::int4)
```
- `pg_advisory_xact_lock` bersifat **transaction-scoped** di PostgreSQL (otomatis dilepas saat `COMMIT` atau `ROLLBACK`), wajib berjalan di atas `tx.client` yang sama dengan query berikutnya.

### 5.2 `AssignUserRolesUseCase` — Urutan Eksekusi SQL
1. `SELECT pg_advisory_xact_lock(1042::int4, 1::int4)` *(selalu pertama, walau target `roleSlugs` tidak memuat `super-admin`)*.
2. `User FOR UPDATE`:
   ```sql
   SELECT id, email, username, name, password_hash, status, email_verified_at,
          password_changed_at, last_login_at, created_at, updated_at, deleted_at
   FROM users
   WHERE id = ${userId}::uuid
   FOR UPDATE
   ```
3. Read current roles (`findRolesByUserId(userId, tx)`).
4. Target roles `FOR SHARE` dalam urutan deterministik `ORDER BY id ASC`:
   ```sql
   SELECT id, name, slug, description, is_system, is_active, created_at, updated_at
   FROM roles
   WHERE slug IN (${Prisma.join(normalizedSlugs)})
   ORDER BY id ASC
   FOR SHARE
   ```
5. Validasi Last Active Super Admin (`countActiveUsersByRoleSlug('super-admin', tx)`).
6. Replace-all `user_roles` (`deleteMany` + `createMany` pada `tx.client.userRole`).
7. Insert `business_audit_logs` & (bila keanggotaan `super-admin` berubah) `security_event_logs` pada `tx.client`.
8. `COMMIT`.

### 5.3 `RevokeUserRoleUseCase` — Urutan Eksekusi SQL
1. Jika `roleSlug === 'super-admin'`: `SELECT pg_advisory_xact_lock(1042::int4, 1::int4)`. (Jika bukan `super-admin`, advisory lock tidak diambil.)
2. `User FOR UPDATE` (`findByIdForUpdate(userId, tx)`).
3. Read current roles (`findRolesByUserId(userId, tx)`).
4. Target role `FOR SHARE`:
   ```sql
   SELECT id, name, slug, description, is_system, is_active, created_at, updated_at
   FROM roles
   WHERE slug = ${normalizedSlug}
   FOR SHARE
   ```
5. Validasi Last Active Super Admin bila mencabut `super-admin` dari user `ACTIVE`.
6. `revokeUserRole`: `DELETE FROM user_roles WHERE user_id = ${userId}::uuid AND role_id = ${roleId}::uuid` (via `tx.client.userRole.deleteMany`, return `count > 0`).
7. Insert audit & security event (bila mutasi terjadi) pada `tx.client`.
8. `COMMIT`.

### 5.4 Operasi Role Lainnya
- `UpdateCustomRole`, `DeactivateCustomRole`, `DeleteCustomRole`, dan `UpdateRolePermissions` menggunakan `findByIdForUpdate(roleId, tx)`:
  ```sql
  SELECT id, name, slug, description, is_system, is_active, created_at, updated_at
  FROM roles
  WHERE id = ${roleId}::uuid
  FOR UPDATE
  ```
- **Larangan Mutlak**: Tidak boleh ada proses yang mengakuisisi advisory lock setelah row lock `users` atau `roles`.

---

## 6. Repository Query Design `[PROPOSED]`

### 6.1 `PrismaRoleRepository`
- **`findByIdForUpdate(id, tx)`**: Raw SQL `SELECT ... FROM roles WHERE id = ${id}::uuid FOR UPDATE`. Mengembalikan `Role | null` (tanpa menghapus/memfilter `isActive = false` karena custom role nonaktif tetap harus bisa dikelola/dihapus).
- **`findBySlugsForShare(slugs, tx)`**: Jika `slugs.length === 0`, return `[]` tanpa query; selainnya `WHERE slug IN (${Prisma.join(normSlugs)}) ORDER BY id ASC FOR SHARE`.
- **`findBySlugForShare(slug, tx)`**: `WHERE slug = ${normSlug} FOR SHARE`.
- **`findRolesByUserId(userId, tx?)`**: `client.userRole.findMany({ where: { userId }, include: { role: true }, orderBy: { role: { slug: 'asc' } } })` — mengembalikan **semua** role assigned termasuk `isActive = false` (**OD-04**).
- **`countUsersByRoleId(roleId, tx?)`**: `client.userRole.count({ where: { roleId } })` — menghitung semua baris `user_roles` termasuk user berstatus `SUSPENDED` / `DEACTIVATED` / `PENDING_VERIFICATION`.
- **`countActiveUsersByRoleSlug(slug, tx)`**:
  ```typescript
  txClient.userRole.count({
    where: {
      role: { slug: normSlug, isActive: true },
      user: { status: 'ACTIVE', deletedAt: null },
    },
  })
  ```
- **`revokeUserRole(userId, roleId, tx)`**: `const res = await txClient.userRole.deleteMany({ where: { userId, roleId } }); return res.count > 0;` (idempoten, tanpa error `P2025` bila tidak ada).
- **`syncRolePermissions(roleId, permissionIds, tx)`**:
  1. `await txClient.rolePermission.deleteMany({ where: { roleId } });`
  2. Jika `permissionIds.length > 0`: `await txClient.rolePermission.createMany({ data: permissionIds.map((permissionId) => ({ roleId, permissionId })), skipDuplicates: true });`
- **`findPaginated(params: RoleFilterParams)`**:
  - `where`:
    - `isActive`: `params.includeInactive ? undefined : true`
    - `isSystem`: `params.isSystem` (bila terdefinisi)
    - `slug`: `params.excludeSlugs?.length ? { notIn: params.excludeSlugs } : undefined` (**OD-01** — diterapkan sebelum `count()` dan `findMany()` agar `totalCount` dan `items` sama-sama akurat)
    - `OR`: bila `params.search` ada $\to$ `[{ name: { contains: search, mode: 'insensitive' } }, { slug: { contains: search, mode: 'insensitive' } }]`
  - `orderBy: [{ isSystem: 'desc' }, { slug: 'asc' }]`, `skip`, `take`.

### 6.2 `PrismaPermissionRepository`
- **`findByKeys(canonicalKeys, tx?)`**: Jika `canonicalKeys.length === 0`, return `[]`; selainnya `client.permission.findMany({ where: { key: { in: normalizedUniqueKeys } }, orderBy: { key: 'asc' } })`.
- **`findByRoleIds(roleIds, tx?)`**: Jika `roleIds.length === 0`, return `[]`; selainnya `client.permission.findMany({ where: { rolePermissions: { some: { roleId: { in: roleIds } } } }, orderBy: { key: 'asc' } })`.

### 6.3 `PrismaUserRepository`
- **`findByIdForUpdate(id, tx)`**: Raw SQL `SELECT ... FROM users WHERE id = ${id}::uuid FOR UPDATE`, dipetakan ke entitas domain `User` menggunakan `EmailAddress.create(row.email)`.

---

## 7. Database Constraint Audit `[VERIFIED]` & `[GAP]`

| Aspek Constraint | Status | Bukti Aktual dari Schema / Migration |
|---|---|---|
| **Unique Role Slug** | `[VERIFIED]` | `CREATE UNIQUE INDEX "roles_slug_key" ON "roles"("slug");` + `CHECK` `"chk_roles_slug_normalized"` (`20261106095900_init_rbac_schema/migration.sql:72,121`). |
| **Canonical Candidate Email** | `[VERIFIED]` | `CREATE UNIQUE INDEX "candidate_profiles_email_key" ON "candidate_profiles"("email");` + `CHECK` `"chk_candidate_profiles_email_normalized"` (`20261110110000_init_recruitment_schema/migration.sql:76,92`). |
| **Active Application Partial Unique Index** | `[VERIFIED]` | `CREATE UNIQUE INDEX "uq_active_application_per_candidate_vacancy"` (`20261110110000_init_recruitment_schema/migration.sql:194`). |
| **Foreign Key `user_roles`** | `[VERIFIED]` | `user_roles_user_id_fkey` (`ON DELETE CASCADE`) dan `user_roles_role_id_fkey` (`ON DELETE CASCADE`) di `schema.prisma:275-276` & `20261106095900_init_rbac_schema:99,102`. Karena `ON DELETE CASCADE`, `DeleteCustomRoleUseCase` wajib menjaga `countUsersByRoleId === 0` di bawah `FOR UPDATE`. |
| **Indexes Query RBAC** | `[VERIFIED]` | `roles_slug_key`, `roles_is_active_idx`, `permissions_key_key`, `user_roles_pkey`, `user_roles_role_id_idx`, `role_permissions_pkey`, `users_status_idx`. |
| **Tabel `business_audit_logs`** | **`[GAP]`** | **Belum ada** di `schema.prisma` maupun migrations. Prasyarat mutlak untuk `PrismaBusinessAuditLogRepository`. |
| **Tabel `security_event_logs`** | **`[GAP]`** | **Belum ada** di `schema.prisma` maupun migrations. Prasyarat mutlak untuk `PrismaSecurityEventLogRepository`. |

---

## 8. Error Mapping Strategy `[PROPOSED]`

- **Unique Violation (`P2002`) — Role Slug**:
  - Pada `PrismaRoleRepository.save()`, tangkap `Prisma.PrismaClientKnownRequestError` dengan `error.code === 'P2002'`.
  - Periksa `target`: hanya petakan ke `new DuplicateResourceException('DUPLICATE_ROLE_SLUG', ...)` apabila `Array.isArray(error.meta?.target) && error.meta.target.includes('slug')` atau `String(error.meta?.target ?? '').includes('roles_slug_key')`.
  - Pelanggaran `P2002` pada tabel/kolom lain **tidak boleh** dipetakan menjadi `DUPLICATE_ROLE_SLUG`; lempar ulang sebagai infrastructure error atau exception spesifik resource terkait.
  - **Concurrent Role Creation**: Dua request paralel dengan `slug` sama yang lolos `findBySlug` akan diserialisasi oleh unique index `roles_slug_key`; request kedua menerima `P2002` dan dipetakan deterministik ke `DuplicateResourceException('DUPLICATE_ROLE_SLUG')`.
- **Deadlock (`40P01`) & Lock Timeout (`55P03`)**:
  - Prisma membungkus PostgreSQL error code di `P2010` / `P2034` (`meta.code === '40P01'` atau `'55P03'`). Petakan ke `InfrastructureTransientDatabaseException` yang terpisah dari domain exception.
- **Check Constraint Violation (`23514`)** (mis. `chk_roles_slug_normalized`):
  - Petakan ke error validasi/database yang jelas tanpa membocorkan detail SQL mentah ke klien.

---

## 9. Integration Test Matrix `[PROPOSED]`

Pengujian integrasi dijalankan terhadap PostgreSQL nyata (pola `apps/api/test/database/schema-verification.test.ts`), menggunakan **dua koneksi `PrismaClient` / `PrismaUnitOfWork` independen** dan **synchronization barrier berbasis Promise** (tanpa `setTimeout` / arbitrary sleep) untuk uji konkurensi:

| No | Skenario Integration Test | Mekanisme Verifikasi |
|:--:|---|---|
| 1 | Same Prisma transaction client across repositories | Verifikasi `tx_id()` PostgreSQL (`SELECT txid_current()`) identik pada User, Role, Audit, Security Event di dalam 1 `execute()`. |
| 2 | Advisory lock uses transaction-scoped client | Conn 1 akuisisi `acquireAdvisoryLock(1042, 1, tx1)` + barrier; Conn 2 mencoba lock sama dan terbukti menunggu hingga Conn 1 commit. |
| 3 | User `FOR UPDATE` behavior | Conn 1 kunci user via `findByIdForUpdate` + barrier; Conn 2 menunggu sebelum membaca/mengubah user yang sama. |
| 4 | Role `FOR SHARE` behavior | Conn 1 & Conn 2 paralel `findBySlugsForShare` tidak saling memblokir; Conn 3 `findByIdForUpdate` terblokir hingga `FOR SHARE` selesai. |
| 5 | Deterministic multi-role locking | Conn 1 lock `['recruiter', 'interviewer']` dan Conn 2 lock `['interviewer', 'recruiter']` via `findBySlugsForShare` tidak memicu deadlock dan selalu return terurut `id ASC`. |
| 6 | Concurrent duplicate role slug creation | Dua `CreateCustomRoleUseCase` paralel dengan `slug` sama: 1 sukses, 1 gagal dengan `DuplicateResourceException('DUPLICATE_ROLE_SLUG')` via `P2002`. |
| 7 | Concurrent last Super Admin removal attempts | Dua `AssignUserRoles` / `RevokeUserRole` paralel pada 2 Super Admin terakhir: tepat 1 berhasil, 1 gagal `LastSuperAdminProtectedException` (mencegah *write skew*). |
| 8 | Rollback when audit insertion fails | Paksa error pada `business_audit_logs` insert; pastikan `user_roles` / `roles` / `role_permissions` kembali ke state awal. |
| 9 | Rollback when security event insertion fails | Paksa error pada `security_event_logs` insert; pastikan `user_roles` dan `business_audit_logs` ikut ter-rollback. |
| 10 | Idempotent revoke behavior | `revokeUserRole` pada assignment yang tidak ada mengembalikan `false`, tidak melempar error, dan tidak menulis audit/security log. |
| 11 | Role deletion with existing inactive-user assignments | User berstatus `SUSPENDED` memegang custom role; `DeleteCustomRoleUseCase` melempar `RoleInUseException` dan baris `roles` & `user_roles` tetap utuh. |
| 12 | Permission synchronization consistency | `syncRolePermissions` mengganti set permission secara atomik dan terbaca konsisten oleh `IPermissionRepository.findByRoleIds`. |

---

## 10. Risks, Security & Operational Considerations `[PROPOSED]`

1. **SQL Injection**: Seluruh `$queryRaw` dan `$executeRaw` wajib menggunakan Prisma tagged template (`Prisma.sql`, `Prisma.join`). Dilarang keras memakai `$queryRawUnsafe` / `$executeRawUnsafe` pada kode produksi.
2. **Transaction Isolation**: PostgreSQL default `READ COMMITTED` aman untuk pola desain ini karena keanggotaan `super-admin` diserialisasi oleh `pg_advisory_xact_lock`, mutasi user oleh `FOR UPDATE`, dan mutasi role oleh `FOR UPDATE` vs `FOR SHARE`.
3. **Connection Pool & Timeout**: Interactive transaction `$transaction(..., { maxWait: 5000, timeout: 10000 })` mencegah kebocoran koneksi saat lock contention; pool PostgreSQL harus cukup untuk konkurensi normal + barrier tests.
4. **Deadlock & Logging**: Urutan lock menghindari *circular wait* pada pola Stage 2.2, namun retry policy untuk `40P01` tetap disiapkan di layer infrastruktur bila diputuskan owner. Logging error database tidak boleh mencetak raw email PII, token, atau query parameter sensitif.

---

## 11. Proposed Implementation Sequence (Stage 3B — Setelah Persetujuan Owner)

1. **Prasyarat Database**: Tambah model `BusinessAuditLog` (`business_audit_logs`) & `SecurityEventLog` (`security_event_logs`) + migration SQL.
2. **Core Transaction Foundation**: `PrismaTransactionContext`, `PrismaUnitOfWork`, `resolvePrismaClient`, `CryptoIdGenerator`, error mapper `P2002` / `40P01` / `55P03`.
3. **Repositories**: `PrismaUserRepository`, `PrismaRoleRepository`, `PrismaPermissionRepository`, `PrismaBusinessAuditLogRepository`, `PrismaSecurityEventLogRepository`.
4. **NestJS DI Wiring**: `AccessManagementInfrastructureModule` (bind ports ke adapters).
5. **PostgreSQL Integration Tests**: Jalankan seluruh 12 skenario di Section 9 terhadap database PostgreSQL nyata.

---

## 12. Explicit Open Questions & Required Decisions `[DECISION REQUIRED]`

1. **DR-01 (Penambahan Skema Audit & Security Logs)**: Apakah Project Owner menyetujui pembuatan model Prisma & migration baru untuk tabel `business_audit_logs` dan `security_event_logs` pada awal Stage 3B (atau sekalian tabel lain seperti `user_sessions`, `password_reset_tokens`)?
2. **DR-02 (Kebijakan Retry Deadlock `40P01`)**: Apakah `PrismaUnitOfWork.execute()` perlu menyertakan bounded retry (mis. maks 2x pada `40P01` dengan jitter) atau langsung memetakan kegagalan deadlock ke transient exception tanpa retry otomatis?
3. **DR-03 (Transaction Timeout Budget)**: Apakah konfigurasi default `maxWait: 5000ms` dan `timeout: 10000ms` pada `PrismaService.$transaction` disetujui untuk Stage 3B?
4. **DR-04 (Database Test Execution Environment)**: Apakah integration test PostgreSQL Stage 3B akan dijalankan pada database lokal `mso_recruitment` (atau database test terpisah `DATABASE_URL_TEST`)?
