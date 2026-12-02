# Phase 1.4-B Final Design Review & Reconciliation Report

**Project:** Recruitment Management System (RMS)  
**Repository:** `mso-rektrutmen`  
**Phase:** 1.4-B — Application Layer Design Reconciliation  
**Tanggal:** 17 November 2026  
**Auditor:** Senior Software Architect, Database Architect, Security Architect  
**Status:** **WAITING FOR FINAL OWNER APPROVAL**  

---

## 1. Daftar Koreksi Akhir yang Diterapkan

Berdasarkan hasil tinjauan Project Owner terhadap rancangan Phase 1.4-B, seluruh koreksi berikut telah diterapkan secara menyeluruh pada dokumen spesifikasi:

1. **Koreksi Pemetaan Vacancy Deadline (`closing_at`)**:
   - Menghapus usulan kolom `application_deadline_at` dari seluruh rancangan perluasan tabel `job_vacancies`.
   - Menegaskan bahwa `applicationDeadlineAt` di Domain Layer dipetakan ke kolom existing `closing_at` sebagai **satu-satunya sumber batas waktu pendaftaran**.
   - Mempertahankan usulan kolom `closed_at` dan `closed_by_id` sebagai metadata penutupan aktual, dengan aturan tegas bahwa backfill `closed_at` hanya diambil dari `business_audit_logs` yang valid (jika tidak tersedia, biarkan `NULL`; dilarang memakai `updated_at`).
2. **Koreksi Spesifikasi Otorisasi & JWT (`AUTHORIZATION.md`, `USE-CASES.md`)**:
   - Menghapus seluruh kalimat yang menyatakan *permissions* dapat diperiksa dari JWT/token.
   - Menegaskan bahwa JWT RS256 **hanya** memuat `sub`, `sid`, `token_use`, serta klaim teknis minimum (`iat`, `exp`).
   - Backend mengambil *active roles* dan menghitung *effective permissions* dari trusted authorization layer (`RoleAssignmentAggregate`), lalu membentuk `ActorContext` yang dipercaya.
   - Identitas aktor, roles, dan permissions **dilarang keras** diterima atau dipercaya dari request body klien.
3. **Koreksi Error Mapping Re-Application (`USE-CASES.md`)**:
   - Menyelaraskan HTTP status mapping pada Presentation Layer secara konsisten:
     - Lamaran aktif sebelumnya (`ApplicationAlreadyActiveException`): **HTTP 409 Conflict**.
     - Status sebelumnya `REJECTED`: re-application diizinkan.
     - Status sebelumnya `WITHDRAWN` (`ApplicationCannotBeReappliedException`): **HTTP 422 Unprocessable Entity**.
     - Status sebelumnya `HIRED` (`ApplicationCannotBeReappliedException`): **HTTP 422 Unprocessable Entity**.
4. **Koreksi Angka Rekonsiliasi (`PHASE-1.4-B-SCHEMA-RECONCILIATION-REPORT.md`)**:
   - Menyelaraskan seluruh bagian ringkasan, tabel, dan eksekutif ke angka faktual tunggal:
     - Total repository & cross-cutting ports: **20**.
     - Fully supported: **10**.
     - Partially supported: **2** (`IJobVacancyRepository`, `IInterviewRepository`).
     - Not supported: **8**.
     - Tabel baru yang diperlukan: **9**.
     - Perluasan model existing: **2 models** (`job_vacancies`, `interviews`).
5. **Penguatan Desain Interview Assignment & Concurrency (`USE-CASES.md`, `TRANSACTION-BOUNDARIES.md`)**:
   - Menyetujui rancangan tabel baru `interview_assignments` dengan unique constraint `(interview_id, interviewer_id)`.
   - Menegaskan seluruh panelis wajib ditugaskan sebelum feedback masuk, assignment tidak boleh diubah sembarangan setelah feedback pertama masuk, dan setiap perubahan assignment wajib diaudit.
   - Mewajibkan penguncian baris induk `interviews` secara konsisten (`SELECT ... FROM interviews WHERE id = $1 FOR UPDATE`) pada `SubmitInterviewFeedbackUseCase` dan `CompleteInterviewUseCase` untuk mencegah *race condition* ketika panelis terakhir mengirim feedback bersamaan dengan proses completion.
