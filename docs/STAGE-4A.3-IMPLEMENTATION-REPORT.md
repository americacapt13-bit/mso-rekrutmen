# STAGE 4A.3 — IMPLEMENTATION REPORT
## Migration, Domain & Shared Types

**Project:** Recruitment Management System (RMS)  
**Repository:** `mso-rekrutmen`  
**Stage:** `4A.3` — Migration, Domain & Shared Types  
**Baseline:** Stage 4A.2 Technical Design APPROVED & CLOSED; Stages 2.2, 3B, 3C.2, 3C.3, 3C.4, 3C.5 FROZEN  
**Date:** 2026-12-02  
**Status:** `STAGE 4A.3 IMPLEMENTATION COMPLETE — PENDING PO REVIEW`

---

## 1. Ringkasan Implementasi

Stage 4A.3 telah diimplementasikan sesuai desain final `docs/STAGE-4A.2-VACANCY-DEPARTMENT-TECHNICAL-DESIGN.md` tanpa melampaui scope (tidak ada Use Cases, Prisma Repository Adapters, maupun Controllers Stage 4A.4+):

1. **Forward Database Migration & Prisma Schema Alignment (Tanpa Eksekusi DB):**
   - Dibuat 1 forward migration baru (`20261202101500_align_vacancies_and_departments_constraints/migration.sql`) mengikuti tepat 11 langkah yang disetujui (explicit `BEGIN; ... COMMIT;`, drop `chk_job_vacancies_status` sebelum approved mapping slot, nol auto-mapping legacy, nol metadata penutupan sintetis, closure consistency R-01, dan `Department.code` CHECK constraint R-03).
   - `apps/api/prisma/schema.prisma` diselaraskan dengan kolom `closedAt`, `closedById`, relasi `"VacancyCloser"` (`ON DELETE RESTRICT`), dan index `@@index([closedById])`.
2. **Vacancy & Department Domain + Core Ports Alignment:**
   - Menghapus `date-range.vo.ts` dan export `DateRange` (OQ-4A2-01).
   - Menambahkan `DepartmentCode` VO (R-03) dan `Department` Entity (OQ-4A1-04, tanpa hard delete).
   - Memperbarui `VacancyLifecyclePolicy` ke lifecycle satu arah ketat `DRAFT → PUBLISHED → CLOSED → ARCHIVED`, menolak `PUBLISHED → DRAFT` (OQ-4A1-01) dan menolak re-publish `PUBLISHED → PUBLISHED` (OQ-4A2-04).
   - Menyelaraskan `JobVacancy` Entity dengan DB (`employmentType`, `workLocation`, `quota`, `requirements` wajib, `closedAt`, `closedById`, closure consistency R-01), menghapus `unpublish()`, dan menegakkan `updateDetails()` sesuai `OQ-4A2-03` (slug frozen setelah `PUBLISHED`) & `PO-EDIT-PUB` (`PUBLISHED` boleh diedit tanpa mengubah `status`/`publishedAt`, `CLOSED` & `ARCHIVED` tidak dapat diedit).
   - Memperbarui `IJobVacancyRepository` (menghapus raw `updateStatus` bypass) & `IDepartmentRepository` (menambahkan `findByIdForShare`, `findByIdForUpdate`, `findPaginated`, dan `tx?` per R-02).
3. **Shared Types Alignment:**
   - Memperbarui `VacancyStatuses` di `packages/shared-types/src/enums.ts` menjadi `['DRAFT', 'PUBLISHED', 'CLOSED', 'ARCHIVED']` (OQ-4A1-06) dan mem-build ulang `@repo/shared-types`.

---

## 2. Daftar File Baru, Diubah, dan Dihapus

