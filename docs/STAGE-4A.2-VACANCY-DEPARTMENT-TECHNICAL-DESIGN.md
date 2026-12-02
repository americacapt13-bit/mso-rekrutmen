# STAGE 4A.2 — VACANCY & DEPARTMENT TECHNICAL DESIGN (REVISED)

**Project:** Recruitment Management System (RMS)  
**Repository:** `mso-rekrutmen`  
**Architecture:** NestJS 10 + TypeScript + Prisma 6 + PostgreSQL + pnpm Monorepo (Clean Architecture / Lightweight DDD)  
**Stage:** `4A.2` — Technical Design (Revised per Final PO Decisions)  
**Mode:** STRICT DOCUMENT-ONLY / READ-ONLY (Zero Code / Schema / DB Changes)  
**Status:** `STAGE 4A.2 DOCUMENT REVISION COMPLETE — PENDING FINAL PO REVIEW`  
**Baseline:** Stage 3C.5-D APPROVED & CLOSED; Stage 4A.1 Audit & PO Decisions APPROVED; Stage 4A.2 PO Decisions (`OQ-4A2-01..04`, `R-01..04`) APPROVED  
**Date:** 2026-11-24  

---

## 1. Executive Summary

Dokumen ini adalah baseline desain teknis **revisi final** untuk implementasi **Department Management** dan **Vacancy Management** (Internal + Public Read-Only) pada backend `apps/api`, yang telah menyatukan seluruh keputusan Product Owner dari Stage 4A.1 (`OQ-4A1-01` s.d. `OQ-4A1-06`) serta revisi final Stage 4A.2 (`OQ-4A2-01` s.d. `OQ-4A2-04` dan `R-01` s.d. `R-04`).

Desain ini:
1. Menyelaraskan **Database Schema**, **Domain Entity**, dan **`packages/shared-types`** pada 4 status resmi satu arah (`DRAFT → PUBLISHED → CLOSED → ARCHIVED`) melalui **1 forward migration baru** tanpa mengubah migrasi frozen. Migrasi tersebut juga menegakkan `chk_job_vacancies_closure_consistency` (R-01) dan `chk_departments_code_format` yang 1:1 identik dengan Domain `DepartmentCode` (R-03).
2. Membangun **Department Management** terlebih dahulu sebelum Vacancy HTTP API, lengkap dengan row-level locking (`FOR SHARE` pada operasi Vacancy yang bergantung pada Department aktif vs `FOR UPDATE` pada `DeactivateDepartment`, sesuai R-02).
3. Membangun **Vacancy Management** (7 Internal Use Cases + 2 Public Read-Only Use Cases) dengan:
   - Penghapusan penuh `DateRange` VO (OQ-4A2-01).
   - Vacancy `PUBLISHED` tetap dapat diedit tanpa approval/publish ulang, perubahan langsung tampil di halaman publik, dengan `slug` frozen, `published_at` & status tetap `PUBLISHED`, serta tercatat di business audit log (OQ-4A2-03 & Keputusan Edit `PUBLISHED`).
   - Penolakan publish ulang pada Vacancy yang sudah `PUBLISHED` dengan `InvalidVacancyTransitionException` / HTTP `400` (OQ-4A2-04, OQ-4A2-02).
   - Tetap menayangkan Vacancy `PUBLISHED` secara publik meskipun Department-nya sudah nonaktif (R-04).
   - Row-level locking `FOR UPDATE` (Close) vs `FOR SHARE` (persiapan Public Apply Stage 4B).
4. Mematuhi sepenuhnya frozen layers (**Stages 2.2, 3B, 3C.2, 3C.3, 3C.4, 3C.5**), termasuk **tidak mengubah `GlobalExceptionFilter`** (OQ-4A2-02) maupun katalog 41 canonical permissions.

---

## 2. Approved Product Owner Decisions

### 2.1 Approved PO Decisions — Stage 4A.1 (`OQ-4A1-01` s.d. `OQ-4A1-06`)

| ID | Keputusan Final Product Owner | Konsekuensi Teknis |
| :--- | :--- | :--- |
| **OQ-4A1-01** | **Unpublish Dihapus:** Lifecycle murni satu arah `DRAFT → PUBLISHED → CLOSED → ARCHIVED`. Tidak ada `unpublish()`, tidak ada `UnpublishVacancyUseCase`, tidak ada endpoint unpublish. Permission `vacancies.unpublish` tetap di katalog RBAC frozen namun tidak dipakai Stage 4A. | Hapus transisi `PUBLISHED → DRAFT` dari `VacancyLifecyclePolicy` & method `unpublish()` dari `JobVacancy` pada Stage 4A.3; perbarui `vacancy.domain.test.ts`. |
| **OQ-4A1-02** | **1 Forward Migration Baru:** Mengganti `chk_job_vacancies_status` ke `('DRAFT', 'PUBLISHED', 'CLOSED', 'ARCHIVED')`, menambah `closed_at TIMESTAMPTZ(6)` dan `closed_by_id UUID FK → users(id) ON DELETE RESTRICT`. Migrasi lama tidak diubah. | Dispesifikasikan lengkap bersama R-01 & R-03 pada Section 12. |
| **OQ-4A1-03** | **Sinkronisasi `JobVacancy` Entity ↔ DB:** Wajib merepresentasikan `employmentType` (`FULL_TIME \| PART_TIME \| CONTRACT \| INTERNSHIP`), `workLocation` (wajib), `quota` (nullable, `> 0`), `requirements` (wajib, non-empty), `closedAt`, `closedById`. | Penyesuaian `JobVacancyProps`, validasi konstruktor, dan `updateDetails()` pada Section 8. |
| **OQ-4A1-04** | **Department Dibangun Lebih Dahulu:** Scope penuh: `CreateDepartment`, `GetDepartmentDetail`, `ListDepartments`, `UpdateDepartment`, `ActivateDepartment`, `DeactivateDepartment`. Tanpa hard delete; `code` unik & uppercase trim; Vacancy hanya boleh memakai Department aktif. | Dispesifikasikan pada Sections 4–7. |
| **OQ-4A1-05** | **Public Vacancy Read API di Stage 4A:** `GET /api/v1/public/vacancies` dan `GET /api/v1/public/vacancies/:slug` (`@Public()`), read-only, hanya `PUBLISHED` dengan `published_at <= now` dan `now < closing_at` (exclusive deadline). Tidak ada Public Apply (Stage 4B). | Dispesifikasikan pada Sections 9–11 & 16. |
| **OQ-4A1-06** | **Shared Types Update (saat implementasi):** `packages/shared-types/src/enums.ts` `VacancyStatuses` diperbarui ke `['DRAFT', 'PUBLISHED', 'CLOSED', 'ARCHIVED']` pada Stage 4A.3. | Termasuk dalam rencana implementasi Stage 4A.3 (Section 18). |

### 2.2 Approved PO Decisions — Stage 4A.2 (`OQ-4A2-01` s.d. `OQ-4A2-04` & `R-01` s.d. `R-04`)

| ID | Keputusan Final Product Owner | Konsekuensi Teknis |
| :--- | :--- | :--- |
| **OQ-4A2-01** | **Hapus `DateRange`:** Hapus `date-range.vo.ts` dan export `DateRange` dari `vacancy/domain/index.ts`. | Nol ketergantungan desain pada `DateRange`; seluruh validasi tanggal & exclusive deadline terpusat pada `JobVacancy`. |
| **OQ-4A2-02** | **Pertahankan HTTP 400:** `InvalidVacancyTransitionException` dan `DepartmentInactiveException` tetap dipetakan ke HTTP `400 Bad Request` via fallback `DomainException`. | **`GlobalExceptionFilter` (Stage 3C.2 FROZEN) tidak dimodifikasi sama sekali.** |
| **OQ-4A2-03** | **Slug Frozen Setelah `PUBLISHED`:** `slug` hanya boleh diubah saat `DRAFT`; perubahan `slug` saat `PUBLISHED` ditolak dengan `InvalidVacancyTransitionException` (`400`), sedangkan field lain yang diizinkan tetap dapat diperbarui. | Ditegakkan di `JobVacancy.updateDetails()`, `UpdateVacancyUseCase`, HTTP contract, dan unit tests. |
| **OQ-4A2-04** | **Publish Ulang Ditolak:** Pemanggilan publish pada Vacancy yang sudah `PUBLISHED` wajib ditolak dengan `InvalidVacancyTransitionException` (`400`), bukan idempotent `200 OK`, tanpa mengubah `publishedAt`/`updatedAt` dan tanpa audit log baru. | Ditegakkan di `VacancyLifecyclePolicy`, `JobVacancy.publish()`, `PublishVacancyUseCase`, HTTP contract, dan tests. |
| **R-01** | **Closure Consistency CHECK Constraint:** `DRAFT`/`PUBLISHED` wajib `closed_at IS NULL AND closed_by_id IS NULL`; `CLOSED`/`ARCHIVED` wajib `closed_at IS NOT NULL AND closed_by_id IS NOT NULL`. | Ditegakkan 1:1 di forward migration SQL, Prisma schema, `JobVacancy` constructor/`close()`/`archive()`, preflight & post-migration verification, serta PG tests. |
| **R-02** | **Department Locking (`FOR SHARE` vs `FOR UPDATE`):** `IDepartmentRepository` menambah `findByIdForShare` & `findByIdForUpdate`. `CreateVacancy`, `UpdateVacancy` (jika department berubah), dan `PublishVacancy` memakai `FOR SHARE` lalu cek `isActive`; `DeactivateDepartment` memakai `FOR UPDATE`. | Mencegah race condition deaktivasi Department vs pembuatan/update/publish Vacancy menggunakan `IUnitOfWork` existing tanpa abstraksi lock baru; diuji pada PG concurrency tests. |
| **R-03** | **`DepartmentCode` CHECK Constraint 1:1:** DB CHECK constraint `chk_departments_code_format` diperbarui dalam forward migration baru agar menegakkan panjang `2..20`, `upper(trim(code))`, dan regex `^[A-Z0-9]+(?:[-_][A-Z0-9]+)*$`. | Domain `DepartmentCode` dan PostgreSQL tidak memiliki celah perbedaan format (zero drift). |
| **R-04** | **Vacancy Publik Saat Department Nonaktif:** Vacancy `PUBLISHED` tetap tampil pada public listing & public detail walaupun Department terkait sudah nonaktif. | Public query & `GetPublicVacancyDetailUseCase` dilarang memfilter `department.isActive = true`; Public DTO tidak mengekspos `department.isActive`; diuji pada Application & PG tests. |
| **PO-EDIT-PUB** | **Aturan Edit Vacancy `PUBLISHED`:** Vacancy `PUBLISHED` tetap boleh diedit dan perubahan yang tersimpan langsung tampil di halaman publik selama status masih `PUBLISHED`, tanpa approval atau publish ulang, tanpa mengubah `slug`, `published_at`, maupun `status`, dan tercatat pada business audit log. `CLOSED` dan `ARCHIVED` tidak dapat diedit (read-only). | Ditegakkan pada `JobVacancy.updateDetails()`, `UpdateVacancyUseCase`, tabel lifecycle §13.A, HTTP contract, audit logging, dan 12 skenario test pada §17. |

---

## 3. Existing Architecture Assessment

Konvensi aktual repository yang telah diverifikasi dan wajib diikuti tanpa membuat pola baru:

- **Domain Purity (`test/domain/domain-purity-ast.test.ts`):** File di `src/modules/*/domain/` dilarang keras mengimpor `@prisma/client`, `@nestjs/*`, atau infrastructure.
- **Core Ports (`src/application/ports/`):**
  - `PaginationParams` (`{ skip: number; take: number }`) & `PaginatedResult<T>` (`{ items: readonly T[]; totalCount: number }`).
  - `IUnitOfWork.execute<T>(fn: (tx: ITransactionContext) => Promise<T>): Promise<T>`.
  - `IBusinessAuditLogRepository.append(event: BusinessAuditLogEntry, tx?: ITransactionContext)`.
  - `IClockPort.now(): Date` dan `IIdGenerator.generateUuid(): string`.
  - `ActorContext` (`{ userId, sessionId, activeRoles, effectivePermissions }`).