6. **Metadata Pembatalan Interview (`PHASE-1.4-B-SCHEMA-RECONCILIATION-REPORT.md`, `USE-CASES.md`)**:
   - Mempertahankan usulan kolom `cancelled_at`, `cancelled_by_id`, dan `cancellation_reason` pada tabel `interviews` dengan aturan hanya diisi saat status berubah menjadi `CANCELLED` dan alasan pembatalan wajib diisi.
7. **Kebijakan Retry Pemindaian Dokumen (`USE-CASES.md`, `PHASE-1.4-B-DESIGN.md`)**:
   - Menetapkan kebijakan **1 initial attempt + maksimal 5 retry** dengan exponential backoff dan batas maksimal jeda **300 detik (5 menit)**.
   - Menghapus pernyataan fallback magic bytes pada ODD-01; scanner unavailable/error **tidak pernah** menghasilkan `CLEAN`. Setelah 5 retry habis, status menjadi `FAILED`.
   - Membedakan status `INFECTED` dari `FAILED`; keduanya diblokir dari akses unduh.
   - Mendokumentasikan mekanisme manual requeue (`RequeueFailedDocumentScanUseCase`) khusus untuk dokumen `FAILED` (dokumen `INFECTED` dilarang di-requeue).
8. **Koreksi Otorisasi `LogoutCurrentSessionUseCase` (`USE-CASES.md`)**:
   - Membatasi `LogoutCurrentSessionUseCase` sehingga **hanya boleh** mencabut `sessionId` yang cocok dengan `actor.sessionId` pada trusted `ActorContext`.
   - Super Admin tidak otomatis diperbolehkan mencabut sesi pengguna lain melalui endpoint logout current session; pencabutan sesi pengguna lain wajib melalui use case administratif terpisah (`AdminRevokeUserSessionsUseCase`) dengan izin khusus, resource scope, dan audit log (`ADMIN_REVOCATION`).
9. **Keputusan Teknis ODD (`PHASE-1.4-B-DESIGN.md`, `PHASE-1.4-B-SCHEMA-RECONCILIATION-REPORT.md`)**:
   - Desain integrasi ClamAV `clamd` lokal pada VPS Linux melalui adapter dicatat sebagai desain yang dipilih (ODD-01).
   - Pemilihan vendor SMTP ditangguhkan ke tahap deployment/configuration; Application Layer tetap menggunakan abstraksi port `IMailerService` dan tabel `email_outbox` (ODD-02).

---

## 2. Daftar File yang Diubah dan Dibuat

