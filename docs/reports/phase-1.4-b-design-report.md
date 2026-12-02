# Laporan Perancangan Application Layer (Application Layer Design Report) — Phase 1.4-B

**Project:** Recruitment Management System (RMS)  
**Repository:** `mso-rektrutmen`  
**Phase:** 1.4-B — Application Layer Design  
**Tanggal:** 17 November 2026  
**Auditor & Specialist:** Senior Software Architect, Clean Architecture Specialist, Security Architect, Database Architect  
**Otoritas:** Project Owner Official Directive  
**Status Akhir:** **DESIGN COMPLETED — WAITING FOR PROJECT OWNER REVIEW**  

---

## 1. Repository dan Dokumen yang Telah Diaudit

Sebelum menyusun rancangan Application Layer, audit menyeluruh telah dilakukan terhadap struktur proyek monorepo dan seluruh dokumen Single Source of Truth (SSOT):

### A. Konfigurasi Workspace & Repository Aktual:
- **Root Orchestrator**: `pnpm-workspace.yaml`, package `recruitment-management-system`.
- **Sub-projects**: `apps/api` (`@repo/api`), `apps/web` (`@repo/web`), `apps/worker` (`@repo/worker`), `packages/api-contracts` (`@repo/api-contracts`), `packages/shared-types` (`@repo/shared-types`), `packages/eslint-config`, `packages/tsconfig`.
- **Database Baseline (FROZEN)**: `apps/api/prisma/schema.prisma` (15 tabel relasional terverifikasi Phase 1.2-C intact).

### B. Dokumen SSOT yang Diaudit:
1. `docs/PROJECT.md`: Ruang lingkup bisnis rekrutmen perusahaan dan batasan MVP.
2. `docs/ARCHITECTURE.md`: Prinsip Clean Architecture, pemisahan layer, dan Modular Monolith.
3. `docs/DATABASE.md`: Skema tabel relasional, composite keys, constraints, dan triggers PostgreSQL.
4. `docs/RBAC.md`: Katalog 41 canonical permissions (`resource.action`) dan matriks default 5 system roles.
5. `docs/SECURITY.md`: JWT RS256, masa aktif sliding 14 hari / max 30 hari, Argon2id, CSRF, dan perlindungan PII.
6. `docs/UI-UX.md`: Alur interaksi pengguna dan keterpisahan navigasi menu dinamis dari keamanan backend.
7. `docs/PHASE-1.3-DESIGN.md`: Dokumen konsolidasi arsitektur final, protokol idempotensi, dan usulan migrasi.
8. Laporan Final Phase 1.4-A di `docs/reports/`:
   - `phase-1.4-a-domain-layer-report.md`
   - `phase-1.4-a-final-approval-report.md`
   - `phase-1.4-a-final-evidence-clarification.md`
   - `phase-1.4-a-domain-purity-final-audit.md`
   - `phase-1.4-a-documentation-reconciliation-report.md`

---

## 2. Domain Layer yang Menjadi Dasar Desain

Rancangan Application Layer bertumpu 100% pada fondasi **Pure Domain Layer Phase 1.4-A** yang telah terverifikasi secara formal:
- **Jumlah File Domain**: Tepat **44 file TypeScript (`.ts`)** pada `apps/api/src/common/domain/` dan `apps/api/src/modules/*/domain/`.
- **Kemurnian AST (TypeScript Compiler API)**: Tepat **93 dependency nodes** diinspeksi (57 static imports, 36 re-exports, 0 dynamic imports, 0 requires) dengan **0 pelanggaran** ketergantungan framework/database.
- **Hasil Pengujian Domain Terkini**: **88 unit & AST tests lolos (100% passing)** across 33 suites.
- **Entitas, VO, Policy & Exceptions Inti**:
  - `identity-access`: `User`, `UserSession`, `EmailAddress`, `UserAccessPolicy`.
  - `access-management`: `Role`, `Permission`, `RoleAssignmentAggregate`, `RoleAssignmentPolicy`.
  - `candidate`: `CandidateProfile` (Guest Candidate MVP, delete diblokir), `CandidateIdentity`.
  - `vacancy`: `JobVacancy` (exclusive deadline `now < applicationDeadlineAt`), `VacancySlug`, `DateRange`, `VacancyLifecyclePolicy` (4 status: DRAFT, PUBLISHED, CLOSED, ARCHIVED).
  - `application`: `JobApplication`, `ApplicationNumber` (`APP-YYYYMMDD-XXXXX` suffix 5-karakter alphanumeric acak), `ApplicationStageHistory`, `ApplicationReapplicationPolicy`, `ApplicationStageTransitionPolicy` (Strict SoD: HR Manager eksklusif untuk OFFER/HIRED; Super Admin diblokir).
  - `interview`: `Interview`, `InterviewPanelist`, `InterviewCompletionPolicy` (`after_feedback`).
  - `evaluation`: `InterviewFeedback` (locked feedback), `FeedbackRevision` (append-only ledger), `FeedbackRevisionRequest` (non-approval), `FeedbackScore` (integer 1–5 murni), `FeedbackRecommendation`.