- **Defense-in-Depth Authorization:** Controller mendeklarasikan `@RequirePermissions('...')` (ditegakkan `PermissionsGuard`), dan setiap internal Use Case tetap memverifikasi `command.actor.effectivePermissions.includes('...')` → melempar `PermissionDeniedException` bila gagal (pola Stage 2.2 & 3C.4-B).
- **Infrastructure (`src/infrastructure/`):**
  - Repository Prisma memakai `@Injectable()`, `resolvePrismaClient(this.prisma, tx)`, `mapPrismaDatabaseError(error)`, serta `Prisma.sql` parameterized `$queryRaw` untuk `FOR UPDATE` / `FOR SHARE` (pola `PrismaUserRepository`).
  - P2002 unique constraint violation dipetakan secara presisi ke `DuplicateResourceException` (cek `error.meta.target`).
  - DI tokens menggunakan `Symbol.for(...)` di `src/infrastructure/di/port.tokens.ts` dan diregistrasikan di `@Global() PersistenceModule`.
- **HTTP Presentation:**
  - Global prefix `/api/v1` (via `configureHttpApp`).
  - Validasi via `ZodValidationPipe` dengan schema `.strict()`.
  - Envelope respons via `ApiResponseHelper.ok`, `ApiResponseHelper.created`, `ApiResponseHelper.paginated`.
  - Metadata audit request via `@RequestMetadata() meta: RequestMetadataContext` (`ipAddress`, `userAgent`).
  - **`GlobalExceptionFilter` (Stage 3C.2 FROZEN — TIDAK DIUBAH per OQ-4A2-02):** `PermissionDeniedException` → `403`, `EntityNotFoundException` → `404`, `DuplicateResourceException` / `VacancyAlreadyClosedException` / `VacancyNotOpenForApplicationException` / `InfrastructureLockNotAvailableException` → `409`, `InvalidVacancyTransitionException` / `DepartmentInactiveException` / `DomainException` / `ApplicationException` lain → `400`, `InfrastructureTransientDatabaseException` → `503`.

---

## 4. Department Domain Design

Department berada di dalam bounded context `vacancy` (`apps/api/src/modules/vacancy/domain/`), selaras dengan `IDepartmentRepository` dan `DepartmentRecord` pada `src/application/ports/repositories/vacancy.repositories.ts`.

### A. Entity, Value Object & Exceptions
- **Entity `Department` (`entities/department.entity.ts`):** Ringan, mengenkapsulasi invariants `name`, `code`, `description`, `isActive`, serta transisi state `updateDetails()`, `activate()`, `deactivate()`.
- **Value Object `DepartmentCode` (`value-objects/department-code.vo.ts`):** Menegakkan aturan kanonik **identik 1:1** dengan `chk_departments_code_format` (R-03):
  - Normalisasi: `raw.trim().toUpperCase()`.
  - Panjang: `2..20` karakter (`char_length(code) BETWEEN 2 AND 20`).
  - Format: `^[A-Z0-9]+(?:[-_][A-Z0-9]+)*$` (tidak boleh ada leading separator, trailing separator, atau separator berulang seperti `--`, `__`, `-_`).
- **Domain Exceptions (di `exceptions/vacancy.exceptions.ts`):**
  - `InvalidDepartmentCodeException` (`INVALID_DEPARTMENT_CODE` → HTTP `400`).
  - `InvalidDepartmentInputException` (`INVALID_DEPARTMENT_INPUT` → HTTP `400`).
  - `DepartmentInactiveException` (`DEPARTMENT_INACTIVE` → HTTP `400` per OQ-4A2-02).

### B. `Department` Entity Invariants & Methods
- Properti: `id`, `name` (`1..100`, trimmed non-empty), `code: DepartmentCode`, `description: string | null`, `isActive: boolean`, `createdAt: Date`, `updatedAt: Date`.
- Methods:
  - `updateDetails(params: { name: string; code: DepartmentCode; description: string | null }, at: Date): boolean` — memvalidasi `name` non-empty (`<= 100`), mengembalikan `true` jika ada perubahan nyata (mendukung no-op detection).
  - `activate(at: Date): boolean` — idempotent; jika sudah `isActive === true` mengembalikan `false` (no-op); jika `false` mengubah ke `true`, update `updatedAt`, mengembalikan `true`.
  - `deactivate(at: Date): boolean` — idempotent; jika sudah `isActive === false` mengembalikan `false` (no-op); jika `true` mengubah ke `false`, update `updatedAt`, mengembalikan `true`.
  - **Tidak ada operasi hard delete.**

---

## 5. Department Application Design

Lokasi: `apps/api/src/modules/vacancy/application/` (`use-cases/department/` dan `dtos/department.dtos.ts`).

### A. Port Contract `IDepartmentRepository` (Final termasuk R-02)
Pada `src/application/ports/repositories/vacancy.repositories.ts`:
```ts
export interface DepartmentFilterParams extends PaginationParams {
  readonly includeInactive?: boolean;
  readonly search?: string;
}

export interface IDepartmentRepository {
  findById(id: string, tx?: ITransactionContext): Promise<DepartmentRecord | null>;
  findByIdForShare(
    id: string,
    tx?: ITransactionContext,
  ): Promise<DepartmentRecord | null>;
  findByIdForUpdate(
    id: string,
    tx?: ITransactionContext,
  ): Promise<DepartmentRecord | null>;
  findByCode(code: string, tx?: ITransactionContext): Promise<DepartmentRecord | null>;
  findAll(includeInactive?: boolean, tx?: ITransactionContext): Promise<DepartmentRecord[]>;
  findPaginated(
    params: DepartmentFilterParams,
    tx?: ITransactionContext,
  ): Promise<PaginatedResult<DepartmentRecord>>;
  save(dept: DepartmentRecord, tx?: ITransactionContext): Promise<void>;
}
```
- **Catatan transaksi:** Seluruh Use Case yang memanggil `findByIdForShare` atau `findByIdForUpdate` wajib membungkusnya di dalam `this.unitOfWork.execute(async (tx) => ...)` dan meneruskan `tx` agar lock PostgreSQL dipertahankan hingga transaksi selesai.

### B. Department Use Cases (6 Use Cases)

| Use Case | Permission | Input | Output | Transaction & Locking Boundary | Audit Log | Error Mapping |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **`CreateDepartmentUseCase`** | `departments.manage` | `{ actor, name, code, description?, ipAddress?, userAgent? }` | `DepartmentDto` | `unitOfWork.execute(tx)`: cek `findByCode(normalized, tx)`, `save(record, tx)`, `audit.append(..., tx)` | `DEPARTMENT_CREATED` | `403` PermissionDenied, `400` InvalidDepartmentCode/Input, `409` DuplicateResource (`DUPLICATE_DEPARTMENT_CODE`) |
| **`GetDepartmentDetailUseCase`** | `departments.read` | `{ actor, departmentId }` | `DepartmentDto` | Read-only (tanpa tx) | — | `403` PermissionDenied, `404` EntityNotFound (`Department`) |
| **`ListDepartmentsUseCase`** | `departments.read` | `{ actor, page, limit, includeInactive?, search? }` | `PaginatedResult<DepartmentDto>` | Read-only (`findPaginated`) | — | `403` PermissionDenied |
| **`UpdateDepartmentUseCase`** | `departments.manage` | `{ actor, departmentId, name, code, description?, ipAddress?, userAgent? }` | `DepartmentDto` | `unitOfWork.execute(tx)`: `findByIdForUpdate(id, tx)`, jika `code` berubah cek `findByCode(newCode, tx)`, `dept.updateDetails(...)`; jika ada perubahan → `save` + `audit.append`; jika no-op → skip write & audit | `DEPARTMENT_UPDATED` | `403`, `404`, `400`, `409` (`DUPLICATE_DEPARTMENT_CODE`) |
| **`ActivateDepartmentUseCase`** | `departments.manage` | `{ actor, departmentId, ipAddress?, userAgent? }` | `DepartmentDto` | `unitOfWork.execute(tx)`: `findByIdForUpdate(id, tx)`, `dept.activate(now)`; jika berubah → `save` + `audit.append`; jika sudah aktif → idempotent no-op | `DEPARTMENT_ACTIVATED` | `403`, `404` |
| **`DeactivateDepartmentUseCase`** | `departments.manage` | `{ actor, departmentId, reason?, ipAddress?, userAgent? }` | `DepartmentDto` | **`unitOfWork.execute(tx)` (R-02):** wajib `findByIdForUpdate(id, tx)` (exclusive row lock), pastikan record ada (`404`), `dept.deactivate(now)`; jika berubah → `save(record, tx)` + `audit.append(..., tx)`; jika sudah nonaktif → idempotent no-op. Mempertahankan histori Vacancy & tidak memengaruhi visibilitas publik Vacancy `PUBLISHED` (R-04). | `DEPARTMENT_DEACTIVATED` | `403`, `404` |

---

## 6. Department Infrastructure Design

- **Adapter:** `PrismaDepartmentRepository` di `apps/api/src/infrastructure/repositories/prisma-department.repository.ts`.
  - Menggunakan `resolvePrismaClient(this.prisma, tx)` dan `mapPrismaDatabaseError(error)`.
  - **`findByIdForShare(id, tx)` (R-02):** `SELECT id, name, code, description, is_active AS "isActive", created_at AS "createdAt", updated_at AS "updatedAt" FROM departments WHERE id = ${id}::uuid FOR SHARE` via `Prisma.sql` (`$queryRaw`).
  - **`findByIdForUpdate(id, tx)` (R-02):** `SELECT ... FROM departments WHERE id = ${id}::uuid FOR UPDATE` via `Prisma.sql` (`$queryRaw`).
  - `findByCode(code, tx)`: menormalisasi `code.trim().toUpperCase()` sebelum `findUnique({ where: { code } })`.
  - `findPaginated(params, tx)`: filter `isActive: true` bila `!params.includeInactive`, filter `search` case-insensitive (`mode: 'insensitive'`) pada `name` atau `code`, urutan deterministik `orderBy: [{ name: 'asc' }, { id: 'asc' }]`, eksekusi `findMany` + `count`.
  - `save(dept, tx)`: `upsert` berdasarkan `id`. Menangkap Prisma `P2002` pada target `code` / `departments_code_key` → melempar `DuplicateResourceException('DUPLICATE_DEPARTMENT_CODE', ...)`.
- **DI Token (`src/infrastructure/di/port.tokens.ts`):**
  - `export const DEPARTMENT_REPOSITORY_PORT = Symbol.for('IDepartmentRepository');`
- **Registrasi (`src/infrastructure/persistence/persistence.module.ts`):**
  - Daftarkan `PrismaDepartmentRepository` + `{ provide: DEPARTMENT_REPOSITORY_PORT, useExisting: PrismaDepartmentRepository }` di `providers` dan `exports`.

---

## 7. Department HTTP Contract

- **Controller:** `DepartmentsController` (`@Controller('departments')`) di `apps/api/src/modules/vacancy/presentation/controllers/departments.controller.ts`.
- **No-Store Middleware:** Seluruh 6 route `/api/v1/departments*` terdaftar pada `VacancyNoStoreMiddleware` (`Cache-Control: no-store`, `Pragma: no-cache`).

