# Stage 3B.2 — Transaction Foundation Report

**Project:** Recruitment Management System (RMS)  
**Repository:** `mso-rektrutmen`  
**Phase:** 1.4-C — Stage 3B.2 (Transaction Foundation)  
**Tanggal:** 19 November 2026  
**Status:** **COMPLETED — WAITING FOR PROJECT OWNER APPROVAL**  

---

## 1. Ringkasan Implementasi

Stage 3B.2 (**Transaction Foundation**) telah selesai diimplementasikan pada `apps/api/src/infrastructure/database/`. Pondasi ini menyediakan implementasi konkret `ITransactionContext`, `IUnitOfWork` (termasuk transaction-scoped PostgreSQL advisory lock), resolver client transaksi tanpa silent fallback, serta pemetaan error PostgreSQL `40P01` dan `55P03` tanpa automatic retry.

---

## 2. Daftar File Baru dan File yang Diubah

### File Baru (6 File)
1. [`apps/api/src/infrastructure/database/database.exceptions.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/infrastructure/database/database.exceptions.ts) — `InvalidTransactionContextException`, `InfrastructureTransientDatabaseException`, `InfrastructureLockNotAvailableException`.
2. [`apps/api/src/infrastructure/database/database-error.mapper.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/infrastructure/database/database-error.mapper.ts) — `mapPrismaDatabaseError(error)`.
3. [`apps/api/src/infrastructure/database/prisma-transaction-context.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/infrastructure/database/prisma-transaction-context.ts) — `PrismaTransactionContext`, `resolvePrismaClient()`.
4. [`apps/api/src/infrastructure/database/prisma-unit-of-work.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/infrastructure/database/prisma-unit-of-work.ts) — `PrismaUnitOfWork` (`maxWait: 5000`, `timeout: 10000`).
5. [`apps/api/test/infrastructure/prisma-transaction-foundation.test.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/test/infrastructure/prisma-transaction-foundation.test.ts) — Unit tests dan verifikasi PostgreSQL lokal untuk Transaction Foundation.
6. [`docs/reports/STAGE-3B.2-TRANSACTION-FOUNDATION-REPORT.md`](file:///d:/laragon/www/mso-rektrutmen/docs/reports/STAGE-3B.2-TRANSACTION-FOUNDATION-REPORT.md) — Laporan Stage 3B.2 ini.

### File Diperbarui (2 File)
1. [`apps/api/src/infrastructure/database/index.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/infrastructure/database/index.ts) — Export barrel untuk seluruh modul Transaction Foundation.
2. [`apps/api/src/infrastructure/database/prisma.module.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/infrastructure/database/prisma.module.ts) — Menyediakan dan mengekspor `PrismaUnitOfWork` bersama `PrismaService` (tanpa wiring repository adapter).

*(Domain Layer, Core Ports, Application Use Cases Stage 2.1 & 2.2, Prisma schema, serta migrations tidak disentuh.)*

---

## 3. Pemetaan Implementasi terhadap Kontrak Core Port

| Core Port | Implementasi Stage 3B.2 | Lokasi |
|---|---|---|
| `ITransactionContext` | `PrismaTransactionContext` (`transactionId`, `client: Prisma.TransactionClient`) | [`prisma-transaction-context.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/infrastructure/database/prisma-transaction-context.ts) |
| `IUnitOfWork.execute()` | `PrismaUnitOfWork.execute()` menggunakan `this.prisma.$transaction(..., { maxWait: 5000, timeout: 10000 })` | [`prisma-unit-of-work.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/infrastructure/database/prisma-unit-of-work.ts) |
| `IUnitOfWork.acquireAdvisoryLock()` | `PrismaUnitOfWork.acquireAdvisoryLock(key1, key2, tx)` menggunakan `tx.client.$queryRaw` | [`prisma-unit-of-work.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/infrastructure/database/prisma-unit-of-work.ts) |

---

## 4. Penjelasan Lifecycle Transaksi

1. `PrismaUnitOfWork.execute(work)` memulai interactive transaction Prisma (`maxWait: 5000`, `timeout: 10000`) dan membangkitkan satu `PrismaTransactionContext(randomUUID(), txClient)` untuk seluruh callback.
2. `resolvePrismaClient(prisma, tx?)` mengembalikan `tx.client` bila `tx instanceof PrismaTransactionContext`, mengembalikan `prisma` hanya bila `tx === undefined`, dan melempar `InvalidTransactionContextException` jika `tx` bukan instance `PrismaTransactionContext` (tidak pernah fallback diam-diam ke global `PrismaService`).
3. Jika callback selesai tanpa error, Prisma melakukan `COMMIT`; jika error dilempar, Prisma melakukan `ROLLBACK` otomatis lalu error dilewatkan ke `mapPrismaDatabaseError`.

---

## 5. Penjelasan Mekanisme Advisory Lock

