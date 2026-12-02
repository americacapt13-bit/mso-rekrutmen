# STAGE 4A.4 — IMPLEMENTATION REPORT
## Department End-to-End Foundation

**Project:** Recruitment Management System (RMS)  
**Repository:** `mso-rekrutmen`  
**Stage:** `4A.4` — Department End-to-End Foundation  
**Baseline:** Stage 4A.3 Migration Executed & Verified; Stages 2.2, 3B, 3C.2, 3C.3, 3C.4, 3C.5 FROZEN  
**Date:** 2026-12-02  
**Status:** `STAGE 4A.4 — IMPLEMENTATION COMPLETE, PENDING PO REVIEW`

---

## 1. Ringkasan Implementasi

Stage 4A.4 telah mengimplementasikan **Department Management end-to-end** (Infrastructure Adapter + DI Wiring + 6 Application Use Cases + Presentation Controller, Zod DTOs, No-Store Middleware + `VacancyModule` registration di `AppModule`) sesuai desain teknis Stage 4A.2 tanpa memulai Vacancy Infrastructure/Application/HTTP (Stage 4A.5+).

Seluruh pengujian — Application Unit Tests, PostgreSQL Repository Integration Tests, real PostgreSQL Concurrency Locking Tests (`FOR SHARE` vs `FOR UPDATE`), PostgreSQL-backed HTTP E2E Tests untuk seluruh 6 endpoint, Typecheck, ESLint, dan Production Build — lulus 100% dengan kebersihan database terverifikasi.

---

## 2. Daftar File Baru, Diubah, dan Dihapus

| Status | File | Ringkasan |
| :--- | :--- | :--- |
| **Diubah** | `apps/api/src/infrastructure/di/port.tokens.ts` | Menambahkan `DEPARTMENT_REPOSITORY_PORT = Symbol.for('IDepartmentRepository')`. |
| **Baru** | `apps/api/src/infrastructure/repositories/prisma-department.repository.ts` | Implementasi penuh `IDepartmentRepository` (7 method termasuk `FOR SHARE`, `FOR UPDATE`, `findPaginated`, dan mapping P2002 spesifik `DUPLICATE_DEPARTMENT_CODE`). |
| **Diubah** | `apps/api/src/infrastructure/repositories/index.ts` | Export `prisma-department.repository`. |
| **Diubah** | `apps/api/src/infrastructure/persistence/persistence.module.ts` | Registrasi & export `PrismaDepartmentRepository` + `DEPARTMENT_REPOSITORY_PORT` via `useExisting`. |
| **Baru** | `apps/api/src/modules/vacancy/application/dtos/department.dtos.ts` | Command/Query/Response DTOs + mapper `departmentFromRecord`, `departmentToRecord`, `departmentToDto`. |
| **Baru** | `apps/api/src/modules/vacancy/application/use-cases/department/create-department.use-case.ts` | `CreateDepartmentUseCase`. |
| **Baru** | `apps/api/src/modules/vacancy/application/use-cases/department/get-department-detail.use-case.ts` | `GetDepartmentDetailUseCase`. |
| **Baru** | `apps/api/src/modules/vacancy/application/use-cases/department/list-departments.use-case.ts` | `ListDepartmentsUseCase`. |
| **Baru** | `apps/api/src/modules/vacancy/application/use-cases/department/update-department.use-case.ts` | `UpdateDepartmentUseCase`. |
| **Baru** | `apps/api/src/modules/vacancy/application/use-cases/department/activate-department.use-case.ts` | `ActivateDepartmentUseCase`. |
| **Baru** | `apps/api/src/modules/vacancy/application/use-cases/department/deactivate-department.use-case.ts` | `DeactivateDepartmentUseCase`. |
| **Baru** | `apps/api/src/modules/vacancy/application/index.ts` | Barrel export Application Layer modul Vacancy (Department Use Cases & DTOs). |
| **Baru** | `apps/api/src/modules/vacancy/presentation/dtos/department.http-dto.ts` | Zod `.strict()` schemas untuk params, query, dan request body seluruh 6 endpoint. |
| **Baru** | `apps/api/src/modules/vacancy/presentation/middleware/vacancy-no-store.middleware.ts` | `VacancyNoStoreMiddleware` (`Cache-Control: no-store`, `Pragma: no-cache`). |
| **Baru** | `apps/api/src/modules/vacancy/presentation/controllers/departments.controller.ts` | `DepartmentsController` (6 endpoint `/api/v1/departments*`). |
| **Baru** | `apps/api/src/modules/vacancy/presentation/index.ts` | Barrel export Presentation Layer. |
| **Baru** | `apps/api/src/modules/vacancy/vacancy.module.ts` | `VacancyModule` dengan factory providers & konfigurasi `VacancyNoStoreMiddleware`. |
| **Diubah** | `apps/api/src/app.module.ts` | Registrasi `VacancyModule` pada `AppModule`. |
| **Baru** | `apps/api/test/application/department.application.test.ts` | Unit tests 6 Department Use Cases. |
| **Baru** | `apps/api/test/infrastructure/prisma-department.repository.test.ts` | PostgreSQL repository integration & real concurrency locking tests (`FOR SHARE` vs `FOR UPDATE`). |
| **Baru** | `apps/api/test/e2e/department-postgresql.e2e.test.ts` | PostgreSQL-backed HTTP E2E tests untuk seluruh 6 endpoint. |
| **Baru** | `docs/STAGE-4A.4-IMPLEMENTATION-REPORT.md` | Laporan implementasi Stage 4A.4. |