---

## 3. Modul dan Use Cases yang Berhasil Dirancang

Seluruh use cases dirancang dengan pemisahan Command (mutasi state dengan transaksi) dan Query (read-only):

| Modul Bisnis | Command Use Cases | Query Use Cases |
|---|---|---|
| **1. Identity & Access** | `LoginUseCase`<br>`RefreshSessionTokenUseCase`<br>`LogoutCurrentSessionUseCase`<br>`LogoutAllSessionsUseCase`<br>`RequestPasswordResetUseCase`<br>`ResetPasswordWithTokenUseCase`<br>`ChangePasswordUseCase` | `GetCurrentUserUseCase` |
| **2. Access Management (RBAC)** | `CreateCustomRoleUseCase`<br>`UpdateRoleUseCase`<br>`DeleteCustomRoleUseCase`<br>`UpdateRolePermissionsUseCase`<br>`AssignUserRolesUseCase`<br>`ConfigureMenuHierarchyUseCase`<br>`CreateUserUseCase`<br>`UpdateUserUseCase`<br>`SuspendUserUseCase`<br>`DeactivateUserUseCase` | `ListUsersUseCase`<br>`GetUserDetailUseCase`<br>`ListRolesUseCase`<br>`GetRoleDetailUseCase`<br>`ListPermissionsUseCase` (41)<br>`GetNavigationMenuUseCase` |
| **3. Candidate Management** | `UpdateCandidateEmailUseCase` | `ListCandidatesUseCase`<br>`GetCandidateDetailUseCase`<br>`GetCandidateDocumentUseCase`<br>`ExportCandidatesUseCase` |
| **4. Vacancy Management** | `CreateJobVacancyUseCase`<br>`UpdateJobVacancyUseCase`<br>`PublishJobVacancyUseCase`<br>`UnpublishJobVacancyUseCase`<br>`CloseJobVacancyUseCase`<br>`ArchiveJobVacancyUseCase`<br>`ManageDepartmentUseCase` | `ListPublicVacanciesUseCase`<br>`GetPublicVacancyDetailUseCase`<br>`ListInternalVacanciesUseCase`<br>`GetInternalVacancyDetailUseCase`<br>`ListDepartmentsUseCase` |
| **5. Application Management** | `SubmitPublicApplicationUseCase`<br>`AssignApplicationRecruiterUseCase` | `GetApplicationDetailUseCase`<br>`ListApplicationsUseCase`<br>`GetApplicationStageHistoryUseCase` |
| **6. Recruitment Process** | `TransitionApplicationStageUseCase`<br>`RejectApplicationUseCase`<br>`WithdrawApplicationUseCase` | `GetRecruitmentPipelineSummaryUseCase`<br>`ListPipelineApplicationsUseCase` |
| **7. Interview & Evaluation** | `ScheduleInterviewUseCase`<br>`RescheduleInterviewUseCase`<br>`CancelInterviewUseCase`<br>`CompleteInterviewUseCase`<br>`SubmitInterviewFeedbackUseCase`<br>`ReviseInterviewFeedbackUseCase`<br>`RequestFeedbackRevisionUseCase` | `ListInterviewsUseCase`<br>`GetInterviewDetailUseCase`<br>`GetInterviewFeedbackUseCase`<br>`ListFeedbackRevisionRequestsUseCase` |

---

## 4. Repository Ports dan Transaction Boundaries

### A. Repository Ports:
- 17 interface repositori murni didefinisikan tanpa ketergantungan pada Prisma:
  - `IUserRepository`, `IUserSessionRepository`, `IPasswordResetTokenRepository`
  - `IRoleRepository`, `IPermissionRepository`, `IMenuRepository`
  - `ICandidateRepository`, `ICandidateDocumentRepository`
  - `IJobVacancyRepository`, `IDepartmentRepository`
  - `IJobApplicationRepository`, `IApplicationStageHistoryRepository`
  - `IInterviewRepository`, `IInterviewFeedbackRepository`, `IInterviewFeedbackRevisionRepository`, `IFeedbackRevisionRequestRepository`
  - `IIdempotencyRepository`, `IBusinessAuditLogRepository`, `ISecurityEventLogRepository`, `IEmailOutboxRepository`
