# Stage 3B.3 — Repository Adapters Report

**Project:** Recruitment Management System (RMS)  
**Repository:** `mso-rektrutmen`  
**Phase:** 1.4-C — Stage 3B.3 (Repository Adapters)  
**Tanggal:** 19 November 2026  
**Status:** **COMPLETED — WAITING FOR PROJECT OWNER APPROVAL**  

---

## 1. Ringkasan Implementasi

Stage 3B.3 (**Repository Adapters**) telah selesai diimplementasikan pada `apps/api/src/infrastructure/repositories/` untuk memenuhi lima kontrak Core Ports yang telah disetujui (`IUserRepository`, `IRoleRepository`, `IPermissionRepository`, `IBusinessAuditLogRepository`, `ISecurityEventLogRepository`).

Seluruh repository menggunakan `resolvePrismaClient(this.prisma, tx)` dari Stage 3B.2, tidak memiliki DI wiring repository (disimpan untuk Stage 3B.4), tidak menggunakan unsafe raw SQL, dan tidak memiliki automatic retry.

---

## 2. Audit Seluruh Core Port Interface

- **`IUserRepository`** (`apps/api/src/application/ports/repositories/identity-access.repositories.ts`): `findById`, `findByIdForUpdate`, `findByEmail`, `findByUsername`, `save`, `updateLastLogin`, `findPaginated`.
- **`IRoleRepository`** (`apps/api/src/application/ports/repositories/access-management.repositories.ts`): `findById`, `findByIdForUpdate`, `findBySlug`, `findBySlugForShare`, `findBySlugsForShare`, `findAll`, `findPaginated`, `findActiveRolesByUserId`, `findRolesByUserId`, `save`, `syncRolePermissions`, `delete`, `countUsersByRoleId`, `countActiveUsersByRoleSlug`, `assignUserRoles`, `revokeUserRole`.
- **`IPermissionRepository`** (`apps/api/src/application/ports/repositories/access-management.repositories.ts`): `findById`, `findByKey`, `findByKeys`, `findAll`, `findByRoleIds`.
- **`IBusinessAuditLogRepository`** (`apps/api/src/application/ports/repositories/cross-cutting.repositories.ts`): `append`.
- **`ISecurityEventLogRepository`** (`apps/api/src/application/ports/repositories/cross-cutting.repositories.ts`): `append`.

---

## 3. Matriks Method Core Port ke Implementasi Prisma

| Core Port | Adapter Class | Cakupan Implementasi |
|---|---|---|
| `IUserRepository` | `PrismaUserRepository` | 7/7 method (`findById`, `findByIdForUpdate` via `FOR UPDATE`, `findByEmail`, `findByUsername`, `save` upsert, `updateLastLogin`, `findPaginated`). |
| `IRoleRepository` | `PrismaRoleRepository` | 16/16 method (`findByIdForUpdate` via `FOR UPDATE`, `findBySlugForShare` via `FOR SHARE`, `findBySlugsForShare` via `ORDER BY id ASC FOR SHARE`, `findPaginated` dengan `excludeSlugs` pada `findMany` + `count`, `findRolesByUserId` termasuk inactive, `findActiveRolesByUserId`, `syncRolePermissions`, `countUsersByRoleId` seluruh assignment, `countActiveUsersByRoleSlug` hanya user `ACTIVE` & `deletedAt: null` + role aktif, `assignUserRoles`, `revokeUserRole` idempoten). |
| `IPermissionRepository` | `PrismaPermissionRepository` | 5/5 method (`findById`, `findByKey`, `findByKeys` normalized & deduplicated + `tx?`, `findAll`, `findByRoleIds` query relasi `rolePermissions` + `tx?`). |
| `IBusinessAuditLogRepository` | `PrismaBusinessAuditLogRepository` | 1/1 method (`append`, append-only pada model `BusinessAuditLog`, tanpa update/delete). |
| `ISecurityEventLogRepository` | `PrismaSecurityEventLogRepository` | 1/1 method (`append`, append-only pada model `SecurityEventLog`, tanpa update/delete). |

---

## 4. Daftar File Baru dan Diubah

