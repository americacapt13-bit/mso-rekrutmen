# RMS — PROJECT STATUS & ROADMAP AUDIT

**Project:** Recruitment Management System (RMS)  
**Repository:** `mso-rektrutmen`  
**Baseline:** Stage 3C.3-C — Access Management PostgreSQL HTTP E2E Testing (`APPROVED & CLOSED`)  
**Audit Mode:** STRICT READ-ONLY AUDIT & ROADMAP PLANNING (Zero source code, schema, migration, `.env`, dependency, database, or Git changes)  
**Date:** 2026-11-23  
**Status:** `AUDIT COMPLETED — WAITING FOR PRODUCT OWNER REVIEW & DECISION`

---

## 1. Executive Summary

Audit menyeluruh terhadap source code aktual, Prisma schema & migrations, NestJS DI graph, test suites, frontend Next.js, dan worker background menghasilkan kesimpulan utama sebagai berikut:

1. **Fondasi Backend (Identity, Security, RBAC, Persistence Foundation) sangat matang dan `VERIFIED COMPLETE`**:
   - Monorepo pnpm (`apps/api`, `apps/web`, `apps/worker`, `packages/shared-types`, `packages/api-contracts`, `packages/tsconfig`, `packages/eslint-config`) siap untuk pengembangan modul bisnis.
   - Stage 2.2 (12 Access Management Use Cases), Stage 3B (Transaction Foundation + 7 Prisma Repositories + NestJS DI Wiring), Stage 3C.2 (RS256/Argon2id Authentication, Sessions, CSRF, Guards, GlobalExceptionFilter, 5 Auth/Session HTTP Endpoints), dan Stage 3C.3 (12 Access Management HTTP Endpoints + PostgreSQL E2E) seluruhnya **VERIFIED COMPLETE** dan lulus pengujian nyata terhadap PostgreSQL `mso_recruitment`.
2. **Modul Bisnis Recruitment baru memiliki Domain Layer & Core Ports, belum memiliki Application Use Cases, Infrastructure Adapters, maupun HTTP Controllers**:
   - Modul `vacancy`, `candidate`, `application`, `interview`, dan `evaluation` sudah memiliki **Domain Layer** (`entities`, `value-objects`, `policies`, `exceptions`) dan **Core Ports** (`IJobVacancyRepository`, `IDepartmentRepository`, `ICandidateRepository`, `ICandidateDocumentRepository`, `IJobApplicationRepository`, `IApplicationStageHistoryRepository`, `IInterviewRepository`, `IInterviewFeedbackRepository`, `IInterviewFeedbackRevisionRepository`, `IFeedbackRevisionRequestRepository`), tetapi **Application Use Cases, Prisma Adapters, NestJS Modules, dan HTTP Controllers = `NOT IMPLEMENTED`**.
3. **Stage 3C.4 (User Management HTTP) TIDAK bisa langsung lompat ke HTTP Controller**:
   - **Temuan Kritis**: `apps/api/src/modules/identity-access/application/use-cases/` hanya berisi 7 Auth/Session Use Cases (`Login`, `RefreshSessionToken`, `LogoutCurrentSession`, `LogoutAllOwnSessions`, `AdminRevokeUserSessions`, `GetCurrentUser`, `RequestPasswordReset`). **Belum ada satu pun User Management Application Use Case** (`ListUsers`, `GetUserDetail`, `CreateUser`, `UpdateUser`, `ActivateUser`, `SuspendUser`, `DeactivateUser`). Selain itu, `IUserCredentialRepository` saat ini hanya read-only (`findCredentialsByEmail`) sehingga belum memiliki metode penulisan `passwordHash` saat pembuatan user baru.
   - Oleh karena itu, **Stage 3C.4 harus dimulai dari Substage 3C.4-A (Audit & Design User Management Application + HTTP)** sebelum implementasi Use Cases (3C.4-B), HTTP Presentation (3C.4-C), dan PostgreSQL E2E (3C.4-D).
4. **Frontend (`apps/web`) dan Worker (`apps/worker`) masih berada pada placeholder Phase 0**:
   - `apps/web/src` baru memiliki 3 file (`app/layout.tsx`, `app/page.tsx`, `styles/globals.css`) tanpa halaman login, API client, atau screen bisnis.
   - `apps/worker/src` baru memiliki 1 file (`index.ts`) tanpa job consumer ClamAV maupun email outbox.
5. **Gap Schema Database untuk Fitur Bisnis Lanjutan**:
   - 16 tabel inti sudah ada di `schema.prisma`, namun beberapa tabel yang direferensikan oleh Core Ports belum memiliki model/migration (`password_reset_tokens`, `idempotency_records`, `email_outbox`, `interview_assignments`/panelists, `interview_feedback_revisions`, `feedback_revision_requests`), dan tabel `permissions` + `role_permissions` pada dev DB `mso_recruitment` masih kosong (hanya 5 system roles dari frozen seed Phase 1.2-B).

---

## 2. Baseline Stage 3C.3-C (Verifikasi Langsung)

| Area Baseline | Status Audit | Bukti Langsung dari Repository |
|---|:---:|---|
| Stage 2.2 — 12 Access Management Use Cases | `VERIFIED COMPLETE` | 12 file di `apps/api/src/modules/access-management/application/use-cases/`, teruji di `test/application/access-management.application.test.ts`. |
| Stage 3B.1–3B.5 — Infrastructure & PostgreSQL Integration | `VERIFIED COMPLETE` | `PrismaUnitOfWork`, 7 Prisma Repositories (`PrismaUser`, `PrismaUserCredential`, `PrismaUserSession`, `PrismaRole`, `PrismaPermission`, `PrismaBusinessAuditLog`, `PrismaSecurityEventLog`), `PersistenceModule`, teruji pada `test/integration/postgresql-integration.test.ts` & `test/infrastructure/nestjs-di-wiring.test.ts`. |
| Stage 3C.2 — Authentication & HTTP Security | `VERIFIED COMPLETE` | `AuthController` (4 endpoints: `POST /auth/login`, `/auth/refresh`, `/auth/logout`, `/auth/logout-all`), `UserSessionsController` (`POST /users/:userId/sessions/revoke`), `AccessTokenAuthGuard`, `CsrfOriginGuard`, `PermissionsGuard`, `ZodValidationPipe`, `GlobalExceptionFilter`, teruji di `test/e2e/http-authentication-postgresql.e2e.test.ts`. |
| Stage 3C.3 — Access Management HTTP (12 Endpoints + E2E) | `VERIFIED COMPLETE` | `PermissionsController` (1), `RolesController` (7), `UserAccessController` (4), `AccessManagementNoStoreMiddleware`, 16 unit tests (`access-management-http.unit.test.ts`), dan 21 PostgreSQL HTTP E2E tests across 5 suites (`access-management.{http,rbac,super-admin,transaction,security}.e2e.test.ts`), 116 regression tests hijau, `typecheck`/`lint`/`build` exit 0. |

