# STAGE 4A.1 — EXISTING VACANCY MODULE AUDIT

**Project:** Recruitment Management System (RMS)  
**Repository:** `mso-rekrutmen`  
**Stage:** `4A.1` — Existing Vacancy Module Audit  
**Mode:** STRICT READ-ONLY AUDIT (Zero Production Code / Schema / DB Changes)  
**Baseline:** Stage 3C.5-D APPROVED & CLOSED (Stages 2.2, 3B, 3C.2, 3C.3, 3C.4, 3C.5 FROZEN)  
**Date:** 2026-11-24  

---

## A. Executive Summary

Audit menyeluruh terhadap modul **Vacancy Management** menunjukkan bahwa fondasi **Domain** dan **Core Ports** telah tersedia secara parsial, namun **Application Layer**, **Infrastructure Layer**, dan **HTTP API** belum diimplementasikan sama sekali (`0%`).

Selain itu, audit menemukan **beberapa ketidaksesuaian struktural kritis (critical blockers)** antara Domain, Database Schema/PostgreSQL, `packages/shared-types`, dan aturan bisnis yang harus diputuskan dan diselesaikan sebelum implementasi Stage 4A dilanjutkan:

1. **CRITICAL BLOCKER — Database CHECK Constraint Menolak Status `PUBLISHED`:**  
   Constraint aktual di migrasi `20261110110000_init_recruitment_schema` dan live PostgreSQL `mso_recruitment` (`chk_job_vacancies_status`) masih berisi `IN ('DRAFT', 'OPEN', 'PAUSED', 'CLOSED', 'ARCHIVED')`. Nilai `'PUBLISHED'` yang diwajibkan Domain dan `docs/DATABASE.md` **tidak ada dalam constraint** dan akan gagal dengan error PostgreSQL `23514` (`check_violation`) saat publish dijalankan.
2. **Schema ↔ Domain Field Mismatch:**  
   - Tabel `job_vacancies` memiliki kolom wajib `employment_type` (`NOT NULL`), `work_location` (`NOT NULL`), `requirements` (`NOT NULL`), dan `quota` (`NULLABLE, > 0`), namun `JobVacancy` entity **tidak memiliki** `employmentType`, `workLocation`, maupun `quota`, dan memperlakukan `requirements` sebagai nullable.
   - Sebaliknya, `JobVacancy` entity memiliki `closedAt` dan `closedById`, namun kedua kolom tersebut **belum ada** di tabel `job_vacancies` (migrasi proposal Phase 1.3 `enhance_job_vacancies_closure_tracking` belum pernah dibuat).
3. **Konflik Kebijakan Lifecycle (`PUBLISHED → DRAFT` / `unpublish`):**  
   Prompt Stage 4A.1 menyatakan lifecycle *"bersifat satu arah (`DRAFT → PUBLISHED → CLOSED → ARCHIVED`)"*, sedangkan implementasi aktual `VacancyLifecyclePolicy`, `JobVacancy.unpublish()`, `vacancy.domain.test.ts`, dan katalog RBAC (`vacancies.unpublish`) **secara eksplisit mengizinkan transisi balik `PUBLISHED → DRAFT`**. Diperlukan keputusan final Product Owner.
4. **Hard Foreign Key Dependency ke `departments`:**  
   Kolom `job_vacancies.department_id` bersifat `NOT NULL` dengan FK `ON DELETE RESTRICT` ke `departments(id)`. Karena modul **Department Management** belum memiliki Application Use Cases, Infrastructure Repository, maupun HTTP API (dan tabel `departments` kosong), Vacancy tidak dapat dibuat atau diuji secara end-to-end tanpa implementasi/provisioning Department terlebih dahulu.
5. **Drift pada `packages/shared-types`:**  
   `packages/shared-types/src/enums.ts` masih mendefinisikan `VacancyStatuses = ['DRAFT', 'OPEN', 'PAUSED', 'CLOSED', 'ARCHIVED']` (legacy).

**Tingkat Kesiapan Implementasi:** **BELUM SIAP LANGSUNG CODING** — memerlukan resolusi keputusan Product Owner (Stage 4A.2 Design) dan 1 forward migration PostgreSQL sebelum implementasi Infrastructure, Application, dan HTTP API dapat berjalan bersih.

---

## B. Existing Implementation Inventory