| Method & Path | Permission | HTTP Status | Request Schema (Zod `.strict()`) | Response Envelope |
| :--- | :--- | :---: | :--- | :--- |
| `GET /api/v1/departments` | `departments.read` | `200 OK` | Query: `page` (int ≥ 1, default 1), `limit` (int 1..100, default 20), `includeInactive` (`'true' \| 'false'`, default `false`), `search` (string max 100, optional) | `ApiResponse<PaginatedResponse<DepartmentDto>>` |
| `GET /api/v1/departments/:departmentId` | `departments.read` | `200 OK` | Param: `departmentId` (UUID v4) | `ApiResponse<DepartmentDto>` |
| `POST /api/v1/departments` | `departments.manage` | `201 Created` | Body: `{ name: string(1..100), code: string(2..20), description?: string(max 2000) \| null }` | `ApiResponse<DepartmentDto>` |
| `PATCH /api/v1/departments/:departmentId` | `departments.manage` | `200 OK` | Param: UUID; Body: `{ name: string(1..100), code: string(2..20), description?: string(max 2000) \| null }` | `ApiResponse<DepartmentDto>` |
| `POST /api/v1/departments/:departmentId/activate` | `departments.manage` | `200 OK` | Param: UUID; Body: optional empty `{}` | `ApiResponse<DepartmentDto>` |
| `POST /api/v1/departments/:departmentId/deactivate` | `departments.manage` | `200 OK` | Param: UUID; Body: optional `{ reason?: string(1..500) }` | `ApiResponse<DepartmentDto>` |

---

## 8. Vacancy Domain Design

### A. Perubahan pada `VacancyLifecyclePolicy` (`policies/vacancy-lifecycle.policy.ts`)
Sesuai **OQ-4A1-01** dan **OQ-4A2-04**:
```ts
export type VacancyStatus = 'DRAFT' | 'PUBLISHED' | 'CLOSED' | 'ARCHIVED';

private static readonly ALLOWED_TRANSITIONS: Record<VacancyStatus, readonly VacancyStatus[]> = {
  DRAFT: ['PUBLISHED'],
  PUBLISHED: ['CLOSED'],
  CLOSED: ['ARCHIVED'],
  ARCHIVED: [],
};
```
- `PUBLISHED → DRAFT` **dihapus** (melempar `InvalidVacancyTransitionException` → HTTP `400`).
- **Transisi ke status yang sama (`fromStatus === toStatus`) ditolak:**
  - `PUBLISHED → PUBLISHED` melempar `InvalidVacancyTransitionException` (**OQ-4A2-04**, HTTP `400`).
  - `CLOSED → CLOSED`, `CLOSED → PUBLISHED`, `CLOSED → DRAFT` melempar `VacancyAlreadyClosedException` (HTTP `409`).
  - `ARCHIVED → *` (termasuk `ARCHIVED → ARCHIVED`) melempar `InvalidVacancyTransitionException` (HTTP `400`).
  - `DRAFT → DRAFT` melempar `InvalidVacancyTransitionException` (HTTP `400`).

### B. Perubahan pada `JobVacancy` Entity (`entities/job-vacancy.entity.ts`)
Sesuai **OQ-4A1-03**, **OQ-4A2-01**, **OQ-4A2-03**, **OQ-4A2-04**, dan **R-01**:
- Enum Domain:
  ```ts
  export const EMPLOYMENT_TYPES = ['FULL_TIME', 'PART_TIME', 'CONTRACT', 'INTERNSHIP'] as const;
  export type EmploymentType = (typeof EMPLOYMENT_TYPES)[number];
  ```
- Field lengkap `JobVacancyProps` & Entity:
  - `id: string`, `departmentId: string`, `title: string` (trimmed `1..255`), `slug: VacancySlug`, `description: string` (trimmed non-empty), `requirements: string` (**wajib**, trimmed non-empty), `employmentType: EmploymentType`, `workLocation: string` (trimmed `1..100`), `quota: number | null` (nullable; jika ada wajib integer `> 0`), `status: VacancyStatus`, `publishedAt: Date | null`, `closingAt: Date | null` (alias `applicationDeadlineAt` tetap dipertahankan), `closedAt: Date | null`, `closedById: string | null`, `createdById: string`, `createdAt: Date`, `updatedAt: Date`.
- **Validasi Invariants di Konstruktor (1:1 dengan DB Constraints termasuk R-01):**
  - Semua field wajib tervalidasi tidak kosong & panjang sesuai schema DB.
  - `employmentType` anggota `EMPLOYMENT_TYPES`; `quota === null || (Number.isInteger(quota) && quota > 0)`.
  - Jika `publishedAt !== null && closingAt !== null`: wajib `closingAt.getTime() > publishedAt.getTime()` → jika melanggar lempar `InvalidDateRangeException` (`400`).
  - **Closure Consistency Invariant (R-01):**
    - Jika `status === 'DRAFT' || status === 'PUBLISHED'`: wajib `closedAt === null && closedById === null`.
    - Jika `status === 'CLOSED' || status === 'ARCHIVED'`: wajib `closedAt !== null && closedById !== null && closedById.trim().length > 0`.
    - Pelanggaran melempar `InvalidVacancyInputException` (`400`).
- **Hapus `unpublish()`** (OQ-4A1-01).
- **Method `publish(at: Date, scheduledPublishedAt?: Date | null)` (OQ-4A2-04):**
  - Memanggil `VacancyLifecyclePolicy.assertCanTransition(this._id, this._status, 'PUBLISHED')` — jika sudah `PUBLISHED`, langsung melempar `InvalidVacancyTransitionException` tanpa mengubah `_publishedAt` maupun `_updatedAt`.
  - Menetapkan `effectivePublishedAt = scheduledPublishedAt ?? at`.
  - Jika `this._applicationDeadlineAt !== null`, wajib `this._applicationDeadlineAt.getTime() > effectivePublishedAt.getTime()` (jika tidak → `InvalidDateRangeException`).
  - Menetapkan `_status = 'PUBLISHED'`, `_publishedAt = effectivePublishedAt`, `_updatedAt = at`.
- **Method `close(closedById: string, at: Date)` (R-01):**
  - Wajib `closedById` non-empty (jika kosong → `InvalidVacancyInputException`).
  - Memanggil `VacancyLifecyclePolicy.assertCanTransition(this._id, this._status, 'CLOSED')`.
  - Menetapkan `_status = 'CLOSED'`, `_closedAt = at`, `_closedById = closedById`, `_updatedAt = at`.
- **Method `archive(at: Date)` (R-01):**
  - Memanggil `VacancyLifecyclePolicy.assertCanTransition(this._id, this._status, 'ARCHIVED')`.
  - Memastikan `_closedAt !== null && _closedById !== null` tetap dipertahankan.
  - Menetapkan `_status = 'ARCHIVED'`, `_updatedAt = at`.
- **Method `updateDetails(params, at: Date)` (OQ-4A2-03 & Aturan Edit `PUBLISHED`):**
  - Jika `this.isClosed()` → lempar `VacancyAlreadyClosedException` (`409`) — `CLOSED` tidak dapat diedit.
  - Jika `this.isArchived()` → lempar `InvalidVacancyTransitionException('ARCHIVED', 'ARCHIVED', ...)` (`400`) — `ARCHIVED` bersifat read-only.
  - **Slug Frozen Rule (OQ-4A2-03):** Jika `this.isPublished()` dan `params.slug !== undefined && !params.slug.equals(this._slug)` → lempar `InvalidVacancyTransitionException('PUBLISHED', 'PUBLISHED', 'Vacancy slug cannot be modified after publication')` (`400`).
  - **Perilaku Edit pada `PUBLISHED`:** Perubahan field lain (`departmentId`, `title`, `description`, `requirements`, `employmentType`, `workLocation`, `quota`, `closingAt`) tetap diizinkan pada status `PUBLISHED`. Method ini **tidak boleh mengubah `_status` (tetap `PUBLISHED`)** dan **tidak boleh mengubah `_publishedAt`**; hanya memperbarui field yang diizinkan serta `_updatedAt = at`.
  - Memvalidasi ulang seluruh field invariants termasuk `closingAt > publishedAt` jika keduanya non-null.
- **Evaluasi Penerimaan Lamaran (`isOpenForApplication(now)` & `assertOpenForApplication(now)`):**
  - Status wajib `PUBLISHED`, `publishedAt !== null && publishedAt <= now`, `closedAt === null`, dan **exclusive deadline** (`closingAt === null || now < closingAt`).

### C. Penghapusan `DateRange` Value Object (OQ-4A2-01)
- File `apps/api/src/modules/vacancy/domain/value-objects/date-range.vo.ts` **dihapus** pada Stage 4A.3.
- Export `export * from './value-objects/date-range.vo';` **dihapus** dari `apps/api/src/modules/vacancy/domain/index.ts`.
- Tidak ada referensi atau ketergantungan apa pun terhadap `DateRange`. Exception `InvalidDateRangeException` tetap dipertahankan karena dipakai oleh validasi `closingAt > publishedAt` pada `JobVacancy`.

### D. Domain Exceptions (`exceptions/vacancy.exceptions.ts`)
- Existing (dipertahankan): `InvalidVacancyTransitionException` (`400`), `VacancyAlreadyClosedException` (`409`), `VacancyNotOpenForApplicationException` (`409`), `InvalidVacancySlugException` (`400`), `InvalidDateRangeException` (`400`).
- Tambahan: `InvalidVacancyInputException` (`400`), `InvalidDepartmentCodeException` (`400`), `InvalidDepartmentInputException` (`400`), `DepartmentInactiveException` (`400`, per OQ-4A2-02).

---

## 9. Vacancy Application Design

### A. Final Core Port Contract (`src/application/ports/repositories/vacancy.repositories.ts`)
```ts
export interface PublicVacancyFilterParams extends PaginationParams {
  readonly departmentId?: string;
  readonly employmentType?: string;
  readonly search?: string;
  readonly now: Date;
}

export interface InternalVacancyFilterParams extends PaginationParams {
  readonly status?: string;
  readonly departmentId?: string;
  readonly employmentType?: string;
  readonly search?: string;
}

export interface IJobVacancyRepository {
  findById(id: string, tx?: ITransactionContext): Promise<JobVacancy | null>;
  findBySlug(slug: string, tx?: ITransactionContext): Promise<JobVacancy | null>;
  findByIdForUpdate(id: string, tx: ITransactionContext): Promise<JobVacancy | null>;
  findByIdForShare(id: string, tx: ITransactionContext): Promise<JobVacancy | null>;
  save(vacancy: JobVacancy, tx?: ITransactionContext): Promise<void>;
  findPublicOpenVacancies(
    params: PublicVacancyFilterParams,
  ): Promise<PaginatedResult<JobVacancy>>;
  findInternalVacancies(
    params: InternalVacancyFilterParams,
  ): Promise<PaginatedResult<JobVacancy>>;
}
```
- **Invariant Protection (`updateStatus` dihapus):** Seluruh perubahan status wajib melewati aggregate `JobVacancy` (`publish()`, `close()`, `archive()`) lalu `save(vacancy, tx)`. Method mentah `updateStatus(id, status, tx)` dihapus dari `IJobVacancyRepository` agar tidak ada jalur bypass terhadap `VacancyLifecyclePolicy` maupun `chk_job_vacancies_closure_consistency`.

### B. Vacancy Application Use Cases (7 Internal + 2 Public = 9 Use Cases)

1. **`CreateVacancyUseCase`**
   - **Permission:** `vacancies.create`
   - **Transaction & Locking (R-02):** `unitOfWork.execute(tx)` → **`departmentRepo.findByIdForShare(departmentId, tx)`** → pastikan department ada (`404`) dan `department.isActive === true` (`DepartmentInactiveException`, `400`) → cek `vacancyRepo.findBySlug(slug, tx)` (`409 DUPLICATE_VACANCY_SLUG`) → buat `new JobVacancy({ ..., status: 'DRAFT', publishedAt: null, closedAt: null, closedById: null, createdById: actor.userId })` → `vacancyRepo.save(vacancy, tx)` → `businessAuditLogger.append(VACANCY_CREATED, tx)`.

2. **`GetVacancyDetailUseCase`**
   - **Permission:** `vacancies.read`
   - **Perilaku:** Read-only; `vacancyRepo.findById(vacancyId)` (`404` jika null) + `departmentRepo.findById(vacancy.departmentId)` → return `InternalVacancyDetailDto`.

3. **`ListInternalVacanciesUseCase`**
   - **Permission:** `vacancies.read`
   - **Perilaku:** Read-only; `vacancyRepo.findInternalVacancies({ skip, take, status, departmentId, employmentType, search })` → return `PaginatedResult<InternalVacancySummaryDto>`.