---

## 3. Repository Structure Audit

| Komponen Monorepo | Lokasi Aktual | Status | Catatan Audit |
|---|---|:---:|---|
| Workspace & Root Scripts | `package.json`, `pnpm-workspace.yaml` | `VERIFIED COMPLETE` | `apps/*`, `packages/*`; scripts `dev`, `build`, `typecheck`, `lint`, `format`. |
| Backend NestJS (`@repo/api`) | `apps/api/` | `PARTIALLY COMPLETE` | NestJS 10 + Prisma 6 + Zod 4 + Argon2 + Jose (RS256). `typecheck`, `lint`, `build` terverifikasi exit 0. Health, Auth, dan Access Management live; modul bisnis Recruitment belum memiliki App/Infra/HTTP. |
| Frontend Next.js (`@repo/web`) | `apps/web/` | `NOT IMPLEMENTED` *(Phase 0 stub)* | Next.js 15 + React 19 + Tailwind CSS 3. Hanya berisi `layout.tsx`, `page.tsx` (status card Phase 0), dan `globals.css`. |
| Background Worker (`@repo/worker`) | `apps/worker/` | `NOT IMPLEMENTED` *(Phase 0 stub)* | Hanya `src/index.ts` yang mencetak log startup & menangani `SIGTERM`/`SIGINT`. |
| Shared Packages | `packages/shared-types`, `packages/api-contracts`, `packages/tsconfig`, `packages/eslint-config` | `PARTIALLY COMPLETE` | `shared-types` menyediakan `ApiResponse`, `ApiErrorResponse`, `PaginatedResponse`, `PaginationMeta`, dan enums; `api-contracts` baru berisi `common.ts` & `health.ts`. |
| Repo Hygiene Finding | `apps/api/src/modules/identity-access.zip` | `Technical Debt` | File arsip `.zip` tertinggal di dalam folder `src/modules/`. Perlu dibersihkan pada tahap maintenance/hygiene terkontrol. |

---

## 4. Backend Architecture Audit (Per Layer)

| Layer | Status | Sudah Lengkap | Belum Tersedia / Belum Terhubung |
|---|:---:|---|---|
| **Domain** | `VERIFIED COMPLETE` *(core 7 bounded contexts)* | `identity-access`, `access-management`, `vacancy`, `candidate`, `application`, `interview`, `evaluation` (beserta unit tests & `domain-purity-ast.test.ts`). | Domain `Offer` (jika Offer dipisah dari stage `OFFER` di `JobApplication`) dan Domain `Department` (saat ini `DepartmentRecord` di port). |
| **Core Ports** | `VERIFIED COMPLETE` *(kontrak dasar)* | Seluruh 19 repository ports & 9 service ports di `apps/api/src/application/ports/`. | `IUserCredentialRepository` belum punya write method untuk `passwordHash` (`CreateUser` / `ChangePassword`). |
| **Application Use Cases** | `PARTIALLY COMPLETE` | 12 Access Management Use Cases (Stage 2.2) + 5 Auth/Session Use Cases ter-wire (Stage 3C.2) + 2 Use Cases belum ter-wire (`GetCurrentUserUseCase`, `RequestPasswordResetUseCase`). | **User Management** CRUD/lifecycle, **Department**, **Vacancy**, **Candidate**, **Job Application**, **Pipeline**, **Interview**, **Evaluation/Feedback**, **Offer & Hiring**, **Menu Management**, **Audit Log Read**. |
| **Infrastructure** | `PARTIALLY COMPLETE` | `PrismaService`, `PrismaUnitOfWork`, 7 Prisma Repositories (User, UserCredential, UserSession, Role, Permission, BusinessAuditLog, SecurityEventLog), `Argon2PasswordHasher`, `Rs256TokenService`, `CryptoIdGenerator`, `SystemClockAdapter`. | 14 Repository Adapters (`IMenuRepository`, `IPasswordResetTokenRepository`, `IDepartmentRepository`, `IJobVacancyRepository`, `ICandidateRepository`, `ICandidateDocumentRepository`, `IJobApplicationRepository`, `IApplicationStageHistoryRepository`, `IInterviewRepository`, `IInterviewFeedbackRepository`, `IInterviewFeedbackRevisionRepository`, `IFeedbackRevisionRequestRepository`, `IIdempotencyRepository`, `IEmailOutboxRepository`) + 5 Service Adapters (`IFileStoragePort`, `IAntivirusScannerPort`, `IMailerService`, `IApplicationNumberGenerator`, `IRequestFingerprintPort`). |
| **HTTP Presentation** | `PARTIALLY COMPLETE` | Common HTTP security pipeline (`AccessTokenAuthGuard`, `CsrfOriginGuard`, `PermissionsGuard`, `ZodValidationPipe`, `GlobalExceptionFilter`, `ApiResponseHelper`, `ActorContextBuilderService`), `HealthController` (3), `AuthController` (4), `UserSessionsController` (1), `PermissionsController` (1), `RolesController` (7), `UserAccessController` (4) = **20 endpoints aktif**. | `GET /api/v1/auth/me`, `POST /api/v1/auth/password-reset`, User Management CRUD, dan seluruh endpoint Recruitment bisnis. |
| **NestJS DI (`AppModule`)** | `PARTIALLY COMPLETE` | `PrismaModule`, `PersistenceModule`, `HealthModule`, `AccessManagementModule`, `IdentityAccessModule`. | Modul NestJS untuk `VacancyModule`, `CandidateModule`, `ApplicationModule`, `InterviewModule`, `EvaluationModule`, `MenuModule`. |