| No | File | Status | Ringkasan Perubahan |
|:--:|---|:---:|---|
| 1 | [`docs/application-layer/AUTHORIZATION.md`](file:///d:/laragon/www/mso-rektrutmen/docs/application-layer/AUTHORIZATION.md) | **Diperbarui** | Penghapusan klaim pengecekan permission dari token; penegasan JWT minimal (`sub`, `sid`, `token_use`), trusted `ActorContext`, dan zero client trust. |
| 2 | [`docs/application-layer/USE-CASES.md`](file:///d:/laragon/www/mso-rektrutmen/docs/application-layer/USE-CASES.md) | **Diperbarui** | Koreksi `LogoutCurrentSessionUseCase`, error mapping HTTP 422 untuk `WITHDRAWN`/`HIRED`, kebijakan retry 1+5 scan dokumen & manual requeue, serta consistent `FOR UPDATE` locking pada `SubmitInterviewFeedbackUseCase` dan `CompleteInterviewUseCase`. |
| 3 | [`docs/application-layer/TRANSACTION-BOUNDARIES.md`](file:///d:/laragon/www/mso-rektrutmen/docs/application-layer/TRANSACTION-BOUNDARIES.md) | **Diperbarui** | Penyelarasan `actor.activeRoles` dan penambahan penguncian induk `interviews FOR UPDATE` pada `SubmitInterviewFeedbackUseCase`. |
| 4 | [`docs/PHASE-1.4-B-DESIGN.md`](file:///d:/laragon/www/mso-rektrutmen/docs/PHASE-1.4-B-DESIGN.md) | **Diperbarui** | Pembaruan ODD-01 (ClamAV `clamd` tanpa fallback `CLEAN`) dan ODD-02 (SMTP deferred ke tahap deployment). |
| 5 | [`docs/reports/PHASE-1.4-B-SCHEMA-RECONCILIATION-REPORT.md`](file:///d:/laragon/www/mso-rektrutmen/docs/reports/PHASE-1.4-B-SCHEMA-RECONCILIATION-REPORT.md) | **Diperbarui** | Rekonsiliasi hitungan (20 ports: 10 full, 2 partial, 8 not supported; 9 tabel baru; 2 perluasan model), penghapusan `application_deadline_at`, aturan backfill `closed_at`, serta pembaruan status ke `WAITING FOR FINAL OWNER APPROVAL`. |
| 6 | [`docs/reports/PHASE-1.4-B-FINAL-DESIGN-REVIEW-REPORT.md`](file:///d:/laragon/www/mso-rektrutmen/docs/reports/PHASE-1.4-B-FINAL-DESIGN-REVIEW-REPORT.md) | **Baru dibuat** | Laporan tinjauan dan audit konsistensi final Phase 1.4-B. |

---

## 3. Matriks Verifikasi Frozen Business Decisions

| No | Keputusan Bisnis Beku (Frozen Decision) | Status Verifikasi Lintas Dokumen |
|:--:|---|:---:|
| 1 | Hanya HR Manager yang boleh mengubah application menjadi `OFFER` atau `HIRED` | ✅ Konsisten 100% |
| 2 | Super Admin tidak memiliki pengecualian operasional untuk `OFFER` atau `HIRED` | ✅ Konsisten 100% |
| 3 | Recruiter dibatasi maksimal sampai tahap `INTERVIEW` | ✅ Konsisten 100% |
| 4 | Interviewer dilarang mengubah application stage (advisory only) | ✅ Konsisten 100% |
| 5 | Custom roles tidak dapat melewati `ApplicationStageTransitionPolicy` | ✅ Konsisten 100% |
| 6 | Candidate dapat reapply hanya setelah `REJECTED` | ✅ Konsisten 100% |
| 7 | `WITHDRAWN` dan `HIRED` tidak dapat reapply (HTTP 422 Unprocessable Entity) | ✅ Konsisten 100% |
| 8 | Active application mencegah duplikasi pengajuan (HTTP 409 Conflict) | ✅ Konsisten 100% |
| 9 | Vacancy deadline bersifat exclusive: `now < applicationDeadlineAt` (`closing_at`) | ✅ Konsisten 100% |
| 10 | `closing_at` adalah satu-satunya sumber deadline; tidak ada kolom deadline kedua | ✅ Konsisten 100% |
| 11 | ApplicationNumber `APP-YYYYMMDD-XXXXX` suffix 5 karakter alphanumeric acak CSPRNG | ✅ Konsisten 100% |
| 12 | Feedback revision bersifat append-only ($v2, v3, \dots$) dan hanya oleh interviewer pemilik | ✅ Konsisten 100% |
| 13 | Interview completion wajib menunggu feedback seluruh panelis (`after_feedback`) | ✅ Konsisten 100% |
| 14 | Idempotency window 48 jam, RFC 8785 JCS, file byte SHA-256, status `PROCESSING` in-tx | ✅ Konsisten 100% |
| 15 | JWT RS256 (15m), refresh token sliding 14 hari / absolute 30 hari, tanpa permissions di JWT | ✅ Konsisten 100% |

---

## 4. Daftar Deferred Decisions (Keputusan Ditangguhkan)

Keputusan operasional dan infrastruktur berikut secara sadar ditangguhkan ke tahap implementasi infrastruktur / deployment:
1. **ODD-02 (Vendor SMTP Provider)**: Pemilihan penyedia layanan SMTP konkret (Nodemailer SMTP lokal vs Postmark/AWS SES/Resend) ditetapkan pada tahap deployment/configuration. Application Layer hanya bergantung pada interface `IMailerService` dan tabel `email_outbox`.
2. **ODD-04 (Jadwal Cron & Retensi Log Fisik)**: Penetapan jam eksekusi cron harian pembersihan `idempotency_records` / `user_sessions`, serta kebijakan partisi/archiving jangka panjang untuk `business_audit_logs` (3–5 tahun) dan `security_event_logs` (90–365 hari).
3. **Server Mount Path & Permissions**: Penetapan direktori absolut Linux VPS (`FILE_STORAGE_ROOT`) dan skrip bootstrap permission direktori (`chmod 0750`) pada tahap provisioning server.

---

## 5. Hasil Pencarian Kontradiksi Lintas Dokumen

Audit konsistensi telah dijalankan terhadap ke-8 dokumen Phase 1.4-B (`PHASE-1.4-B-DESIGN.md`, `USE-CASES.md`, `REPOSITORY-PORTS.md`, `AUTHORIZATION.md`, `IDEMPOTENCY.md`, `TRANSACTION-BOUNDARIES.md`, `DEPENDENCY-RULES.md`, `PHASE-1.4-B-SCHEMA-RECONCILIATION-REPORT.md`):
- **Kontradiksi Fallback ClamAV**: Klaim fallback magic bytes pada `PHASE-1.4-B-DESIGN.md` telah dihapus dan diselaraskan dengan larangan status `CLEAN` tanpa hasil positif antivirus.
- **Kontradiksi Token Permissions**: Kalimat pengecekan permission dari token pada `AUTHORIZATION.md` telah dihapus dan diselaraskan dengan model `ActorContext` backend.
- **Kontradiksi HTTP Status Re-Application**: Status HTTP 409 untuk `WITHDRAWN`/`HIRED` pada `USE-CASES.md` telah dikoreksi menjadi **HTTP 422 Unprocessable Entity**.
- **Kontradiksi Hitungan Port & Tabel**: Seluruh hitungan pada `PHASE-1.4-B-SCHEMA-RECONCILIATION-REPORT.md` telah diseragamkan menjadi **20 ports (10 full, 2 partial, 8 not supported)**, **9 tabel baru**, dan **2 perluasan model**.
- **Kontradiksi Kolom Deadline Kedua**: Usulan `application_deadline_at` telah dihapus; `closing_at` ditegaskan sebagai kolom deadline tunggal.
- **Hasil Akhir Pencarian**: **0 kontradiksi tersisa** di seluruh dokumen Phase 1.4-B.

---

## 6. Konfirmasi Kepatuhan Ketat

Ditegaskan secara formal bahwa pada sesi ini:
1. **Tidak ada implementasi kode sumber** (repository, use case, controller, guard, service, atau worker).
2. **Tidak ada perubahan pada Domain Layer Phase 1.4-A** (44 file domain dan 88 tests tetap utuh).
3. **Tidak ada perubahan pada `apps/api/prisma/schema.prisma`**, file migrasi, data seed, maupun database PostgreSQL.
4. **Tidak ada penambahan atau pembaruan dependencies** pada `package.json`.
5. **Tidak ada perintah `git commit` maupun `git push`** yang dijalankan.

---

```
WAITING FOR FINAL OWNER APPROVAL
```