| Kategori | File | Tanggung Jawab Aktual |
| :--- | :--- | :--- |
| **Domain Entity** | `apps/api/src/modules/vacancy/domain/entities/job-vacancy.entity.ts` | Entity `JobVacancy` dengan state machine methods (`publish`, `unpublish`, `close`, `archive`, `setDeadline`, `updateContent`) dan evaluasi penerimaan lamaran (`isOpenForApplication`, `assertOpenForApplication` dengan exclusive deadline). |
| **Domain Policy** | `apps/api/src/modules/vacancy/domain/policies/vacancy-lifecycle.policy.ts` | `VacancyLifecyclePolicy` & tipe `VacancyStatus` (`DRAFT \| PUBLISHED \| CLOSED \| ARCHIVED`). Menegakkan aturan transisi dan terminalitas `CLOSED` & `ARCHIVED`. |
| **Domain Value Object** | `apps/api/src/modules/vacancy/domain/value-objects/vacancy-slug.vo.ts` | `VacancySlug` VO: normalisasi lowercase, regex `^[a-z0-9]+(?:-[a-z0-9]+)*$`, panjang 3–100 karakter, dan helper `fromTitle()`. |
| **Domain Value Object** | `apps/api/src/modules/vacancy/domain/value-objects/date-range.vo.ts` | `DateRange` VO: validasi `startDate <= endDate`, `includes()`, `isExpired()`. **Catatan: tidak direferensikan oleh `JobVacancy` dan memakai inclusive end-date semantics.** |
| **Domain Exceptions** | `apps/api/src/modules/vacancy/domain/exceptions/vacancy.exceptions.ts` | 5 domain exceptions: `InvalidVacancyTransitionException`, `VacancyAlreadyClosedException`, `VacancyNotOpenForApplicationException`, `InvalidVacancySlugException`, `InvalidDateRangeException`. |
| **Domain Barrel** | `apps/api/src/modules/vacancy/domain/index.ts` | Re-export seluruh simbol domain Vacancy. |
| **Domain Unit Test** | `apps/api/test/domain/vacancy.domain.test.ts` | 9 unit test (4 suites) menguji `VacancySlug`, `VacancyLifecyclePolicy`, `JobVacancy` lifecycle, dan exclusive deadline semantics. |
| **Core Ports** | `apps/api/src/application/ports/repositories/vacancy.repositories.ts` | Mendefinisikan `IJobVacancyRepository`, `IDepartmentRepository`, `DepartmentRecord`, `PublicVacancyFilterParams`, dan `InternalVacancyFilterParams`. |
| **Database Schema** | `apps/api/prisma/schema.prisma` | Model `Department` (`departments`, lines 69–82) dan `JobVacancy` (`job_vacancies`, lines 84–110). |
| **Database Migration** | `apps/api/prisma/migrations/20261110110000_init_recruitment_schema/migration.sql` | DDL pembuatan `departments` & `job_vacancies`, index, FK `ON DELETE RESTRICT`, dan CHECK constraints (`chk_job_vacancies_status`, `chk_job_vacancies_dates`, `chk_job_vacancies_employment_type`, `chk_job_vacancies_quota`, `chk_job_vacancies_slug_normalized`, `chk_departments_code_format`). |
| **HTTP Error Mapping** | `apps/api/src/common/http/filters/global-exception.filter.ts` | Sudah mengimpor dan memetakan `VacancyAlreadyClosedException` & `VacancyNotOpenForApplicationException` ke `409 Conflict`. Exception domain lainnya jatuh ke default `400 Bad Request`. |
| **RBAC Catalog & Seed** | `docs/RBAC.md` & `apps/api/prisma/seeds/canonical-permissions.seed.ts` | 7 canonical permissions `vacancies.*` dan 2 canonical permissions `departments.*` sudah terdaftar lengkap dalam katalog 41 permissions. |
| **Shared Types** | `packages/shared-types/src/enums.ts` | Mendefinisikan `VacancyStatuses` (masih memuat status legacy `OPEN` & `PAUSED`, belum `PUBLISHED`). |

---

## C. Audit per Layer