---

## 5. Database & Persistence Audit

### 5.1 Prisma Schema & Migrations (`apps/api/prisma/`)
Terdapat **8 SQL migrations** yang membentuk **16 model** (`schema.prisma`):
- **Identity & Security**: `User`, `UserSession`, `BusinessAuditLog`, `SecurityEventLog` (lengkap dengan FK, unique constraints, dan indexes).
- **RBAC & Menu**: `Role`, `Permission`, `UserRole`, `RolePermission`, `Menu`, `MenuPermission`.
- **Recruitment Core**: `Department`, `JobVacancy`, `CandidateProfile`, `JobApplication`, `CandidateDocument` (sudah mendukung kolom lease/retry ClamAV scan!), `ApplicationStageHistory`, `Interview`, `InterviewFeedback`.

### 5.2 Gap Database untuk MVP Recruitment
1. **Model/Tabel belum ada di `schema.prisma`** (meskipun kontrak Core Port sudah ada):
   - `interview_assignments` / panelist junction table (dibutuhkan `IInterviewRepository.addPanelists/getPanelistIds`).
   - `interview_feedback_revisions` & `feedback_revision_requests` (dibutuhkan append-only revision ledger `evaluation`).
   - `idempotency_records` (dibutuhkan `IIdempotencyRepository` untuk public apply form anti-double-submit).
   - `email_outbox` (dibutuhkan `IEmailOutboxRepository` untuk transactional email delivery).
   - `password_reset_tokens` (dibutuhkan `IPasswordResetTokenRepository` untuk `RequestPasswordResetUseCase`).
2. **Data Seed (`apps/api/prisma/seed.ts`)**:
   - Hanya men-seed 5 system roles (`super-admin`, `hr-manager`, `recruiter`, `interviewer`, `management`).
   - Tabel `permissions` (41 canonical permissions) dan `role_permissions` belum di-seed (saat ini `0` baris di `mso_recruitment`), dan belum ada bootstrap Super Admin / menu seed.

---

## 6. Authentication & Authorization Audit

| Kemampuan | Status | Bukti Aktual |
|---|:---:|---|
| Login (Argon2id + RS256 + HttpOnly Cookie) | `VERIFIED COMPLETE` | `POST /api/v1/auth/login` (`AuthController` → `LoginUseCase`), E2E terverifikasi. |
| Refresh Token Rotation & Replay Detection | `VERIFIED COMPLETE` | `POST /api/v1/auth/refresh` (`RefreshSessionTokenUseCase`), family revocation + `CRITICAL` security event terverifikasi. |
| Logout Current & Logout All Own Sessions | `VERIFIED COMPLETE` | `POST /api/v1/auth/logout`, `POST /api/v1/auth/logout-all`. |
| Admin Revoke User Sessions | `VERIFIED COMPLETE` | `POST /api/v1/users/:userId/sessions/revoke` (`UserSessionsController`). |
| `GET /api/v1/auth/me` (Current User + Menus) | `PARTIALLY COMPLETE` | `GetCurrentUserUseCase` ada, namun belum di-wire/expose karena `PrismaMenuRepository` belum diimplementasikan (keputusan AUTH-04). |
| Password Reset Flow | `PARTIALLY COMPLETE` | `RequestPasswordResetUseCase` ada, namun `ConfirmPasswordResetUseCase`, `password_reset_tokens` table, dan `IMailerService` belum ada. |
| RBAC Guards, CSRF, Live Effective Permissions | `VERIFIED COMPLETE` | `AccessTokenAuthGuard` → `CsrfOriginGuard` → `PermissionsGuard` + `ActorContextBuilderService` (live PostgreSQL evaluation). |
| Access Management (12 Endpoints) | `VERIFIED COMPLETE` | Seluruh 12 endpoint + OD-01 + Last Super Admin + advisory lock `(1042, 1)` + audit/security logs terverifikasi di PostgreSQL E2E. |

---

## 7. Business Modules Status Matrix

| No | Modul Bisnis | Domain | Core Ports | DB Schema | Application Use Cases | Infra Adapters | HTTP API | Status Keseluruhan |
|:-:|:---|:---:|:---:|:---:|:---:|:---:|:---:|:---:|
| 1 | **User Management** | ✅ (`User`, `EmailAddress`, `UserAccessPolicy`) | ✅ (`IUserRepository` — *kurang write passwordHash*) | ✅ (`users`) | ❌ | ✅ (`PrismaUserRepository`) | ⚠️ *(hanya sessions & roles)* | `PARTIALLY COMPLETE` |
| 2 | **Vacancy Management** (+ Department) | ✅ (`JobVacancy`, `VacancySlug`, `DateRange`, `VacancyLifecyclePolicy`) | ✅ (`IJobVacancyRepository`, `IDepartmentRepository`) | ✅ (`departments`, `job_vacancies`) | ❌ | ❌ | ❌ | `PARTIALLY COMPLETE` |
| 3 | **Candidate Management** (+ CV Document) | ✅ (`CandidateProfile`, `CandidateIdentity`) | ✅ (`ICandidateRepository`, `ICandidateDocumentRepository`, `IFileStoragePort`) | ✅ (`candidate_profiles`, `candidate_documents`) | ❌ | ❌ | ❌ | `PARTIALLY COMPLETE` |
| 4 | **Job Application** (Public Apply) | ✅ (`JobApplication`, `ApplicationNumber`, `ApplicationReapplicationPolicy`) | ✅ (`IJobApplicationRepository`, `IIdempotencyRepository`, `IApplicationNumberGenerator`) | ⚠️ *(`idempotency_records` belum ada)* | ❌ | ❌ | ❌ | `PARTIALLY COMPLETE` |
| 5 | **Recruitment Pipeline** | ✅ (`ApplicationStageHistory`, `ApplicationStageTransitionPolicy`) | ✅ (`IApplicationStageHistoryRepository`) | ✅ (`application_stage_histories`) | ❌ | ❌ | ❌ | `PARTIALLY COMPLETE` |
| 6 | **Interview & Evaluation** | ✅ (`Interview`, `InterviewPanelist`, `InterviewCompletionPolicy`, `InterviewFeedback`, `FeedbackScore`, `FeedbackRevision`, `FeedbackRevisionRequest`, `FeedbackRevisionPolicy`) | ✅ (`IInterviewRepository`, `IInterviewFeedbackRepository`, `IInterviewFeedbackRevisionRepository`, `IFeedbackRevisionRequestRepository`) | ⚠️ *(`interview_assignments`, `feedback_revisions`, `feedback_revision_requests` belum ada)* | ❌ | ❌ | ❌ | `PARTIALLY COMPLETE` |
| 7 | **Offer & Hiring** | ⚠️ *(stage `OFFER`/`HIRED` di `ApplicationStageTransitionPolicy`; belum ada entitas `Offer` terpisah)* | ❌ *(tidak ada `IOfferRepository`)* | ❌ *(tidak ada tabel `offers`)* | ❌ | ❌ | ❌ | `NEEDS PRODUCT OWNER DECISION` |
| 8 | **Notification & Background Processing** | ❌ | ✅ (`IEmailOutboxRepository`, `IMailerService`, `IAntivirusScannerPort`) | ⚠️ *(`candidate_documents` punya kolom lease; `email_outbox` belum ada)* | ❌ | ❌ | ❌ | `NOT IMPLEMENTED` |

