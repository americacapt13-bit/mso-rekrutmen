# Phase 1.4-B Design Reconciliation Report — Repository Ports vs Prisma Schema

**Project:** Recruitment Management System (RMS)  
**Repository:** `mso-rektrutmen`  
**Phase:** 1.4-B — Application Layer Design Reconciliation  
**Baseline Schema Inspected:** `apps/api/prisma/schema.prisma` (Phase 1.2-C Frozen Baseline — 15 Models)  
**Tanggal:** 17 November 2026  
**Auditor:** Senior Software Architect, Database Architect, Security Architect  
**Status:** **RECONCILIATION COMPLETED — WAITING FOR PROJECT OWNER REVIEW**  

---

## 1. Executive Summary

Audit menyeluruh telah dilakukan untuk membandingkan rancangan **Application Layer Phase 1.4-B** (Repository Ports, Use Cases, Transaction Boundaries, Idempotency, dan Authorization) terhadap skema basis data aktual pada [`apps/api/prisma/schema.prisma`](file:///d:/laragon/www/mso-rektrutmen/apps/api/prisma/schema.prisma).

### Temuan Utama Audit:
1. **Ringkasan Kepatuhan Schema (20 Repository & Cross-Cutting Ports)**:
   - **Fully Supported (10 ports)**: `IUserRepository`, `IRoleRepository`, `IPermissionRepository`, `IMenuRepository`, `ICandidateRepository`, `ICandidateDocumentRepository`, `IDepartmentRepository`, `IJobApplicationRepository`, `IApplicationStageHistoryRepository`, `IInterviewFeedbackRepository`.
   - **Partially Supported (2 ports)**: `IJobVacancyRepository` (perluasan metadata penutupan aktual), `IInterviewRepository` (perlu tabel baru `interview_assignments` dan perluasan metadata pembatalan).
   - **Not Supported (8 ports)**: `IUserSessionRepository`, `IPasswordResetTokenRepository`, `IInterviewFeedbackRevisionRepository`, `IFeedbackRevisionRequestRepository`, `IIdempotencyRepository`, `IBusinessAuditLogRepository`, `ISecurityEventLogRepository`, `IEmailOutboxRepository`.
2. **Kesenjangan Tabel & Kolom Baru (9 Tabel Baru + 2 Perluasan Model Existing)**:
   - Skema baseline saat ini **belum memiliki 9 tabel baru** yang dibutuhkan: `user_sessions`, `password_reset_tokens`, `idempotency_records`, `business_audit_logs`, `security_event_logs`, `email_outbox`, `interview_assignments`, `interview_feedback_revisions`, dan `feedback_revision_requests`.
   - Dua model eksisting memerlukan perluasan kolom: `job_vacancies` (`closed_at`, `closed_by_id` — dengan `closing_at` tetap menjadi satu-satunya kolom deadline aplikasi) dan `interviews` (`cancelled_at`, `cancelled_by_id`, `cancellation_reason`).
3. **Temuan Kritis — `interview_assignments`**: Model `Interview` pada `schema.prisma` tidak memiliki relasi atau tabel penugasan panelis sebelum feedback dikirim. Tanpa tabel `interview_assignments`, aturan completion `after_feedback` tidak dapat mengetahui daftar seluruh panelis yang ditugaskan sebelum mereka mengirim evaluasi.
4. **Koreksi Kontrak Arsitektur (Telah Diterapkan pada Dokumen Desain 1.4-B)**:
   - **Authorization**: JWT hanya memuat identitas dan informasi sesi (`sub`, `sid`, `token_use`), bukan permissions. `ActorContext` berasal murni dari layer autentikasi/otorisasi terpercaya di backend, bukan dari request body (`actorRoles`).
   - **Idempotency**: Memperbaiki penanganan **zero rows** pada query `INSERT ... ON CONFLICT ... WHERE expires_at < NOW() RETURNING` dengan menambahkan follow-up `SELECT`, serta memisahkan pemetaan status HTTP (`409`, `503`) murni ke Presentation Layer.
   - **Document Scanning**: Menambahkan kontrak resmi `FinalizeDocumentScanUseCase` dan memastikan berkas **tidak boleh berstatus `CLEAN`** apabila scanner antivirus gagal atau tidak tersedia.
   - **Clean Architecture Runtime Independence**: Mengganti penggunaan `Buffer` spesifik Node.js pada kontrak input Application Layer dengan `Uint8Array`.

---

## 2. Repository-to-Schema Mapping

Tabel berikut memetakan seluruh 20 Repository & Cross-Cutting Ports pada [`REPOSITORY-PORTS.md`](file:///d:/laragon/www/mso-rektrutmen/docs/application-layer/REPOSITORY-PORTS.md) terhadap `apps/api/prisma/schema.prisma`:

| No | Repository Interface | Tabel / Model Prisma Target | Kolom & Relasi yang Dibutuhkan | Index / Constraint yang Dibutuhkan | Status Dukungan Schema Saat Ini | Perubahan Schema yang Diperlukan | Kategori Kebutuhan |
|:--:|---|---|---|---|---|---|---|
| **1** | `IUserRepository` | `User` (`users`) | `id, email, username, name, passwordHash, status, emailVerifiedAt, passwordChangedAt, lastLoginAt, createdAt, updatedAt, deletedAt` | `email UNIQUE`, `username UNIQUE`, `idx(status)` | **DIDUKUNG PENUH** | Tidak ada | Tabel Existing |
| **2** | `IUserSessionRepository` | `user_sessions` | `id, userId, tokenFamilyId, refreshTokenHash, userAgent, ipAddress, expiresAt, absoluteExpiresAt, revokedAt, revokeReason, lastUsedAt, createdAt` | `refreshTokenHash UNIQUE`, `idx(userId, revokedAt)`, `idx(tokenFamilyId)`, `idx(expiresAt)` | **BELUM TERSEDIA** | Buat tabel `user_sessions` (FK `user_id` $\to$ `users.id` ON DELETE CASCADE) | **Tabel Baru** |
| **3** | `IPasswordResetTokenRepository` | `password_reset_tokens` | `id, userId, tokenHash, expiresAt, usedAt, createdAt` | `tokenHash UNIQUE`, `idx(userId)` | **BELUM TERSEDIA** | Buat tabel `password_reset_tokens` (FK `user_id` $\to$ `users.id` ON DELETE CASCADE) | **Tabel Baru** |
| **4** | `IRoleRepository` | `Role` (`roles`), `UserRole` (`user_roles`), `RolePermission` (`role_permissions`) | `id, name, slug, description, isSystem, isActive`, relasi M:N ke `users` & `permissions` | `slug UNIQUE`, `idx(isActive)`, PK komposit `(userId, roleId)` & `(roleId, permissionId)` | **DIDUKUNG PENUH** | Tidak ada | Tabel Existing |
| **5** | `IPermissionRepository` | `Permission` (`permissions`), `RolePermission` (`role_permissions`) | `id, resource, action, key, description` | `key UNIQUE`, `UNIQUE(resource, action)` | **DIDUKUNG PENUH** | Tidak ada (seed 41 canonical permissions dikelola Phase 1.3/1.4) | Tabel Existing |
| **6** | `IMenuRepository` | `Menu` (`menus`), `MenuPermission` (`menu_permissions`) | `id, parentId, label, routeName, icon, sortOrder, isVisible, isActive`, self-relation hierarchy | `idx(parentId)`, `idx(sortOrder)`, PK komposit `(menuId, permissionId)` | **DIDUKUNG PENUH** | Tidak ada | Tabel Existing |
| **7** | `ICandidateRepository` | `CandidateProfile` (`candidate_profiles`) | `id, userId (nullable), name, email, phone, dateOfBirth, address, linkedinUrl, portfolioUrl, summary, createdAt, updatedAt` | `userId UNIQUE (nullable)`, `email UNIQUE` | **DIDUKUNG PENUH** | Tidak ada | Tabel Existing |
| **8** | `ICandidateDocumentRepository` | `CandidateDocument` (`candidate_documents`) | `id, candidateId, applicationId, documentType, originalFilename, storageKey, mimeType, sizeBytes, checksumSha256, scanStatus, leaseOwner, leaseToken, leaseExpiresAt, retryCount, nextRetryAt, failureCode, uploadedAt` | `storageKey UNIQUE`, `idx(scanStatus, nextRetryAt, leaseExpiresAt, createdAt)`, `idx(leaseToken)`, Composite FK `(applicationId, candidateId)` | **DIDUKUNG PENUH** | Tidak ada (seluruh kolom leasing & scan status sudah tersedia di baseline 1.2-C) | Tabel Existing |
| **9** | `IJobVacancyRepository` | `JobVacancy` (`job_vacancies`) | `id, departmentId, title, slug, description, requirements, employmentType, workLocation, status, quota, publishedAt, closingAt, createdById` + **`closedAt, closedById`** | `slug UNIQUE`, `idx(status, publishedAt)` | **DIDUKUNG SEBAGIAN** | Tambahkan kolom metadata penutupan aktual `closed_at`, `closed_by_id` (FK ke `users.id`) pada `job_vacancies`. Kolom existing `closing_at` adalah satu-satunya sumber deadline aplikasi (`applicationDeadlineAt`). Backfill `closed_at` hanya dari audit log valid (atau biarkan NULL; dilarang memakai `updated_at`). | **Perluasan Model Existing** |
| **10** | `IDepartmentRepository` | `Department` (`departments`) | `id, name, code, description, isActive, createdAt, updatedAt` | `code UNIQUE`, `idx(isActive)` | **DIDUKUNG PENUH** | Tidak ada | Tabel Existing |
| **11** | `IJobApplicationRepository` | `JobApplication` (`job_applications`) | `id, applicationNumber, vacancyId, candidateId, candidateNameSnapshot, candidatePhoneSnapshot, status, appliedAt, currentStageChangedAt, assignedRecruiterId, coverLetter, rejectionReason, withdrawnReason, privacyConsentAt, privacyPolicyVersion` | `applicationNumber UNIQUE`, `UNIQUE(id, candidateId)`, Partial Unique Index `uq_active_application_per_candidate_vacancy` | **DIDUKUNG PENUH** | Tidak ada | Tabel Existing |
| **12** | `IApplicationStageHistoryRepository` | `ApplicationStageHistory` (`application_stage_histories`) | `id, applicationId, fromStatus, toStatus, changedById, reason, createdAt` | `idx(applicationId)`, `idx(createdAt)`, trigger immutability | **DIDUKUNG PENUH** | Tidak ada | Tabel Existing |
| **13** | `IInterviewRepository` | `Interview` (`interviews`) + **`interview_assignments`** | `id, applicationId, scheduledById, title, round, startsAt, endsAt, locationOrUrl, status, notes` + **`cancelledAt, cancelledById, cancellationReason`** + tabel relasi panelis | `idx(applicationId)`, `idx(startsAt)`, `idx(status)` + `UNIQUE(interviewId, interviewerId)` pada `interview_assignments` | **BELUM TERSEDIA PENUH** | 1. Buat tabel baru `interview_assignments` (`interview_id`, `interviewer_id`, `assigned_at`).<br>2. Perluas `interviews` dengan `cancelled_at`, `cancelled_by_id`, `cancellation_reason`. | **Tabel Baru + Perluasan Model Existing** |
| **14** | `IInterviewFeedbackRepository` | `InterviewFeedback` (`interview_feedback`) | `id, interviewId, interviewerId, rating, recommendation, strengths, weaknesses, comments, submittedAt, createdAt, updatedAt` | `UNIQUE(interviewId, interviewerId)` | **DIDUKUNG PENUH** | Tidak ada (menyimpan evaluasi v1 yang langsung dikunci) | Tabel Existing |
| **15** | `IInterviewFeedbackRevisionRepository` | `interview_feedback_revisions` | `id, feedbackId, version, rating, recommendation, strengths, weaknesses, comments, revisedById, revisionReason, createdAt` | `UNIQUE(feedbackId, version)`, trigger immutability | **BELUM TERSEDIA** | Buat tabel `interview_feedback_revisions` | **Tabel Baru** |
| **16** | `IFeedbackRevisionRequestRepository` | `feedback_revision_requests` | `id, feedbackId, requestedById, interviewerId, requestReason, status, requestedAt, respondedAt, createdAt, updatedAt` | `idx(feedbackId, status)`, `idx(interviewerId)` | **BELUM TERSEDIA** | Buat tabel `feedback_revision_requests` | **Tabel Baru** |
| **17** | `IIdempotencyRepository` | `idempotency_records` | `id, scope, idempotencyKey, requestHash, status, responseCode, responseBody, lockedAt, expiresAt, createdAt, updatedAt` | `UNIQUE(scope, idempotencyKey)`, `idx(expiresAt)` | **BELUM TERSEDIA** | Buat tabel `idempotency_records` | **Tabel Baru** |
| **18** | `IBusinessAuditLogRepository` | `business_audit_logs` | `id, actorId, action, resourceType, resourceId, payloadBefore, payloadAfter, ipAddress, userAgent, createdAt` | `idx(resourceType, resourceId)`, `idx(actorId)`, `idx(createdAt DESC)` | **BELUM TERSEDIA** | Buat tabel `business_audit_logs` | **Tabel Baru** |
| **19** | `ISecurityEventLogRepository` | `security_event_logs` | `id, userId, eventType, severity, ipAddress, userAgent, metadata, createdAt` | `idx(eventType, severity)`, `idx(userId)`, `idx(createdAt DESC)` | **BELUM TERSEDIA** | Buat tabel `security_event_logs` | **Tabel Baru** |
| **20** | `IEmailOutboxRepository` | `email_outbox` | `id, recipient, subject, template, payload, status, retryCount, nextRetryAt, leaseToken, leaseExpiresAt, sentAt, errorMessage, createdAt` | `idx(status, nextRetryAt, leaseExpiresAt, createdAt)` | **BELUM TERSEDIA** | Buat tabel `email_outbox` | **Tabel Baru** |

---

## 3. Missing Tables and Fields (Analisis Kebutuhan Persistensi)

Evaluasi terperinci terhadap 9 komponen persistensi yang belum ada di `schema.prisma`:

1. **`user_sessions` (Wajib — Tabel Baru)**:
   - *Alasan*: Dibutuhkan oleh `LoginUseCase`, `RefreshSessionTokenUseCase`, `LogoutCurrentSessionUseCase`, dan `LogoutAllSessionsUseCase`. Model `User` saat ini tidak menyimpan daftar token family maupun status sesi per perangkat.
2. **`password_reset_tokens` (Wajib — Tabel Baru)**:
   - *Alasan*: Dibutuhkan oleh `RequestPasswordResetUseCase` dan `ResetPasswordWithTokenUseCase`. Token hash 15-30 menit sekali pakai tidak dapat disimpan di tabel `users` karena memicu race condition dan menimpa riwayat token.
3. **`idempotency_records` (Wajib — Tabel Baru)**:
   - *Alasan*: Dibutuhkan oleh `SubmitPublicApplicationUseCase` untuk menjamin retensi 48 jam, `request_hash` SHA-256 RFC 8785, status `PROCESSING` in-transaction, dan replay `COMPLETED`.
4. **`business_audit_logs` (Wajib — Tabel Baru)**:
   - *Alasan*: Dibutuhkan untuk merekam jejak perubahan data operasional rekrutmen (`CANDIDATE_EMAIL_UPDATED`, `VACANCY_CLOSED`, `APPLICATION_STAGE_CHANGED`, dll.) secara terpisah dari log keamanan.
5. **`security_event_logs` (Wajib — Tabel Baru)**:
   - *Alasan*: Dibutuhkan untuk mencatat peristiwa forensik autentikasi dan keamanan (`AUTH_LOGIN_FAILED`, `AUTH_REFRESH_TOKEN_REUSE_DETECTED`, `SECURITY_UNAUTHORIZED_ACCESS_ATTEMPT`).
6. **`email_outbox` (Wajib — Tabel Baru)**:
   - *Alasan*: Dibutuhkan oleh pola Transactional Outbox agar pengiriman email konfirmasi lamaran atau reset password tetap atomik bersama transaksi database tanpa memblokir HTTP response.
7. **`interview_assignments` (Wajib — Tabel Baru)**:
   - *Alasan*: Model `Interview` saat ini tidak memiliki tabel junction ke panelis (`users`). `IInterviewRepository` memiliki `addPanelists`, `removePanelist`, dan `getPanelistIds`, yang merupakan prasyarat mutlak untuk aturan `after_feedback`.
8. **`interview_feedback_revisions` (Wajib — Tabel Baru)**:
   - *Alasan*: Model `InterviewFeedback` hanya menyimpan 1 baris unik per `(interview_id, interviewer_id)`. Buku besar revisi append-only membutuhkan tabel terpisah agar versi v1 tetap utuh dan tidak tertimpa.
9. **`feedback_revision_requests` (Wajib — Tabel Baru)**:
   - *Alasan*: Dibutuhkan untuk melacak tiket klarifikasi resmi dari HR Manager (`REQUESTED -> RESPONDED -> CLOSED`) tanpa mengubah nilai evaluasi secara sepihak.
10. **Perluasan Tabel Existing**:
    - `job_vacancies`: Penambahan `closed_at`, `closed_by_id` sebagai metadata penutupan aktual (`closing_at` tetap menjadi satu-satunya kolom deadline aplikasi; backfill `closed_at` hanya dari audit log valid atau NULL, dilarang memakai `updated_at`).
    - `interviews`: Penambahan `cancelled_at`, `cancelled_by_id`, `cancellation_reason` (menghindari pencampuran alasan pembatalan ke kolom `notes` bebas).

---

## 4. Interview Assignment and Feedback Revision Design

Rekonsiliasi desain wawancara dan evaluasi memastikan alur bisnis berjalan tanpa cela:

1. **Penugasan Multi-Panelis Sebelum Feedback (`interview_assignments`)**:
   - Satu wawancara (`interviews`) dapat menugaskan satu atau banyak interviewer (`users`) melalui tabel `interview_assignments (interview_id, interviewer_id, assigned_at)`.
   - Penugasan dicatat saat `ScheduleInterviewUseCase` dijalankan (sebelum sesi berlangsung dan sebelum feedback masuk).
2. **Penegakan `after_feedback` pada `CompleteInterviewUseCase`**:
   - Use case mengunci baris interview (`FOR UPDATE`), lalu membandingkan daftar `interviewer_id` pada `interview_assignments` dengan daftar `interviewer_id` yang telah memiliki record pada `interview_feedback`.
   - Sesi wawancara **tidak dapat** bertransisi ke `COMPLETED` apabila masih terdapat minimal satu interviewer yang ditugaskan belum mengirim feedback.
3. **Evaluasi Terkunci (Immutable v1) & Kesesuaian Unique Constraint**:
   - **Verifikasi Constraint**: Unique constraint `interview_feedback(interview_id, interviewer_id)` pada `schema.prisma` **TETAP 100% SESUAI** setelah desain revisi diterapkan.
   - *Alasan*: Tabel `interview_feedback` menyimpan lembar penilaian awal (**Versi 1**) yang langsung dikunci saat submit (`submitted_at = NOW()`). Update atau delete langsung pada baris ini dilarang mutlak.
4. **Revisi Append-Only (`interview_feedback_revisions`)**:
   - Setiap revisi disimpan sebagai baris baru pada `interview_feedback_revisions` dengan `feedback_id`, `version` sekuensial ($v2, v3, \dots$), `revised_by_id`, `revision_reason`, dan `created_at`.
   - Nomor versi dialokasikan secara serial di bawah penguncian baris induk `SELECT id, interviewer_id FROM interview_feedback WHERE id = $1 FOR UPDATE`.
5. **Otoritas Revisi & Tiket Klarifikasi HR Manager**:
   - HR Manager dapat menerbitkan tiket permintaan klarifikasi via `RequestFeedbackRevisionUseCase` (`feedback_revision_requests`), namun dilarang mengubah skor interviewer.
   - Hanya interviewer pembuat feedback asli (`actor.userId === feedback.interviewerId`) yang dapat mengirim revisi via `ReviseInterviewFeedbackUseCase`.
   - Saat revisi di-commit, seluruh tiket `REQUESTED` pada feedback tersebut otomatis berubah menjadi `RESPONDED` tanpa approval workflow.

---

## 5. Document Scanning Compatibility

Hasil audit terhadap model `CandidateDocument` (`candidate_documents`) pada `schema.prisma`:

| Kebutuhan Pemindaian Berkas | Dukungan di `schema.prisma` | Evaluasi Teknis & Kontrak |
|---|---|---|
| **Claim pending scan jobs** | ✅ Didukung | Kolom `scanStatus` + indeks komposit `candidate_documents_claim_idx (scanStatus, nextRetryAt, leaseExpiresAt, createdAt)` siap digunakan bersama query `FOR UPDATE SKIP LOCKED`. |
| **Lease expiration** | ✅ Didukung | Kolom `leaseExpiresAt` dan `leaseOwner` tersedia pada model `CandidateDocument`. |
| **Fencing token** | ✅ Didukung | Kolom `leaseToken` (UUID) dengan indeks `idx(leaseToken)` tersedia untuk validasi `WHERE id = :id AND lease_token = :claimed_token`. |
| **Retry dan backoff** | ✅ Didukung | Kolom `retryCount` (default 0), `nextRetryAt`, dan `failureCode` tersedia pada skema. |
| **Pencegahan 2 worker memproses job sama** | ✅ Didukung | Kombinasi `FOR UPDATE SKIP LOCKED` saat klaim dan pengecekan fencing token `leaseToken` saat finalisasi mencegah *split-brain update*. |
| **Penanganan file INFECTED** | ✅ Didukung | `scanStatus` diatur menjadi `'INFECTED'`, `failureCode = 'MALWARE_DETECTED'`, file tetap diisolasi/dihapus dari karantina dan tidak pernah dipindahkan ke `/clean/`. |
| **Antivirus tidak tersedia / gagal** | ✅ Diperbaiki di Kontrak | `FinalizeDocumentScanUseCase` dan `ICandidateDocumentRepository.updateScanResult` telah diperbarui: jika scanner error/unavailable, file **TIDAK BOLEH** menjadi `CLEAN`; status kembali ke `'PENDING'` dengan `retryCount + 1` dan `nextRetryAt` (backoff), atau `'FAILED'` jika batas retry habis. |
| **Pemisahan status scan dari akses/download** | ✅ Didukung | `GetCandidateDocumentUseCase` memvalidasi `scanStatus === 'CLEAN'` secara mutlak sebelum melakukan streaming berkas. |

> **Penambahan Kontrak Use Case**: `FinalizeDocumentScanUseCase` telah ditambahkan secara resmi pada [`USE-CASES.md`](file:///d:/laragon/www/mso-rektrutmen/docs/application-layer/USE-CASES.md#L294-L320) sebagai shared use case yang dipanggil oleh Background Worker.

---

## 6. Authorization and Idempotency Corrections

Perbaikan arsitektural berikut telah diterapkan langsung ke dokumen desain Phase 1.4-B:

### 6.1 Koreksi Otorisasi & JWT (`AUTHORIZATION.md`, `USE-CASES.md`)
- **JWT Minimalist Claims**: Token JWT RS256 **hanya** menyimpan klaim identitas dan sesi (`sub: userId`, `sid: sessionId`, `token_use: 'access'`). **Permissions tidak disimpan di dalam JWT** untuk mencegah *stale permissions* dan pembengkakan ukuran token.
- **Trusted `ActorContext`**: Seluruh permission dan daftar peran aktif user (`activeRoles`, `effectivePermissions`) dihitung secara dinamis oleh lapisan otorisasi backend terpercaya (via `RoleAssignmentAggregate` dari data peran aktif di database), lalu dibungkus ke dalam `ActorContext`.
- **Zero Client Trust**: Field input DTO yang rentan manipulasi seperti `actorRoles: string[]` telah dihapus dari `TransitionApplicationStageCommand` dan diganti dengan `actor: ActorContext` yang disuntikkan oleh authentication guard backend.

### 6.2 Koreksi Idempotensi & Isolasi Layer (`IDEMPOTENCY.md`, `REPOSITORY-PORTS.md`, `USE-CASES.md`)
- **Perbaikan Query Zero Rows (`ON CONFLICT ... WHERE ... RETURNING`)**:
  - Ketika kunci idempotensi sudah ada dan belum kedaluwarsa (`expires_at >= NOW()`), query `INSERT ... ON CONFLICT DO UPDATE ... WHERE expires_at < NOW() RETURNING ...` mengembalikan **0 baris**.
  - Kontrak `IIdempotencyRepository.claimAtomic` telah diperbarui untuk mewajibkan eksekusi **follow-up `SELECT`** apabila `RETURNING` menghasilkan 0 baris, sehingga record eksisting tetap terambil untuk pengecekan hash (`COMPLETED` replay vs payload mismatch conflict).
- **Isolasi HTTP Status dari Application Layer**:
  - Application Layer tidak mengembalikan status code HTTP (`409`, `503`) maupun header HTTP (`Retry-After`, `Idempotent-Replayed`). Application Layer melempar exception aplikasi (`IdempotencyPayloadConflictException`, `IdempotencyLockTimeoutException`) dan mengembalikan flag `{ isReplayed: true }`. Pemetaan ke respons HTTP didelegasikan murni ke Presentation Layer.
- **Penghapusan Dependensi Node `Buffer`**:
  - Kontrak `SubmitPublicApplicationCommand` diperbarui dari `fileBuffer: Buffer` menjadi `fileContent: Uint8Array` agar Application Layer tetap independen dari tipe runtime spesifik Node.js.

---

## 7. Transaction and Concurrency Compatibility

- **Row-Level Locking & Advisory Locking**: Prisma mendukung eksekusi `$transaction` interaktif serta `$queryRaw` / `$executeRaw` untuk `SELECT ... FOR UPDATE`, `SELECT ... FOR SHARE`, `FOR UPDATE SKIP LOCKED`, dan `pg_advisory_xact_lock(int4, int4)` sesuai yang dirancang pada [`TRANSACTION-BOUNDARIES.md`](file:///d:/laragon/www/mso-rektrutmen/docs/application-layer/TRANSACTION-BOUNDARIES.md).
- **Partial Unique Index**: Indeks `uq_active_application_per_candidate_vacancy` sudah tersedia di level PostgreSQL dan kompatibel dengan alur dua lapis evaluasi re-aplikasi.
- **Immutability Trigger**: Trigger `trg_protect_stage_histories_immutability` kompatibel dengan pola append-only `IApplicationStageHistoryRepository`.
- **Out-of-Transaction File I/O**: Seluruh penulisan ke `/quarantine/` dan scanning dilakukan di luar transaksi `$transaction`, mencegah penahanan koneksi database selama proses I/O.

---

## 8. Frozen Business Rules Verification

Verifikasi kepatuhan terhadap seluruh keputusan final Project Owner:

| Aturan Bisnis Beku (Frozen Rule) | Status pada Dokumen Desain Phase 1.4-B |
|---|---|
| Hanya HR Manager yang berwenang transisi `OFFER` dan `HIRED` | ✅ Terverifikasi di `USE-CASES.md` & `AUTHORIZATION.md` |
| Super Admin tidak memiliki pengecualian operasional untuk `OFFER`/`HIRED` | ✅ Terverifikasi (`StageTransitionUnauthorizedException`) |
| Recruiter maksimal sampai tahap `INTERVIEW` | ✅ Terverifikasi |
| Interviewer dilarang mengubah application stage | ✅ Terverifikasi |
| Candidate dapat reapply hanya setelah status `REJECTED` | ✅ Terverifikasi |
| Status `WITHDRAWN` dan `HIRED` tidak dapat reapply | ✅ Terverifikasi |
| Application deadline bersifat exclusive: `now < applicationDeadlineAt` | ✅ Terverifikasi |
| `closing_at` hanya compatibility mapping, bukan deadline kedua | ✅ Terverifikasi |
| Feedback revision bersifat append-only ($v2, v3, \dots$) | ✅ Terverifikasi |
| Interviewer hanya dapat merevisi feedback miliknya sendiri | ✅ Terverifikasi |
| Idempotency retention 48 jam | ✅ Terverifikasi |

---

## 9. Proposed Schema Changes (Design Only — No Implementation)

Ringkasan klasifikasi kompatibilitas skema untuk persiapan fase migrasi mendatang:

### A. Sudah Tersedia di Schema Baseline (Phase 1.2-C — Tidak Perlu Diubah):
- `users`, `roles`, `permissions`, `user_roles`, `role_permissions`, `menus`, `menu_permissions`
- `candidate_profiles`, `candidate_documents` (lengkap dengan leasing & scan columns)
- `departments`, `job_applications`, `application_stage_histories`
- `interviews` (core fields), `interview_feedback` (v1 feedback + unique `(interview_id, interviewer_id)`)

### B. Perluasan Model Existing (Proposed Extensions — 2 Models):
1. **`job_vacancies`**: Tambahkan `closed_at TIMESTAMPTZ(6) NULL`, `closed_by_id UUID NULL REFERENCES users(id) ON DELETE RESTRICT` sebagai metadata penutupan aktual. **Dilarang menambah kolom deadline kedua**: `closing_at` tetap menjadi satu-satunya kolom deadline aplikasi (dipetakan ke `applicationDeadlineAt` di Domain). Backfill `closed_at` hanya diambil dari `business_audit_logs` yang valid; jika tidak tersedia, biarkan `NULL` (dilarang memakai `updated_at`).
2. **`interviews`**: Tambahkan `cancelled_at TIMESTAMPTZ(6) NULL`, `cancelled_by_id UUID NULL REFERENCES users(id) ON DELETE RESTRICT`, `cancellation_reason TEXT NULL` (hanya diisi saat status berubah menjadi `CANCELLED`, dengan alasan pembatalan wajib).

### C. Tabel Baru yang Diperlukan (9 Tabel Usulan):
1. `user_sessions` (Proposal 1)
2. `password_reset_tokens` (Proposal 2)
3. `business_audit_logs` (Proposal 3)
4. `security_event_logs` (Proposal 4)
5. `interview_feedback_revisions` (Proposal 5)
6. `feedback_revision_requests` (Proposal 6)
7. `idempotency_records` (Proposal 7)
8. `email_outbox` (Proposal 8)
9. `interview_assignments` (Proposal 9 — penugasan multi-panelis sebelum feedback; unique `(interview_id, interviewer_id)`)

### D. Index dan Constraint Tambahan:
- `interview_assignments`: `UNIQUE (interview_id, interviewer_id)`, `INDEX (interviewer_id)`.
- `interview_feedback_revisions`: `UNIQUE (feedback_id, version)` + trigger immutability PostgreSQL (menolak `UPDATE` dan `DELETE`).
- `idempotency_records`: `UNIQUE (scope, idempotency_key)`, `INDEX (expires_at)`.
- `user_sessions`: `UNIQUE (refresh_token_hash)`, `INDEX (user_id, revoked_at)`, `INDEX (token_family_id)`.
- `email_outbox`: `INDEX (status, next_retry_at, lease_expires_at, created_at)`.

### E. Rencana Urutan Migration (Pre-Implementation Planning):
Seluruh perubahan skema direncanakan menjadi migrasi SQL terpisah setelah persetujuan Project Owner (tidak mengubah migrasi Phase 1.2-C yang telah dibekukan):
1. `add_auth_sessions_and_reset_tokens` (`user_sessions`, `password_reset_tokens`)
2. `add_audit_and_security_logs` (`business_audit_logs`, `security_event_logs`)
3. `add_idempotency_and_email_outbox` (`idempotency_records`, `email_outbox`)
4. `enhance_vacancies_and_interviews_closure_cancellation` (perluasan `job_vacancies` & `interviews` + tabel baru `interview_assignments`)
5. `add_feedback_revisions_and_requests` (`interview_feedback_revisions` + immutability trigger, `feedback_revision_requests`)
6. `seed_41_canonical_permissions_and_role_matrix` (seed data 41 permissions & matriks default 5 system roles).

### F. Hal yang Belum Dapat Diputuskan dari Schema Saat Ini (Deferred Decisions):
- Kebijakan retensi fisik dan partisi/archiving jangka panjang untuk `business_audit_logs` (3–5 tahun) dan `security_event_logs` (90–365 hari).
- Pemilihan vendor SMTP provider konkret untuk `IMailerService` (`email_outbox`), yang ditangguhkan ke tahap deployment/configuration.
- Konfigurasi jadwal cron pembersihan `idempotency_records` (48 jam) dan `user_sessions` kedaluwarsa serta path mount Linux VPS (`chmod 0750`).

---

## 10. Keputusan Teknis yang Telah Diklarifikasi & Deferred Decisions

1. **Tabel Baru `interview_assignments`**: Disetujui dalam desain usulan dengan unique constraint `(interview_id, interviewer_id)`. Seluruh perubahan assignment wajib diaudit dan tidak boleh diubah sembarangan setelah feedback pertama masuk.
2. **Metadata Pembatalan pada `interviews`**: Kolom `cancelled_at`, `cancelled_by_id`, dan `cancellation_reason` dipertahankan pada rancangan perluasan model.
3. **Kebijakan Retry Antivirus (`candidate_documents`)**: Ditetapkan 1 initial attempt + maksimal 5 retry dengan exponential backoff (maksimal jeda 300 detik / 5 menit). Scanner unavailable/error tidak pernah menghasilkan `CLEAN`, dan setelah retry habis status menjadi `FAILED`.
4. **ODD-01 (ClamAV Integration)**: Integrasi daemon lokal `clamd` pada VPS Linux melalui adapter disetujui sebagai desain.
5. **ODD-02 (SMTP Provider — Deferred)**: Pemilihan vendor SMTP ditangguhkan ke tahap deployment/configuration; Application Layer menggunakan abstraksi `IMailerService` dan `email_outbox`.

---

## 11. Final Recommendation

Seluruh kesenjangan antara kontrak Application Layer Phase 1.4-B dan `apps/api/prisma/schema.prisma` telah direkonsiliasi secara akurat tanpa mengubah satu baris pun kode sumber, skema Prisma, atau database.

```
WAITING FOR FINAL OWNER APPROVAL
```