*(File dihapus: 0.)*

---

## 3. Penjelasan Repository & Locking

`PrismaDepartmentRepository` mengimplementasikan seluruh 7 method `IDepartmentRepository` menggunakan `resolvePrismaClient(this.prisma, tx)` dan `mapPrismaDatabaseError(error)`:
- **`findByIdForShare(id, tx?)`:** Parameterized `Prisma.sql` `SELECT ... FROM departments WHERE id = ${id}::uuid FOR SHARE` (persiapan R-02 untuk operasi Vacancy pada Stage 4A.5+).
- **`findByIdForUpdate(id, tx?)`:** Parameterized `Prisma.sql` `SELECT ... FROM departments WHERE id = ${id}::uuid FOR UPDATE` (digunakan oleh `UpdateDepartment`, `ActivateDepartment`, dan `DeactivateDepartment`).
- **`findByCode(code, tx?)`:** Normalisasi `code.trim().toUpperCase()` sebelum `findUnique`.
- **`findPaginated(params, tx?)`:** Filter `includeInactive`, pencarian case-insensitive pada `name` atau `code`, pagination `skip`/`take`, ordering deterministik `name ASC, id ASC`, dan `count`.
- **`save(dept, tx?)`:** `upsert` by `id`; memetakan Prisma `P2002` **khusus** pada target `code`/`departments_code_key` menjadi `DuplicateResourceException('DUPLICATE_DEPARTMENT_CODE', ...)`.

---

## 4. Penjelasan Enam Use Cases