---

## 8. Frontend Status Audit (`apps/web`)

| Area Frontend | Status | Bukti Aktual |
|---|:---:|---|
| Next.js 15 App Router & Tailwind Setup | `VERIFIED COMPLETE` | `apps/web/package.json`, `src/app/layout.tsx`, `src/styles/globals.css`. |
| Landing / Home Page | `PARTIALLY COMPLETE` *(Phase 0 placeholder)* | `src/app/page.tsx` hanya menampilkan kartu status "Phase 0 Foundation Active". |
| API Client, Error & Session Refresh Handling | `NOT IMPLEMENTED` | Belum ada folder `lib/`, `services/`, atau HTTP client wrapper. |
| Auth Flow (Login, Protected Routes, Logout) | `NOT IMPLEMENTED` | Belum ada halaman `/login` atau middleware proteksi route. |
| Permission-Based Navigation & Dashboard | `NOT IMPLEMENTED` | Bergantung pada `GET /api/v1/auth/me` (`PrismaMenuRepository`). |
| Admin Screens (Users, Roles & Permissions) | `NOT IMPLEMENTED` | Belum ada halaman admin. |
| Public Careers & Apply Screens | `NOT IMPLEMENTED` | Belum ada halaman lowongan publik & form lamaran. |
| Internal Recruitment Screens (Vacancies, Pipeline, Interviews) | `NOT IMPLEMENTED` | Belum ada halaman operasional HR/Recruiter/Interviewer. |

---

## 9. Stage 3C.4 — User Management HTTP Readiness

### Evaluasi 10 Pertanyaan Kesiapan

| # | Pertanyaan Audit | Status | Fakta Repository |
|:-:|:---|:---:|---|
| 1 | User Management Domain tersedia? | `VERIFIED COMPLETE` | `User` (`activate`, `suspend`, `deactivate`, `updateName`, `updateEmail`, `softDelete`, `recordPasswordChange`), `EmailAddress`, `UserAccessPolicy`. |
| 2 | User Management Core Ports tersedia? | `PARTIALLY COMPLETE` | `IUserRepository` lengkap (`findById`, `findByIdForUpdate`, `findByEmail`, `findByUsername`, `save`, `findPaginated`), **tetapi** `IUserCredentialRepository` belum memiliki method untuk menyimpan `passwordHash` saat pembuatan user baru. |
| 3 | User Management Application Use Cases tersedia? | `NOT IMPLEMENTED` | **0 User Management Use Cases** di `identity-access/application/use-cases/`. |
| 4 | Repository adapter tersedia? | `VERIFIED COMPLETE` | `PrismaUserRepository` & `PrismaUserCredentialRepository` sudah ter-wire di `PersistenceModule`. |
| 5 | Use Cases terhubung via NestJS DI? | `NOT IMPLEMENTED` | `IdentityAccessModule` baru mem-wire 5 Auth Use Cases. |
| 6 | HTTP Controller tersedia? | `NOT IMPLEMENTED` | Belum ada `UsersController` untuk CRUD/lifecycle user. |
| 7 | DTO & Validation tersedia? | `NOT IMPLEMENTED` | Belum ada User Management Zod DTOs. |
| 8 | Unit tests tersedia? | `NOT IMPLEMENTED` | Belum ada unit test untuk User Management Use Cases/Controller. |
| 9 | PostgreSQL integration tests tersedia? | `NOT IMPLEMENTED` | Belum ada E2E User Management (hanya adapter test di Stage 3B.5). |
| 10 | Fungsi yang sudah disediakan Auth / Access Management? | `VERIFIED COMPLETE` | 5 endpoint di bawah `/api/v1/users/:userId/*` sudah LIVE: `POST .../sessions/revoke` (3C.2), `GET/PUT .../roles`, `DELETE .../roles/:roleSlug`, `GET .../effective-permissions` (3C.3). |

### Kesimpulan & Rekomendasi Stage 3C.4
- **Endpoint yang didukung Use Case aktual saat ini**: **0 endpoint baru** (seluruh endpoint `/users/:userId/sessions/revoke` dan `/users/:userId/roles|effective-permissions` sudah live di Stage 3C.2 & 3C.3).
- **Kesiapan**: **BELUM SIAP langsung implementasi HTTP Controller**. Stage 3C.4 tetap menjadi tahap berikutnya, namun **harus diawali dengan Substage 3C.4-A (Audit & Design: User Management Application Use Cases + Credential Port Extension + HTTP Contract)** guna mendapatkan persetujuan Product Owner atas:
  1. Daftar Use Cases yang dibutuhkan (`ListUsers`, `GetUserDetail`, `CreateUser`, `UpdateUser`, `ActivateUser`, `SuspendUser`, `DeactivateUser`).
  2. Kebijakan password awal user (admin menetapkan initial password vs invite/reset link) dan ekstensi aditif `IUserCredentialRepository.setPasswordHash()`.
  3. Invariant keamanan: proteksi Last Active Super Admin saat `SuspendUser` / `DeactivateUser` + auto-revoke seluruh `user_sessions` atomik dalam transaksi yang sama + larangan HR Manager mensuspend/menonaktifkan Super Admin.
  4. Apakah `GET /api/v1/auth/me` + `PrismaMenuRepository` + seed 41 canonical permissions ikut diselesaikan berdekatan agar frontend admin bisa langsung mulai setelah 3C.4.

