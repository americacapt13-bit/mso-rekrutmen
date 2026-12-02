# Recruitment Management System (RMS)
## Phase 1.4-B — Application Layer Design Specification

### Authoritative Architecture & Application Layer Blueprint

**Status:** DESIGN COMPLETED — WAITING FOR PROJECT OWNER REVIEW  
**Versi:** 1.0.0 (Authoritative)  
**Tanggal:** 17 November 2026  
**Otoritas:** Senior Software Architect, Clean Architecture Specialist, Security Architect, Database Architect  
**Dokumen Induk (SSOT):**
- [`docs/PROJECT.md`](file:///d:/laragon/www/mso-rektrutmen/docs/PROJECT.md)
- [`docs/ARCHITECTURE.md`](file:///d:/laragon/www/mso-rektrutmen/docs/ARCHITECTURE.md)
- [`docs/DATABASE.md`](file:///d:/laragon/www/mso-rektrutmen/docs/DATABASE.md)
- [`docs/RBAC.md`](file:///d:/laragon/www/mso-rektrutmen/docs/RBAC.md)
- [`docs/SECURITY.md`](file:///d:/laragon/www/mso-rektrutmen/docs/SECURITY.md)
- [`docs/PHASE-1.3-DESIGN.md`](file:///d:/laragon/www/mso-rektrutmen/docs/PHASE-1.3-DESIGN.md)
- Laporan Konsolidasi Phase 1.4-A di [`docs/reports/`](file:///d:/laragon/www/mso-rektrutmen/docs/reports/)

---

## 1. Executive Summary & Scope Boundary

Dokumen ini merupakan cetak biru resmi rancangan **Application Layer (Phase 1.4-B)** pada Recruitment Management System (RMS). Rancangan ini menjembatani **Pure Domain Layer (Phase 1.4-A)** yang telah diuji dan dibekukan dengan layer luar (Presentation HTTP API dan Background Worker).

### 1.1 In-Scope (Ruang Lingkup Phase 1.4-B Design):
1. **Perancangan Use Cases Berbasis CQRS**: Definisi lengkap Command dan Query Use Cases untuk seluruh 7 modul bisnis.
2. **Perancangan Repository & Service Ports**: Spesifikasi antarmuka murni (`ports/`) tanpa ketergantungan pada Prisma atau framework luar.
3. **Arsitektur Batas Transaksi (Transaction Boundaries)**: Definisi batas transaksi atomik, row locking PostgreSQL, advisory locking, dan isolasi efek samping eksternal (file I/O dan email outbox).
4. **Protokol Idempotensi Mandiri**: Desain fingerprinting RFC 8785 Canonical JSON Scheme (JCS), penghitungan SHA-256 byte berkas unggahan, in-transaction `PROCESSING`, dan peniadaan status `FAILED` persisten.
5. **Matriks Otorisasi Tiga Lapis**: Penegakan 41 canonical permissions, gabungan himpunan matematis multi-peran, resource-level scoping (interviewer scope, candidate PII protection), serta Strict Separation of Duties (SOX compliance).
6. **Integrasi Penuh dengan Domain Layer 1.4-A**: Pemanfaatan seluruh entitas, value object, exception, dan domain policy yang telah terverifikasi.
7. **Peta Jalan Implementasi Terstruktur (Implementation Roadmap)**: Usulan tahapan implementasi berurutan dengan kriteria penerimaan yang jelas.

### 1.2 Non-Scope (Batasan Ketat & Hal yang Dilarang):
- **DILARANG** melakukan modifikasi kode sumber, migrasi basis data, atau perubahan schema Prisma.
- **DILARANG** mengubah 44 file Domain Layer atau test suite Domain yang telah disetujui.
- **DILARANG** mengimplementasikan controller, guard, DTO concrete implementation, atau adapter infrastruktur.
- **DILARANG** melakukan operasi Git (`commit` atau `push`).

---

## 2. Struktur Modul & Referensi Dokumen Pendukung

Desain teknis detail telah dipecah secara modular ke dalam dokumen pendukung berikut untuk mencegah duplikasi dan memastikan pemeliharaan yang bersih:

| Dokumen Spesifikasi Detail | Path Dokumen | Pokok Pembahasan Utama |
|---|---|---|
| **Use Cases Specification** | [`docs/application-layer/USE-CASES.md`](file:///d:/laragon/www/mso-rektrutmen/docs/application-layer/USE-CASES.md) | Daftar lengkap Command & Query Use Cases, input/output DTO, validasi, dan domain mapping. |
| **Repository Ports** | [`docs/application-layer/REPOSITORY-PORTS.md`](file:///d:/laragon/www/mso-rektrutmen/docs/application-layer/REPOSITORY-PORTS.md) | Kontrak TypeScript interface repositori murni dan Unit of Work (`ITransactionContext`). |
| **Transaction Boundaries** | [`docs/application-layer/TRANSACTION-BOUNDARIES.md`](file:///d:/laragon/www/mso-rektrutmen/docs/application-layer/TRANSACTION-BOUNDARIES.md) | Peta transaksi database, row-level locks, advisory locks, dan kompensasi post-rollback. |
| **Idempotency Protocol** | [`docs/application-layer/IDEMPOTENCY.md`](file:///d:/laragon/www/mso-rektrutmen/docs/application-layer/IDEMPOTENCY.md) | RFC 8785 JCS, file SHA-256 byte hashing, atomic claim, dan collision recovery. |
| **Authorization & Scoping** | [`docs/application-layer/AUTHORIZATION.md`](file:///d:/laragon/www/mso-rektrutmen/docs/application-layer/AUTHORIZATION.md) | 3-tier authorization, Strict Separation of Duties, candidate PII protection, dan interviewer scope. |
| **Dependency Rules** | [`docs/application-layer/DEPENDENCY-RULES.md`](file:///d:/laragon/www/mso-rektrutmen/docs/application-layer/DEPENDENCY-RULES.md) | Batasan Clean Architecture, monorepo shared kernel, dan komunikasi antar-modul. |
| **Schema Reconciliation** | [`docs/reports/PHASE-1.4-B-SCHEMA-RECONCILIATION-REPORT.md`](file:///d:/laragon/www/mso-rektrutmen/docs/reports/PHASE-1.4-B-SCHEMA-RECONCILIATION-REPORT.md) | Pemetaan seluruh repository ports terhadap `schema.prisma`, gap analysis, dan usulan migrasi. |

---

## 3. Diagram Arsitektur & Aliran Ketergantungan

```mermaid
flowchart TD
    subgraph Presentation_Layer ["Presentation Layer (apps/api/src/presentation)"]
        HTTP[HTTP Controllers / REST Endpoints]
        GRD[Guards: JwtAuthGuard, PermissionGuard, ResourceScopeGuard]
        PIP[Validation Pipes: class-validator]
        FLT[Exception Filters: DomainToHttpExceptionFilter]
    end

    subgraph Application_Layer ["Application Layer (apps/api/src/application)"]
        subgraph Use_Cases ["Use Cases (CQRS)"]
            CMD[Command Handlers]
            QRY[Query Handlers]
        end
        subgraph Ports ["Application Ports (Outbound Interfaces)"]
            REP[Repository Ports: IJobApplicationRepo, etc.]
            UOW[IUnitOfWork & ITransactionContext]
            TOK[ITokenService RS256]
            HSH[IPasswordHasher Argon2id]
            FST[IFileStoragePort]
            LOG[IBusinessAuditLogger & ISecurityEventLogger]
        end
    end

    subgraph Domain_Layer ["Pure Domain Layer (apps/api/src/common/domain & modules/*/domain)"]
        ENT[Entities & Aggregates: JobApplication, User, JobVacancy, InterviewFeedback]
        VO[Value Objects: ApplicationNumber, EmailAddress, VacancySlug, FeedbackScore]
        POL[Domain Policies: StageTransitionPolicy, ReapplicationPolicy, VacancyLifecycle]
        EXC[Domain Exceptions: DomainException, StageTransitionUnauthorized]
    end

    subgraph Infrastructure_Layer ["Infrastructure Layer (apps/api/src/infrastructure)"]
        PRISMA[Prisma Repositories & PrismaService]
        DISK[VPS Local Filesystem Storage Adapter]
        JWT[RS256 JWT Service Adapter]
        ARGON[Argon2id Password Hasher Adapter]
        OUTBOX[Email Outbox / SMTP Adapter]
    end

    subgraph Background_Worker ["Background Worker (apps/worker)"]
        POLL[PostgreSQL SKIP LOCKED Job Poller]
        SCAN[ClamAV clamd Antivirus Scanner]
    end

    HTTP --> GRD --> CMD & QRY
    CMD --> ENT & VO & POL & EXC
    QRY --> REP
    CMD --> REP & UOW & TOK & HSH & FST & LOG
    REP -.->|implemented by| PRISMA
    UOW -.->|implemented by| PRISMA
    FST -.->|implemented by| DISK
    TOK -.->|implemented by| JWT
    HSH -.->|implemented by| ARGON
    POLL -->|invokes shared use case| CMD
```

---

## 4. Katalog Modul & Use Cases

Ringkasan seluruh use cases yang dirancang pada Phase 1.4-B:

### 4.1 Modul 1: Identity & Access
- **Commands**:
  - `LoginUseCase`: Verifikasi kredensial staf internal, catat sesi PostgreSQL, terbitkan RS256 Access Token (15m) + CSPRNG Refresh Token (sliding 14 hari, max 30 hari).
  - `RefreshSessionTokenUseCase`: Rotasi refresh token, perpanjang sliding window, deteksi reuse (cabut seluruh sesi keluarga token jika terjadi pembajakan).
  - `LogoutCurrentSessionUseCase`: Cabut sesi aktif pengguna saat ini (`actor.sessionId`).
  - `LogoutAllOwnSessionsUseCase`: Cabut seluruh sesi multi-perangkat milik pengguna sendiri (`actor.userId`).
  - `AdminRevokeUserSessionsUseCase`: Pencabutan administratif seluruh sesi staf lain oleh admin berwenang (`users.manage` / `users.deactivate`, resource scope, dan audit log `ADMIN_REVOCATION`).
  - `RequestPasswordResetUseCase`: Hasilkan token reset (15m) dan kirimkan email instruksi via transactional outbox.
  - `ResetPasswordWithTokenUseCase`: Perbarui password staf dengan Argon2id dan cabut seluruh sesi lama.
  - `ChangePasswordUseCase`: Ganti password staf dari dashboard internal.
- **Queries**:
  - `GetCurrentUserUseCase`: Mengambil profil pengguna, daftar role aktif, effective permissions list, dan menu navigasi yang dapat diakses.

### 4.2 Modul 2: Access Management (RBAC)
- **Commands**:
  - `CreateCustomRoleUseCase`: Membuat custom role baru oleh Super Admin.
  - `UpdateRoleUseCase` & `DeleteCustomRoleUseCase`: Memperbarui atau menghapus custom role (system role dilindungi permanen).
  - `UpdateRolePermissionsUseCase`: Mengatur matriks permission pada custom role dan peran staf non-Super-Admin.
  - `AssignUserRolesUseCase`: Menugaskan/mencabut peran staf (Super Admin dapat menugaskan semua; HR Manager dilarang menugaskan Super Admin).
  - `ConfigureMenuHierarchyUseCase`: Mengatur hierarki menu navigasi dinamis (`menus`).
  - `CreateUserUseCase`, `UpdateUserUseCase`, `SuspendUserUseCase`, `DeactivateUserUseCase`: Mengelola akun staf internal.
- **Queries**:
  - `ListUsersUseCase`, `GetUserDetailUseCase`, `ListRolesUseCase`, `GetRoleDetailUseCase`, `ListPermissionsUseCase` (41 izin), `GetNavigationMenuUseCase`.

### 4.3 Modul 3: Candidate Management
- **Commands**:
  - `UpdateCandidateEmailUseCase`: Koreksi email kandidat oleh HR Manager dengan validasi keunikan dan pencatatan audit log.
  - `FinalizeDocumentScanUseCase`: Shared use case untuk Background Worker memfinalisasi hasil pemindaian antivirus dengan validasi fencing token, retry/backoff saat scanner error, serta penegakan larangan status `CLEAN` tanpa hasil positif antivirus.
- **Queries**:
  - `ListCandidatesUseCase`: Daftar pelamar publik tanpa data sensitif PII.
  - `GetCandidateDetailUseCase`: Membaca profil lengkap (memerlukan `candidates.read_pii` + resource scoping).
  - `GetCandidateDocumentUseCase`: Streaming download berkas CV/resume dari storage privat lokal VPS (`scan_status = 'CLEAN'`).
  - `ExportCandidatesUseCase`: Ekspor data pelamar ke CSV/Excel.

### 4.4 Modul 4: Vacancy Management
- **Commands**:
  - `CreateJobVacancyUseCase`, `UpdateJobVacancyUseCase`: Pembuatan draft dan pembaruan lowongan.
  - `PublishJobVacancyUseCase`, `UnpublishJobVacancyUseCase`: Transisi `DRAFT <-> PUBLISHED` tanpa alur approval terpisah.
  - `CloseJobVacancyUseCase`: Penutupan lowongan secara permanen (`PUBLISHED -> CLOSED`) di bawah exclusive row lock (`FOR UPDATE`). Status `CLOSED` bersifat terminal mutlak.
  - `ArchiveJobVacancyUseCase`: Mengarsipkan lowongan yang telah ditutup (`CLOSED -> ARCHIVED`).
  - `ManageDepartmentUseCase`: Mengelola data master departemen.
- **Queries**:
  - `ListPublicVacanciesUseCase`, `GetPublicVacancyDetailUseCase`: Kueri lowongan publik dengan verifikasi batas waktu eksklusif (`now < applicationDeadlineAt`).
  - `ListInternalVacanciesUseCase`, `GetInternalVacancyDetailUseCase`, `ListDepartmentsUseCase`.

### 4.5 Modul 5: Application Management
- **Commands**:
  - `SubmitPublicApplicationUseCase`: Pengajuan lamaran publik dengan proteksi idempotensi 48 jam, RFC 8785 canonical JSON hash, SHA-256 byte file CV, PostgreSQL transaction advisory lock, evaluasi dua lapis re-aplikasi, nomor lamaran kanonik `APP-YYYYMMDD-XXXXX` (random 5-karakter alphanumeric), dan transactional outbox notification.
  - `AssignApplicationRecruiterUseCase`: Menugaskan Recruiter penanggung jawab berkas lamaran.
- **Queries**:
  - `GetApplicationDetailUseCase`, `ListApplicationsUseCase`, `GetApplicationStageHistoryUseCase`.

### 4.6 Modul 6: Recruitment Process
- **Commands**:
  - `TransitionApplicationStageUseCase`: Transisi tahapan seleksi linier non-lompat dengan penegakan **Strict Separation of Duties**: hanya HR Manager yang berwenang untuk `OFFER` dan `HIRED`; Super Admin, Recruiter, dan Custom Roles diblokir tanpa pengecualian operasional.
  - `RejectApplicationUseCase`: Menolak lamaran ke status terminal `REJECTED`.
  - `WithdrawApplicationUseCase`: Menandai kandidat mengundurkan diri (`WITHDRAWN`).
- **Queries**:
  - `GetRecruitmentPipelineSummaryUseCase`, `ListPipelineApplicationsUseCase` (Kanban board view).

### 4.7 Modul 7: Interview & Evaluation
- **Commands**:
  - `ScheduleInterviewUseCase`: Menjadwalkan wawancara multi-panelis.
  - `RescheduleInterviewUseCase`, `CancelInterviewUseCase`: Penjadwalan ulang dan pembatalan dengan alasan resmi.
  - `CompleteInterviewUseCase`: Menutup wawancara menjadi `COMPLETED` dengan penegakan aturan **`after_feedback`** (seluruh panelis wajib mengirim evaluasi sebelum interview dapat diselesaikan).
  - `SubmitInterviewFeedbackUseCase`: Pengiriman lembar evaluasi awal yang langsung terkunci permanen (Versi 1; update langsung dilarang).
  - `ReviseInterviewFeedbackUseCase`: Pengajuan revisi evaluasi append-only ($v2, v3, \dots$) yang hanya dapat diserahkan oleh interviewer pembuat aslinya di bawah penguncian baris induk `FOR UPDATE`.
  - `RequestFeedbackRevisionUseCase`: Penerbitan tiket permintaan klarifikasi revisi non-approval dari HR Manager kepada panelis.
- **Queries**:
  - `ListInterviewsUseCase`, `GetInterviewDetailUseCase`, `GetInterviewFeedbackUseCase`, `ListFeedbackRevisionRequestsUseCase`.

---

## 5. Keputusan Bisnis yang Dibekukan (Frozen Business Decisions)

Seluruh keputusan bisnis resmi Project Owner dipertahankan 100% tanpa kompromi:
1. **Guest Candidate MVP**: Pelamar kerja publik tidak memerlukan registrasi, pembuatan akun, atau login (`userId === null`).
2. **Normalized Email Identity**: Email pelamar dinormalisasi (`trim().toLowerCase()`) dengan mempertahankan titik (`.`) dan tanda plus (`+`), serta bertindak sebagai identitas unik kandidat. Verifikasi email bukan requirement MVP.
3. **Re-Application Rules**: Melamar kembali ke lowongan yang sama hanya diizinkan jika status lamaran sebelumnya adalah `REJECTED`. Pelamar yang memiliki lamaran aktif, atau status terakhir `WITHDRAWN` atau `HIRED` diblokir secara permanen.
4. **Application Number Canonical Format**: `APP-YYYYMMDD-XXXXX` dengan suffix 5 karakter uppercase alphanumeric acak (`A-Z`, `0-9`) yang dihasilkan oleh cryptographically secure random generator (bukan sequential counter). Keunikan akhir dijamin oleh PostgreSQL unique constraint dan bounded retry policy.
5. **Exclusive Vacancy Deadline**: Lamaran hanya diterima jika $\text{now} < \text{applicationDeadlineAt}$. Tepat pada deadline atau setelahnya ditolak seketika. Kolom database `closing_at` merupakan *compatibility mapping*, bukan batas waktu tandingan.
6. **Strict Separation of Duties**: Wewenang penetapan `OFFER` dan penerimaan akhir `HIRED` dipegang secara eksklusif oleh HR Manager. Super Admin dilarang keras secara operasional. Recruiter dibatasi hingga tahap `INTERVIEW`. Interviewer bersifat penasihat (*advisory*). Custom roles dilarang mem-bypass kebijakan ini.
7. **Interview Completion (`after_feedback`)**: Wawancara hanya dapat diselesaikan jika seluruh interviewer yang ditugaskan telah mengirimkan evaluasi.
8. **Feedback Immutability & Ledger**: Feedback terkunci saat dikirim. Revisi bersifat append-only ($v2, v3, \dots$) dan hanya boleh diserahkan oleh pembuat aslinya (non-approval workflow). Skor dievaluasi murni sebagai integer 1–5 tanpa passing threshold $\ge 3$.
9. **JWT RS256 & Session Lifecycle**: Access token 15 menit, refresh token sliding 14 hari dengan batas atas mutlak 30 hari dari login awal. Hash SHA-256 disimpan di tabel `user_sessions`. Deteksi reuse memicu pencabutan seluruh sesi dalam keluarga token.
10. **Idempotency Protocol**: Jendela retensi 48 jam, RFC 8785 canonical JSON hash, SHA-256 byte file CV, status `PROCESSING` hanya hidup di dalam transaksi, dan peniadaan status `FAILED` persisten.

---

## 6. Manajemen Risiko & Keputusan Terbuka (Risk & Open Technical Decisions)

| Kode Isu | Area Risiko / Keputusan | Dampak Teknis | Solusi / Status Keputusan |
|---|---|---|---|
| **ODD-01** | Integrasi Antivirus ClamAV pada VPS | Ketersediaan daemon pemindai | **Desain Disetujui**: Gunakan daemon lokal `clamd` via adapter pada Linux VPS. Validasi *magic bytes* hanya digunakan sebagai *format validation* (bukan pengganti/fallback antivirus). Jika daemon tidak tersedia/error, terapkan retry dengan exponential backoff (1 initial + maks 5 retry, maks jeda 300 detik), lalu status `FAILED` (**tidak pernah menjadi `CLEAN`**). |
| **ODD-02** | Provider Email Transaksional | Keberhasilan pengiriman notifikasi | **Deferred (Tahap Deployment)**: Gunakan interface port `IMailerService` pada Application Layer dan tabel `email_outbox`. Pemilihan vendor SMTP ditetapkan pada tahap deployment/configuration. |
| **ODD-03** | Konkurensi Collision Suffix Nomor Lamaran | Tabrakan acak 5 karakter alphanumeric ($36^5 \approx 60.4\text{ juta}$ kombinasi) | PostgreSQL unique constraint `job_applications(application_number) UNIQUE` menjadi benteng pertahanan terakhir dengan *bounded retry policy* (maksimal 3 kali retry dengan generator baru). |
| **ODD-04** | Pembersihan Data Kedaluwarsa | Akumulasi record `idempotency_records` dan `user_sessions` | **Deferred**: Sediakan cron job harian pada `apps/worker` untuk menghapus baris kedaluwarsa. Jadwal eksekusi dan kebijakan partisi log audit ditetapkan saat konfigurasi operasional. |

---

## 7. Usulan Tahapan Implementasi Berurutan (Proposed Implementation Sequence)

Rencana tahapan implementasi Application Layer direkomendasikan dibagi menjadi 5 tahap logis dengan dependensi terstruktur:

```mermaid
flowchart LR
    S1[Tahap 1: Core Ports & Infrastructure Foundation] --> S2[Tahap 2: Identity, Access & User Management]
    S2 --> S3[Tahap 3: Vacancy & Public Application Ingress]
    S3 --> S4[Tahap 4: Recruitment Process & Pipeline Lifecycle]
    S4 --> S5[Tahap 5: Interview Scheduling & Evaluation Ledger]
```

### Tahap 1: Core Ports & Infrastructure Foundation
- **Scope**: Mendefinisikan seluruh TypeScript interface ports (`ITransactionContext`, `IUnitOfWork`, repository interfaces, `ITokenService`, `IPasswordHasher`, `IFileStoragePort`, `IMailerService`).
- **Prerequisites**: Phase 1.4-A Domain Layer (sudah beku).
- **Files/Modules to Create**:
  - `apps/api/src/application/ports/repositories/*.ts`
  - `apps/api/src/application/ports/services/*.ts`
  - `apps/api/src/application/ports/common/*.ts`
- **Tests**: Mock unit tests untuk abstraksi Unit of Work dan error handling mapper.
- **Criteria**: Seluruh interface port lolos `tsc --noEmit` tanpa error dan tidak mengimpor `@prisma/client`.

### Tahap 2: Identity, Access & User Management
- **Scope**: Mengimplementasikan use cases autentikasi, manajemen sesi multi-perangkat, rotasi refresh token, password reset, manajemen peran, penugasan izin, dan hierarki menu.
- **Prerequisites**: Tahap 1 selesai.
- **Files/Modules**:
  - `apps/api/src/modules/identity-access/application/use-cases/*.ts`
  - `apps/api/src/modules/access-management/application/use-cases/*.ts`
- **Tests**:
  - Unit tests untuk `LoginUseCase`, `RefreshSessionTokenUseCase` (termasuk pengujian token reuse detection dan perpanjangan sliding window up to 30 days).
  - Unit tests untuk `AssignUserRolesUseCase` (verifikasi HR Manager diblokir menugaskan Super Admin).
- **Criteria**: 100% use case terisolasi dari Prisma dan lolos unit testing.

### Tahap 3: Vacancy & Public Application Ingress
- **Scope**: Mengimplementasikan use cases siklus hidup lowongan (4-status, exclusive lock penutupan) dan pengajuan lamaran publik (idempotensi 48h, RFC 8785 hash, file byte SHA-256, advisory lock, evaluasi re-aplikasi, generate `APP-YYYYMMDD-XXXXX`).
- **Prerequisites**: Tahap 2 selesai.
- **Files/Modules**:
  - `apps/api/src/modules/vacancy/application/use-cases/*.ts`
  - `apps/api/src/modules/candidate/application/use-cases/*.ts`
  - `apps/api/src/modules/application/application/use-cases/submit-public-application.use-case.ts`
- **Tests**:
  - Unit tests pengujian idempotensi: replay `COMPLETED`, penolakan payload mismatch (`409 Conflict`), dan isolasi `PROCESSING`.
  - Unit tests penegakan exclusive vacancy deadline (`now < deadline`).
  - Unit tests re-aplikasi: lolos setelah `REJECTED`, ditolak jika masih aktif atau terminal `WITHDRAWN`/`HIRED`.
- **Criteria**: Semua alur transaksi submission dan kompensasi rollback teruji.

### Tahap 4: Recruitment Process & Pipeline Lifecycle
- **Scope**: Mengimplementasikan use cases transisi tahapan seleksi, penugasan recruiter, penolakan, pengunduran diri, dan ringkasan Kanban board pipeline.
- **Prerequisites**: Tahap 3 selesai.
- **Files/Modules**:
  - `apps/api/src/modules/application/application/use-cases/transition-stage.use-case.ts`
  - `apps/api/src/modules/application/application/use-cases/reject-application.use-case.ts`
- **Tests**:
  - Unit tests penegakan **Strict Separation of Duties**: HR Manager eksklusif untuk `OFFER` dan `HIRED`; Super Admin, Recruiter, Interviewer, dan custom roles diblokir dengan `StageTransitionUnauthorizedException`.
  - Unit tests audit immutability stage history.
- **Criteria**: State machine teruji secara menyeluruh tanpa celah bypass.

### Tahap 5: Interview Scheduling & Evaluation Ledger
- **Scope**: Mengimplementasikan use cases penjadwalan wawancara multi-panelis, pembatalan dengan alasan resmi, penyelesaian wawancara berpagar `after_feedback`, penguncian feedback submission awal, revisi evaluasi append-only ($v2, v3, \dots$), dan tiket permintaan klarifikasi HR Manager.
- **Prerequisites**: Tahap 4 selesai.
- **Files/Modules**:
  - `apps/api/src/modules/interview/application/use-cases/*.ts`
  - `apps/api/src/modules/evaluation/application/use-cases/*.ts`
- **Tests**:
  - Unit tests penegakan aturan `after_feedback`: interview dilarang ditutup jika salah satu panelis belum submit feedback.
  - Unit tests evaluasi append-only: mutasi in-place ditolak, revisi hanya oleh interviewer asli, nomor versi sekuensial terhitung serial di bawah lock.
  - Unit tests tiket klarifikasi non-approval.
- **Criteria**: Seluruh use case evaluasi teruji dan siap diintegrasikan ke Controller dan Background Worker.

---

## 8. Status Akhir Dokumen Desain

```
DESIGN COMPLETED — WAITING FOR PROJECT OWNER REVIEW
```

Perancangan Application Layer (Phase 1.4-B) telah diselesaikan secara tuntas dan komprehensif. Seluruh pekerjaan kode implementasi ditangguhkan hingga Project Owner memberikan review dan otorisasi formal untuk memulai tahapan implementasi.