1. **`CreateDepartmentUseCase` (`departments.manage`):** Validasi & normalisasi `DepartmentCode`, cek duplicate code di dalam `IUnitOfWork.execute(tx)`, `save`, dan `DEPARTMENT_CREATED` audit log atomik.
2. **`GetDepartmentDetailUseCase` (`departments.read`):** Read-only `findById`, melempar `EntityNotFoundException('Department', id)` bila tidak ditemukan.
3. **`ListDepartmentsUseCase` (`departments.read`):** Pagination bounds clamping (`page >= 1`, `limit 1..100`) dan delegasi ke `findPaginated`.
4. **`UpdateDepartmentUseCase` (`departments.manage`):** `findByIdForUpdate` di dalam `tx`, cek duplicate code bila code berubah, delegasi ke `Department.updateDetails()`, skip write & audit bila no-op, atau simpan + `DEPARTMENT_UPDATED`.
5. **`ActivateDepartmentUseCase` (`departments.manage`):** `findByIdForUpdate` di dalam `tx`, idempotent no-op bila sudah aktif, atau simpan + `DEPARTMENT_ACTIVATED`.
6. **`DeactivateDepartmentUseCase` (`departments.manage`):** `findByIdForUpdate` di dalam `tx` (R-02), idempotent no-op bila sudah nonaktif, atau simpan + `DEPARTMENT_DEACTIVATED` (dengan `reason`). Tanpa hard delete; histori Vacancy tetap utuh.

---

## 5. Penjelasan Enam HTTP Endpoints (`/api/v1/departments`)

| Method | Endpoint | Permission | Status | Middleware |
| :--- | :--- | :--- | :---: | :--- |
| `GET` | `/api/v1/departments` | `departments.read` | `200 OK` | `VacancyNoStoreMiddleware` |
| `GET` | `/api/v1/departments/:departmentId` | `departments.read` | `200 OK` | `VacancyNoStoreMiddleware` |
| `POST` | `/api/v1/departments` | `departments.manage` | `201 Created` | `VacancyNoStoreMiddleware` |
| `PATCH` | `/api/v1/departments/:departmentId` | `departments.manage` | `200 OK` | `VacancyNoStoreMiddleware` |
| `POST` | `/api/v1/departments/:departmentId/activate` | `departments.manage` | `200 OK` | `VacancyNoStoreMiddleware` |
| `POST` | `/api/v1/departments/:departmentId/deactivate` | `departments.manage` | `200 OK` | `VacancyNoStoreMiddleware` |

Seluruh schema menggunakan Zod `.strict()` + `ZodValidationPipe`, `@RequestMetadata()`, dan `ApiResponseHelper.ok` / `created` / `paginated`.

---

## 6. Authorization & Audit Logging

- **Defense-in-Depth:** Controller mendeklarasikan `@RequirePermissions('departments.read' | 'departments.manage')` dan setiap Use Case memverifikasi `command.actor.effectivePermissions.includes(...)` → `PermissionDeniedException`.
- **Atomic Business Audit Logging:** `DEPARTMENT_CREATED`, `DEPARTMENT_UPDATED`, `DEPARTMENT_ACTIVATED`, dan `DEPARTMENT_DEACTIVATED` dicatat via `IBusinessAuditLogRepository.append(..., tx)` di dalam transaksi `IUnitOfWork.execute(tx)` yang sama. Kegagalan audit otomatis me-rollback perubahan Department.

---

## 7–11. Hasil Aktual Pengujian, Concurrency, HTTP E2E, Typecheck, Lint & Build

Seluruh pemeriksaan berikut **benar-benar dijalankan** dari `d:\laragon\www\mso-rektrutmen\apps\api`:

| Kategori | Command | PASS | FAIL | SKIP | Exit Code |
| :--- | :--- | :---: | :---: | :---: | :---: |
| **Application Unit Tests (6 Use Cases)** | `npx tsx --test test/application/department.application.test.ts` | **4** | 0 | 0 | `0` |
| **Domain Unit Tests (Department + Vacancy)** | `npx tsx --test test/domain/department.domain.test.ts test/domain/vacancy.domain.test.ts` | **16** | 0 | 0 | `0` |
| **PostgreSQL Repository & Real Concurrency Tests** | `npx tsx --test test/infrastructure/prisma-department.repository.test.ts` | **2** | 0 | 0 | `0` |
| **PostgreSQL-Backed HTTP E2E (6 Endpoints)** | `npx tsx --test test/e2e/department-postgresql.e2e.test.ts` | **1** | 0 | 0 | `0` |
| **Domain Purity AST Audit** | `npx tsx --test test/domain/domain-purity-ast.test.ts` | **7** *(0 violations pada 45 file)* | **1** *(legacy snapshot 44 vs 45)* | 0 | `1` *(expected frozen snapshot)* |
| **TypeScript Typecheck** | `pnpm run typecheck` (`tsc --noEmit`) | **PASS** | — | — | `0` |
| **ESLint** | `pnpm run lint` (`eslint "src/**/*.ts"`) | **PASS** | — | — | `0` |
| **API Production Build** | `pnpm run build` (`nest build`) | **PASS** | — | — | `0` |

