# Phase 1.4-C Stage 2.2 — Tahap 1: Transaction-Safe Test Foundation Report

**Project:** Recruitment Management System (RMS)  
**Repository:** `mso-rektrutmen`  
**Phase:** 1.4-C — Stage 2.2 / Tahap 1 (Transaction-Safe Test Foundation)  
**Tanggal:** 17 November 2026  
**Status:** **COMPLETED — WAITING FOR PROJECT OWNER REVIEW**  

---

## 1. Files Changed

1. [`apps/api/test/application/identity-access.application.test.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/test/application/identity-access.application.test.ts) — Pembaruan `FakeUnitOfWork` dan `FakeRoleRepository` dengan transaction-aware staging, *deep cloning* untuk isolasi `Role` & `Permission` aggregates, serta penambahan test commit, rollback, no-op, dan transactional `save(role, tx)`.
2. [`docs/reports/PHASE-1.4-C-STAGE-2.2-STAGE-1-TEST-FOUNDATION-REPORT.md`](file:///d:/laragon/www/mso-rektrutmen/docs/reports/PHASE-1.4-C-STAGE-2.2-STAGE-1-TEST-FOUNDATION-REPORT.md) — Laporan pelaksanaan Tahap 1 beserta koreksi review Project Owner.

*(Tidak ada perubahan pada 12 Stage 2.2 Use Cases, Core Ports, Domain Layer, Stage 2.1 production use cases, Prisma adapter, schema, migration, seed, database, dependencies, maupun Git.)*

---

## 2. Transaction Staging & Deep Isolation Implementation

- **`FakeTxContext` & `FakeUnitOfWork`** (`identity-access.application.test.ts:51-86`):
  - `FakeTxContext` membawa `stagedData: Map<symbol, unknown>` bersama `commitCallbacks: Array<() => void>` (tetap mempertahankan kompatibilitas penuh dengan `FakeUserSessionRepository` pada Stage 2.1).
  - Pada commit sukses, seluruh `commitCallbacks` dieksekusi dan `stagedData` dibersihkan; pada rollback (exception), keduanya dibuang tanpa mengubah state persisten.
- **`FakeRoleRepository` — Deep Isolation of Mutable Role Aggregates** (`identity-access.application.test.ts:243-432`):
  - Menambahkan helper `clonePermission(p)` dan `cloneRole(role)` yang merekonstruksi `Role` dan `Permission` melalui constructor resmi Domain Layer (tanpa melemahkan atau melewati domain invariants, menjaga seluruh properti: `id`, `name`, `slug`, `description`, `isSystem`, `isActive`, `permissions`, `createdAt`, `updatedAt`).
  - `getState(tx)` melakukan *deep snapshot clone* atas `roles`, `userRoles`, dan `rolePermissions` saat pertama kali diakses di dalam transaksi, dan saat commit menerapkan hasil clone tersebut ke persistent maps.
  - Seluruh method baca (`findById`, `findByIdForUpdate`, `findBySlug`, `findBySlugForShare`, `findBySlugsForShare`, `findAll`, `findPaginated`, `findActiveRolesByUserId`, `findRolesByUserId`) dan `save(role, tx)` mengembalikan/menyimpan hasil `cloneRole(...)` sehingga mutasi in-memory seperti `role.deactivate()`, `role.updateDetails()`, atau `role.updatePermissions()` di dalam transaksi **tidak pernah** membocorkan perubahan ke state persisten sebelum commit.

---

## 3. Actual Test Scenarios Implemented

1. **Commit & Intra-Transaction Isolation** (`should verify FakeRoleRepository supports GAP-03..GAP-12 semantics cleanly`):
   - Memverifikasi `syncRolePermissions('role-a', ['perm-1', 'perm-2'], tx)` belum muncul di state persisten sebelum commit dan tersimpan setelah `uow.execute()` selesai.
   - Memverifikasi `findRolesByUserId('u-active', tx)` dan `revokeUserRole('u-active', 'role-c', tx)` bekerja atas staged state intra-transaksi dan tersimpan setelah commit.
2. **Transaction Rollback Integrity** (`should discard staged FakeRoleRepository mutations on rollback`):
   - Menjalankan `syncRolePermissions`, `assignUserRoles`, `revokeUserRole`, dan `delete` di dalam `uow.execute(tx)` lalu melempar error di tengah transaksi.
   - Memastikan `uow.rolledBackCount === 1` dan seluruh state persisten (`rolePermissions`, `userRoles`, `roles`) tetap seperti sebelum transaksi.
3. **Idempotent No-Op Behavior** (`should handle revokeUserRole no-op cleanly without altering persistent state`):
   - Memanggil `revokeUserRole('user-1', 'non-existent-role', tx)` dan memverifikasi return `false` serta state `userRoles` tetap utuh.
4. **Deep Isolation of Mutable Role Aggregates** (`should deeply isolate mutable Role aggregates across pre-commit, rollback, and commit`):
   - Memuat `Role` melalui `findByIdForUpdate('role-custom', tx)`, memanggil `updateDetails()`, `deactivate()`, dan `updatePermissions()`, lalu `save(loaded, tx)`:
     - Memverifikasi state persisten tidak berubah sebelum commit.
     - Pada rollback, memverifikasi seluruh properti `Role` persisten (`name`, `description`, `isActive`, `permissionKeys`) tetap asli.
     - Pada commit sukses, memverifikasi perubahan tersimpan ke state persisten.
5. **Explicit Transactional `save(role, tx)`** (`should support explicit transactional save(newRole, tx) on rollback and commit`):
   - Menyimpan `Role` baru di dalam transaksi yang di-rollback dan memverifikasi `findById` & `findBySlug` tetap `null` setelah rollback.
   - Menyimpan `Role` baru di dalam transaksi sukses, memverifikasi belum muncul di persistent map sebelum commit, dan memverifikasi tersimpan setelah commit.

---

## 4. Validation Results

| Check | Command | Result |
|---|---|---|
| **Application, Core Ports & Domain Tests** | `pnpm --filter @repo/api exec tsx --test test/application/*.test.ts test/domain/*.test.ts` | **116 PASS / 0 FAIL across 44 suites** (`1290.56 ms`) |
| **AST Purity & File Inventory** | Termasuk dalam `core-ports.test.ts` & `identity-access.application.test.ts` | **0 pelanggaran** (24 port files, 31 application files) |
| **TypeScript Typecheck** | `pnpm typecheck` | **Lolos** (exit code `0`, 7/7 workspace projects) |
| **ESLint** | `pnpm lint` | **Lolos** (exit code `0`, 7/7 workspace projects) |
| **API Build** | `pnpm --filter @repo/api build` | **Lolos** (exit code `0`, `nest build`) |

---

## 5. Remaining Limitations

1. **Concurrency Simulation**: `FakeUnitOfWork` dan `FakeRoleRepository` bersifat in-memory single-process sehingga tidak mensimulasikan blocking antar transaksi paralel `FOR UPDATE` / `FOR SHARE` seperti PostgreSQL nyata; pengujian lock ordering pada tahap use case akan memverifikasi urutan pemanggilan lock (`acquireAdvisoryLock`, `findByIdForUpdate`, `findBySlugsForShare`).
2. **Test File Separation**: Untuk implementasi 12 use case Stage 2.2 nanti, test suite khusus (`apps/api/test/application/access-management.application.test.ts`) disarankan berbagi atau mengekstrak utilitas fake transaction-safe yang sama agar tetap modular.