---

## 10. Dependency Mapping (Berdasarkan Source Code & Kontrak Aktual)

```text
[Foundation: Auth (3C.2) + Access Management (3C.3)]  <-- VERIFIED COMPLETE
        │
        ├──► [Canonical 41 Permissions Seed + Bootstrap Super Admin]  (dibutuhkan agar live system & UI bisa berjalan)
        │
        ├──► [Stage 3C.4: User Management (App + HTTP + E2E)]
        │         └── uses IUserRepository, IUserSessionRepository, IRoleRepository (Last SA check), IBusinessAuditLogRepository
        │
        ├──► [Stage 3C.5: Menu & Current User (`GET /api/v1/auth/me`)]
        │         └── unlocks Frontend Auth Bootstrap & Permission-Based Navigation
        │
        └──► [Stage 4: Recruitment Core Vertical Slices]
                  │
                  ├──► 4A: Departments & Vacancy Management (Internal CRUD + Publish/Close + Public Listing)
                  │         └── uses IDepartmentRepository, IJobVacancyRepository
                  │
                  ├──► 4B: Candidate & Public Job Application + Local/S3 File Storage
                  │         ├── DEPENDS ON: 4A (Vacancy PUBLISHED + FOR SHARE lock)
                  │         ├── DEPENDS ON: DB migration `idempotency_records`, `IFileStoragePort`, `IApplicationNumberGenerator`
                  │         └── produces: CandidateProfile, JobApplication, CandidateDocument (scanStatus=PENDING)
                  │
                  ├──► 4C: Recruitment Pipeline (Screening, Assign Recruiter, Stage Transition, Reject, Withdraw)
                  │         ├── DEPENDS ON: 4B (JobApplication), 3C.4 (Recruiter users)
                  │         └── enforces: ApplicationStageTransitionPolicy (HR Manager exclusive OFFER/HIRED)
                  │
                  ├──► 4D: Interview & Evaluation Management
                  │         ├── DEPENDS ON: 4C (Application in INTERVIEW), DB migration (`interview_assignments`, `interview_feedback_revisions`, `feedback_revision_requests`)
                  │         └── enforces: Interviewer resource-level scoping + append-only feedback ledger
                  │
                  ├──► 4E: Offer & Hiring Finalization (PO decision: stage-only vs dedicated Offer entity)
                  │         └── DEPENDS ON: 4C + 4D
                  │
                  └──► 4F: Background Worker (ClamAV Document Scanner + Email Outbox)
                            ├── DEPENDS ON: 4B (`candidate_documents` lease columns), DB migration (`email_outbox`)
                            └── unlocks: `scanStatus = CLEAN` agar CV dapat diunduh dengan `candidates.read_pii`
```

---

## 11. Technical Debt & Outstanding Issues

1. **OQ-3C3-01 (`401 ACCOUNT_UNAVAILABLE` pada target user non-active di `PUT /users/:userId/roles`)**: Diterima sementara di Stage 3C.3 untuk menjaga freeze Stage 2.2/3C.2; berisiko memicu auto-logout pada frontend interceptor jika tidak ditangani atau direvisi terkontrol.
2. **Seed Database Belum Lengkap**: `apps/api/prisma/seed.ts` baru men-seed 5 system roles; 41 canonical permissions (`docs/RBAC.md`), default `role_permissions`, dan default `menus` belum di-seed.
3. **`GetCurrentUserUseCase` & `RequestPasswordResetUseCase` Orphan**: Sudah ada di `identity-access/application/use-cases/` tetapi belum ter-wire di `IdentityAccessModule` karena belum ada `PrismaMenuRepository`, `PrismaPasswordResetTokenRepository`, tabel `password_reset_tokens`, dan `IMailerService`.
4. **Stray File `apps/api/src/modules/identity-access.zip`**: Arsip zip tertinggal di direktori source code `src/modules/`.
5. **`packages/api-contracts` Belum Dimanfaatkan untuk Auth/RBAC**: Baru berisi `common.ts` dan `health.ts`; kontrak request/response untuk frontend masih terpisah di `apps/api`.

---

## 12. Risk Assessment

| Risiko | Severity | Dampak | Mitigasi |
|---|:---:|---|---|
| Memulai HTTP User Management tanpa Application Use Cases & kebijakan password | **HIGH** | Pelanggaran Clean Architecture atau kebocoran business logic ke controller | Wajib awali dengan **Stage 3C.4-A Design** sebelum coding. |
| `401 ACCOUNT_UNAVAILABLE` pada admin endpoint memicu logout di frontend | **MEDIUM** | UX buruk saat admin mengedit user non-active | Bedakan handling error code di frontend API client atau jadwalkan revisi terkontrol `GlobalExceptionFilter` dengan izin PO. |
| Tabel `permissions` & `role_permissions` kosong di dev DB | **HIGH** | Frontend/QA tidak bisa login & mengakses fitur tanpa seed manual | Buat stage/substage khusus seeding 41 canonical permissions + default matrix sebelum integrasi Frontend. |
| Schema gap (`interview_assignments`, `feedback_revisions`, `idempotency_records`, `email_outbox`) | **HIGH** | Memblokir implementasi Job Application, Interview/Evaluation, dan Worker | Jadwalkan migration aditif terukur tepat pada vertical slice terkait (4B, 4D, 4F). |
| ClamAV & SMTP infrastructure dependency di local Windows/Laragon | **MEDIUM** | Worker gagal jalan di dev jika tidak ada adapter local/sandbox | Sediakan adapter port yang bersih (ClamAV TCP/socket + dev-safe mock/stub hanya untuk local non-prod yang tidak pernah menandai `CLEAN` tanpa verifikasi eksplisit). |

---

## 13. Proposed Roadmap Until RMS MVP

### Track A — Backend Core Completion (Identity, Users, RBAC Seed & Navigation)