- **Unit of Work**: Abstraksi `IUnitOfWork` dan `ITransactionContext` mengoordinasikan transaksi interaktif dan advisory locking.

### B. Transaction Boundaries:
- **Pemisahan Efek Samping Eksternal**: Operasi penulisan file ke direktori karantina, hashing SHA-256 berkas, dan pemindaian ClamAV dieksekusi **di luar transaksi database**. Notifikasi email memanfaatkan **Transactional Outbox**.
- **Row & Advisory Locking**:
  - `SubmitPublicApplicationUseCase`: `pg_advisory_xact_lock(hashtext(email), hashtext(vacancyId))` + `SELECT ... FOR SHARE` pada lowongan.
  - `CloseJobVacancyUseCase`: `SELECT ... FOR UPDATE` pada lowongan untuk serialisasi deterministik terhadap submission.
  - `ReviseInterviewFeedbackUseCase`: `SELECT ... FOR UPDATE` pada feedback induk untuk serialisasi alokasi nomor versi append-only.
  - `RefreshSessionTokenUseCase`: `SELECT ... FOR UPDATE` pada refresh token hash untuk mendeteksi token reuse.

---

## 5. Rancangan Idempotensi dan Otorisasi

### A. Idempotensi Mandiri (RFC 8785 JCS):
- Jendela retensi 48 jam pada tabel `idempotency_records`.
- Normalisasi domain (trim & lowercase) dilakukan secara eksplisit pada DTO/domain sebelum data diserahkan ke JCS serializer.
- Serialisasi canonical JSON RFC 8785 deterministik tanpa mengubah nilai string.
- Hashing byte aktual berkas CV (SHA-256) digabungkan dengan urutan deterministik field.
- Pengecualian eksplisit field volatil (`Idempotency-Key`, `X-Request-Id`, timestamps).
- Status `PROCESSING` hanya hidup di dalam transaksi (uncommitted). Rollback memusnahkan record secara otomatis; status `FAILED` bukan merupakan status persisten di basis data.
- Duplicate payload mismatch menghasilkan HTTP 409 Conflict seketika. Request concurrent menunggu row lock unik hingga 5 detik (HTTP 503 Retry-After: 2 jika timeout).

### B. Otorisasi & Scoping:
- **Backend Default-Deny**: Seluruh endpoint internal tertutup default.
- **Mathematical Union**: Perhitungan gabungan izin dari seluruh peran aktif pengguna internal.
- **Pemisahan Menu**: Menu dinamis murni untuk UX di frontend, bukan batas keamanan backend.
- **Strict Separation of Duties**: Wewenang penetapan `OFFER` dan `HIRED` dipegang secara **eksklusif oleh HR Manager**. Super Admin diblokir secara operasional tanpa pengecualian. Recruiter dibatasi hingga `INTERVIEW`. Interviewer bersifat advisory. Custom roles dilarang melewati policy.
- **Candidate PII Protection**: Izin `candidates.read_pii` + pembuktian resource scope yang sah (HR Manager, assigned recruiter, atau assigned panelist).
- **Interviewer Scope**: Interviewer hanya mengakses interview tugasannya dan lembar evaluasinya sendiri.

---

## 6. Dependency Rules & Architecture Boundaries

- **Arah Ketergantungan Masuk**: Presentation $\to$ Application $\to$ Domain $\leftarrow$ Infrastructure.
- **Application Layer Purity**: Nol impor dari `@nestjs/*`, `@prisma/client`, `express`, `ioredis`, `bullmq`, `pg`, `fs`.
- **Shared Kernel API & Worker**: Background worker (`apps/worker`) mengeksekusi use case yang sama persis (`FinalizeDocumentScanUseCase`) tanpa menduplikasi aturan bisnis.
- **Controllers Bebas Logika**: Controller tidak memuat percabangan bisnis dan dilarang memanggil repository secara langsung.

---

## 7. Potensi Risiko & Keputusan Terbuka (Open Decisions)

1. **ODD-01 (ClamAV VPS Integration)**: Rekomendasi daemon lokal `clamd` via UNIX domain socket pada VPS Linux produksi untuk latency rendah.
2. **ODD-02 (Email Provider Adapter)**: Port `IMailerService` diimplementasikan dengan Nodemailer SMTP pada MVP via tabel `email_outbox`.
3. **ODD-03 (Collision Recovery Nomor Lamaran)**: Bounded retry policy (maksimal 3 kali retry dengan suffix acak baru) saat terjadi collision pada unique constraint PostgreSQL.
4. **ODD-04 (Pembersihan Data Kedaluwarsa)**: Cron job harian pada background worker untuk membersihkan `idempotency_records` dan `user_sessions` yang telah kedaluwarsa.

