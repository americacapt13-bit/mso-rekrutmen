# Stage 3B.2 — Audit Fixes Report

**Project:** Recruitment Management System (RMS)  
**Repository:** `mso-rektrutmen`  
**Phase:** 1.4-C — Stage 3B.2 (Audit Fixes)  
**Tanggal:** 19 November 2026  
**Status:** **COMPLETED — WAITING FOR PROJECT OWNER REVIEW**  

---

## 1. Files Changed

1. [`apps/api/src/infrastructure/database/database.exceptions.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/infrastructure/database/database.exceptions.ts) — Pembaruan `InfrastructureTransientDatabaseException` (`sqlState: string | null`, `sourceCode: string`, `cause?: unknown`).
2. [`apps/api/src/infrastructure/database/database-error.mapper.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/infrastructure/database/database-error.mapper.ts) — Pemetaan terpisah dan akurat antara PostgreSQL `40P01`, Prisma `P2034`, dan PostgreSQL `55P03`.
3. [`apps/api/src/infrastructure/database/prisma-unit-of-work.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/infrastructure/database/prisma-unit-of-work.ts) — Validasi integer finite signed 32-bit (`-2147483648` s.d. `2147483647`) pada `acquireAdvisoryLock(key1, key2, tx)`.
4. [`apps/api/test/infrastructure/prisma-transaction-foundation.test.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/test/infrastructure/prisma-transaction-foundation.test.ts) — Pembaruan test pemetaan `P2034` vs `40P01` vs `55P03` serta test baru validasi rentang signed 32-bit advisory lock.
5. [`docs/reports/STAGE-3B.2-AUDIT-FIXES-REPORT.md`](file:///d:/laragon/www/mso-rektrutmen/docs/reports/STAGE-3B.2-AUDIT-FIXES-REPORT.md) — Laporan perbaikan audit ini.

---

## 2. Rincian Perbaikan

### Fix 1 — Akurasi Pemetaan Prisma `P2034`
- `Prisma.PrismaClientKnownRequestError` dengan `code === 'P2034'` (tanpa `meta.code` SQLSTATE mentah) kini dipetakan ke `InfrastructureTransientDatabaseException` dengan **`sqlState: null`** dan **`sourceCode: 'P2034'`** (tidak otomatis menetapkan `sqlState: '40P01'`), sambil tetap mempertahankan original error sebagai `cause`.
- PostgreSQL SQLSTATE `40P01` (`meta.code === '40P01'` atau driver error `code === '40P01'`) tetap dipetakan ke `InfrastructureTransientDatabaseException` dengan `sqlState: '40P01'` dan `sourceCode: '40P01'`.
- PostgreSQL SQLSTATE `55P03` tetap dipetakan ke `InfrastructureLockNotAvailableException` dengan `sqlState: '55P03'` dan `cause` asli.
- Tidak ada automatic retry; `DomainException` dan `ApplicationException` tetap tidak diubah.

### Fix 2 — Validasi Rentang Advisory Lock Signed 32-bit
- Menambahkan konstanta `INT32_MIN = -2147483648`, `INT32_MAX = 2147483647`, serta helper `assertValidInt32(value, label)` pada `prisma-unit-of-work.ts`.
- `acquireAdvisoryLock(key1, key2, tx)` memvalidasi sebelum `$queryRaw` bahwa `key1` dan `key2` bertipe `number`, finite (`Number.isFinite`), integer (`Number.isInteger`), dan berada pada rentang `-2147483648 <= value <= 2147483647`.
- Input di luar syarat tersebut langsung melempar `InvalidTransactionContextException` sebelum query database dijalankan.
- Query tetap menggunakan parameterized `$queryRaw` pada `tx.client` yang aktif.

---

## 3. Test Baru & Hasil Validasi

| Pemeriksaan | Perintah | Hasil |
|---|---|---|
| **Infrastructure, Application & Domain Tests** | `pnpm --filter @repo/api exec tsx --test test/infrastructure/*.test.ts test/application/*.test.ts test/domain/*.test.ts` | **172 PASS / 0 FAIL across 61 suites** (`3155.25 ms`) |
| **Test Baru Stage 3B.2 Fixes** | `prisma-transaction-foundation.test.ts` (6/6 PASS) | Memverifikasi perbedaan `P2034` (`sqlState: null, sourceCode: 'P2034'`), `40P01`, `55P03`, batas valid `-2147483648`/`2147483647`, dan penolakan `-2147483649`, `2147483648`, `1.5`, `NaN`, `Infinity`, `-Infinity` sebelum `$queryRaw` dipanggil (`queryCallCount === 1`). |
| **TypeScript Typecheck** | `pnpm typecheck` | **Lolos** (exit code `0`, 7/7 workspace projects) |
| **API Build** | `pnpm --filter @repo/api build` | **Lolos** (exit code `0`, `nest build`) |
| **ESLint** | `pnpm lint` | **Lolos** (exit code `0`, 7/7 workspace projects) |

---

## 4. Konfirmasi Kepatuhan Batasan

- **Frozen Layers Unchanged**: Domain Layer, Core Ports, serta Application Use Cases Stage 2.1 dan Stage 2.2 tidak diubah.
- **Scope**: Tidak ada repository adapter, tidak ada perubahan Prisma schema/migration, dan tidak ada langkah Stage 3B.3 yang dimulai.