4. **`UpdateVacancyUseCase`**
   - **Permission:** `vacancies.update`
   - **Transaction & Locking (R-02, OQ-4A2-03 & Aturan Edit `PUBLISHED`):** `unitOfWork.execute(tx)`:
     1. `vacancyRepo.findByIdForUpdate(vacancyId, tx)` (`404` jika null).
     2. Tolak jika `CLOSED` (`409`) atau `ARCHIVED` (`400`, read-only).
     3. **Slug Frozen Check (OQ-4A2-03):** Jika `vacancy.isPublished()` dan `command.slug !== undefined` dengan nilai berbeda dari `vacancy.slug.getValue()` → lempar `InvalidVacancyTransitionException` (`400`).
     4. **Department Locking (R-02):** Jika `command.departmentId !== undefined && command.departmentId !== vacancy.departmentId`: panggil **`departmentRepo.findByIdForShare(command.departmentId, tx)`** → pastikan ada (`404`) dan `isActive === true` (`DepartmentInactiveException`, `400`). *(Jika Department tujuan tidak aktif, update ditolak. Jika `departmentId` tidak diubah, Department lama yang mungkin sudah nonaktif tidak menghalangi update field lain; dan perubahan Department tidak membuat Vacancy `PUBLISHED` hilang dari publik bila Department kemudian dinonaktifkan, sesuai R-04.)*
     5. Jika `slug` diubah (hanya saat `DRAFT`): cek `vacancyRepo.findBySlug(newSlug, tx)` tidak dimiliki vacancy lain (`409`).
     6. Panggil `vacancy.updateDetails(..., now)` (mempertahankan `status` tetap `PUBLISHED` dan `publishedAt` tidak berubah bila status `PUBLISHED`) → `vacancyRepo.save(vacancy, tx)` → `businessAuditLogger.append(VACANCY_UPDATED, tx)`.
     7. **Efek Langsung pada Publik:** Untuk Vacancy `PUBLISHED`, perubahan langsung berlaku setelah transaksi commit dan langsung tampil pada `GET /api/v1/public/vacancies` dan `GET /api/v1/public/vacancies/:slug` tanpa approval atau publish ulang.

5. **`PublishVacancyUseCase`**
   - **Permission:** `vacancies.publish`
   - **Transaction & Locking (OQ-4A2-04 & R-02):** `unitOfWork.execute(tx)`:
     1. `vacancyRepo.findByIdForUpdate(vacancyId, tx)` (`404` jika null).
     2. Jika `vacancy.status !== 'DRAFT'` (termasuk sudah `PUBLISHED` per **OQ-4A2-04**): `vacancy.publish()` langsung melempar `InvalidVacancyTransitionException` (`400`) — atau `VacancyAlreadyClosedException` (`409`) bila `CLOSED` — tanpa mengubah `publishedAt`/`updatedAt` dan tanpa menulis audit log.
     3. **Department Locking (R-02):** Panggil **`departmentRepo.findByIdForShare(vacancy.departmentId, tx)`** → pastikan ada (`404`) dan `department.isActive === true` (`DepartmentInactiveException`, `400`).
     4. Panggil `vacancy.publish(now, command.publishedAt)` → `vacancyRepo.save(vacancy, tx)` → `businessAuditLogger.append(VACANCY_PUBLISHED, tx)`.

6. **`CloseVacancyUseCase`**
   - **Permission:** `vacancies.close`
   - **Transaction & Locking (R-01):** `unitOfWork.execute(tx)` → **`vacancyRepo.findByIdForUpdate(vacancyId, tx)`** (`404` jika null) → `vacancy.close(actor.userId, now)` (menolak `DRAFT`/`ARCHIVED` dengan `400`, menolak `CLOSED` dengan `409`, mengisi `closedAt = now` & `closedById = actor.userId`) → `vacancyRepo.save(vacancy, tx)` → `businessAuditLogger.append(VACANCY_CLOSED, tx)`.

7. **`ArchiveVacancyUseCase`**
   - **Permission:** `vacancies.archive`
   - **Transaction & Locking (R-01):** `unitOfWork.execute(tx)` → `vacancyRepo.findByIdForUpdate(vacancyId, tx)` (`404` jika null) → `vacancy.archive(now)` (hanya `CLOSED → ARCHIVED`, mempertahankan `closedAt` & `closedById`) → `vacancyRepo.save(vacancy, tx)` → `businessAuditLogger.append(VACANCY_ARCHIVED, tx)`.

8. **`ListPublicVacanciesUseCase`** *(Public, tanpa actor/permission, R-04)*
   - Memanggil `vacancyRepo.findPublicOpenVacancies({ skip, take, departmentId, employmentType, search, now: this.clock.now() })`.
   - **R-04:** Tidak memfilter `department.isActive`; Vacancy `PUBLISHED` yang masih open tetap tampil meski Department nonaktif.
   - Memproyeksikan hanya `PublicVacancySummaryDto` (tanpa `department.isActive`, `createdById`, `closedAt`, `closedById`).

9. **`GetPublicVacancyDetailUseCase`** *(Public, tanpa actor/permission, R-04)*
   - Validasi format slug (`VacancySlug.create(slug)`); jika invalid → `EntityNotFoundException('JobVacancy', slug)` (`404`).
   - `vacancyRepo.findBySlug(normalizedSlug)` → jika null atau `!vacancy.isOpenForApplication(this.clock.now())` → `EntityNotFoundException('JobVacancy', slug)` (`404`, anti-enumeration).
   - **R-04:** Memuat department via `departmentRepo.findById(vacancy.departmentId)` **tanpa memeriksa `department.isActive`**; tetap mengembalikan `200 OK` dengan `PublicVacancyDetailDto` (`department: { id, name, code }`, tanpa `isActive`).

---

## 10. Vacancy Infrastructure Design

- **Adapter:** `PrismaJobVacancyRepository` di `apps/api/src/infrastructure/repositories/prisma-job-vacancy.repository.ts`.
- **Mapper:** `toDomain(row)` mengonstruksi `new JobVacancy({ id, departmentId, title, slug: VacancySlug.create(row.slug), description, requirements, employmentType, workLocation, quota, status, publishedAt, closingAt, closedAt, closedById, createdById, createdAt, updatedAt })`.
- **Row-Level Locking:**
  - `findByIdForUpdate(id, tx)`: `SELECT ... FROM job_vacancies WHERE id = ${id}::uuid FOR UPDATE` via `Prisma.sql`.
  - `findByIdForShare(id, tx)`: `SELECT ... FROM job_vacancies WHERE id = ${id}::uuid FOR SHARE` via `Prisma.sql`.
  - Error SQLSTATE `40P01` / `55P03` / `P2034` dipetakan via `mapPrismaDatabaseError(error)`.
- **P2002 Slug Conflict Mapping:** `save(vacancy, tx)` menangkap `P2002` pada target `slug` / `job_vacancies_slug_key` → `DuplicateResourceException('DUPLICATE_VACANCY_SLUG', ...)`.
- **Query `findPublicOpenVacancies({ skip, take, departmentId, employmentType, search, now })` (R-04 + Exclusive Deadline):**
  - `WHERE` wajib identik 100% dengan `JobVacancy.isOpenForApplication(now)` dan **dilarang menambahkan filter `department.isActive = true`**:
    ```ts
    const where: Prisma.JobVacancyWhereInput = {
      status: 'PUBLISHED',
      publishedAt: { not: null, lte: now },
      closedAt: null,
      ...(departmentId ? { departmentId } : {}),
      ...(employmentType ? { employmentType } : {}),
      AND: [
        { OR: [{ closingAt: null }, { closingAt: { gt: now } }] }, // Exclusive deadline: now < closing_at
        ...(search
          ? [
              {
                OR: [
                  { title: { contains: search, mode: 'insensitive' as const } },
                  { workLocation: { contains: search, mode: 'insensitive' as const } },
                ],
              },
            ]
          : []),
      ],
    };
    ```
  - Ordering: `orderBy: [{ publishedAt: 'desc' }, { id: 'asc' }]` (memanfaatkan `job_vacancies_lookup_idx`).
- **Query `findInternalVacancies`:** Filter opsional `status`, `departmentId`, `employmentType`, `search` (`title`, `slug`, `workLocation` case-insensitive); `orderBy: [{ createdAt: 'desc' }, { id: 'asc' }]`.
- **DI Token (`src/infrastructure/di/port.tokens.ts`):** `export const JOB_VACANCY_REPOSITORY_PORT = Symbol.for('IJobVacancyRepository');`, diregistrasikan di `PersistenceModule`.

---

## 11. Vacancy HTTP Contract

### A. Module & Middleware
- **Module:** `VacancyModule` di `apps/api/src/modules/vacancy/vacancy.module.ts`, diimpor di `AppModule`.
- **Controllers:** `DepartmentsController` (`departments`), `VacanciesController` (`vacancies`), `PublicVacanciesController` (`public/vacancies`).
- **No-Store Middleware (`VacancyNoStoreMiddleware`):** Diterapkan pada seluruh endpoint internal `departments` dan `vacancies` (`Cache-Control: no-store`, `Pragma: no-cache`). Tidak diterapkan pada `public/vacancies`.

### B. Internal Vacancy Endpoints (`/api/v1/vacancies`)

| Method & Path | Permission | Status | Error Khusus (OQ-4A2-02..04) |
| :--- | :--- | :---: | :--- |
| `GET /api/v1/vacancies` | `vacancies.read` | `200` | `401`, `403`, `400` (Zod) |
| `GET /api/v1/vacancies/:vacancyId` | `vacancies.read` | `200` | `401`, `403`, `404` |
| `POST /api/v1/vacancies` | `vacancies.create` | `201` | `400` (`DEPARTMENT_INACTIVE`, validasi), `404` (Department), `409` (`DUPLICATE_VACANCY_SLUG`) |
| `PATCH /api/v1/vacancies/:vacancyId` | `vacancies.update` | `200` | `400` (`INVALID_VACANCY_TRANSITION` bila ubah slug saat `PUBLISHED` atau update saat `ARCHIVED`; `DEPARTMENT_INACTIVE`), `404`, `409` (`VACANCY_ALREADY_CLOSED`, `DUPLICATE_VACANCY_SLUG`) |
| `POST /api/v1/vacancies/:vacancyId/publish` | `vacancies.publish` | `200` | `400` (`INVALID_VACANCY_TRANSITION` bila sudah `PUBLISHED` atau `ARCHIVED`; `DEPARTMENT_INACTIVE`; `INVALID_DATE_RANGE`), `404`, `409` (`VACANCY_ALREADY_CLOSED`) |
| `POST /api/v1/vacancies/:vacancyId/close` | `vacancies.close` | `200` | `400` (`INVALID_VACANCY_TRANSITION` bila `DRAFT`/`ARCHIVED`), `404`, `409` (`VACANCY_ALREADY_CLOSED`) |
| `POST /api/v1/vacancies/:vacancyId/archive` | `vacancies.archive` | `200` | `400` (`INVALID_VACANCY_TRANSITION` bila `DRAFT`/`PUBLISHED`/`ARCHIVED`), `404` |

### C. Public Vacancy Endpoints (`/api/v1/public/vacancies`)

| Method & Path | Decorator | Status | Deskripsi |
| :--- | :--- | :---: | :--- |
| `GET /api/v1/public/vacancies` | `@Public()` | `200` | Daftar lowongan terbuka (`PUBLISHED`, `published_at <= now`, `now < closing_at`), tetap tampil walau Department nonaktif (R-04). |
| `GET /api/v1/public/vacancies/:slug` | `@Public()` | `200` / `404` | Detail lowongan publik berdasarkan slug; `404` jika tidak ditemukan, `DRAFT`, `CLOSED`, `ARCHIVED`, belum terbit, atau melewati deadline eksklusif. Tetap `200` jika `PUBLISHED` & open meski Department nonaktif (R-04). |

---

## 12. Database Migration Specification