| Stage | Tujuan | Scope | Dependency | Deliverables | Testing | Exit Criteria |
|---|---|---|---|---|---|---|
| **Stage 3C.4** — User Management *(3C.4-A Design → 3C.4-B App → 3C.4-C HTTP → 3C.4-D PG E2E)* | Menyediakan manajemen akun staf internal penuh | `ListUsers`, `GetUserDetail`, `CreateUser`, `UpdateUser`, `ActivateUser`, `SuspendUser`, `DeactivateUser` + ekstensi `IUserCredentialRepository` + proteksi Last SA & auto-revoke sessions | Stage 3C.3-C (`CLOSED`) | User Management Use Cases, `UsersController` (`/api/v1/users`), Zod DTOs, unit & PG E2E tests | Unit tests + PostgreSQL HTTP E2E + Last SA & session revocation concurrency tests | Seluruh endpoint User Management lulus E2E, typecheck, lint, build |
| **Stage 3C.5** — RBAC Seed, Menus & `/auth/me` | Mengaktifkan bootstrap sistem nyata & navigasi dinamis frontend | Idempotent seed 41 canonical permissions + default matrix + initial menus; `PrismaMenuRepository`; expose `GET /api/v1/auth/me` (wire `GetCurrentUserUseCase`) | Stage 3C.4 | Extended `seed.ts`, `PrismaMenuRepository`, `GET /api/v1/auth/me`, Menu read/manage endpoints (opsional MVP) | Unit + PostgreSQL E2E `/auth/me` per role | Login real dev user mengembalikan profil, activeRoles, effectivePermissions, & menus |

### Track B — Backend Recruitment Business Vertical Slices

| Stage | Tujuan | Scope | Dependency | Deliverables | Testing | Exit Criteria |
|---|---|---|---|---|---|---|
| **Stage 4A** — Departments & Vacancy Management | Mengelola departemen & siklus hidup lowongan hingga publikasi | `IDepartmentRepository` & `IJobVacancyRepository` (Prisma); Use Cases CRUD Department & Vacancy + `Publish`/`Unpublish`/`Close`/`Archive`; Internal & Public `/api/v1/public/vacancies` endpoints | Stage 3C.4 | `VacancyModule`, Prisma adapters, Use Cases, Internal + Public Controllers | Unit + PostgreSQL HTTP E2E (termasuk `FOR UPDATE` close) | Lowongan dapat dibuat, dipublikasikan, tampil di publik, dan ditutup |
| **Stage 4B** — Candidate & Public Job Application + CV Storage | Pelamar publik dapat melamar lowongan & mengunggah CV | Additive migration `idempotency_records`; `PrismaCandidate`, `PrismaCandidateDocument`, `PrismaJobApplication`, `PrismaIdempotency`, `LocalFileStorage` / S3 adapter, `ApplicationNumberGenerator`; `SubmitPublicApplicationUseCase` (re-application policy + vacancy `FOR SHARE` lock) + internal candidate read/PII masking | Stage 4A | `CandidateModule`, `ApplicationModule`, Public Apply endpoint (`POST /api/v1/public/vacancies/:slug/apply`), Internal Candidate endpoints | Unit + PostgreSQL HTTP E2E (idempotency, re-apply policy, concurrent vacancy close, PII masking) | Kandidat dapat submit lamaran + CV dengan nomor lamaran unik & tersimpan aman |
| **Stage 4C** — Recruitment Pipeline | Mengelola seleksi lamaran dari `SUBMITTED` sampai `OFFER`/`HIRED`/`REJECTED`/`WITHDRAWN` | `PrismaApplicationStageHistoryRepository`; Use Cases `ListApplications`, `GetApplicationDetail`, `AssignRecruiter`, `TransitionApplicationStage`, `RejectApplication`, `WithdrawApplication` | Stage 4B, 3C.4 | Pipeline Use Cases & HTTP endpoints di `ApplicationModule` | Unit + PostgreSQL HTTP E2E (RBAC Separation of Duties: HR Manager eksklusif `OFFER`/`HIRED`, Recruiter diblokir `403`, Super Admin diblokir `403`) | Seluruh transisi pipeline tercatat append-only di `application_stage_histories` & audit log |
| **Stage 4D** — Interview & Evaluation Management | Menjadwalkan interview, menugaskan panelist, dan mencatat feedback terstruktur (skor 1–5) | Additive migration (`interview_assignments`, `interview_feedback_revisions`, `feedback_revision_requests`); Prisma adapters; Use Cases `Schedule`/`Reschedule`/`Cancel`/`Complete` Interview, `SubmitFeedback`, `RequestFeedbackRevision`, `SubmitFeedbackRevision` | Stage 4C | `InterviewModule`, `EvaluationModule`, Prisma adapters, Controllers | Unit + PostgreSQL HTTP E2E (resource-level scoping Interviewer, append-only revision ledger, `FOR UPDATE` locks) | Interviewer hanya dapat mengakses/menilai sesi yang ditugaskan; revisi tercatat immutable |
| **Stage 4E** — Offer & Hiring Finalization | Menyelesaikan keputusan offering & penerimaan kandidat | *(Menunggu keputusan PO: cukup pipeline stage `OFFER`/`HIRED` + audit/notes atau tabel `offers` terpisah)* | Stage 4C, 4D | Offer/Hiring Use Cases & endpoints (sesuai keputusan PO) | Unit + PostgreSQL HTTP E2E | Kandidat dapat diproses hingga status `HIRED` secara end-to-end |
| **Stage 4F** — Background Worker (ClamAV & Email Outbox) | Pemindaian antivirus CV asinkron & pengiriman email transaksional | Additive migration `email_outbox`; `PrismaEmailOutboxRepository`, `ClamAvScannerAdapter`, `SmtpMailerAdapter`; implementasi `apps/worker` (`FOR UPDATE SKIP LOCKED` lease/fencing token + retry backoff); endpoint download CV hanya saat `scanStatus === 'CLEAN'` | Stage 4B | Worker job processors (`apps/worker`), CV download endpoint (`candidates.read_pii` + `CLEAN` guard) | Integration tests (lease contention, fencing token, retry, infected quarantine) | CV dipindai worker; hanya file `CLEAN` yang bisa diunduh oleh user berizin |