| Layer | Kondisi | Temuan | Rekomendasi |
| :--- | :--- | :--- | :--- |
| **Domain** | **NEEDS PRODUCT OWNER DECISION** | 1. `JobVacancy`, `VacancySlug`, `VacancyLifecyclePolicy`, dan exclusive deadline (`now < applicationDeadlineAt`) sudah solid (9/9 test pass).<br>2. `VacancyLifecyclePolicy` mengizinkan `PUBLISHED → DRAFT` (`unpublish()`), berbeda dari pernyataan satu arah pada brief.<br>3. `JobVacancy` belum memuat `employmentType`, `workLocation`, dan `quota` yang wajib/tersedia di DB, serta mengizinkan `requirements = null` padahal DB `NOT NULL`.<br>4. `DateRange` VO tidak dipakai dan menggunakan inclusive end-date (`now > endDate`) yang bertentangan dengan exclusive deadline.<br>5. Konstruktor & `updateContent()` tidak memvalidasi `title`/`description` kosong; `publish()`/`setDeadline()` tidak memvalidasi `closingAt > publishedAt`.<br>6. Tidak ada Domain Events (belum dipakai di modul lain juga; RMS menggunakan `IBusinessAuditLogRepository` di Application Layer). | Selesaikan keputusan PO terkait `unpublish`, field entity (`employmentType`, `workLocation`, `quota`, `requirements`), serta alignment `DateRange` pada Stage 4A.2 Design. Tambahkan validasi invariant yang kurang tanpa melanggar kemurnian domain. |
| **Core Ports** | **PARTIALLY COMPLETE** | 1. `IJobVacancyRepository` sudah mendefinisikan `findById`, `findBySlug`, `findByIdForUpdate` (`FOR UPDATE`), `findByIdForShare` (`FOR SHARE`), `save`, `updateStatus`, `findPublicOpenVacancies`, `findInternalVacancies`.<br>2. `IDepartmentRepository` sudah ada (`findById`, `findByCode`, `findAll`, `save`), namun `findById`/`findByCode`/`findAll` belum menerima `tx?: ITransactionContext`.<br>3. `InternalVacancyFilterParams` belum mendukung filter `search` (berbeda dari `PublicVacancyFilterParams` dan pola `ListUsers`/`ListRoles`).<br>4. Belum ada DI token `JOB_VACANCY_REPOSITORY_PORT` dan `DEPARTMENT_REPOSITORY_PORT` di `src/infrastructure/di/port.tokens.ts`.<br>5. Metode `updateStatus(id, status, tx)` berpotensi redundant atau bypass domain invariants jika tidak dibatasi (karena transisi mengubah `publishedAt`, `closedAt`, `closedById`, `updatedAt`). | Lengkapi kontrak port pada Stage 4A.2/4A.3: tambahkan `search?: string` pada `InternalVacancyFilterParams`, tambahkan `tx?: ITransactionContext` pada metode baca `IDepartmentRepository`, dan daftarkan DI tokens saat tahap Infrastructure. |
| **Database Schema** | **NEEDS CORRECTION** | 1. **CRITICAL:** `chk_job_vacancies_status` pada migrasi `20261110110000_init_recruitment_schema` dan live DB `mso_recruitment` adalah `status IN ('DRAFT', 'OPEN', 'PAUSED', 'CLOSED', 'ARCHIVED')` — **`'PUBLISHED'` DITOLAK DB!**<br>2. Kolom `closed_at` dan `closed_by_id` (diperlukan `JobVacancy` entity & tercatat pada proposal Phase 1.3 `docs/DATABASE.md` §2.B item 9) **belum ada** di `schema.prisma` maupun migrasi.<br>3. `job_vacancies.requirements` bertipe `TEXT NOT NULL`, tidak sinkron dengan Domain (`string \| null`).<br>4. `job_vacancies.slug` bertipe `VARCHAR(255)` sementara `VacancySlug` VO membatasi max 100 karakter (aman, DB lebih longgar).<br>5. `chk_job_vacancies_dates` (`closing_at IS NULL OR published_at IS NULL OR closing_at > published_at`) sudah sangat baik dan konsisten.<br>6. Tabel `departments` sudah lengkap (`code` unique + `chk_departments_code_format` uppercase trim, `is_active` indexed). | Buat **1 forward migration baru** (tanpa menyentuh migrasi frozen) yang disetujui PO untuk:<br>- Mengganti `chk_job_vacancies_status` menjadi `('DRAFT', 'PUBLISHED', 'CLOSED', 'ARCHIVED')`.<br>- Menambahkan `closed_at TIMESTAMPTZ(6)` dan `closed_by_id UUID FK → users(id) ON DELETE RESTRICT` (sesuai `docs/DATABASE.md` §2.B #9).<br>- Menyelaraskan nullability `requirements` sesuai keputusan PO. |
| **Application** | **NOT IMPLEMENTED** | Belum ada direktori `apps/api/src/modules/vacancy/application/` maupun satu pun Use Case atau DTO untuk Vacancy maupun Department. | Desain dan implementasikan Application Use Cases (Create, GetDetail, ListInternal, ListPublic, GetPublicDetail, Update, Publish, Close, Archive, dan Unpublish jika disetujui PO) + Audit Logging + Transaction Boundaries. |
| **Infrastructure** | **NOT IMPLEMENTED** | Belum ada `PrismaJobVacancyRepository`, `PrismaDepartmentRepository`, mapper Domain↔Persistence, DI token di `port.tokens.ts`, maupun registrasi provider di `PersistenceModule`. | Implementasikan `PrismaJobVacancyRepository` (termasuk row-level locking `FOR UPDATE` & `FOR SHARE`, P2002 slug conflict mapping, dan query public open vacancies dengan exclusive deadline) serta `PrismaDepartmentRepository` setelah migrasi disetujui. |
| **HTTP API** | **NOT IMPLEMENTED** | Belum ada `VacancyModule`, `VacanciesController`, `PublicVacanciesController`, `DepartmentsController`, Zod DTOs, maupun registrasi modul di `AppModule`. `GlobalExceptionFilter` (frozen) sudah memetakan 2 exception Vacancy ke `409 Conflict` dan sisanya ke `400 Bad Request`. | Implementasikan internal endpoints (`/api/v1/vacancies/...`) dengan `@RequirePermissions(...)` sesuai `docs/RBAC.md` + public read-only endpoints (`@Public()` `GET /api/v1/public/vacancies` & `/:slug` jika masuk scope 4A) + Zod validation + `no-store` middleware untuk internal endpoints. |

---

## D. Business Rules Verification

| # | Aturan Bisnis yang Disepakati | Implementasi Aktual | Status Kesesuaian | Gap yang Ditemukan |
| :-: | :--- | :--- | :---: | :--- |
| 1 | Status resmi: `DRAFT`, `PUBLISHED`, `CLOSED`, `ARCHIVED` (`OPEN` & `PAUSED` dilarang) | Domain (`VacancyLifecyclePolicy`): sesuai (`DRAFT \| PUBLISHED \| CLOSED \| ARCHIVED`).<br>DB (`chk_job_vacancies_status`) & `packages/shared-types`: masih `DRAFT, OPEN, PAUSED, CLOSED, ARCHIVED`. | **TIDAK SESUAI (DB & Shared Types)** | **CRITICAL BLOCKER:** PostgreSQL menolak `status = 'PUBLISHED'`; `shared-types` belum diperbarui. |
| 2 | Lifecycle bersifat satu arah (`DRAFT → PUBLISHED → CLOSED → ARCHIVED`) | `VacancyLifecyclePolicy` mengizinkan `PUBLISHED → DRAFT` (`unpublish()`). `docs/RBAC.md` juga memiliki `vacancies.unpublish`. | **KONFLIK / PERLU KEPUTUSAN PO** | Perlu konfirmasi PO: apakah `PUBLISHED → DRAFT` (`UnpublishVacancy`) tetap dipertahankan (sesuai Domain & RBAC) atau dihapus agar murni satu arah. |
| 3 | `CLOSED` adalah status terminal untuk publikasi (tidak boleh reopen ke `PUBLISHED` atau `DRAFT`) | `VacancyLifecyclePolicy.assertCanTransition` melempar `VacancyAlreadyClosedException` untuk `CLOSED → PUBLISHED` dan `CLOSED → DRAFT`. `updateContent()` & `setDeadline()` juga menolak saat `CLOSED`. | **SESUAI (Domain)** | Belum ada proteksi level DB/Use Case locking (`FOR UPDATE`) karena Application & Infrastructure belum diimplementasikan. |
| 4 | `ARCHIVED` hanya dapat dicapai melalui transisi yang diizinkan (`CLOSED → ARCHIVED`) dan permanen terminal | `VacancyLifecyclePolicy`: `CLOSED: ['ARCHIVED']`, `ARCHIVED: []`. `DRAFT → ARCHIVED` dan `PUBLISHED → ARCHIVED` ditolak dengan `InvalidVacancyTransitionException`. | **SESUAI (Domain)** | Tidak ada gap di Domain. |
| 5 | Vacancy `DRAFT` tidak dapat menerima lamaran | `JobVacancy.isOpenForApplication()` & `assertOpenForApplication()` menolak semua status `!== 'PUBLISHED'`. | **SESUAI (Domain)** | Belum ada implementasi query SQL pada `findPublicOpenVacancies()`. |
| 6 | Vacancy harus `PUBLISHED` untuk dapat menerima lamaran | `JobVacancy.isOpenForApplication()` memeriksa `status === 'PUBLISHED' && publishedAt !== null && publishedAt <= now && closedAt === null`. | **SESUAI (Domain)** | Konsisten di Domain; perlu direplikasi identik pada query `PrismaJobVacancyRepository.findPublicOpenVacancies()`. |
| 7 | Deadline bersifat eksklusif (`now < deadline` diterima; `now >= deadline` ditolak) | `JobVacancy.isOpenForApplication()` & `assertOpenForApplication()` menggunakan `now.getTime() >= this._applicationDeadlineAt.getTime()` (teruji dengan boundary `-1ms`, `0ms`, `+1ms` di `vacancy.domain.test.ts`). | **SESUAI (`JobVacancy`) / KONFLIK (`DateRange` VO)** | `DateRange.isExpired()` dan `DateRange.includes()` masih memakai inclusive semantics (`>`). Jika `DateRange` dipertahankan, perlu diperbaiki atau dihapus agar tidak menimbulkan bug di masa depan. |
| 8 | `published_at` tidak boleh berada di masa depan ketika vacancy mulai menerima lamaran | `JobVacancy.isOpenForApplication()` memeriksa `!this._publishedAt \|\| this._publishedAt.getTime() > now.getTime()` → `false` / throw `VacancyNotOpenForApplicationException`. | **SESUAI (Domain)** | `publish(at)` memakai `this._publishedAt = this._publishedAt ?? at`, sehingga jika pernah di-publish lalu unpublish dan re-publish, `publishedAt` lama tetap dipakai (perlu konfirmasi apakah diharapkan demikian). |
| 9 | Konsistensi tanggal: `closing_at > published_at` | DB memiliki `chk_job_vacancies_dates`: `closing_at IS NULL OR published_at IS NULL OR closing_at > published_at`. Domain `publish()` & `setDeadline()` **tidak** memvalidasi ini. | **PARTIAL** | Domain tidak mencegah `closingAt <= publishedAt`; pelanggaran baru akan tertangkap saat insert/update ke PostgreSQL. |
| 10 | Relasi Vacancy dengan Department aktif | DB memiliki FK `department_id NOT NULL REFERENCES departments(id) ON DELETE RESTRICT`. Domain tidak memeriksa status aktif Department (memang tanggung jawab Application Use Case). | **BELUM DIIMPLEMENTASIKAN (Application)** | Create/Update Vacancy Use Case wajib memverifikasi `department` ada dan `isActive === true`. |

---

## E. Database and Relationship Assessment

### 1. Kondisi Aktual Tabel `job_vacancies` & `departments`

Berdasarkan inspeksi langsung `prisma/schema.prisma`, `20261110110000_init_recruitment_schema/migration.sql`, dan query read-only `pg_constraint` pada PostgreSQL `mso_recruitment`:

- **Tabel `departments`**:
  - Kolom: `id` (UUID PK), `name` (VARCHAR 100 NOT NULL), `code` (VARCHAR 20 UNIQUE NOT NULL), `description` (TEXT nullable), `is_active` (BOOLEAN default `true`), `created_at`, `updated_at`.
  - Constraint: `chk_departments_code_format` (`code <> '' AND code = upper(trim(code))`), index `departments_code_key`, `departments_is_active_idx`.
  - Status di `mso_recruitment`: **0 baris** (belum ada seed maupun CRUD API).
- **Tabel `job_vacancies`**:
  - Kolom: `id`, `department_id` (NOT NULL), `title` (VARCHAR 255), `slug` (VARCHAR 255 UNIQUE), `description` (TEXT), `requirements` (TEXT NOT NULL), `employment_type` (VARCHAR 50 DEFAULT `'FULL_TIME'`), `work_location` (VARCHAR 100 NOT NULL), `status` (VARCHAR 30 DEFAULT `'DRAFT'`), `quota` (INT nullable), `published_at` (TIMESTAMPTZ nullable), `closing_at` (TIMESTAMPTZ nullable), `created_by_id` (UUID NOT NULL), `created_at`, `updated_at`.
  - Foreign Keys:
    - `job_vacancies_department_id_fkey`: `department_id → departments(id) ON DELETE RESTRICT ON UPDATE CASCADE`
    - `job_vacancies_created_by_id_fkey`: `created_by_id → users(id) ON DELETE RESTRICT ON UPDATE CASCADE`
    - Incoming FK dari `job_applications.vacancy_id → job_vacancies(id) ON DELETE RESTRICT`
  - Indexes: `job_vacancies_slug_key` (UNIQUE), `job_vacancies_department_id_idx`, `job_vacancies_status_idx`, `job_vacancies_published_at_idx`, `job_vacancies_lookup_idx(status, published_at DESC)`.
  - CHECK Constraints (live PostgreSQL):
    - `chk_job_vacancies_status`: `status IN ('DRAFT', 'OPEN', 'PAUSED', 'CLOSED', 'ARCHIVED')` → **SALAH / BLOCKER**.
    - `chk_job_vacancies_employment_type`: `employment_type IN ('FULL_TIME', 'PART_TIME', 'CONTRACT', 'INTERNSHIP')`.
    - `chk_job_vacancies_dates`: `closing_at IS NULL OR published_at IS NULL OR closing_at > published_at`.
    - `chk_job_vacancies_quota`: `quota IS NULL OR quota > 0`.
    - `chk_job_vacancies_slug_normalized`: `slug <> '' AND slug = lower(trim(slug))`.

### 2. Dampak Relasi Vacancy–Department terhadap Implementasi

1. **Hard Dependency saat Create Vacancy:**  
   Karena `job_vacancies.department_id` bertipe `NOT NULL` dengan `ON DELETE RESTRICT`, **mustahil** membuat record `job_vacancies` di PostgreSQL tanpa minimal 1 record valid di tabel `departments`.
2. **Integritas Referensial (`ON DELETE RESTRICT`):**  
   Department yang sudah dirujuk oleh Vacancy tidak dapat dihapus secara fisik — pola operasional yang tepat adalah deaktivasi (`is_active = false`), sehingga Vacancy historis tetap utuh sementara Vacancy baru ditolak jika merujuk Department tidak aktif.
3. **Konsekuensi Urutan Pekerjaan:**  
   Department Management (minimal `PrismaDepartmentRepository` + CRUD/List/Toggle Active endpoints dengan `departments.read` & `departments.manage`) **harus tersedia sebelum atau bersamaan dengan** Vacancy Management HTTP API agar user internal (HR Manager / Super Admin) dapat memilih/mengelola departemen saat membuat lowongan, dan E2E test tidak bergantung pada insert raw SQL semata.

---

## F. RBAC Assessment

Seluruh permission untuk Vacancy dan Department **sudah tersedia** dalam katalog resmi 41 canonical permissions di `docs/RBAC.md` §3.A dan `apps/api/prisma/seeds/canonical-permissions.seed.ts` (Stage 3C.5-B, FROZEN). **Tidak diperlukan penambahan atau modifikasi permission inventory.**

| Canonical Permission Key | SA | HRM | REC | INT | MGT | Rencana Pemetaan Endpoint |
| :--- | :-: | :-: | :-: | :-: | :-: | :--- |
| `departments.read` | ✅ | ✅ | ✅ | ❌ | ✅ | `GET /api/v1/departments`, `GET /api/v1/departments/:departmentId` |
| `departments.manage` | ✅ | ✅ | ❌ | ❌ | ❌ | `POST /api/v1/departments`, `PATCH /api/v1/departments/:departmentId`, activate/deactivate |
| `vacancies.read` | ✅ | ✅ | ✅ | ❌ | ✅ | `GET /api/v1/vacancies`, `GET /api/v1/vacancies/:vacancyId` |
| `vacancies.create` | ✅ | ✅ | ✅ | ❌ | ❌ | `POST /api/v1/vacancies` |
| `vacancies.update` | ✅ | ✅ | ✅ | ❌ | ❌ | `PATCH /api/v1/vacancies/:vacancyId` |
| `vacancies.publish` | ✅ | ✅ | ✅ | ❌ | ❌ | `POST /api/v1/vacancies/:vacancyId/publish` |
| `vacancies.unpublish` | ✅ | ✅ | ✅ | ❌ | ❌ | `POST /api/v1/vacancies/:vacancyId/unpublish` *(bergantung keputusan PO OQ-4A1-01)* |
| `vacancies.close` | ✅ | ✅ | ✅ | ❌ | ❌ | `POST /api/v1/vacancies/:vacancyId/close` |
| `vacancies.archive` | ✅ | ✅ | ❌ | ❌ | ❌ | `POST /api/v1/vacancies/:vacancyId/archive` |
| *(Public / No Auth)* | — | — | — | — | — | `@Public()` `GET /api/v1/public/vacancies`, `GET /api/v1/public/vacancies/:slug` *(read-only, hanya PUBLISHED & open)* |

Catatan:
- `AccessTokenAuthGuard`, `CsrfOriginGuard`, dan `PermissionsGuard` (Stage 3C.2, FROZEN) sudah siap langsung dipakai oleh controller Vacancy/Department tanpa perubahan apa pun.
- Seluruh endpoint internal Vacancy & Department wajib didaftarkan pada no-store middleware (`Cache-Control: no-store`, `Pragma: no-cache`) mengikuti standar Stage 3C.3 & 3C.4.

---

## G. Gap Analysis

### 1. Sudah Benar dan Dipertahankan
- `VacancySlug` Value Object (validasi format, normalisasi lowercase, panjang 3–100, `fromTitle`).
- Exclusive deadline semantics (`now < applicationDeadlineAt`) pada `JobVacancy.isOpenForApplication()` & `assertOpenForApplication()`.
- Terminalitas status `CLOSED` (tidak bisa kembali ke `PUBLISHED`/`DRAFT`) dan `ARCHIVED` (tidak bisa transisi ke mana pun).
- `IJobVacancyRepository` locking methods (`findByIdForUpdate`, `findByIdForShare`) untuk serialisasi penutupan lowongan vs pengajuan lamaran publik.
- `chk_job_vacancies_dates`, `chk_job_vacancies_employment_type`, `chk_job_vacancies_quota`, `chk_job_vacancies_slug_normalized`, `chk_departments_code_format`, dan seluruh index pada `job_vacancies` & `departments`.
- Katalog 9 canonical permissions (`vacancies.*` & `departments.*`) pada `docs/RBAC.md` dan `canonical-permissions.seed.ts`.
- Pemetaan `VacancyAlreadyClosedException` & `VacancyNotOpenForApplicationException` → `409 Conflict` pada `GlobalExceptionFilter`.

### 2. Sudah Tersedia tetapi Perlu Disempurnakan
- **PostgreSQL `chk_job_vacancies_status`** (wajib forward migration baru untuk mengganti `OPEN`/`PAUSED` menjadi `PUBLISHED`).
- **Kolom penutupan di `job_vacancies`** (`closed_at`, `closed_by_id` sesuai `docs/DATABASE.md` §2.B #9 & `JobVacancy` entity).
- **`JobVacancy` Domain Entity**: sinkronisasi properti `employmentType`, `workLocation`, `quota`, nullability `requirements`, validasi input kosong (`title`, `description`), dan validasi konsistensi `closingAt > publishedAt`.
- **`DateRange` Value Object**: tidak digunakan dan memiliki inclusive end-date semantics yang berlawanan dengan exclusive deadline.
- **`packages/shared-types/src/enums.ts`**: `VacancyStatuses` masih menggunakan `OPEN`/`PAUSED` alih-alih `PUBLISHED`.
- **`vacancy.repositories.ts`**: tambahkan `search?: string` pada `InternalVacancyFilterParams` dan `tx?: ITransactionContext` pada metode baca `IDepartmentRepository`.
- **`GlobalExceptionFilter` (catatan frozen)**: saat ini `InvalidVacancyTransitionException` jatuh ke `400 Bad Request` (bukan `409 Conflict`). Karena Stage 3C.2 frozen, perilaku ini dicatat sebagai temuan; perubahan hanya boleh dilakukan bila PO menyetujui.

### 3. Belum Tersedia dan Harus Diimplementasikan
- Forward Prisma migration untuk `job_vacancies` (`chk_job_vacancies_status` + `closed_at` + `closed_by_id`).
- **Department Management** (minimal `PrismaDepartmentRepository`, Use Cases, Controller, DTOs, DI tokens).
- **Vacancy Application Layer**: Use Cases (`CreateVacancy`, `GetVacancyDetail`, `ListInternalVacancies`, `UpdateVacancy`, `PublishVacancy`, `CloseVacancy`, `ArchiveVacancy`, opsional `UnpublishVacancy`, serta `ListPublicVacancies` & `GetPublicVacancyDetail`), DTOs, dan unit tests.
- **Vacancy Infrastructure Layer**: `PrismaJobVacancyRepository` + mapper Domain↔Persistence + DI tokens (`JOB_VACANCY_REPOSITORY_PORT`, `DEPARTMENT_REPOSITORY_PORT`) + registrasi di `PersistenceModule`.
- **Vacancy HTTP API**: `VacanciesController`, `PublicVacanciesController` (jika masuk scope 4A), Zod DTOs, `VacancyModule`, no-store middleware, registrasi di `AppModule`, unit tests, dan PostgreSQL-backed HTTP E2E tests.

### 4. Memerlukan Keputusan Product Owner (Open Questions)

| ID | Pertanyaan Keputusan | Opsi |
| :--- | :--- | :--- |
| **OQ-4A1-01** | **Transisi `PUBLISHED → DRAFT` (`UnpublishVacancy`):** Apakah tetap diizinkan (sesuai `VacancyLifecyclePolicy`, `JobVacancy.unpublish()`, `vacancy.domain.test.ts`, dan `vacancies.unpublish` di `docs/RBAC.md`), atau dihapus agar lifecycle murni satu arah (`DRAFT → PUBLISHED → CLOSED → ARCHIVED`)? | **Opsi A (Disarankan):** Pertahankan `PUBLISHED → DRAFT` (`UnpublishVacancy`) agar konsisten 100% dengan Domain & RBAC frozen (`vacancies.unpublish`), dengan guard tambahan (mis. boleh unpublish selama belum `CLOSED`, atau hanya jika belum ada lamaran masuk).<br>**Opsi B:** Hapus `PUBLISHED → DRAFT` dari Domain (memerlukan perubahan Domain & `vacancy.domain.test.ts`; permission `vacancies.unpublish` menjadi tidak terpakai). |
| **OQ-4A1-02** | **Forward Migration `job_vacancies`:** Persetujuan membuat 1 forward migration baru untuk (a) memperbaiki `chk_job_vacancies_status` menjadi `('DRAFT', 'PUBLISHED', 'CLOSED', 'ARCHIVED')` dan (b) menambahkan `closed_at` + `closed_by_id` (FK `users.id ON DELETE RESTRICT`) sesuai `docs/DATABASE.md` §2.B #9. | **Opsi A (Wajib untuk fungsi publish & close):** Setujui 1 forward migration baru tanpa mengubah migrasi lama yang frozen. |
| **OQ-4A1-03** | **Sinkronisasi Field `JobVacancy` Entity vs DB:** Apakah `employmentType`, `workLocation`, `quota` ditambahkan ke `JobVacancy` Domain Entity, dan apakah `requirements` bersifat wajib (`NOT NULL` seperti DB) atau opsional (`NULLABLE` seperti Domain saat ini)? | **Opsi A (Disarankan):** Tambahkan `employmentType` (`FULL_TIME \| PART_TIME \| CONTRACT \| INTERNSHIP`), `workLocation`, `quota` ke `JobVacancy` Entity dan pertahankan `requirements` wajib (`string`, non-empty) mengikuti schema DB.<br>**Opsi B:** Ubah kolom `requirements` di DB menjadi nullable dalam forward migration. |
| **OQ-4A1-04** | **Scope Department Management pada Stage 4A:** Apakah Department Management (CRUD + list + activate/deactivate + HTTP API) dimasukkan sebagai sub-tahap awal Stage 4A sebelum Vacancy HTTP API? | **Opsi A (Disarankan):** Ya, bangun Department Management (Use Cases + `PrismaDepartmentRepository` + `DepartmentsController`) sebagai prasyarat langsung di Stage 4A sebelum/bersamaan dengan Vacancy.<br>**Opsi B:** Hanya `PrismaDepartmentRepository` + seed departemen default dulu, HTTP CRUD Department ditunda. |
| **OQ-4A1-05** | **Scope Public Vacancy Read Endpoints (`GET /api/v1/public/vacancies` & `/:slug`):** Apakah langsung disertakan pada Stage 4A atau ditunda ke Stage 4B (Candidate & Public Application)? | **Opsi A (Disarankan):** Sertakan di Stage 4A karena seluruh query (`findPublicOpenVacancies`, `findBySlug`) dan exclusive deadline semantics sudah menjadi bagian dari `IJobVacancyRepository`.<br>**Opsi B:** Tunda ke Stage 4B. |
| **OQ-4A1-06** | **Update `packages/shared-types/src/enums.ts`:** Izin memperbarui `VacancyStatuses` dari `['DRAFT', 'OPEN', 'PAUSED', 'CLOSED', 'ARCHIVED']` menjadi `['DRAFT', 'PUBLISHED', 'CLOSED', 'ARCHIVED']`. | **Opsi A (Disarankan):** Perbarui pada tahap implementasi Stage 4A agar kontrak frontend–backend selaras. |

---

## H. Recommended Implementation Plan

Urutan implementasi yang direkomendasikan setelah Product Owner menyetujui keputusan pada Section G.4:

1. **Stage 4A.2 — Vacancy & Department Technical Design (Read-Only Design):**  
   Mengunci keputusan PO (OQ-4A1-01 s.d. OQ-4A1-06), spesifikasi forward migration, kontrak Use Cases, transaction & locking boundaries (`FOR UPDATE` saat close), audit log events, dan HTTP contract (Internal + Public).
2. **Stage 4A.3 — Forward Database Migration & Domain/Shared-Types Alignment:**  
   Menerapkan 1 forward migration PostgreSQL (`chk_job_vacancies_status` + `closed_at` + `closed_by_id`), menyelaraskan `JobVacancy` entity + `DateRange` VO + `packages/shared-types/src/enums.ts`, dan memperbarui unit test Domain.
3. **Stage 4A.4 — Department Management Foundation:**  
   Implementasi `PrismaDepartmentRepository`, DI token `DEPARTMENT_REPOSITORY_PORT`, Department Use Cases, `DepartmentsController` (`departments.read`, `departments.manage`), serta unit & PostgreSQL integration tests.
4. **Stage 4A.5 — Vacancy Infrastructure Adapters:**  
   Implementasi `PrismaJobVacancyRepository` (termasuk `FOR UPDATE`, `FOR SHARE`, `findPublicOpenVacancies` dengan exclusive deadline, P2002 slug mapping), DI token `JOB_VACANCY_REPOSITORY_PORT`, registrasi `PersistenceModule`, dan PostgreSQL repository integration tests.
5. **Stage 4A.6 — Vacancy Application Use Cases:**  
   Implementasi Use Cases internal & publik + business audit logging + unit tests.
6. **Stage 4A.7 — Vacancy HTTP Presentation & Unit Tests:**  
   Implementasi `VacancyModule`, `VacanciesController`, `PublicVacanciesController`, Zod DTOs, no-store middleware, registrasi di `AppModule`, dan HTTP presentation unit tests.
7. **Stage 4A.8 — PostgreSQL-Backed HTTP E2E (Department + Vacancy):**  
   Verifikasi end-to-end penuh terhadap PostgreSQL `mso_recruitment` mencakup CRUD, lifecycle, exclusive deadline, RBAC, concurrency lock saat close, dan cleanup ownership-tracked.

---

## I. Verification

### 1. File yang Diperiksa (Read-Only)
- `apps/api/src/modules/vacancy/domain/entities/job-vacancy.entity.ts`
- `apps/api/src/modules/vacancy/domain/policies/vacancy-lifecycle.policy.ts`
- `apps/api/src/modules/vacancy/domain/value-objects/vacancy-slug.vo.ts`
- `apps/api/src/modules/vacancy/domain/value-objects/date-range.vo.ts`
- `apps/api/src/modules/vacancy/domain/exceptions/vacancy.exceptions.ts`
- `apps/api/src/modules/vacancy/domain/index.ts`
- `apps/api/test/domain/vacancy.domain.test.ts`
- `apps/api/src/application/ports/repositories/vacancy.repositories.ts`
- `apps/api/src/infrastructure/di/port.tokens.ts`
- `apps/api/src/infrastructure/persistence/persistence.module.ts`
- `apps/api/src/app.module.ts`
- `apps/api/src/common/http/filters/global-exception.filter.ts`
- `apps/api/prisma/schema.prisma`
- `apps/api/prisma/migrations/20261110110000_init_recruitment_schema/migration.sql`
- `apps/api/prisma/seeds/canonical-permissions.seed.ts`
- `packages/shared-types/src/enums.ts`
- `docs/RBAC.md`, `docs/DATABASE.md`, `docs/RMS-PROJECT-STATUS-AND-ROADMAP-AUDIT.md`

### 2. Pengujian & Inspeksi Read-Only yang Dijalankan

| Pemeriksaan | Command / Metode | Hasil | Exit Code |
| :--- | :--- | :--- | :---: |
| **Vacancy Domain Unit Tests** | `npx tsx --test test/domain/vacancy.domain.test.ts` | **9 PASS**, 0 FAIL, 0 SKIP | `0` |
| **Live PostgreSQL Constraints Inspection** | Read-only `SELECT` pada `pg_constraint` (`job_vacancies`, `departments`) di `mso_recruitment` | Terkonfirmasi `chk_job_vacancies_status` hanya mengizinkan `DRAFT, OPEN, PAUSED, CLOSED, ARCHIVED` | `0` |

### 3. Konfirmasi Perubahan File
- **Production code**: **0 perubahan**.
- **Database / Migrations / Seed / `.env` / Dependencies / Git**: **0 perubahan**.
- **Dokumen Laporan Audit**: Hanya 1 file laporan yang dibuat sesuai instruksi Section 5: `docs/STAGE-4A.1-VACANCY-AUDIT.md`.

---

**STOP — Menunggu review dan keputusan Product Owner (OQ-4A1-01 s.d. OQ-4A1-06) sebelum melanjutkan ke Stage 4A.2.**