**Nama Migrasi Baru (Stage 4A.3):** `<timestamp>_align_vacancies_and_departments_constraints`  
**Prinsip:** Tepat **1 forward-only migration baru** (OQ-4A1-02); **dilarang mengubah** migrasi `20261110110000_init_recruitment_schema` maupun migrasi frozen lainnya.  
**Batas Transaksi Eksplisit (F-03):** Desain ini **tidak mengasumsikan** bahwa Prisma Migrate otomatis membungkus seluruh file migration dalam satu transaksi. Karena desain mengandalkan eksekusi atomik untuk DDL dan validasi PostgreSQL, transactional execution **harus dinyatakan secara eksplisit** di dalam `migration.sql` menggunakan `BEGIN;` pada awal skrip dan `COMMIT;` pada akhir skrip. Seluruh statement DDL PostgreSQL yang digunakan dalam migration ini (`DO $$ ... $$`, `ALTER TABLE`, `ADD COLUMN`, `ADD CONSTRAINT`, `CREATE INDEX`) harus tetap berada di dalam batas transaksi `BEGIN; ... COMMIT;` tersebut sehingga apabila terjadi error atau `RAISE EXCEPTION` sebelum `COMMIT;`, seluruh perubahan migration dalam transaksi di-rollback oleh PostgreSQL. Penggunaan transaksi eksplisit **tidak menghilangkan seluruh risiko operasional migration** (seperti `ACCESS EXCLUSIVE` lock contention pada tabel target, statement/lock timeout, pemutusan koneksi, maupun kebutuhan backup & rencana mitigasi pasca-commit).

### A. Preflight Read-Only & Prosedur Penanganan Legacy Status (`OPEN` / `PAUSED`) — F-02

Penanganan legacy status dipisahkan menjadi **4 tahap tegas**:

1. **Preflight Detection (Read-Only Sebelum Migration):**  
   Operator menjalankan query read-only berikut untuk menghitung jumlah record untuk **setiap status** yang ada (termasuk `OPEN`, `PAUSED`, dan status non-kanonik lainnya) serta mengidentifikasi record `CLOSED`/`ARCHIVED`:
   ```sql
   -- 1. Distribusi jumlah record job_vacancies untuk setiap status yang ada
   SELECT "status", COUNT(*) AS total_rows
   FROM "job_vacancies"
   GROUP BY "status"
   ORDER BY "status";

   -- 2. Daftar record dengan status legacy (OPEN, PAUSED, atau non-kanonik lainnya)
   SELECT "id", "slug", "title", "status", "published_at", "closing_at", "created_at", "updated_at"
   FROM "job_vacancies"
   WHERE "status" NOT IN ('DRAFT', 'PUBLISHED', 'CLOSED', 'ARCHIVED')
   ORDER BY "created_at" ASC;

   -- 3. Daftar record CLOSED/ARCHIVED existing untuk evaluasi sumber historis closure (F-01)
   SELECT "id", "slug", "title", "status", "published_at", "closing_at", "created_at", "updated_at"
   FROM "job_vacancies"
   WHERE "status" IN ('CLOSED', 'ARCHIVED')
   ORDER BY "created_at" ASC;
   ```
   Apabila ditemukan `OPEN`, `PAUSED`, atau status non-kanonik lainnya, **migration wajib berhenti**.
2. **PO Decision (Migration Gate):**  
   Hasil pemeriksaan data (distribusi per status + daftar record aktual) dilaporkan kepada Product Owner. PO menentukan apakah terdapat mapping status yang dapat disetujui berdasarkan bukti dan kondisi data aktual. **Dilarang menetapkan mapping otomatis** seperti `OPEN → PUBLISHED` atau `PAUSED → CLOSED` tanpa keputusan eksplisit PO.
3. **Approved Migration Mapping:**  
   - **Jika PO menyetujui mapping:** `migration.sql` dan migration plan diperbarui secara eksplisit dengan statement mapping yang disetujui, lengkap dengan dokumentasi dasar keputusan dan kondisi data aktualnya, sebelum migration dijalankan ulang.
   - **Jika tidak ada mapping yang disetujui atau bukti data tidak cukup:** migration tetap dihentikan tanpa mengubah data existing.
4. **Final Validation:**  
   Di dalam transaksi migration (setelah mapping yang disetujui bila ada), dilakukan validasi akhir bahwa seluruh baris `job_vacancies` hanya memiliki status dalam `('DRAFT', 'PUBLISHED', 'CLOSED', 'ARCHIVED')` sebelum memasang `chk_job_vacancies_status`.

### B. Prosedur Backfill Metadata `CLOSED`/`ARCHIVED` & Migration Gate — F-01

Urutan prosedur untuk `closed_at` dan `closed_by_id`:
1. Jalankan preflight read-only sebelum migration untuk menghitung jumlah record setiap status.
2. Di dalam transaksi migration (`BEGIN; ... COMMIT;`), tambahkan kolom `closed_at` dan `closed_by_id` (nullable) beserta FK dan index.
3. Evaluasi dua skenario secara eksplisit:
   - **Skenario 1 — Tidak ada record `CLOSED`/`ARCHIVED`:** Migration dapat langsung melanjutkan ke validasi closure metadata dan pemasangan `chk_job_vacancies_closure_consistency`.
   - **Skenario 2 — Ada record `CLOSED`/`ARCHIVED` (Migration Gate — Membutuhkan Keputusan PO):** Migration **hanya dapat dilanjutkan** setelah tersedia prosedur backfill yang sumber historisnya valid, terverifikasi, dan **telah disetujui secara eksplisit oleh Product Owner**. Backfill wajib menggunakan timestamp penutupan dan actor ID asli dari sumber historis yang terverifikasi tersebut. Apabila sumber historis tidak tersedia, ambigu, atau tidak dapat diverifikasi, **migration wajib dihentikan**.
4. **Larangan Mutlak:** Dilarang menggunakan `NOW()`, `CURRENT_TIMESTAMP`, timestamp migration, `updated_at`, default actor, `created_by_id`, atau ID buatan untuk memenuhi constraint.
5. Lakukan validasi closure metadata terhadap seluruh record **setelah** backfill (jika ada) dan **sebelum** memasang `chk_job_vacancies_closure_consistency`.

### C. Struktur Eksekusi Eksplisit `migration.sql` (`BEGIN; ... COMMIT;` — F-01, F-02, F-03)

**Alasan Urutan Drop Constraint Sebelum Mapping:** Constraint lama `chk_job_vacancies_status` pada database saat ini hanya mengizinkan `('DRAFT', 'OPEN', 'PAUSED', 'CLOSED', 'ARCHIVED')` dan **belum mengizinkan `'PUBLISHED'`**. Oleh karena itu, `DROP CONSTRAINT` untuk `chk_job_vacancies_status` **wajib dieksekusi di dalam transaksi sebelum Approved Legacy Status Mapping Slot**, agar apabila PO menyetujui mapping menuju `'PUBLISHED'`, perintah `UPDATE` tidak ditolak oleh constraint lama. Jika terjadi kegagalan pada langkah mana pun sebelum `COMMIT;`, PostgreSQL me-rollback seluruh transaksi termasuk penghapusan constraint lama. Desain ini **tidak mengklaim** bahwa migrasi otomatis aman untuk semua kemungkinan data historis tanpa preflight dan persetujuan eksplisit PO.

Urutan eksekusi final end-to-end dari external preflight hingga `COMMIT;`:
1. **External Read-Only Preflight (§12.A):** Hitung jumlah data untuk setiap status (`DRAFT`, `PUBLISHED`, `CLOSED`, `ARCHIVED`, `OPEN`, `PAUSED`, dan status lainnya). Jika ditemukan status legacy, hentikan proses dan laporkan hasilnya kepada PO tanpa mengubah data.
2. **`BEGIN;`** (batas transaksi eksplisit — F-03).
3. **Validasi Format `Department.code` (R-03).**
4. **Drop CHECK Constraint Lama `chk_job_vacancies_status`** di dalam transaksi.
5. **Approved Legacy Status Mapping Slot (F-02):** Default **kosong**; hanya diisi jika telah mendapat persetujuan eksplisit PO (dilarang mengasumsikan `OPEN → PUBLISHED` atau `PAUSED → CLOSED`). Jika belum ada persetujuan mapping sementara data legacy masih ada, langkah 6 menghentikan dan me-rollback transaksi tanpa perubahan permanen.
6. **Canonical Status Validation (F-02):** Memastikan seluruh baris memiliki status dalam `('DRAFT', 'PUBLISHED', 'CLOSED', 'ARCHIVED')`; jika masih terdapat status legacy/tidak dikenal → `RAISE EXCEPTION`.
7. **Tambahkan Kolom `closed_at` & `closed_by_id`**, FK `ON DELETE RESTRICT`, dan index `job_vacancies_closed_by_id_idx` (OQ-4A1-02 & F-01).
8. **Conditional Closure Backfill Slot (F-01):** Hanya diisi jika tersedia sumber historis valid & terverifikasi yang disetujui PO (dilarang menggunakan `NOW()`, `CURRENT_TIMESTAMP`, `updated_at`, default actor, `created_by_id`, atau synthetic ID; jika tidak tersedia/ambigu → hentikan dan minta keputusan PO).
9. **Final Validation (F-01 & F-02):** Memastikan seluruh `DRAFT`/`PUBLISHED` memiliki `closed_at IS NULL AND closed_by_id IS NULL`, seluruh `CLOSED`/`ARCHIVED` memiliki `closed_at IS NOT NULL AND closed_by_id IS NOT NULL`, dan tidak ada status di luar 4 status kanonik.
10. **Pasang CHECK Constraints Baru:** `chk_job_vacancies_status` (4 status kanonik), `chk_job_vacancies_closure_consistency` (R-01), dan `chk_departments_code_format` (R-03).
11. **`COMMIT;`**