- `acquireAdvisoryLock(key1, key2, tx)` memvalidasi `tx instanceof PrismaTransactionContext` serta `Number.isInteger(key1)` & `Number.isInteger(key2)`.
- Mengeksekusi parameterized SQL via `$queryRaw` pada `tx.client` (bukan `$executeRaw` dan bukan global `PrismaService`):
  ```sql
  SELECT pg_advisory_xact_lock(${key1}::int4, ${key2}::int4)::text AS lock_acquired
  ```
  *(Catatan teknis: casting `::text` diperlukan agar Prisma `$queryRaw` dapat mendeserialisasi kolom hasil `pg_advisory_xact_lock` yang bertipe `void` di PostgreSQL.)*
- Lock dilepas otomatis oleh PostgreSQL saat transaksi `COMMIT` atau `ROLLBACK`. Menggunakan konstanta `RBAC_LOCK_NAMESPACE` (`1042`) dan `SUPER_ADMIN_MEMBERSHIP_LOCK_KEY` (`1`) pada pengujian.

---

## 6. Penanganan Error & Bukti Tidak Ada Automatic Retry

- `mapPrismaDatabaseError(error)` (`database-error.mapper.ts`):
  - `DomainException` dan `ApplicationException` dikembalikan apa adanya (tidak diubah menjadi error database).
  - SQLSTATE `40P01` / Prisma `P2034` dipetakan ke `InfrastructureTransientDatabaseException` dengan `cause` asli dipertahankan.
  - SQLSTATE `55P03` (`P2010` dengan `meta.code === '55P03'` atau driver code `55P03`) dipetakan ke `InfrastructureLockNotAvailableException` dengan `cause` asli dipertahankan.
- **Tidak ada automatic retry**: `PrismaUnitOfWork.execute()` tidak memiliki loop retry. Terbukti pada unit test `should map SQLSTATE 40P01/P2034 and 55P03 without retrying` (`transactionAttempts === 1`).

---

## 7. Hasil Test (`171 PASS / 0 FAIL across 61 suites`)

Perintah: `pnpm --filter @repo/api exec tsx --test test/infrastructure/*.test.ts test/application/*.test.ts test/domain/*.test.ts`
- **Total**: `171 tests, 61 suites, 171 pass, 0 fail` (`2670.66 ms`).
- **Stage 3B.2 (`prisma-transaction-foundation.test.ts`) — 5/5 PASS**:
  1. `PrismaTransactionContext` wrapping & larangan silent fallback (`InvalidTransactionContextException`).
  2. `PrismaUnitOfWork.execute()` mengirim `maxWait: 5000`, `timeout: 10000` dan satu context bersama.
  3. `acquireAdvisoryLock` memakai `tx.client.$queryRaw` parameterized SQL (tanpa global client atau `$executeRaw`).
  4. Mapping `40P01`/`P2034` & `55P03` dengan `cause` asli, pelestarian `DomainException`/`ApplicationException`, dan `transactionAttempts === 1` (tanpa retry).
  5. Eksekusi interactive transaction, `pg_advisory_xact_lock(1042, 1)`, `txid_current()` identik, dan rollback nyata terhadap PostgreSQL lokal `mso_recruitment`.
- **Existing Application, Core Ports & Domain Tests (termasuk AST Purity & Exact File Inventory)**: **166/166 PASS** (`0` AST violations).

---

## 8. Hasil Typecheck, Lint, dan Build

| Command | Result |
|---|---|
| `pnpm typecheck` | **Lolos** (exit code `0`, 7/7 workspace projects) |
| `pnpm lint` | **Lolos** (exit code `0`, 7/7 workspace projects, tanpa warning/error) |
| `pnpm --filter @repo/api build` | **Lolos** (exit code `0`, `nest build`) |

---

## 9. Hasil Pemeriksaan `git diff`

- Direktori workspace saat ini bukan merupakan Git working tree (`git status` & `git diff --stat` mengembalikan `fatal: not a git repository (or any of the parent directories): .git`).
- Secara manual terverifikasi tidak ada perubahan pada file di `apps/api/src/common/domain/`, `apps/api/src/application/ports/`, `apps/api/src/modules/*/domain/`, `apps/api/src/modules/*/application/`, maupun `apps/api/prisma/`.

---

## 10. Known Limitations & Pekerjaan yang Belum Dilakukan

1. Uji konkurensi multi-koneksi PostgreSQL dengan barrier synchronization (advisory lock contention, `FOR UPDATE`, `FOR SHARE`, concurrent `P2002`, last Super Admin write skew) belum dijalankan pada tahap ini dan akan dilaksanakan pada **Stage 3B.5** bersama repository adapters.
2. Repository adapters (`PrismaUserRepository`, `PrismaRoleRepository`, `PrismaPermissionRepository`, `PrismaBusinessAuditLogRepository`, `PrismaSecurityEventLogRepository`) belum dibuat (menunggu persetujuan **Stage 3B.3**).