| Status | File | Ringkasan |
| :--- | :--- | :--- |
| **Baru** | `apps/api/prisma/migrations/20261202101500_align_vacancies_and_departments_constraints/migration.sql` | 1 forward migration baru sesuai urutan 11 langkah §12.C. |
| **Diubah** | `apps/api/prisma/schema.prisma` | Penambahan `closedAt`, `closedById`, relasi `"VacancyCloser"` (`ON DELETE RESTRICT`), dan `@@index([closedById])`. |
| **Dihapus** | `apps/api/src/modules/vacancy/domain/value-objects/date-range.vo.ts` | Penghapusan `DateRange` VO sesuai OQ-4A2-01. |
| **Baru** | `apps/api/src/modules/vacancy/domain/value-objects/department-code.vo.ts` | `DepartmentCode` VO (2..20, `upper(trim)`, `^[A-Z0-9]+(?:[-_][A-Z0-9]+)*$`, R-03). |
| **Baru** | `apps/api/src/modules/vacancy/domain/entities/department.entity.ts` | `Department` Entity dengan `updateDetails()`, idempotent `activate()`/`deactivate()`, tanpa hard delete. |
| **Diubah** | `apps/api/src/modules/vacancy/domain/exceptions/vacancy.exceptions.ts` | Penambahan `InvalidVacancyInputException`, `InvalidDepartmentCodeException`, `InvalidDepartmentInputException`, `DepartmentInactiveException`. |
| **Diubah** | `apps/api/src/modules/vacancy/domain/policies/vacancy-lifecycle.policy.ts` | Lifecycle satu arah ketat; menolak `PUBLISHED → DRAFT` dan transisi same-status (`PUBLISHED → PUBLISHED`, dll.). |
| **Diubah** | `apps/api/src/modules/vacancy/domain/entities/job-vacancy.entity.ts` | Sinkronisasi field DB, validasi R-01, penghapusan `unpublish()`, aturan edit `PUBLISHED` + slug frozen. |
| **Diubah** | `apps/api/src/modules/vacancy/domain/index.ts` | Export `Department` & `DepartmentCode`; hapus export `date-range.vo`. |
| **Diubah** | `apps/api/src/application/ports/repositories/vacancy.repositories.ts` | Hapus raw `updateStatus`, tambah `findByIdForShare`/`findByIdForUpdate`/`findPaginated`/`tx?` pada `IDepartmentRepository` & filter `IJobVacancyRepository`. |
| **Diubah** | `packages/shared-types/src/enums.ts` | `VacancyStatuses` diperbarui ke `['DRAFT', 'PUBLISHED', 'CLOSED', 'ARCHIVED']`. |
| **Diubah** | `apps/api/test/domain/vacancy.domain.test.ts` | Unit tests lengkap Domain Vacancy, `@repo/shared-types`, dan validasi statis urutan SQL migration. |
| **Baru** | `apps/api/test/domain/department.domain.test.ts` | Unit tests `DepartmentCode` VO & `Department` Entity. |
| **Baru** | `docs/STAGE-4A.3-IMPLEMENTATION-REPORT.md` | Laporan implementasi Stage 4A.3. |

---

## 3. Penjelasan Migration & Urutan SQL

File `apps/api/prisma/migrations/20261202101500_align_vacancies_and_departments_constraints/migration.sql` menerapkan urutan persis 11 langkah §12.C:
1. **External Read-Only Preflight** (dijalankan terpisah sebelum eksekusi migration).
2. **`BEGIN;`** (batas transaksi eksplisit — F-03).
3. Validasi format kanonik `departments.code` (R-03).
4. `DROP CONSTRAINT IF EXISTS "chk_job_vacancies_status"` di dalam transaksi (sebelum slot mapping karena constraint lama belum mengizinkan `'PUBLISHED'`).
5. **Approved Legacy Status Mapping Slot** (kosong secara default; nol auto-mapping `OPEN → PUBLISHED` atau `PAUSED → CLOSED`).
6. **Canonical Status Validation** (`DRAFT`, `PUBLISHED`, `CLOSED`, `ARCHIVED`; `RAISE EXCEPTION` jika legacy status tersisa).
7. Penambahan `closed_at TIMESTAMPTZ(6)`, `closed_by_id UUID`, FK `users(id) ON DELETE RESTRICT`, dan index `job_vacancies_closed_by_id_idx`.
8. **Conditional Closure Backfill Slot** (kosong secara default; nol `NOW()`, `CURRENT_TIMESTAMP`, `updated_at`, atau `created_by_id`).
9. **Final Validation** (canonical status + closure consistency pasca-kolom).
10. Pemasangan `chk_job_vacancies_status`, `chk_job_vacancies_closure_consistency` (R-01), dan `chk_departments_code_format` (R-03).
11. **`COMMIT;`**

---

## 4. Hasil Preflight Read-Only (Tanpa Mengubah Database)

Query read-only (`SELECT` saja) pada `mso_recruitment` menghasilkan:
- `job_vacancies` status distribution: `[]` (**0 baris** — 0 `OPEN`, 0 `PAUSED`, 0 `CLOSED`, 0 `ARCHIVED`, 0 status lainnya).
- `departments` total count: **0 baris**.
- `departments` invalid `code` count: **0 baris**.

Tidak ada perubahan apa pun terhadap database.

---

## 5. Penanganan Status Legacy

- Tidak ada auto-mapping (`UPDATE "job_vacancies"`) di dalam `migration.sql`.
- Apabila migration ini kelak dijalankan pada environment yang memiliki `OPEN`, `PAUSED`, atau status non-kanonik lainnya tanpa approved mapping dari PO, Langkah 6 langsung melempar `RAISE EXCEPTION` dengan rincian distribusi per status dan PostgreSQL me-rollback seluruh transaksi termasuk `DROP CONSTRAINT` pada Langkah 4.
- Pada `packages/shared-types/src` dan `apps/api/src/modules/vacancy/domain`, verifikasi grep memastikan **0 referensi** kode ke `'OPEN'`, `'PAUSED'`, `DateRange` VO, maupun method `unpublish()`.

---

## 6. Perubahan Domain & Shared Types