```sql
BEGIN;

-- Langkah 3: Validasi format kanonik departments.code (R-03)
DO $$
DECLARE
    v_invalid_dept_code_count INTEGER;
BEGIN
    SELECT COUNT(*) INTO v_invalid_dept_code_count
    FROM "departments"
    WHERE char_length("code") < 2
       OR char_length("code") > 20
       OR "code" <> upper(trim("code"))
       OR "code" !~ '^[A-Z0-9]+(?:[-_][A-Z0-9]+)*$';

    IF v_invalid_dept_code_count > 0 THEN
        RAISE EXCEPTION
          'PREFLIGHT FAILED (R-03): Found % departments rows violating canonical code format.',
          v_invalid_dept_code_count;
    END IF;
END $$;

-- Langkah 4: Drop CHECK constraint lama chk_job_vacancies_status DI DALAM TRANSAKSI
-- Wajib dilakukan sebelum Approved Legacy Status Mapping Slot karena constraint lama
-- hanya mengizinkan (DRAFT, OPEN, PAUSED, CLOSED, ARCHIVED) dan belum mengizinkan PUBLISHED.
ALTER TABLE "job_vacancies"
  DROP CONSTRAINT IF EXISTS "chk_job_vacancies_status";

-- Langkah 5: Approved Legacy Status Mapping Slot (F-02)
-- [MIGRATION GATE] Secara default blok ini KOSONG (dilarang auto-mapping OPEN -> PUBLISHED
-- atau PAUSED -> CLOSED). Jika dan hanya jika PO menyetujui mapping eksplisit berdasarkan
-- hasil external read-only preflight (§12.A), blok SQL mapping yang disetujui ditempatkan
-- di sini (setelah Langkah 4 dan sebelum Langkah 6). Jika tidak ada approved mapping
-- sementara data legacy masih ada, Langkah 6 akan menghentikan dan me-rollback seluruh transaksi.

-- Langkah 6: Canonical Status Validation — memeriksa hasil mapping / status existing (F-02)
DO $$
DECLARE
    v_status_summary TEXT;
    v_open_count INTEGER;
    v_paused_count INTEGER;
    v_other_legacy_count INTEGER;
BEGIN
    SELECT COALESCE(
      string_agg(format('%s=%s', s.status, s.cnt), ', ' ORDER BY s.status),
      'EMPTY'
    )
    INTO v_status_summary
    FROM (
      SELECT "status", COUNT(*) AS cnt
      FROM "job_vacancies"
      GROUP BY "status"
    ) s;

    SELECT COUNT(*) FILTER (WHERE "status" = 'OPEN'),
           COUNT(*) FILTER (WHERE "status" = 'PAUSED'),
           COUNT(*) FILTER (WHERE "status" NOT IN ('DRAFT', 'PUBLISHED', 'CLOSED', 'ARCHIVED', 'OPEN', 'PAUSED'))
    INTO v_open_count, v_paused_count, v_other_legacy_count
    FROM "job_vacancies";

    IF (v_open_count + v_paused_count + v_other_legacy_count) > 0 THEN
        RAISE EXCEPTION
          'CANONICAL STATUS VALIDATION FAILED (F-02): Unmapped legacy job_vacancies statuses remain (OPEN=%, PAUSED=%, OTHER=%). Full distribution: [%]. Report to PO for explicit mapping approval; automatic mapping is forbidden.',
          v_open_count, v_paused_count, v_other_legacy_count, v_status_summary;
    END IF;
END $$;

-- Langkah 7: Penambahan kolom closed_at & closed_by_id, FK, dan index (OQ-4A1-02 & F-01)
ALTER TABLE "job_vacancies"
  ADD COLUMN "closed_at" TIMESTAMPTZ(6),
  ADD COLUMN "closed_by_id" UUID;

ALTER TABLE "job_vacancies"
  ADD CONSTRAINT "job_vacancies_closed_by_id_fkey"
  FOREIGN KEY ("closed_by_id") REFERENCES "users"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE INDEX "job_vacancies_closed_by_id_idx"
  ON "job_vacancies"("closed_by_id");

-- Langkah 8: Conditional Closure Backfill Slot (F-01)
-- [MIGRATION GATE] Pada skenario terdapat record CLOSED/ARCHIVED, blok backfill HANYA boleh
-- ditambahkan di sini (sebelum Langkah 9) setelah sumber historis valid & terverifikasi disetujui
-- secara eksplisit oleh PO. Dilarang menggunakan NOW(), CURRENT_TIMESTAMP, updated_at, default actor,
-- created_by_id, atau synthetic ID. Tanpa backfill yang disetujui, Langkah 9 akan me-rollback transaksi.

-- Langkah 9: Final Validation — Canonical Status & Closure Metadata Pasca-Kolom (F-01 & F-02)
DO $$
DECLARE
    v_noncanonical_status INTEGER;
    v_missing_closure_meta INTEGER;
    v_unexpected_closure_meta INTEGER;
BEGIN
    SELECT COUNT(*) INTO v_noncanonical_status
    FROM "job_vacancies"
    WHERE "status" NOT IN ('DRAFT', 'PUBLISHED', 'CLOSED', 'ARCHIVED');

    IF v_noncanonical_status > 0 THEN
        RAISE EXCEPTION
          'FINAL VALIDATION FAILED (F-02): Found % job_vacancies rows with non-canonical status.',
          v_noncanonical_status;
    END IF;

    SELECT COUNT(*) INTO v_missing_closure_meta
    FROM "job_vacancies"
    WHERE "status" IN ('CLOSED', 'ARCHIVED')
      AND ("closed_at" IS NULL OR "closed_by_id" IS NULL);

    IF v_missing_closure_meta > 0 THEN
        RAISE EXCEPTION
          'POST-COLUMN VALIDATION FAILED (F-01): Found % CLOSED/ARCHIVED job_vacancies rows without verified closed_at/closed_by_id. Migration aborted (rolled back); requires PO-approved backfill from a verified historical source.',
          v_missing_closure_meta;
    END IF;

    SELECT COUNT(*) INTO v_unexpected_closure_meta
    FROM "job_vacancies"
    WHERE "status" IN ('DRAFT', 'PUBLISHED')
      AND ("closed_at" IS NOT NULL OR "closed_by_id" IS NOT NULL);

    IF v_unexpected_closure_meta > 0 THEN
        RAISE EXCEPTION
          'POST-COLUMN VALIDATION FAILED (F-01): Found % DRAFT/PUBLISHED job_vacancies rows with non-null closed_at/closed_by_id.',
          v_unexpected_closure_meta;
    END IF;
END $$;

-- Langkah 10: Pemasangan CHECK Constraints Baru (OQ-4A1-02, R-01, R-03)
ALTER TABLE "job_vacancies"
  ADD CONSTRAINT "chk_job_vacancies_status"
  CHECK ("status" IN ('DRAFT', 'PUBLISHED', 'CLOSED', 'ARCHIVED'));

ALTER TABLE "job_vacancies"
  ADD CONSTRAINT "chk_job_vacancies_closure_consistency"
  CHECK (
    (
      "status" IN ('DRAFT', 'PUBLISHED')
      AND "closed_at" IS NULL
      AND "closed_by_id" IS NULL
    )
    OR
    (
      "status" IN ('CLOSED', 'ARCHIVED')
      AND "closed_at" IS NOT NULL
      AND "closed_by_id" IS NOT NULL
    )
  );

ALTER TABLE "departments"
  DROP CONSTRAINT IF EXISTS "chk_departments_code_format";

ALTER TABLE "departments"
  ADD CONSTRAINT "chk_departments_code_format"
  CHECK (
    char_length("code") BETWEEN 2 AND 20
    AND "code" = upper(trim("code"))
    AND "code" ~ '^[A-Z0-9]+(?:[-_][A-Z0-9]+)*$'
  );

COMMIT;
```

### D. Prisma Schema Alignment (`apps/api/prisma/schema.prisma`)
- Model `JobVacancy`: tambah `closedAt DateTime? @map("closed_at") @db.Timestamptz(6)`, `closedById String? @map("closed_by_id") @db.Uuid`, `closedBy User? @relation("VacancyCloser", fields: [closedById], references: [id], onDelete: Restrict)`, dan `@@index([closedById])`.
- Model `User`: tambah `closedVacancies JobVacancy[] @relation("VacancyCloser")`.
- Seluruh index existing tetap utuh.

### E. Validasi Pasca-Migrasi & Rollback Strategy (Development)
- **Validasi:** Query `pg_constraint` memverifikasi definisi persis `chk_job_vacancies_status`, `chk_job_vacancies_closure_consistency`, `job_vacancies_closed_by_id_fkey`, dan `chk_departments_code_format`; jalankan `prisma validate` & `prisma generate`.
- **Rollback (Dev Only):** Jika terjadi kegagalan sebelum `COMMIT;`, PostgreSQL otomatis me-rollback transaksi migration. Setelah `COMMIT;`, pembatalan di lingkungan dev menggunakan forward compensating migration (bukan `prisma migrate reset` pada DB bersama) dan tetap memerlukan backup pra-migration pada lingkungan dengan data nyata.

---

## 13. Lifecycle and Concurrency Design

### A. State Machine & Aturan Edit Vacancy (Satu Arah)
```text
  [Create] ---> DRAFT ---> PUBLISHED ---> CLOSED ---> ARCHIVED
                 |             |            |            |
            Update OK     Update OK*   Update X     Update X
            Slug   OK     Slug   X     Slug   X     Slug   X
            Apply  X      Apply  OK**  Apply  X     Apply  X
```
*\*Update pada `PUBLISHED` diizinkan tanpa approval/publish ulang (perubahan langsung tampil di halaman publik; `slug`, `published_at`, dan `status` tetap tidak berubah; tercatat pada business audit log). `Publish` ulang pada `PUBLISHED` ditolak dengan `InvalidVacancyTransitionException` (OQ-4A2-04).*  
*\*\*Apply OK hanya jika `published_at <= now` AND `closed_at IS NULL` AND (`closing_at IS NULL` OR `now < closing_at`).*

| Status | Edit Informasi | Tampil di Publik | Ketentuan Kunci |
| :--- | :---: | :---: | :--- |
| **`DRAFT`** | Bisa | Tidak | Semua field dapat diedit (termasuk `slug`). |
| **`PUBLISHED`** | Bisa | Ya (mengikuti perubahan terbaru) | Perubahan langsung aktif tanpa approval/re-publish; `slug` frozen; `published_at` & `status` tetap; tercatat di audit log; ubah `departmentId` wajib ke Department aktif (`FOR SHARE`, R-02). |
| **`CLOSED`** | Tidak bisa | Tidak | Ditolak dengan `VacancyAlreadyClosedException` (`409`). |
| **`ARCHIVED`** | Tidak bisa (read-only) | Tidak | Ditolak dengan `InvalidVacancyTransitionException` (`400`). |

### B. Concurrency 1 — Department Deactivation vs Vacancy Operations (R-02)
Menggunakan `IUnitOfWork` dan row-level locking PostgreSQL pada tabel `departments` (tanpa abstraksi lock baru):
- **`CreateVacancy`, `UpdateVacancy` (saat `departmentId` berubah), dan `PublishVacancy`:**
  1. Berjalan di dalam `IUnitOfWork.execute(tx)`.
  2. Mengambil Department dengan `departmentRepo.findByIdForShare(departmentId, tx)` (`SELECT ... FOR SHARE`).
  3. Memastikan Department masih `isActive === true` **setelah** shared lock diperoleh (jika `false` → lempar `DepartmentInactiveException` / `400`).
  4. Menyelesaikan operasi Vacancy dalam transaksi yang sama.
- **`DeactivateDepartment`:**
  1. Berjalan di dalam `IUnitOfWork.execute(tx)`.
  2. Mengambil Department dengan `departmentRepo.findByIdForUpdate(departmentId, tx)` (`SELECT ... FOR UPDATE`).
  3. Memastikan record masih ada (`404` jika tidak).
  4. Menjalankan deaktivasi dan menyimpan perubahan dalam transaksi yang sama.
- **Serialisasi & Batasan Klaim Deadlock (F-03):**
  - Beberapa operasi Vacancy pada Department yang sama dapat memperoleh `FOR SHARE` secara paralel tanpa saling memblokir.
  - `FOR UPDATE` pada `DeactivateDepartment` berkonflik dengan `FOR SHARE`:
    - Jika operasi Vacancy memperoleh `FOR SHARE` lebih dulu, `DeactivateDepartment` menunggu transaksi Vacancy commit.
    - Jika `DeactivateDepartment` memperoleh `FOR UPDATE` lebih dulu, operasi Vacancy menunggu lalu membaca `isActive === false` dan ditolak dengan `DepartmentInactiveException`.
  - **Batasan Klaim Deadlock (F-03):** Karena `DeactivateDepartment` hanya mengunci `departments` (`FOR UPDATE`) dan operasi Vacancy yang mengikuti urutan lock yang ditentukan (`job_vacancies` `FOR UPDATE` / insert baru lalu `departments` `FOR SHARE`) tidak membentuk urutan berlawanan, pola locking ini **tidak membentuk siklus deadlock antara `DeactivateDepartment` dan operasi Vacancy yang mengikuti urutan lock tersebut**.
  - **Cakupan Sistem Secara Umum:** Desain ini **tidak mengklaim bahwa seluruh sistem dijamin bebas deadlock**. Transaksi lain di luar pasangan operasi tersebut (misalnya transaksi paralel lintas modul atau urutan akses berbeda) tetap dapat mengalami deadlock PostgreSQL (`SQLSTATE 40P01`) maupun konflik transaksi Prisma (`P2034`). Penanganan error deadlock tetap mengikuti infrastruktur yang sudah tersedia (`mapPrismaDatabaseError` → `InfrastructureTransientDatabaseException` → `GlobalExceptionFilter` → HTTP `503 Service Unavailable`), tanpa menambahkan mekanisme retry baru tanpa persetujuan PO.