### Bukti Concurrency Test PostgreSQL Nyata (Section 4.C)
- **Skenario 1 (`FOR SHARE` memblokir `FOR UPDATE`):** Tx A memegang `findByIdForShare(dept.id, txA)`; Tx B memanggil `findByIdForUpdate(dept.id, txB)` paralel dan terverifikasi menunggu row lock pada `pg_stat_activity` (`wait_event_type = 'Lock'`, `wait_event IN ('transactionid', 'tuple')`) hingga Tx A commit. Urutan eksekusi terverifikasi: `['txA:acquired_share', 'txA:committing', 'txB:acquired_update']`.
- **Skenario 2 (`FOR UPDATE` memblokir `FOR SHARE`):** Tx C memegang `findByIdForUpdate(dept.id, txC)` dan menonaktifkan Department (`isActive = false`); Tx D memanggil `findByIdForShare(dept.id, txD)` dan terverifikasi menunggu hingga Tx C commit, lalu langsung membaca `isActive === false`.

---

## 12. Domain Purity Audit

`domain-purity-ast.test.ts` mengaudit **45 file domain** (96 dependency nodes) dengan **0 violations**. Tidak ada impor Prisma, NestJS, atau Node built-ins di Domain Layer.

---

## 13. Database Safety & Cleanup Evidence

- Target database diverifikasi eksplisit sebelum test via `verifyTargetDatabase(prisma)` (`mso_recruitment`, `public`, local host, port `5432`).
- Seluruh fixture test menggunakan ID unik dan dibersihkan secara eksplisit via `after()` tanpa `TRUNCATE`, reset DB, atau delete massal.
- **Jumlah Record Setelah Seluruh Test Selesai (`POST_TEST_COUNTS`):**
  - `users=0`, `user_sessions=0`, `user_roles=0`, **`roles=5` (5 system roles utuh)**, `permissions=0`, `role_permissions=0`, `departments=0`, `job_vacancies=0`, `business_audit_logs=0`, `security_event_logs=0`.

---

## 14. Frozen Layer Compliance

- **Tidak diubah:** Stage 2.2, Stage 3B, Stage 3C.2 (termasuk `GlobalExceptionFilter`, guards, cookie helpers), Stage 3C.3, Stage 3C.4, Stage 3C.5 (termasuk 41 canonical permissions), migrasi lama, `.env`, dan `package.json`/lockfile.

---

## 15. Known Issues & Technical Debt

- Legacy hardcoded file-count snapshot tests (`test/domain/domain-purity-ast.test.ts` `44 vs 45`, `test/application/core-ports.test.ts`, `test/application/identity-access.application.test.ts`) berstatus frozen dan tidak dimodifikasi; **0 purity violations** terverifikasi.

---

## 16–17. Konfirmasi Mutlak

- **Tidak ada operasi `git commit` maupun `git push`.**
- **Stage 4A.5+ (Vacancy Repository, Vacancy Use Cases, Vacancy Controllers, Public Vacancy API, Frontend) belum dimulai.**

**Status Akhir:** `STAGE 4A.4 — IMPLEMENTATION COMPLETE, PENDING PO REVIEW`

**STOP** — Menunggu review dan persetujuan eksplisit Product Owner sebelum memulai Stage 4A.5.