### Track C — Frontend Implementation (`apps/web`)

| Stage | Tujuan | Scope | Dependency | Deliverables | Testing | Exit Criteria |
|---|---|---|---|---|---|---|
| **Stage 5A** — Web Auth, API Client & Admin Shell | Fondasi aplikasi web internal terautentikasi | Shared fetch client (HttpOnly cookie + CSRF `X-Requested-With` + auto-refresh 401), `/login`, protected layout, dynamic sidebar dari `/auth/me`, User Management & Role/Permission Admin UI | Stage 3C.4, 3C.5 | `apps/web` auth, layout, `/admin/users`, `/admin/roles` | Typecheck, lint, build, Playwright/UI smoke tests | Admin dapat login, mengelola user, role, dan permission via UI |
| **Stage 5B** — Public Career Portal | Portal lowongan publik & formulir lamaran kandidat | `/careers` (daftar lowongan), `/careers/[slug]` (detail + form apply + upload CV + privacy consent + konfirmasi nomor lamaran) | Stage 4A, 4B | Public career pages di `apps/web` | UI smoke & E2E apply flow | Pelamar publik dapat melihat lowongan & mengirim lamaran end-to-end |
| **Stage 5C** — Internal Recruitment Operations UI | Dashboard & operasional rekrutmen harian | Dashboard KPI, Manajemen Lowongan & Departemen, Daftar Kandidat & Lamaran, Pipeline Kanban/List (transition/reject), Jadwal & Form Evaluasi Interview (skor 1–5 + revisi), Offering/Hiring | Stage 4C, 4D, 4E, 5A | Internal operational screens di `apps/web` | Role-based UI E2E (HRM, Recruiter, Interviewer, Management) | Seluruh alur rekrutmen berjalan end-to-end melalui UI |

### Track D — Integration, Security Hardening & Production Readiness

| Stage | Tujuan | Scope | Dependency | Deliverables | Testing | Exit Criteria |
|---|---|---|---|---|---|---|
| **Stage 6** — Full-System E2E, Security Audit & Production Readiness | Memastikan RMS MVP siap rilis produksi | Full E2E flow (Publish Vacancy → Public Apply → ClamAV Clean → Screening → Interview + Feedback → Offer → Hired), security regression (IDOR/BOLA, CSRF, PII redaction, rate limiting), Docker/deployment runbook, observability & backup verification | Stage 4F, 5C | Release checklist, full E2E report, deployment & ops docs | Full automated suite + security checklist + load/smoke test | Zero critical/high defects; MVP sign-off oleh Product Owner |

---

## 14. Recommended Immediate Next Step

**Langkah Berikutnya yang Direkomendasikan: `Stage 3C.4-A — User Management Application & HTTP Design (Read-Only Audit & Design)`**

**Alasan Teknis & Bisnis:**
1. Stage 3C.4 sudah ditetapkan dalam rencana proyek dan melengkapi seluruh fondasi Identity & Access Management sebelum masuk ke modul bisnis Recruitment.
2. Audit membuktikan bahwa **User Management Application Use Cases belum ada** dan `IUserCredentialRepository` belum memiliki write method untuk `passwordHash`. Memulai dari 3C.4-A mencegah pelanggaran Clean Architecture dan memastikan keputusan penting (initial password lifecycle, Last Active Super Admin protection pada suspend/deactivate, session revocation atomik) disetujui Product Owner sebelum kode ditulis.
3. Infrastruktur (`PrismaUserRepository`, `PrismaUserSessionRepository`, `PrismaRoleRepository`, `Argon2PasswordHasher`, `PrismaUnitOfWork`, guards, filter) **sudah 100% tersedia**, sehingga begitu 3C.4-A disetujui, eksekusi 3C.4-B/C/D akan sangat cepat dan minim risiko.

---

## 15. Items Requiring Product Owner Confirmation

1. **Persetujuan memulai `Stage 3C.4-A` (User Management Application & HTTP Design)** sebagai langkah berikutnya.
2. **Konfirmasi cakupan `Stage 3C.4`**: Apakah cukup mencakup `ListUsers`, `GetUserDetail`, `CreateUser`, `UpdateUser`, `ActivateUser`, `SuspendUser`, `DeactivateUser`, serta apakah `CreateUser` menggunakan *admin-supplied initial password* atau *invite/password-reset token*?
3. **Konfirmasi `Stage 3C.5` (Seed 41 Permissions + `PrismaMenuRepository` + `GET /api/v1/auth/me`)**: Apakah dieksekusi langsung setelah 3C.4 agar fondasi admin & frontend bootstrap selesai utuh sebelum masuk Stage 4A (Vacancy)?
4. **Konfirmasi desain `Offer & Hiring` (Stage 4E)**: Untuk MVP, apakah Offer cukup direpresentasikan sebagai stage `OFFER` → `HIRED` pada `JobApplication` (dengan catatan & audit log), atau membutuhkan tabel/entitas `offers` tersendiri (gaji, tanggal mulai, status ACCEPTED/DECLINED)?
5. **Konfirmasi pembersihan minor**: Izin menghapus file arsip stray `apps/api/src/modules/identity-access.zip` pada substage berikutnya.

---

*Audit proyek dan penyusunan roadmap selesai. Menunggu review serta persetujuan eksplisit Product Owner sebelum memulai Stage 3C.4-A.*

---

## 16. Status Addendum — Stage 4B Progress & Storage Decision (3 December 2026)

*(Historical audit sections above are preserved unchanged. This addendum records subsequent Product Owner closures and approved architectural decisions.)*

- **Stage 4B.3 (Domain/Ports Reconciliation & Additive Migration):** **APPROVED & CLOSED** by Product Owner.
  - Accepted commits: `c44e122784cbf73bdc9452579b94f9e228f36dba` (implementation), `ecfa207234780df473f03d37a9ababfa1209791f` (PostgreSQL verification), `2ec48fa3274b46cdf6f7ace2f48e587398183acd` (review fixes R-01..R-04), `ae9d06af9d089c9fd658e7ba912388a2beeb215a` (controlled migration execution on `mso_recruitment.public`, 10/10 migrations applied).