### C. Concurrency 2 — `CloseVacancy` (Stage 4A) vs `SubmitPublicApplication` (Persiapan Stage 4B)
- **`CloseVacancyUseCase` (Stage 4A):** Mengakuisisi `vacancyRepo.findByIdForUpdate(vacancyId, tx)` (`SELECT ... FOR UPDATE`), memanggil `vacancy.close(actor.userId, now)`, menyimpan, dan mencatat audit dalam satu transaksi.
- **`SubmitPublicApplicationUseCase` (Stage 4B — tidak diimplementasikan di Stage 4A):** Mengakuisisi `vacancyRepo.findByIdForShare(vacancyId, tx)` (`SELECT ... FOR SHARE`), memverifikasi (1) `PUBLISHED`, (2) `published_at <= now`, (3) `now < closing_at`, lalu menyimpan lamaran dalam transaksi yang sama.

---

## 14. Audit Logging Design

Menggunakan `IBusinessAuditLogRepository.append(event, tx)` secara atomik di dalam `IUnitOfWork.execute(tx)`:

| Action | `resourceType` | `resourceId` | `actorId` | `payloadBefore` | `payloadAfter` |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `DEPARTMENT_CREATED` | `Department` | `dept.id` | `actor.userId` | `null` | `{ name, code, description, isActive }` |
| `DEPARTMENT_UPDATED` | `Department` | `dept.id` | `actor.userId` | `{ name, code, description }` | `{ name, code, description }` |
| `DEPARTMENT_ACTIVATED` | `Department` | `dept.id` | `actor.userId` | `{ isActive: false }` | `{ isActive: true }` |
| `DEPARTMENT_DEACTIVATED` | `Department` | `dept.id` | `actor.userId` | `{ isActive: true }` | `{ isActive: false, reason }` |
| `VACANCY_CREATED` | `JobVacancy` | `vacancy.id` | `actor.userId` | `null` | `{ departmentId, title, slug, employmentType, workLocation, quota, status: 'DRAFT', closingAt }` |
| `VACANCY_UPDATED` | `JobVacancy` | `vacancy.id` | `actor.userId` | Snapshot sebelum update | Snapshot sesudah update |
| `VACANCY_PUBLISHED` | `JobVacancy` | `vacancy.id` | `actor.userId` | `{ status: 'DRAFT', publishedAt: null }` | `{ status: 'PUBLISHED', publishedAt }` |
| `VACANCY_CLOSED` | `JobVacancy` | `vacancy.id` | `actor.userId` | `{ status: 'PUBLISHED', closedAt: null, closedById: null }` | `{ status: 'CLOSED', closedAt, closedById, reason }` |
| `VACANCY_ARCHIVED` | `JobVacancy` | `vacancy.id` | `actor.userId` | `{ status: 'CLOSED', closedAt, closedById }` | `{ status: 'ARCHIVED', closedAt, closedById }` |

- **OQ-4A2-04 Compliance:** Pemanggilan `PublishVacancy` pada Vacancy yang sudah `PUBLISHED` ditolak sebelum mutasi sehingga **tidak menulis entri audit log baru**.

---

## 15. RBAC Mapping

100% menggunakan katalog 41 canonical permissions (FROZEN):

| Endpoint | Guard Decorator | Permission | SA | HRM | REC | INT | MGT |
| :--- | :--- | :--- | :-: | :-: | :-: | :-: | :-: |
| `GET /api/v1/departments` | `@RequirePermissions('departments.read')` | `departments.read` | ✅ | ✅ | ✅ | ❌ | ✅ |
| `GET /api/v1/departments/:departmentId` | `@RequirePermissions('departments.read')` | `departments.read` | ✅ | ✅ | ✅ | ❌ | ✅ |
| `POST /api/v1/departments` | `@RequirePermissions('departments.manage')` | `departments.manage` | ✅ | ✅ | ❌ | ❌ | ❌ |
| `PATCH /api/v1/departments/:departmentId` | `@RequirePermissions('departments.manage')` | `departments.manage` | ✅ | ✅ | ❌ | ❌ | ❌ |
| `POST /api/v1/departments/:departmentId/activate` | `@RequirePermissions('departments.manage')` | `departments.manage` | ✅ | ✅ | ❌ | ❌ | ❌ |
| `POST /api/v1/departments/:departmentId/deactivate` | `@RequirePermissions('departments.manage')` | `departments.manage` | ✅ | ✅ | ❌ | ❌ | ❌ |
| `GET /api/v1/vacancies` | `@RequirePermissions('vacancies.read')` | `vacancies.read` | ✅ | ✅ | ✅ | ❌ | ✅ |
| `GET /api/v1/vacancies/:vacancyId` | `@RequirePermissions('vacancies.read')` | `vacancies.read` | ✅ | ✅ | ✅ | ❌ | ✅ |
| `POST /api/v1/vacancies` | `@RequirePermissions('vacancies.create')` | `vacancies.create` | ✅ | ✅ | ✅ | ❌ | ❌ |
| `PATCH /api/v1/vacancies/:vacancyId` | `@RequirePermissions('vacancies.update')` | `vacancies.update` | ✅ | ✅ | ✅ | ❌ | ❌ |
| `POST /api/v1/vacancies/:vacancyId/publish` | `@RequirePermissions('vacancies.publish')` | `vacancies.publish` | ✅ | ✅ | ✅ | ❌ | ❌ |
| `POST /api/v1/vacancies/:vacancyId/close` | `@RequirePermissions('vacancies.close')` | `vacancies.close` | ✅ | ✅ | ✅ | ❌ | ❌ |
| `POST /api/v1/vacancies/:vacancyId/archive` | `@RequirePermissions('vacancies.archive')` | `vacancies.archive` | ✅ | ✅ | ❌ | ❌ | ❌ |
| `GET /api/v1/public/vacancies` | `@Public()` | *(none)* | — | — | — | — | — |
| `GET /api/v1/public/vacancies/:slug` | `@Public()` | *(none)* | — | — | — | — | — |

`vacancies.unpublish` tetap berada di katalog frozen dan tidak digunakan.

---

## 16. DTO and Response Contract

- **`DepartmentDto`:** `{ id, name, code, description, isActive, createdAt, updatedAt }`
- **`InternalVacancySummaryDto`:** `{ id, departmentId, title, slug, employmentType, workLocation, status, quota, publishedAt, closingAt, closedAt, closedById, createdById, createdAt, updatedAt }`
- **`InternalVacancyDetailDto`:** `InternalVacancySummaryDto` + `{ description, requirements, department: { id, name, code, isActive } }`
- **`PublicVacancySummaryDto` (R-04):** `{ id, departmentId, title, slug, employmentType, workLocation, quota, publishedAt, closingAt }`
- **`PublicVacancyDetailDto` (R-04):** `PublicVacancySummaryDto` + `{ description, requirements, department: { id, name, code } }` *(dilarang mengekspos `department.isActive`, `createdById`, `closedAt`, `closedById`)*.
- **Zod Request Schemas (`.strict()`):**
  - `CreateVacancyRequestSchema`: `departmentId` (UUID), `title` (1..255), `slug?` (3..100), `description` (min 1), `requirements` (min 1), `employmentType` (enum 4 nilai, default `'FULL_TIME'`), `workLocation` (1..100), `quota?` (int > 0 | null), `closingAt?` (ISO datetime | null).
  - `UpdateVacancyRequestSchema`: partial dari field di atas (minimal 1 field; jika `slug` dikirim pada Vacancy `PUBLISHED` dengan nilai berbeda → ditolak di Domain/Use Case dengan `400 INVALID_VACANCY_TRANSITION`).
  - `PublishVacancyRequestSchema`: optional `{ publishedAt?: ISO datetime }`.
  - `CloseVacancyRequestSchema`: optional `{ reason?: string(1..500) }`.
  - `ArchiveVacancyRequestSchema`: optional `{}`.

---

## 17. Testing Strategy

1. **Domain Unit Tests (`vacancy.domain.test.ts` & `department.domain.test.ts`):**
   - Lifecycle satu arah, penolakan `PUBLISHED → DRAFT` & `PUBLISHED → PUBLISHED` (OQ-4A2-04), terminalitas `CLOSED` & `ARCHIVED`.
   - Slug frozen saat `PUBLISHED` namun field lain tetap dapat di-update (OQ-4A2-03).
   - Closure consistency invariant (R-01): konstruktor menolak `CLOSED`/`ARCHIVED` tanpa `closedAt`/`closedById` dan menolak `DRAFT`/`PUBLISHED` dengan `closedAt`/`closedById`.
   - `DepartmentCode` valid & invalid cases: panjang `<2`, `>20`, leading/trailing `-`/`_`, consecutive `--`/`__`/`-_`, lowercase/spaces (R-03).
   - Exclusive deadline boundary (`-1ms`, `0ms`, `+1ms`), `closingAt > publishedAt`, `quota > 0`, `requirements` non-empty.
   - Verifikasi tidak ada import `DateRange` (OQ-4A2-01).
2. **Application Unit Tests (`department.application.test.ts` & `vacancy.application.test.ts`):**
   - Semua 6 Department Use Cases + 9 Vacancy Use Cases.
   - Verifikasi `findByIdForShare` dipakai pada `CreateVacancy`, `UpdateVacancy` (saat department berubah), `PublishVacancy`, dan `findByIdForUpdate` pada `DeactivateDepartment` (R-02).
   - Verifikasi `PublishVacancy` pada Vacancy `PUBLISHED` melempar `InvalidVacancyTransitionException`, tidak mengubah `publishedAt`/`updatedAt`, dan tidak menulis audit log (OQ-4A2-04).
   - Verifikasi `UpdateVacancy` menolak perubahan `slug` saat `PUBLISHED`, namun mengizinkan update `title`/`description`/`closingAt` (OQ-4A2-03).
   - Verifikasi `ListPublicVacancies` & `GetPublicVacancyDetail` tetap mengembalikan Vacancy `PUBLISHED` ketika Department nonaktif dan tidak mengekspos `department.isActive` (R-04).
   - Defense-in-depth `PermissionDeniedException`, atomic audit log, rollback saat error.
3. **Infrastructure PostgreSQL Tests (`prisma-department-vacancy.repository.test.ts`):**
   - CRUD + unique `code` (`DUPLICATE_DEPARTMENT_CODE`) & unique `slug` (`DUPLICATE_VACANCY_SLUG`).
   - CHECK constraints live PostgreSQL: `chk_job_vacancies_status`, `chk_job_vacancies_closure_consistency` (R-01: tolak `CLOSED` tanpa `closed_at`/`closed_by_id` dan tolak `DRAFT`/`PUBLISHED` dengan `closed_at`/`closed_by_id`), `chk_departments_code_format` (R-03: tolak panjang `<2`/`>20`, leading/trailing/consecutive separator), `chk_job_vacancies_dates`, `chk_job_vacancies_quota`.
   - **Concurrency PostgreSQL Tests (R-02):** `findByIdForShare` (Vacancy op) vs `findByIdForUpdate` (`DeactivateDepartment`) pada dua transaksi paralel: (a) Vacancy lock dulu → Deactivate menunggu commit; (b) Deactivate lock dulu → Vacancy menunggu lalu membaca `isActive === false` dan ditolak `DepartmentInactiveException`.
   - **Concurrency PostgreSQL Tests (Stage 4B prep):** `findByIdForUpdate` (`CloseVacancy`) vs `findByIdForShare` (simulated Apply).
   - Public query: exclusive deadline (`-1ms`, `0ms`, `+1ms`), future `publishedAt`, `CLOSED`/`ARCHIVED` terfilter, dan **Vacancy `PUBLISHED` tetap tampil setelah Department dinonaktifkan (R-04)**.
4. **HTTP Presentation Unit Tests (`department-vacancy-http.unit.test.ts`):**
   - Zod `.strict()`, `@RequirePermissions` & `@Public()`, `no-store` headers pada internal routes, HTTP `400` untuk `InvalidVacancyTransitionException` & `DepartmentInactiveException` (OQ-4A2-02), `409` untuk `VacancyAlreadyClosedException` & duplicate, pagination.