### File Baru (8 File)
1. [`apps/api/src/infrastructure/repositories/prisma-user.repository.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/infrastructure/repositories/prisma-user.repository.ts)
2. [`apps/api/src/infrastructure/repositories/prisma-role.repository.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/infrastructure/repositories/prisma-role.repository.ts)
3. [`apps/api/src/infrastructure/repositories/prisma-permission.repository.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/infrastructure/repositories/prisma-permission.repository.ts)
4. [`apps/api/src/infrastructure/repositories/prisma-business-audit-log.repository.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/infrastructure/repositories/prisma-business-audit-log.repository.ts)
5. [`apps/api/src/infrastructure/repositories/prisma-security-event-log.repository.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/infrastructure/repositories/prisma-security-event-log.repository.ts)
6. [`apps/api/src/infrastructure/repositories/index.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/infrastructure/repositories/index.ts)
7. [`apps/api/test/infrastructure/prisma-repositories.test.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/test/infrastructure/prisma-repositories.test.ts)
8. [`docs/reports/STAGE-3B.3-REPOSITORY-ADAPTERS-REPORT.md`](file:///d:/laragon/www/mso-rektrutmen/docs/reports/STAGE-3B.3-REPOSITORY-ADAPTERS-REPORT.md)

### File Diubah
- Tidak ada file existing (Core Ports, Domain Layer, Application Use Cases, Transaction Foundation, Prisma schema/migrations) yang diubah.

---

## 5. Penggunaan Transaction Context

- Seluruh method yang menerima `tx` atau `tx?` memanggil `resolvePrismaClient(this.prisma, tx)`.
- Bila `tx` valid (`PrismaTransactionContext`), query dieksekusi di atas `tx.client`.
- Bila `tx` asing/invalid, `InvalidTransactionContextException` dilempar tanpa fallback ke global `PrismaService`.

---

## 6. Query `FOR UPDATE` / `FOR SHARE` & Parameterized SQL

- `PrismaUserRepository.findByIdForUpdate`: `Prisma.sql\`... FROM users WHERE id = ${id}::uuid FOR UPDATE\``.
- `PrismaRoleRepository.findByIdForUpdate`: `Prisma.sql\`... FROM roles WHERE id = ${id}::uuid FOR UPDATE\``.
- `PrismaRoleRepository.findBySlugForShare`: `Prisma.sql\`... FROM roles WHERE slug = ${normSlug} FOR SHARE\``.
- `PrismaRoleRepository.findBySlugsForShare`: `Prisma.sql\`... FROM roles WHERE slug IN (${Prisma.join(normSlugs)}) ORDER BY id ASC FOR SHARE\``.
- Tidak ada `$queryRawUnsafe` maupun `$executeRawUnsafe`.

---

## 7. Penanganan Error

- `PrismaRoleRepository.save()` memetakan `P2002` **hanya** jika target constraint adalah `['slug']` atau `'roles_slug_key'` menjadi `DuplicateResourceException('DUPLICATE_ROLE_SLUG')`; pelanggaran `P2002` lain dipertahankan apa adanya.
- Seluruh repository meneruskan error PostgreSQL melalui `mapPrismaDatabaseError(error)` dari Stage 3B.2 (tanpa automatic retry).

---

## 8. Hasil Unit Test, Typecheck, Lint & Build

| Pemeriksaan | Perintah | Hasil |
|---|---|---|
| **Infrastructure, Application & Domain Tests** | `pnpm --filter @repo/api exec tsx --test test/infrastructure/*.test.ts test/application/*.test.ts test/domain/*.test.ts` | **181 PASS / 0 FAIL across 66 suites** (`2685.44 ms`, termasuk 9 unit tests baru `Stage 3B.3 — Prisma Repository Adapters`) |
| **TypeScript Typecheck** | `pnpm typecheck` | **Lolos** (exit code `0`, 7/7 workspace projects) |
| **API Build** | `pnpm --filter @repo/api build` | **Lolos** (exit code `0`, `nest build`) |
| **ESLint** | `pnpm lint` | **Lolos** (exit code `0`, 7/7 workspace projects) |

---

## 9. Konfirmasi Frozen Layers & Keterbatasan

- **Frozen Layers**: Domain Layer, Core Ports, Application Use Cases Stage 2.1/2.2, Prisma schema, dan migrations tidak diubah.
- **Git Check**: Workspace bukan Git repository (`fatal: not a git repository`), sehingga status perubahan dilacak melalui inventaris file eksplisit di Bagian 4.
- **Known Limitations**: Uji konkurensi PostgreSQL multi-koneksi untuk adapter ini belum dijalankan pada unit test dan akan diuji pada **Stage 3B.5** setelah **Stage 3B.4 (NestJS DI Wiring)**.