- **Domain Purity:** Terverifikasi oleh AST audit (`domain-purity-ast.test.ts`): **45 file domain diaudit, 96 dependency nodes, 0 violations** (nol impor `@prisma/client`, `@nestjs/*`, atau Node built-ins).
- **Vacancy Domain:** Seluruh field DB (`employmentType`, `workLocation`, `quota`, `requirements`, `closedAt`, `closedById`), R-01 closure consistency, OQ-4A1-01 (one-way lifecycle), OQ-4A2-01 (hapus `DateRange`), OQ-4A2-03 (slug frozen pasca-`PUBLISHED`), OQ-4A2-04 (tolak re-publish tanpa mutasi timestamp), dan `PO-EDIT-PUB` (`PUBLISHED` boleh diedit tanpa ubah `status`/`publishedAt`) telah diimplementasikan dan teruji.
- **Department Domain:** `DepartmentCode` (R-03) dan `Department` Entity (OQ-4A1-04) terimplementasi dan teruji.
- **Shared Types:** `@repo/shared-types` hanya mengekspor `VacancyStatuses = ['DRAFT', 'PUBLISHED', 'CLOSED', 'ARCHIVED']`.

---

## 7. Hasil Pengujian & Verifikasi

### A. Pengujian & Tooling yang Benar-Benar Dijalankan

| Pemeriksaan | Command | Hasil | Exit Code |
| :--- | :--- | :--- | :---: |
| **`@repo/shared-types` Typecheck** | `pnpm run typecheck` (`packages/shared-types`) | **PASS** | `0` |
| **`@repo/shared-types` Lint** | `pnpm run lint` (`packages/shared-types`) | **PASS** | `0` |
| **`@repo/shared-types` Build** | `pnpm run build` (`packages/shared-types`) | **PASS** | `0` |
| **Prisma Schema Static Validation** | `npx prisma validate` (`apps/api`) | **PASS** (`schema.prisma is valid`) | `0` |
| **Vacancy & Department Domain + Shared Types + Migration Static Tests** | `npx tsx --test test/domain/vacancy.domain.test.ts test/domain/department.domain.test.ts` | **15 PASS**, 0 FAIL, 0 SKIP | `0` |
| **Domain Purity AST Audit** | `npx tsx --test test/domain/domain-purity-ast.test.ts` | **7/8 PASS (0 purity violations pada 45 file)**; 1 legacy file-count snapshot (`Expected 44, found 45`) — test frozen tidak diubah | `1` *(expected legacy count)* |
| **`apps/api` Typecheck** | `pnpm run typecheck` (`apps/api`) | **PASS** | `0` |
| **`apps/api` Lint** | `pnpm run lint` (`apps/api`) | **PASS** | `0` |
| **`apps/api` Build** | `pnpm run build` (`apps/api`) | **PASS** | `0` |

### B. Pengujian yang Belum Dapat Dijalankan pada Stage 4A.3
- **Eksekusi Migration & PostgreSQL Integration Tests (`chk_job_vacancies_status`, `chk_job_vacancies_closure_consistency`, `chk_departments_code_format`, `FOR SHARE` vs `FOR UPDATE`):** Belum dijalankan sesuai larangan eksplisit Stage 4A.3 (*"Jangan menjalankan migration terhadap database mana pun pada tahap ini"*). Akan dijalankan setelah PO menyetujui eksekusi migration pada tahap berikutnya.

---

## 8. Konfirmasi Layer Frozen Tidak Berubah

- **Tidak diubah:** Stage 2.2, Stage 3B, Stage 3C.2 (termasuk `GlobalExceptionFilter`, guards, cookie helpers), Stage 3C.3, Stage 3C.4, Stage 3C.5 (termasuk 41 canonical permissions & `PrismaMenuRepository`), seluruh file migration lama, `.env`, `package.json`/lockfile.

---

## 9. Risiko & Pekerjaan yang Masih Tertunda

1. **Eksekusi Migration ke PostgreSQL & `prisma generate`:** Menunggu izin eksplisit PO sebelum menjalankan `prisma migrate deploy` terhadap `mso_recruitment` dan regenerasi Prisma Client untuk tahap Infrastructure (Stage 4A.4/4A.5).
2. **Legacy File-Count Snapshot Tests (Frozen Technical Debt):** `test/domain/domain-purity-ast.test.ts` (hardcoded `44`, aktual `45` dengan 0 purity violations), `test/application/core-ports.test.ts`, dan `test/application/identity-access.application.test.ts` tidak diubah karena berstatus frozen.
3. **Stage 4A.4 s.d. 4A.8:** Department Repository/Use Cases/Controller, Vacancy Repository/Use Cases/Controllers, dan PostgreSQL HTTP E2E belum dimulai.

---

## 10. Konfirmasi Mutlak

- **Tidak ada migration yang dijalankan terhadap database mana pun.**
- **Tidak ada perubahan data di database.**
- **Tidak ada operasi `git commit` maupun `git push`.**
- **Stage 4A.4 belum dimulai.**

**STOP — Menunggu review dan persetujuan eksplisit Product Owner sebelum melanjutkan ke tahap berikutnya.**