5. **PostgreSQL-Backed HTTP E2E (`department-vacancy-postgresql.e2e.test.ts`):**
   - Real `AppModule` + PostgreSQL `mso_recruitment` + real auth cookies.
   - Department CRUD + deactivate + penolakan Create/Update/Publish Vacancy pada Department nonaktif + Vacancy `PUBLISHED` tetap `200` pada public API setelah Department nonaktif (R-04).
   - **Matriks 12 Skenario Wajib Aturan Edit & Lifecycle Vacancy:**
     1. `DRAFT` dapat diedit (termasuk `slug`).
     2. `PUBLISHED` dapat diedit (tanpa approval/publish ulang).
     3. Perubahan `PUBLISHED` langsung terlihat pada `GET /api/v1/public/vacancies` (public list) dan `GET /api/v1/public/vacancies/:slug` (public detail).
     4. Update `PUBLISHED` tidak mengubah `published_at`.
     5. Update `PUBLISHED` menolak perubahan `slug` (`400 INVALID_VACANCY_TRANSITION`) dan mempertahankan `slug` lama.
     6. Update `PUBLISHED` tidak mengubah `status` (tetap `PUBLISHED`).
     7. `PUBLISHED` tidak dapat dikembalikan menjadi `DRAFT` (`400`) dan tidak dapat di-publish ulang (`400`, OQ-4A2-04).
     8. `CLOSED` tidak dapat diedit (`409 VACANCY_ALREADY_CLOSED`).
     9. `ARCHIVED` tidak dapat diedit (`400 INVALID_VACANCY_TRANSITION`, read-only).
     10. Update `departmentId` pada Vacancy `PUBLISHED` hanya menerima Department aktif (via `FOR SHARE` locking R-02) dan menolak Department nonaktif (`400 DEPARTMENT_INACTIVE`).
     11. Public query tetap menampilkan Vacancy `PUBLISHED` meskipun Department-nya kemudian dinonaktifkan (R-04).
     12. Business audit log mencatat setiap perubahan Vacancy `PUBLISHED` (`VACANCY_UPDATED` dengan `payloadBefore` & `payloadAfter`).
   - Concurrency E2E (`DeactivateDepartment` vs `CreateVacancy`/`PublishVacancy`, dan `CloseVacancy` vs `FOR SHARE`).
   - Explicit fixture ownership tracking & clean table count verification.

---

## 18. File-Level Implementation Plan

| Sub-Stage | Target File(s) | Ringkasan |
| :--- | :--- | :--- |
| **Stage 4A.3 — Migration, Domain & Shared Types** | • `apps/api/prisma/migrations/<ts>_align_vacancies_and_departments_constraints/migration.sql` (OQ-4A1-02, R-01, R-03)<br>• `apps/api/prisma/schema.prisma`<br>• `packages/shared-types/src/enums.ts` (OQ-4A1-06)<br>• **Hapus:** `apps/api/src/modules/vacancy/domain/value-objects/date-range.vo.ts` (OQ-4A2-01)<br>• `apps/api/src/modules/vacancy/domain/**` (`Department`, `DepartmentCode`, update `JobVacancy`, `VacancyLifecyclePolicy`, exceptions, `index.ts`)<br>• `apps/api/src/application/ports/repositories/vacancy.repositories.ts` (tambah `findByIdForShare`/`findByIdForUpdate` pada `IDepartmentRepository` per R-02, hapus `updateStatus`, tambah filter)<br>• `apps/api/test/domain/vacancy.domain.test.ts` & `department.domain.test.ts` | Forward migration (status + closure consistency R-01 + department code R-03) + alignment Domain, Core Ports, Shared Types + Domain unit tests. |
| **Stage 4A.4 — Department End-to-End Foundation** | • `apps/api/src/infrastructure/di/port.tokens.ts` (`DEPARTMENT_REPOSITORY_PORT`)<br>• `apps/api/src/infrastructure/repositories/prisma-department.repository.ts` (termasuk `FOR SHARE`/`FOR UPDATE` R-02)<br>• `apps/api/src/infrastructure/persistence/persistence.module.ts`<br>• `apps/api/src/modules/vacancy/application/use-cases/department/*.use-case.ts` (6 files) & `dtos/department.dtos.ts`<br>• `apps/api/src/modules/vacancy/presentation/controllers/departments.controller.ts` & `dtos/department.http-dto.ts`<br>• Unit & PG integration tests | Department Management lengkap sebelum Vacancy HTTP API. |
| **Stage 4A.5 — Vacancy Infrastructure Adapters** | • `apps/api/src/infrastructure/di/port.tokens.ts` (`JOB_VACANCY_REPOSITORY_PORT`)<br>• `apps/api/src/infrastructure/repositories/prisma-job-vacancy.repository.ts` (termasuk `FOR UPDATE`/`FOR SHARE`, P2002, public query R-04)<br>• `apps/api/src/infrastructure/persistence/persistence.module.ts`<br>• `apps/api/test/infrastructure/prisma-department-vacancy.repository.test.ts` (termasuk concurrency R-02 & R-01/R-03/R-04) | `PrismaJobVacancyRepository` + locking + public query + PG tests. |
| **Stage 4A.6 — Vacancy Application Use Cases** | • `apps/api/src/modules/vacancy/application/use-cases/vacancy/*.use-case.ts` (9 files) & `dtos/vacancy.dtos.ts`<br>• `apps/api/test/application/vacancy.application.test.ts` | 7 internal + 2 public Use Cases + unit tests. |
| **Stage 4A.7 — Vacancy HTTP Presentation** | • `apps/api/src/modules/vacancy/presentation/controllers/vacancies.controller.ts`<br>• `apps/api/src/modules/vacancy/presentation/controllers/public-vacancies.controller.ts`<br>• `apps/api/src/modules/vacancy/presentation/dtos/vacancy.http-dto.ts`<br>• `apps/api/src/modules/vacancy/presentation/middleware/vacancy-no-store.middleware.ts`<br>• `apps/api/src/modules/vacancy/vacancy.module.ts` & registrasi di `apps/api/src/app.module.ts`<br>• `apps/api/test/presentation/department-vacancy-http.unit.test.ts` | Internal + Public HTTP API + unit tests. |
| **Stage 4A.8 — PostgreSQL HTTP E2E** | • `apps/api/test/e2e/department-vacancy-postgresql.e2e.test.ts` | Full PostgreSQL HTTP E2E + concurrency & cleanup verification. |

---

## 19. Dependencies and Risks

1. **Legacy Snapshot Tests (Known Baseline Technical Debt):** `test/application/core-ports.test.ts` dan `test/application/identity-access.application.test.ts` memiliki file-count assertion lama (frozen); penambahan file baru tidak boleh memodifikasi test frozen tersebut.
2. **Frozen Stage 3C.2 (`GlobalExceptionFilter`):** Sesuai OQ-4A2-02, `GlobalExceptionFilter` tidak diubah; klien HTTP menerima `400 Bad Request` dengan error code eksplisit (`INVALID_VACANCY_TRANSITION`, `DEPARTMENT_INACTIVE`) dan `409 Conflict` untuk `VACANCY_ALREADY_CLOSED`, `VACANCY_NOT_OPEN_FOR_APPLICATION`, serta `DUPLICATE_*`.
3. **Migration Safety, Explicit Transaction & Operational Risks (F-01, F-02, F-03):** `migration.sql` menggunakan `BEGIN;` dan `COMMIT;` secara eksplisit (tidak mengasumsikan pembungkusan transaksi otomatis oleh Prisma Migrate). Preflight & migration gate mencegah perubahan diam-diam pada legacy status (`OPEN`/`PAUSED`) maupun pengisian sintetis `closed_at`/`closed_by_id`. Transaksi eksplisit tidak menghilangkan seluruh risiko operasional migration (seperti lock contention `ACCESS EXCLUSIVE`, timeout, atau kebutuhan backup pra-migration).
4. **Concurrency & Deadlock Handling:** Pola locking R-02 tidak membentuk siklus deadlock antara `DeactivateDepartment` dan operasi Vacancy yang mengikuti urutan lock yang ditentukan. Transaksi lain tetap berpotensi mengalami deadlock (`40P01`/`P2034`) yang ditangani oleh infrastruktur error mapping existing (`mapPrismaDatabaseError` → `503 Service Unavailable`) tanpa menambah mekanisme retry baru.

---

## 20. Open Questions / PO Decisions

Seluruh keputusan desain Stage 4A.2 telah final dan disetujui oleh Product Owner (selaras 1:1 dengan §2.2 dan seluruh bagian teknis terkait):

| ID | Keputusan Final Product Owner | Status |
| :--- | :--- | :---: |
| **OQ-4A2-01** | Hapus `date-range.vo.ts` dan export `DateRange` dari `vacancy/domain/index.ts`. | **APPROVED — PO DECISION FINAL** |
| **OQ-4A2-02** | HTTP error mapping tetap mengikuti `GlobalExceptionFilter` (Stage 3C.2 FROZEN) dengan default HTTP `400` untuk `InvalidVacancyTransitionException` & `DepartmentInactiveException`. | **APPROVED — PO DECISION FINAL** |
| **OQ-4A2-03** | `slug` hanya boleh diubah saat `DRAFT`; tidak dapat diubah setelah Vacancy berstatus `PUBLISHED` (ditolak dengan `InvalidVacancyTransitionException`). | **APPROVED — PO DECISION FINAL** |
| **OQ-4A2-04** | Publish ulang pada Vacancy yang sudah `PUBLISHED` ditolak dengan `InvalidVacancyTransitionException` (bukan idempotent `200 OK`, tanpa ubah `publishedAt`/`updatedAt`, tanpa audit log baru). | **APPROVED — PO DECISION FINAL** |
| **R-01** | Closure consistency CHECK constraint ketat: `DRAFT`/`PUBLISHED` wajib `closed_at IS NULL AND closed_by_id IS NULL`; `CLOSED`/`ARCHIVED` wajib `closed_at IS NOT NULL AND closed_by_id IS NOT NULL`. | **APPROVED — PO DECISION FINAL** |
| **R-02** | Department locking menggunakan `FOR SHARE` (`CreateVacancy`, `UpdateVacancy` saat `departmentId` berubah, `PublishVacancy`) dan `FOR UPDATE` (`DeactivateDepartment`) melalui `IUnitOfWork` existing. | **APPROVED — PO DECISION FINAL** |
| **R-03** | `DepartmentCode` CHECK constraint (`chk_departments_code_format`) diselaraskan 1:1 dengan aturan Domain (`2..20`, `upper(trim(code))`, `^[A-Z0-9]+(?:[-_][A-Z0-9]+)*$`). | **APPROVED — PO DECISION FINAL** |
| **R-04** | Vacancy berstatus `PUBLISHED` tetap tampil secara publik (list & detail) meskipun Department terkait kemudian dinonaktifkan; public query tidak memfilter `department.isActive` dan Public DTO tidak mengekspos `department.isActive`. | **APPROVED — PO DECISION FINAL** |
| **PO-EDIT-PUB** | Vacancy berstatus `PUBLISHED` tetap boleh diedit dan perubahan langsung tampil secara publik setelah berhasil disimpan tanpa approval atau publish ulang; `slug`, `status` (`PUBLISHED`), dan `published_at` tidak berubah; tercatat pada business audit log (`VACANCY_UPDATED`). | **APPROVED — PO DECISION FINAL** |

*(Tidak ada Open Question yang tersisa — 0 pending/unresolved items.)*

---

## Verification (Document-Only / Read-Only Compliance)

- **File yang diubah:** Hanya 1 dokumen desain: `docs/STAGE-4A.2-VACANCY-DEPARTMENT-TECHNICAL-DESIGN.md`.
- **Production code / Prisma schema / Migrations / Database / `.env` / Dependencies / Tests / Git:** **0 perubahan**.
- **Konsistensi:** Seluruh 9 keputusan final PO (`OQ-4A2-01..04`, `R-01..04`, `PO-EDIT-PUB`), batasan klaim deadlock, dan urutan 11 langkah migrasi (`F-01`, `F-02`, `F-03`) telah selaras secara konsisten di seluruh dokumen (§1–§20) tanpa konflik internal.

**`STAGE 4A.2 DOCUMENT REVISION COMPLETE — PENDING FINAL PO REVIEW`**  
**STOP — Menunggu review dan persetujuan eksplisit Product Owner sebelum memulai Stage 4A.3.**