---

## 8. Usulan Urutan Implementasi (Implementation Sequence)

Jika disetujui oleh Project Owner, tahapan implementasi direkomendasikan dibagi menjadi 5 tahap:
- **Tahap 1**: Core Ports & Infrastructure Foundation (Interface TypeScript repositori, UoW, storage, mailer).
- **Tahap 2**: Identity, Access & User Management (Use cases autentikasi, rotasi token, password reset, RBAC).
- **Tahap 3**: Vacancy & Public Application Ingress (Use cases lowongan 4-status, submission publik, idempotensi 48h).
- **Tahap 4**: Recruitment Process & Pipeline Lifecycle (Transisi tahapan, penegakan Strict SoD HR Manager eksklusif).
- **Tahap 5**: Interview Scheduling & Evaluation Ledger (Penjadwalan multi-panelis, completion `after_feedback`, revisi append-only).

---

## 9. Daftar File Dokumentasi yang Dihasilkan

| No | File Dokumentasi | Tipe Dokumen | Status |
|:--:|---|---|:---:|
| 1 | [`docs/PHASE-1.4-B-DESIGN.md`](file:///d:/laragon/www/mso-rektrutmen/docs/PHASE-1.4-B-DESIGN.md) | Master Design Document & Entry Point | Baru dibuat |
| 2 | [`docs/application-layer/USE-CASES.md`](file:///d:/laragon/www/mso-rektrutmen/docs/application-layer/USE-CASES.md) | Spesifikasi Detail Seluruh Use Cases | Baru dibuat |
| 3 | [`docs/application-layer/REPOSITORY-PORTS.md`](file:///d:/laragon/www/mso-rektrutmen/docs/application-layer/REPOSITORY-PORTS.md) | Spesifikasi TypeScript Interface Repositori | Baru dibuat |
| 4 | [`docs/application-layer/TRANSACTION-BOUNDARIES.md`](file:///d:/laragon/www/mso-rektrutmen/docs/application-layer/TRANSACTION-BOUNDARIES.md) | Spesifikasi Batas Transaksi & Locking | Baru dibuat |
| 5 | [`docs/application-layer/IDEMPOTENCY.md`](file:///d:/laragon/www/mso-rektrutmen/docs/application-layer/IDEMPOTENCY.md) | Protokol Idempotensi & RFC 8785 JCS | Baru dibuat |
| 6 | [`docs/application-layer/AUTHORIZATION.md`](file:///d:/laragon/www/mso-rektrutmen/docs/application-layer/AUTHORIZATION.md) | Arsitektur RBAC, SoD & Resource Scoping | Baru dibuat |
| 7 | [`docs/application-layer/DEPENDENCY-RULES.md`](file:///d:/laragon/www/mso-rektrutmen/docs/application-layer/DEPENDENCY-RULES.md) | Aturan Batasan Ketergantungan Arsitektur | Baru dibuat |
| 8 | [`docs/reports/phase-1.4-b-design-report.md`](file:///d:/laragon/www/mso-rektrutmen/docs/reports/phase-1.4-b-design-report.md) | Laporan Resmi Fase Perancangan 1.4-B | Baru dibuat |

---

## 10. Pernyataan Kepatuhan Ketat (Strict Compliance Confirmation)

Dinyatakan secara formal dan mengikat:
1. **Tidak Ada Implementasi Kode Sumber**: Tidak ada use case interactor concrete, repository concrete, controller, guard, DTO, atau service class yang dibuat pada `src/`.
2. **Domain Layer 1.4-A Utuh**: 44 file Domain Layer dan 88 pengujian unit/AST tidak mengalami modifikasi.
3. **Database Baseline 1.2-C Utuh**: `apps/api/prisma/schema.prisma`, file migrasi, data seed, dan database PostgreSQL tidak diubah, tidak di-reset, dan tidak disentuh.
4. **Dependensi Monorepo Utuh**: Tidak ada pustaka baru yang ditambahkan ke `package.json` di seluruh workspace.
5. **Version Control Utuh**: Tidak ada perintah `git commit` maupun `git push` yang dijalankan.
6. **Pemisahan Fase Terjaga**: Implementasi fisik Phase 1.4-B **BELUM DIMULAI** dan menunggu instruksi eksplisit Project Owner.

---

```
DESIGN COMPLETED — WAITING FOR PROJECT OWNER REVIEW
```