- **Stage 4B.4 (Prisma Repository Adapters):** **APPROVED & CLOSED** by Product Owner (commits `0a3ce970b3f74cd9d9d9fc5fdebc2f7936b952eb` and `732e01e101cc653db035aa00b83a3f0c68c9a258`).
- **Stage 4B.5 (Private Local Storage, Request Fingerprint & Application Number):** **APPROVED & CLOSED** by Product Owner (accepted baseline commit `fb1d8309e22319bff2aa8654d14783e85aa97a30`; all findings `R-01` through `R-09` resolved and verified under Node.js `v24.22.2`).
- **Stage 4B.6 (Application Use Cases & Final Targeted Correction — `SubmitPublicApplication`, `ListCandidates`, `GetCandidateDetail`):** **APPROVED & CLOSED** by Product Owner (accepted baseline commit `bd8eff3b919b2c09ac8531bb18b1ada8a8027bf7`; previous review-fix baseline `7182d51f01e65dca6d5483538c6c0ba12454cce8`; reported final verification: 384 unique automated tests = 346 non-DB + 38 PostgreSQL across 123 suites, 10 applied migrations, zero unauthorized dependency/migration changes; two non-blocking test-strengthening observations preserved for future stages: specific expected blocking/waiting backend PID assertions and injected unrelated DB unique-violation testing).
- **Stage 4B.6A (Privacy Policy Management — `PO-4B.6-05`, `PO-4B.6-06`, `PO-4B.6-07`, `PO-4B.6A-01..12`, `OD-01..06`):** **IN PROGRESS** (`3 of 7` substages approved & closed = **~42.9%**):
  - **Stage 4B.6A.1 (Audit & Requirement Analysis):** **APPROVED & CLOSED** (`76a413e749cd08a9d651cf762116eecd5ee95ea1`).
  - **Stage 4B.6A.2 (Technical Design):** **APPROVED & CLOSED WITH MANDATORY IMPLEMENTATION CONDITIONS** (`eeea2b30dddbf7f188e32b5a4c430e18beb859bc`; carried-forward conditions: `TD-07`, `TD-08`, `TD-09`).
  - **Stage 4B.6A.3 (Domain, Ports & Phase A Database Migration):** **APPROVED & CLOSED** by Product Owner (`c681b40c4145b28f56fbdea34cde23980c977fb4`; Phase A migration `20261205195800_add_privacy_policy_management_phase_a` [SHA-256 `4707402e...6cf1`] executed on `mso_recruitment.public`, `21` business tables, `11` applied migrations).
  - **Stage 4B.6A.4 (Persistence Adapters):** **PERSISTENCE ADAPTERS IMPLEMENTATION COMPLETED — WAITING FOR INDEPENDENT REVIEW & PRODUCT OWNER APPROVAL** (`docs/STAGE-4B.6A.4-IMPLEMENTATION-REPORT.md`; `PrismaPrivacyPolicyRepository` [all 12 methods], `privacy-policy.mapper.ts`, `PrismaActivePrivacyPolicyProvider` [no cutover; `EnvPrivacyPolicyProvider` preserved], 64-bit shared/exclusive advisory locks [`PRIVACY_POLICY_STREAM_LOCK_KEY = 4_061_000_001n`], `PersistenceModule` wiring, `CT-01`..`CT-05` & `PA-01`..`PA-52` verified; **`411/411`** unique API tests green = `356` non-DB + `55` parallel PostgreSQL across `127` suites; primary DB untouched).
  - Pending substages: `4B.6A.5` (Use Cases, Markdown Validator & Provider Cutover) → `4B.6A.6` (HTTP API, RBAC & Audit) → `4B.6A.7` (PostgreSQL Integration & HTTP E2E).
  - **Updated Stage 4B Official Roadmap (5 December 2026 — PO-4B.6-06):**

| Stage | Scope | Status |
|---|---|---|
| 4B.1 | Candidate and Public Application Audit | APPROVED & CLOSED |
| 4B.2 | Technical Design | APPROVED & CLOSED |
| 4B.3 | Domain, Ports and Migration | APPROVED & CLOSED |
| 4B.4 | Persistence Adapters | APPROVED & CLOSED |
| 4B.5 | Private Storage, Fingerprint and Application Number | APPROVED & CLOSED |
| 4B.6 | Application Use Cases and Final Targeted Correction (`bd8eff3b919b2c09ac8531bb18b1ada8a8027bf7`) | APPROVED & CLOSED |
| 4B.6A | Privacy Policy Management (`4B.6A.1`–`4B.6A.3` CLOSED; Current: `4B.6A.4` Persistence Adapters) | IN PROGRESS (3/7 = ~42.9% closed; 4B.6A.4 WAITING FOR REVIEW & APPROVAL) |
| 4B.7 | Public Application HTTP and Multipart (gated by `multer >=2.5.0` remediation) | PENDING |
| 4B.8 | PostgreSQL HTTP E2E | PENDING |

  - Substage completion metric: **6 of 9 substages (~66.7%)** approved & closed (Stage 4B.6A is in progress and not counted as completed; not an effort-weighted project completion estimate).
  - Preserved subsequent stages: Stage 4C (Application Pipeline), Stage 4D (Interview & Evaluation — including `PO-4B.6-03` internal & `PO-4B.6-04` external interviewer design), Stage 4E (Offer & Hiring), Stage 4F (File Security, Scanner, Email Outbox & Delivery), Stage 5A (Admin Dashboard including `Settings > Privacy Policy` UI), Stage 5B (Public Careers & Privacy Consent UI), Stage 5C (Internal Operational UI), Stage 6 (Production Readiness).
- **Approved Storage Decision (Product Owner):**
  - CV upload (PDF/DOCX, max 5 MiB) remains mandatory.
  - Approved Laravel-inspired private local filesystem storage (`<repository-root>/storage/app/private`, `quarantine/resumes`, `clean/resumes`, `storage/.gitignore`, configurable `FILE_STORAGE_ROOT`, relative storage keys in PostgreSQL).
  - External object/bucket storage (AWS S3, MinIO, cloud buckets) is deferred.
  - Physical filesystem storage and file validation are scheduled for Stage 4B.5; antivirus scanning, protected document download, orphan recovery, and email consumer processing remain Stage 4F.
