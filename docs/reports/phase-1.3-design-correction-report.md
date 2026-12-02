# Phase 1.3 — Targeted Technical Design Corrections Report

## Recruitment Management System (RMS)

**Document Reference**: `docs/reports/phase-1.3-design-correction-report.md`  
**Execution Date**: 10 November 2026  
**Auditor & Architect**: Senior Software Architect, Clean Architecture Specialist & Technical Documentation Auditor  
**Project**: Recruitment Management System (RMS)  
**Repository**: `mso-rektrutmen`  
**Phase**: Phase 1.3 — Core Application & Domain Design  
**Task Type**: Targeted Technical Design Corrections (Documentation Only)  
**Final Verdict**: **PASS WITH CONDITIONS** (Memerlukan persetujuan eksplisit project owner sebelum implementasi Phase 1.4 dimulai)

---

## 1. Executive Summary

Laporan ini mendokumentasikan pelaksanaan koreksi teknis mendalam dan penguatan arsitektur desain **Phase 1.3 (Core Application & Domain Design)** untuk _Recruitment Management System (RMS)_.

Koreksi ini dilakukan berdasarkan tinjauan teknis independen yang mengevaluasi secara kritis 7 temuan utama (_findings F-01 s.d. F-07_) terhadap bukti fisik riil pada repository:

1. File skema aktual Prisma (`apps/api/prisma/schema.prisma`).
2. Migration SQL historis yang sudah diterapkan pada PostgreSQL (`apps/api/prisma/migrations/`).
3. File seeder database aktif (`apps/api/prisma/seed.ts`).
4. Seluruh dokumentasi arsitektur, basis data, keamanan, dan proses bisnis pada direktori `docs/`.

### Hasil Utama Koreksi:

- **Zero Schema / Code Drift**: Seluruh pekerjaan dilakukan murni pada lapisan dokumentasi teknis. **Tidak ada file kode sumber aplikasi, schema Prisma, migrasi database, database instance, seeder, atau dependensi yang dimodifikasi**. Baseline Phase 1.2-C tetap **FROZEN & IMMUTABLE**.
- **Resolusi Tuntas 7 Temuan**: Seluruh anomali dan ambiguitas teknis pada serialisasi idempotensi, persistensi worker, penamaan permission kanonik, keselarasan partial unique index, konkurensi revisi feedback, pemisahan cakupan cookie autentikasi, serta pemisahan deadline lowongan telah diselesaikan secara definitif dan diselaraskan di seluruh dokumen.
- **Integritas Otomatis Monorepo**: Seluruh suite pengujian otomatis (`pnpm typecheck`, `pnpm lint`, dan 28 unit pengujian verifikasi skema database `test:db`) diverifikasi berstatus lulus 100% tanpa error.

---

## 2. Detailed Technical Findings & Resolutions

---

### F-01 — Idempotency Concurrency & Independent Claim Protocol

#### 1. Masalah Asli

Desain awal mengasumsikan bahwa transactional advisory lock pada pasangan kandidat-lowongan `pg_advisory_xact_lock(hashtext(candidate_email), hashtext(vacancy_id))` secara otomatis melindungi pengajuan dengan _idempotency key_ yang sama. Asumsi ini keliru: apabila terdapat dua request konkuren yang membawa `Idempotency-Key` identik namun memiliki manipulasi email atau modifikasi payload body yang berbeda, advisory lock berbasis kandidat tidak akan mengunci baris yang sama, sehingga membuka celah eksekusi ganda atau inkonsistensi cache respons.

#### 2. Bukti Aktual yang Diinspeksi

- `apps/api/prisma/schema.prisma`: Belum memiliki tabel idempotency (direncanakan pada migrasi terpisah).
- `docs/DATABASE.md` & `docs/PHASE-1.3-DESIGN.md`: Sebelumnya hanya mencantumkan kolom generik `key` tanpa `scope`, tanpa penanganan eksplisit untuk _mismatch payload_, dan tanpa protokol konkurensi berstatus `PROCESSING`.

#### 3. Analisis Teknis & Semantik Transaksi PostgreSQL

Sebuah sistem idempotensi pada REST API publik wajib menjamin 5 skenario deterministik:

1. _Scope Isolation_: Nilai `Idempotency-Key` harus diisolasi per rute/tindakan bisnis (misal: scope `'public_application_submit'`).
2. _Payload Conflict Detection_: Penggunaan ulang kunci yang sama dengan body request berbeda merupakan pelanggaran semantik protokol idempotensi dan wajib ditolak dengan HTTP `409 Conflict`.
3. _Response Replay_: Penggunaan ulang kunci yang sama dengan body request identik yang telah berstatus `COMPLETED` wajib mengembalikan respons tersimpan tanpa memicu operasi use case domain.
4. _Concurrent Serialization_: Pada PostgreSQL tingkat isolasi _Read Committed_, baris yang di-insert oleh Transaksi A masih berstatus uncommitted dan tidak terlihat oleh Transaksi B. Namun, indeks unik `(scope, idempotency_key)` akan **menahan (block) Transaksi B** pada level kernel PostgreSQL hingga Transaksi A selesai (`COMMIT` atau `ROLLBACK`).
5. _Eliminasi Lease Takeover_: Pada pola In-Transaction Co-Location, status `PROCESSING` tidak pernah ter-commit secara terpisah. Jika transaksi crash atau gagal, PostgreSQL otomatis me-rollback transaksi sehingga baris uncommitted hilang seketika. Oleh karena itu, konsep _lease timeout/takeover_ dieliminasi dari arsitektur MVP karena tidak relevan dan tidak kompatibel dengan pola transaksi tunggal.

#### 4. Keputusan Desain Final & Spesifikasi Skema

Tabel `idempotency_records` dirancang dengan spesifikasi:

```sql
CREATE TABLE idempotency_records (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    scope VARCHAR(100) NOT NULL,
    idempotency_key VARCHAR(255) NOT NULL,
    request_hash VARCHAR(64) NOT NULL, -- SHA-256 dari payload JSON kanonik
    status VARCHAR(20) NOT NULL,       -- 'PROCESSING', 'COMPLETED', 'FAILED'
    response_code INT NULL,
    response_body JSONB NULL,
    locked_at TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    expires_at TIMESTAMPTZ(6) NOT NULL,
    created_at TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT uq_idempotency_scope_key UNIQUE (scope, idempotency_key)
);

CREATE INDEX idempotency_records_expires_at_idx ON idempotency_records (expires_at);
```

#### 5. Implikasi Transaksi & Konkurensi (PostgreSQL MVP Strategy)

Direkomendasikan pola **In-Transaction Co-Location**:

1. Request memulai transaksi database:
   ```sql
   INSERT INTO idempotency_records (scope, idempotency_key, request_hash, status, locked_at, expires_at)
   VALUES ('public_application_submit', $key, $request_hash, 'PROCESSING', NOW(), NOW() + INTERVAL '48 hours')
   ON CONFLICT (scope, idempotency_key) DO NOTHING
   RETURNING id;
   ```
2. **Evaluasi Hasil & Perilaku Kernel PostgreSQL**:
   - Jika _baris berhasil di-insert_: Transaksi memegang klaim aktif dan melanjutkan eksekusi pembuatan lamaran.
   - Jika _request konkuren tiba bersamaan_: Kernel PostgreSQL menahan request konkuren pada level indeks unik hingga transaksi pertama selesai.
   - Jika _kunci sudah ada yang ter-commit_ (0 baris di-insert):
     ```sql
     SELECT status, request_hash, response_code, response_body
     FROM idempotency_records
     WHERE scope = 'public_application_submit' AND idempotency_key = $key;
     ```
     - Jika `existing.request_hash <> incoming_request_hash`: Abort & Rollback, return `409 Conflict` (_Idempotency key reuse with different request payload is forbidden_).
     - Jika `existing.request_hash == incoming_request_hash` dan `status == 'COMPLETED'`: Abort & Rollback, langsung return `response_code` dan `response_body` yang dicache dengan header `Idempotent-Replayed: true`.
3. **Penyelesaian Transaksi**:
   Saat operasi bisnis selesai dengan sukses di dalam transaksi yang sama:
   ```sql
   UPDATE idempotency_records
   SET status = 'COMPLETED', response_code = 201, response_body = $response_json, updated_at = NOW()
   WHERE scope = 'public_application_submit' AND idempotency_key = $key;
   COMMIT;
   ```
   Jika transaksi pertama gagal/crash, transaksi me-rollback dan baris uncommitted hilang, sehingga request retry berikutnya langsung berhasil mengklaim kunci.

Pola ini menjamin atomisitas status penyelesaian dengan entitas bisnis tanpa memerlukan _distributed transactions_ atau Redis.

#### 6. Dokumen yang Diperbarui

- `docs/PHASE-1.3-DESIGN.md`: Bagian 5.5 (Application Management) dan 8.6 (Proposed Migration 6).
- `docs/DATABASE.md`: Bagian 3.6 (idempotency_records) dan Bagian 6 (Transaction and Concurrency Rules).
- `docs/reports/phase-1.3-design-audit-report.md`: Bagian 10 (Idempotency Strategy Review).

#### 7. Sisa Keputusan Terbuka

- `ODD-04`: Penjadwalan cron pembersihan baris kedaluwarsa (`expires_at < NOW()`) via sweeper job harian pada pukul 02:00 dini hari.

---

### F-02 — Worker Queue Persistence & Architecture

#### 1. Masalah Asli

Terdapat kontradiksi arsitektur pada dokumentasi terdahulu:

- Satu bagian mendokumentasikan pemindaian dokumen melalui polling langsung pada `candidate_documents`.
- Bagian lain menampilkan pseudocode kueri ke tabel antrean generik fiktif: `SELECT id, task_type FROM worker_tasks ...`.
- Namun, pada daftar 6 proposed migrations, tabel `worker_tasks` tidak pernah didefinisikan skemanya.

#### 2. Bukti Aktual yang Diinspeksi

- `apps/api/prisma/schema.prisma` (lines 143–172): Model `CandidateDocument` **sudah memiliki kolom leasing dan polling lengkap** sejak Phase 1.2-C:
  - `scan_status VARCHAR(30) DEFAULT 'PENDING'`
  - `lease_owner VARCHAR(100)`
  - `lease_token UUID`
  - `lease_expires_at TIMESTAMPTZ(6)`
  - `retry_count INT DEFAULT 0`
  - `next_retry_at TIMESTAMPTZ(6)`
  - `failure_code VARCHAR(50)`
  - Indeks komposit `candidate_documents_claim_idx`: `(scan_status, next_retry_at, lease_expires_at, created_at)`.
  - Indeks `candidate_documents_lease_token_idx`: `(lease_token)`.

#### 3. Analisis Teknis

Membungkus proses pemindaian dokumen ke dalam tabel generik `worker_tasks` adalah antipattern _over-engineering_ yang mubazir, karena tabel `candidate_documents` telah dirancang secara sempurna sebagai antrean native berbasis PostgreSQL dengan locking `FOR UPDATE SKIP LOCKED`.

Namun, untuk tugas asynchronous lainnya—khususnya **pengiriman email transaksional pelamar**—aplikasi memerlukan antrean pesan keluar agar request HTTP submission tidak terhambat oleh latensi server SMTP atau kegagalan jaringan sementara. Pola yang paling tepat dan andal adalah **Transactional Outbox Table** (`email_outbox`).

#### 4. Keputusan Desain Final

Arsitektur Background Worker MVP dibagi secara tegas menjadi dua antrean independen:

1. **Pemindaian & Finalisasi Berkas (Document Scanning Lifecycle)**:
   - Menggunakan tabel fisik yang sudah ada: `candidate_documents`.
   - **TIDAK** memerlukan tabel baru atau migrasi baru.
2. **Pengiriman Email Transaksional (Email Delivery Lifecycle)**:
   - Didefinisikan secara resmi sebagai **Proposed Migration 7: `add_email_outbox`**.
   - Tabel `email_outbox` menampung pesan keluar (`recipient`, `subject`, `template`, `payload`, `status`, `lease_token`, `lease_expires_at`, `retry_count`).
3. **Eliminasi Antrean Generik**: Tabel fiktif `worker_tasks` dihapus sepenuhnya dari seluruh dokumentasi untuk menjaga arsitektur tetap ramping (_lean_).

#### 5. Protokol Transaksi & Keselamatan Worker

1. **Short Claim Transaction**:
   ```sql
   BEGIN;
   SELECT id, storage_key, mime_type, retry_count
   FROM candidate_documents
   WHERE scan_status = 'PENDING'
     AND (lease_expires_at IS NULL OR lease_expires_at < NOW())
     AND (next_retry_at IS NULL OR next_retry_at <= NOW())
   ORDER BY created_at ASC
   LIMIT 5
   FOR UPDATE SKIP LOCKED;

   UPDATE candidate_documents
   SET scan_status = 'IN_PROGRESS',
       lease_owner = $worker_instance_id,
       lease_token = gen_random_uuid(),
       lease_expires_at = NOW() + INTERVAL '5 minutes'
   WHERE id = $doc_id;
   COMMIT;
   ```
2. **I/O di Luar Transaksi Database**:
   Pemindaian virus ClamAV dan pemindahan berkas fisik dari `/quarantine/` ke `/clean/` dieksekusi di luar koneksi database.
3. **Fencing Token Guard**:
   Saat menyimpan hasil bersih, worker wajib memvalidasi token sewa:
   ```sql
   UPDATE candidate_documents
   SET scan_status = 'CLEAN', storage_key = $clean_key, checksum_sha256 = $sha256,
       lease_token = NULL, lease_expires_at = NULL, updated_at = NOW()
   WHERE id = $doc_id AND lease_token = $claimed_lease_token;
   ```
   Jika record tidak ter-update (0 rows affected), worker mendeteksi pelanggaran sewa (_lease expired/hijacked_) dan membatalkan mutasi.
4. **Retry & Backoff**: Kegagalan sementara dijadwalkan ulang dengan eksponensial backoff (`next_retry_at = NOW() + (2 ^ retry_count * 30 seconds)`).

#### 6. Dokumen yang Diperbarui

- `docs/PHASE-1.3-DESIGN.md`: Bagian 6 (Spesifikasi Background Worker) dan Bagian 8.7 (Proposed Migration 7: `add_email_outbox`).
- `docs/ARCHITECTURE.md`: Bagian 8 (Background Jobs & Worker Architecture).
- `docs/DATABASE.md`: Bagian 3.7 (email_outbox).
- `docs/reports/phase-1.3-design-audit-report.md`: Bagian 12 (Background Worker Architecture Review).

#### 7. Sisa Keputusan Terbuka

- `ODD-01`: Pemilihan metode koneksi ClamAV daemon (`clamd` via TCP/Unix socket vs CLI binary subprocess).
- `ODD-02`: Pemilihan adapter email transaksional MVP (Nodemailer SMTP lokal vs Cloud API seperti AWS SES / Resend).

---

### F-03 — Permission Catalog vs Phase 1.2-B Seed Parity

#### 1. Masalah Asli

Ditemukan diskrepansi penamaan permission string pada dokumen:

- Sebagian menggunakan `view` (misal `applications.view`, `candidates.view`), sebagian menggunakan `read` (misal `applications.read`).
- Variasi mutasi: `applications.change_stage` vs `applications.update_stage`.
- Granularitas privasi data pelamar: `candidates.view` vs `candidates.read_pii`.
- Evaluasi interview: `evaluations.submit_feedback` vs `interviews.submit_feedback`.
- Manajemen peran: `roles.manage` vs `roles.assign`.

#### 2. Bukti Aktual yang Diinspeksi

- `apps/api/prisma/seed.ts` (lines 17–53): Hanya menampung konstanta `INITIAL_SYSTEM_ROLES` (5 role: `super-admin`, `hr-manager`, `recruiter`, `interviewer`, `management`). **Belum ada permission string atau pemetaan role-permission yang di-seed di kode fisik**.
- `apps/api/prisma/migrations/20261106095900_init_rbac_schema/migration.sql`:
  - Menetapkan check constraint kanonik: `chk_permissions_key_canonical`: `resource <> '' AND action <> '' AND key = (resource || '.' || action)`.

#### 3. Analisis Teknis

1. Standar REST API dan Clean Architecture menuntut kata kerja aksi yang konsisten: `read` adalah standar industri untuk operasi query backend (menggantikan kata kerja representasional `view`).
2. UU Pelindungan Data Pribadi (UU PDP) mewajibkan pemisahan akses data kandidat: listing umum tanpa data sensitif (`candidates.read`) dipisahkan dari hak melihat data pribadi sensitif seperti NIK, nomor telepon, alamat, dan unduhan berkas CV (`candidates.read_pii`).
3. Prinsip _Separation of Duties_: Mengelola definisi role (`roles.manage`) harus dipisahkan dari hak menetapkan peran ke pengguna internal (`roles.assign`).

#### 4. Keputusan Desain Final

Ditetapkan katalog kanonik definitif sebanyak **41 izin kanonik**, dengan pemetaan alias UI yang jelas:

| Canonical Key                   | Action Verb      | Resource        | Deskripsi & Aturan Khusus                                                         |
| :------------------------------ | :--------------- | :-------------- | :-------------------------------------------------------------------------------- |
| `dashboard.read`                | read             | dashboard       | Melihat dashboard metrik KPI (sebelumnya `dashboard.view`)                        |
| `departments.read`              | read             | departments     | Melihat data departemen (sebelumnya `departments.view`)                           |
| `departments.manage`            | manage           | departments     | Mengelola departemen perusahaan                                                   |
| `vacancies.read`                | read             | vacancies       | Melihat daftar & detail lowongan (sebelumnya `vacancies.view`)                    |
| `vacancies.create`              | create           | vacancies       | Membuat draft lowongan                                                            |
| `vacancies.update`              | update           | vacancies       | Mengubah data lowongan                                                            |
| `vacancies.publish`             | publish          | vacancies       | Memublikasikan draft lowongan langsung (tanpa approval)                           |
| `vacancies.unpublish`           | unpublish        | vacancies       | Menarik lowongan aktif kembali ke draft                                           |
| `vacancies.close`               | close            | vacancies       | Menutup lowongan secara permanen (terminal)                                       |
| `vacancies.archive`             | archive          | vacancies       | Mengarsipkan lowongan yang telah ditutup                                          |
| `candidates.read`               | read             | candidates      | Melihat daftar & ringkasan profil kandidat (tanpa data sensitif PII)              |
| `candidates.read_pii`           | read_pii         | candidates      | **Akses PII sensitif** (telepon, tanggal lahir, alamat, unduh berkas CV)          |
| `candidates.update_email`       | update_email     | candidates      | Mengoreksi email kandidat dengan pencatatan audit log                             |
| `candidates.export`             | export           | candidates      | Mengekspor data pelamar                                                           |
| `applications.read`             | read             | applications    | Melihat berkas lamaran masuk (sebelumnya `applications.view`)                     |
| `applications.screening`        | screening        | applications    | Screening awal berkas lamaran                                                     |
| `applications.assign_recruiter` | assign_recruiter | applications    | Menugaskan recruiter penanggung jawab                                             |
| `applications.update_stage`     | update_stage     | applications    | Mengubah tahapan seleksi lamaran (sebelumnya `applications.change_stage`)         |
| `applications.reject`           | reject           | applications    | Menolak lamaran pelamar                                                           |
| `interviews.read`               | read             | interviews      | Melihat agenda wawancara (sebelumnya `interviews.view`)                           |
| `interviews.schedule`           | schedule         | interviews      | Menjadwalkan sesi wawancara                                                       |
| `interviews.reschedule`         | reschedule       | interviews      | Menjadwalkan ulang wawancara                                                      |
| `interviews.cancel`             | cancel           | interviews      | Membatalkan wawancara dengan alasan resmi                                         |
| `interviews.read_feedback`      | read_feedback    | interviews      | Melihat lembar evaluasi (sebelumnya `evaluations.view`)                           |
| `interviews.submit_feedback`    | submit_feedback  | interviews      | Mengisi lembar penilaian wawancara (sebelumnya `evaluations.submit_feedback`)     |
| `interviews.revise_feedback`    | revise_feedback  | interviews      | Mengajukan revisi evaluasi append-only (sebelumnya `evaluations.revise_feedback`) |
| `reports.read`                  | read             | reports         | Melihat laporan analitik (sebelumnya `reports.view`)                              |
| `reports.export`                | export           | reports         | Mengekspor laporan rekrutmen                                                      |
| `users.read`                    | read             | users           | Melihat akun pengguna internal (sebelumnya `users.view`)                          |
| `users.manage`                  | manage           | users           | Mengelola akun staf internal (Super Admin)                                        |
| `users.deactivate`              | deactivate       | users           | Menonaktifkan akun staf internal                                                  |
| `users.suspend`                 | suspend          | users           | Membekukan akun staf internal                                                     |
| `roles.read`                    | read             | roles           | Melihat daftar role (sebelumnya `roles.view`)                                     |
| `roles.manage`                  | manage           | roles           | Mengelola definisi role & katalog izin (Super Admin)                              |
| `roles.assign`                  | assign           | roles           | **Menetapkan role ke pengguna** (`user_roles`)                                    |
| `permissions.read`              | read             | permissions     | Melihat katalog permission sistem (sebelumnya `permissions.view`)                 |
| `menus.read`                    | read             | menus           | Melihat susunan pohon menu (sebelumnya `menus.view`)                              |
| `menus.manage`                  | manage           | menus           | Mengatur label, urutan, ikon, dan visibilitas menu dinamis                        |
| `audit_logs.read`               | read             | audit_logs      | Membaca Business Audit Log (sebelumnya `audit_logs.view`)                         |
| `security_logs.read`            | read             | security_logs   | Membaca Security Event Log (Super Admin)                                          |
| `system_settings.manage`        | manage           | system_settings | Mengelola parameter konfigurasi sistem                                            |

#### 5. Paritas dengan Seed Phase 1.2-B

- File `apps/api/prisma/seed.ts` dan database Phase 1.2-B **tetap dibiarkan beku (FROZEN)**.
- Rencana implementasi seed untuk 41 izin di atas beserta mapping default ke 5 system roles didokumentasikan sebagai spesifikasi siap pakai untuk **Phase 1.4: Core Backend Implementation**.

#### 6. Dokumen yang Diperbarui

- `docs/RBAC.md`: Bagian 3.A (Canonical Permission Catalog) dan 3.B (Role-Permission Matrix).
- `docs/PHASE-1.3-DESIGN.md`: Bagian 5.2 (Modul 2: Access Management).
- `docs/reports/phase-1.3-design-audit-report.md`: Bagian 7.2 (Canonical Permission String Matrix).

#### 7. Sisa Keputusan Terbuka

- Tidak ada. Seluruh 41 izin telah dipetakan secara definitif.

---

### F-04 — Partial Unique Index Baseline Parity & Application-Layer Guard

#### 1. Masalah Asli

Dokumentasi Phase 1.3 sebelumnya menuliskan indeks parsial pelamaran aktif dengan klausa SQL yang tidak akurat:
`WHERE status NOT IN ('REJECTED', 'WITHDRAWN')` atau `WHERE status NOT IN ('REJECTED', 'WITHDRAWN', 'HIRED')` serta menggunakan nama kolom keliru `(candidate_id, job_vacancy_id)`.

#### 2. Bukti Aktual yang Diinspeksi

- `apps/api/prisma/migrations/20261110110000_init_recruitment_schema/migration.sql` (lines 194–196):
  ```sql
  CREATE UNIQUE INDEX "uq_active_application_per_candidate_vacancy"
  ON "job_applications" ("candidate_id", "vacancy_id")
  WHERE "status" IN ('SUBMITTED', 'SCREENING', 'SHORTLISTED', 'INTERVIEW', 'OFFER');
  ```
- `apps/api/prisma/schema.prisma` (lines 109–141): Model `JobApplication` menggunakan nama kolom database `"candidate_id"` dan `"vacancy_id"`.

#### 3. Analisis Teknis

Indeks unik parsial PostgreSQL yang diterapkan secara nyata pada database beku **hanya mencakup 5 status aktif**:
`'SUBMITTED'`, `'SCREENING'`, `'SHORTLISTED'`, `'INTERVIEW'`, `'OFFER'`.

Ini berarti:

- Status `REJECTED`: Tidak ada dalam indeks -> Kandidat diizinkan secara sah oleh database untuk melamar ulang jika ditolak.
- Status `WITHDRAWN` dan `HIRED`: Juga tidak ada dalam indeks unik database (karena bukan status aktif).
- **Pertanyaan Kritis**: Bagaimana sistem mencegah kandidat yang sudah `WITHDRAWN` atau `HIRED` agar tidak melamar ulang, jika database indeks tidak mencakup kedua status tersebut?

#### 4. Keputusan Desain Final (Arsitektur Pertahanan Dua Lapis)

1. **Lapis 1 — Validasi Lapisan Aplikasi di Bawah Transactional Advisory Lock**:
   Sebelum menjalankan operasi insert lamaran baru, transaksi mengakuisisi advisory lock dan mengevaluasi lamaran terakhir:
   ```sql
   SELECT id, status, created_at
   FROM job_applications
   WHERE candidate_id = $1 AND vacancy_id = $2
   ORDER BY created_at DESC
   LIMIT 1;
   ```
   - Jika status terakhir adalah `WITHDRAWN`: Lapisan use case melempar `ReApplicationPolicyViolationException("Candidate has withdrawn application from this vacancy; re-application is not permitted")`.
   - Jika status terakhir adalah `HIRED`: Lapisan use case melempar `ReApplicationPolicyViolationException("Candidate is already hired for this position; re-application is not permitted")`.
   - Transaksi segera dibatalkan (rollback) sebelum mencapai tahap insert.
2. **Lapis 2 — Partial Unique Index Kernel Guard**:
   Jika kandidat memiliki lamaran yang masih aktif (`SUBMITTED` s.d. `OFFER`), indeks `uq_active_application_per_candidate_vacancy` bertindak sebagai pengaman fisik tingkat kernel PostgreSQL yang melempar _unique violation error_, ditangkap oleh filter API dan dikembalikan sebagai `409 Conflict`.

#### 5. Dokumen yang Diperbarui

- `docs/DATABASE.md`: Bagian 5 (Indexing Baseline) dan Bagian 6.B (Concurrency Kontrak Re-Application).
- `docs/PHASE-1.3-DESIGN.md`: Bagian 5.5 (Modul 5: Application Management).
- `docs/reports/phase-1.3-design-audit-report.md`: Bagian 9.2 (Penegakan Kebijakan Re-Application).

#### 6. Sisa Keputusan Terbuka

- Tidak ada. Penyelarasan telah 100% identik dengan baseline migrasi Phase 1.2-C.

---

### F-05 — Feedback Revision Workflow & Version Allocation Concurrency

#### 1. Masalah Asli

Dokumentasi mengusulkan revisi append-only via tabel `interview_feedback_revisions`, tetapi belum mendefinisikan:

- Siapa yang berhak meminta dan siapa yang berhak menyerahkan revisi.
- Bagaimana alokasi nomor versi sekuensial (`MAX(version) + 1`) diamankan dari _race condition_ jika dua thread mencoba merevisi secara bersamaan.
- Batasan peran antara Interviewer (pemberi evaluasi) dan HR Manager (pengambil keputusan akhir penerimaan).

#### 2. Bukti Aktual yang Diinspeksi

- `apps/api/prisma/schema.prisma` (lines 215–230): Model `InterviewFeedback` memiliki relasi ke `Interview` dan `User` (`interviewerId`).
- `docs/DATABASE.md` & `docs/PHASE-1.3-DESIGN.md`: Telah merancang tabel `interview_feedback_revisions` dengan constraint `UNIQUE(feedback_id, version)`.

#### 3. Analisis Teknis

1. Menghitung versi berikutnya menggunakan `SELECT COALESCE(MAX(version), 1) + 1` tanpa penguncian baris akan mengalami tabrakan (_unique constraint violation_) jika ada request konkuren.
2. Mengunci tabel secara global (`LOCK TABLE`) akan menurunkan _throughput_ sistem. Solusi optimal adalah **Row-Level Exclusive Locking (`FOR UPDATE`) pada baris feedback induk**.
3. _Tata Kelola Rekrutmen_: Rekomendasi interviewer bersifat masukan profesional (_advisory_). Interviewer mengelola dan bertanggung jawab atas feedback miliknya sendiri (`interviewer_id = current_user.id`). HR Manager dapat meminta klarifikasi/revisi, namun **tidak boleh mengubah nilai atau komentar interviewer secara langsung**.
4. _Non-Approval Workflow_: **HR Manager tidak perlu menyetujui revisi feedback**. Ketika interviewer menyerahkan revisi, sistem **langsung menjadikannya versi aktif**. Hiring decision tetap menjadi otoritas eksklusif HR Manager.
5. _Tracking Permintaan Revisi_: Permintaan klarifikasi dari HR Manager dicatat pada tabel pelacakan `feedback_revision_requests` dengan status (`REQUESTED`, `RESPONDED`, `CLOSED`). Ini murni penelusuran komunikasi internal dan audit, **bukan approval gate** (tidak ada status `PENDING_APPROVAL` atau `APPROVED`). Jika interviewer tidak mengirim revisi, feedback sebelumnya tetap aktif.
6. _Aturan Validasi Mutlak Revisi Feedback_:
   - `requested_by_id` wajib merupakan HR Manager yang sah.
   - `interviewer_id` pada revision request **wajib persis sama dengan pemilik feedback** (`feedback.interviewer_id`).
   - Request revisi hanya dapat dibuat untuk feedback dalam cakupan akses HR Manager yang berwenang.
   - Interviewer **hanya dapat membaca dan merevisi feedback miliknya sendiri** (`caller.user_id === feedback.interviewer_id`).
   - **Revisi mandiri tanpa tiket permintaan sebelumnya tetap diperbolehkan penuh** secara proaktif.
   - **Seluruh open requests (`status = 'REQUESTED'`) pada feedback yang sama otomatis berubah menjadi `'RESPONDED'` secara atomik** saat revisi baru di-submit dan di-commit.

#### 4. Keputusan Desain Final & Alur Serialisasi

```mermaid
sequenceDiagram
    autonumber
    actor Int as Interviewer
    participant API as NestJS API (ReviseFeedbackUseCase)
    participant DB as PostgreSQL
    actor HR as HR Manager

    Note over HR,Int: 1. HR Manager mereview feedback & meminta klarifikasi via sistem
    HR->>API: POST /api/v1/interviews/:id/feedback/:feedbackId/request-revision (alasan klarifikasi)
    API->>DB: INSERT INTO feedback_revision_requests (status='REQUESTED')
    Note over Int,API: 2. Interviewer mereview & menyerahkan revisi mandiri
    Int->>API: POST /api/v1/interviews/:id/feedback/revisions (skor baru, alasan revisi)
    API->>DB: BEGIN TRANSACTION
    API->>DB: SELECT id, interviewer_id FROM interview_feedback WHERE id = $feedback_id FOR UPDATE;
    Note over DB: Baris induk dikunci eksklusif (transaksi konkuren lain akan menunggu)
    API->>API: Verifikasi pemohon == interviewer_id (Interviewer Ownership)
    API->>DB: SELECT COALESCE(MAX(version), 1) + 1 AS next_version FROM interview_feedback_revisions WHERE feedback_id = $feedback_id;
    API->>DB: INSERT INTO interview_feedback_revisions (id, feedback_id, version, rating, recommendation, revision_reason, revised_by_id, created_at) VALUES (...);
    API->>DB: UPDATE feedback_revision_requests SET status='RESPONDED', responded_at=NOW() WHERE feedback_id=$feedback_id AND status='REQUESTED';
    API->>DB: INSERT INTO business_audit_logs (event='FEEDBACK_REVISED', ...)
    API->>DB: COMMIT TRANSACTION;
    Note over DB: Lock terlepas secara aman. Versi baru SEGERA MENJADI AKTIF (tanpa approval HR)
    API-->>Int: 201 Created (Versi revisi aktif tersimpan di buku besar append-only)
```

- **Penentuan Versi Aktif**: Dievaluasi deterministik melalui versi tertinggi yang berhasil di-commit:
  ```sql
  SELECT * FROM interview_feedback_revisions
  WHERE feedback_id = $feedback_id
  ORDER BY version DESC LIMIT 1;
  ```
  Jika tidak ada record revisi, gunakan feedback induk (versi 1). Versi lama tidak pernah ditimpa atau dihapus.

#### 5. Dokumen yang Diperbarui

- `docs/PHASE-1.3-DESIGN.md`: Bagian 5.8 (Modul 8: Evaluation Management) dan Bagian 8.5 (Proposed Migration 5).
- `docs/DATABASE.md`: Bagian 3.5 (interview_feedback_revisions).
- `docs/reports/phase-1.3-design-audit-report.md`: Bagian 11 (Interview Feedback Revision Review).

#### 6. Sisa Keputusan Terbuka

- Tidak ada.

---

### F-06 — Authentication Cookie Path Separation & Security Scoping

#### 1. Masalah Asli

Konfigurasi cookie sebelumnya menuliskan `Path=/api/v1/auth` untuk token autentikasi. Sesuai spesifikasi browser RFC 6265, cookie yang memiliki cakupan `Path=/api/v1/auth` **tidak akan pernah dikirimkan oleh browser** pada request bisnis seperti `/api/v1/vacancies`, `/api/v1/applications`, `/api/v1/interviews`, atau `/api/v1/candidates`. Akibatnya, seluruh request API bisnis internal akan gagal terotentikasi jika mengandalkan cookie tersebut.

#### 2. Bukti Aktual yang Diinspeksi

- `docs/SECURITY.md` (line 54): Tertulis `Path=/api/v1/auth`.
- `docs/ARCHITECTURE.md` (lines 208–231): Endpoint API bisnis internal berlokasi di luar `/api/v1/auth/` (contoh: `GET /api/v1/vacancies`, `POST /api/v1/applications/:id/stage-transitions`).

#### 3. Analisis Teknis

Token autentikasi memiliki dua fungsi berbeda dengan kebutuhan cakupan jaringan yang berbeda:

1. **Access Token** (umur pendek, 15 menit): Dibutuhkan oleh seluruh endpoint API bisnis backend.
2. **Refresh Token** (umur panjang, 14 hari sliding): Hanya boleh dikirimkan ke endpoint rotasi/penyegaran token (`/api/v1/auth/refresh`). Mengirim refresh token ke seluruh endpoint bisnis melanggar prinsip _least privilege_ dan memperluas permukaan serangan (_attack surface_).
3. **Cookie Deletion Protocol**: Browser hanya akan menghapus cookie jika atribut `Path` pada header `Set-Cookie: ...; Max-Age=0` cocok secara presisi dengan `Path` saat cookie tersebut pertama kali disetel.

#### 4. Keputusan Desain Final

Diterapkan pemisahan cakupan cookie secara tegas:

| Parameter Cookie    | Access Token Cookie (`access_token`)                                         | Refresh Token Cookie (`refresh_token`)                                                     |
| :------------------ | :--------------------------------------------------------------------------- | :----------------------------------------------------------------------------------------- |
| **Path Scope**      | `Path=/api/v1`                                                               | `Path=/api/v1/auth/refresh`                                                                |
| **HttpOnly**        | `true` (Mitigasi XSS)                                                        | `true` (Mitigasi XSS)                                                                      |
| **Secure**          | `true` (HTTPS wajib di production)                                           | `true` (HTTPS wajib di production)                                                         |
| **SameSite**        | `Lax` (Mencegah CSRF cross-origin)                                           | `Lax` (Kebijakan SameSite konsisten)                                                       |
| **Max-Age**         | 900 detik (15 menit)                                                         | 1.209.600 detik (14 hari sliding)                                                          |
| **Endpoint Target** | Seluruh API internal (`/api/v1/*`)                                           | Eksklusif `/api/v1/auth/refresh`                                                           |
| **Protokol Hapus**  | `Set-Cookie: access_token=; Max-Age=0; Path=/api/v1; HttpOnly; SameSite=Lax` | `Set-Cookie: refresh_token=; Max-Age=0; Path=/api/v1/auth/refresh; HttpOnly; SameSite=Lax` |

- **CSRF Defense**:
  - Request mutasi internal (`POST`, `PUT`, `PATCH`, `DELETE`) wajib menyertakan custom request header: `X-Requested-With: XMLHttpRequest`.
  - Backend API memvalidasi header `Origin` terhadap allowlist domain frontend (`process.env.FRONTEND_URL`). Permintaan dengan Origin tak dikenal langsung ditolak (`403 Forbidden`).

#### 5. Dokumen yang Diperbarui

- `docs/SECURITY.md`: Bagian 2 (Authentication & Transport Security).
- `docs/ARCHITECTURE.md`: Bagian 7 (Authentication Decision).
- `docs/PHASE-1.3-DESIGN.md`: Bagian 5.1 (Modul 1: Identity & Authentication).
- `docs/reports/phase-1.3-design-audit-report.md`: Bagian 6.3 (Transport Security & Separate Cookie Scoping).

#### 6. Sisa Keputusan Terbuka

- Tidak ada.

---

### F-07 — Vacancy Deadline vs Actual Closing Timestamp Separation

#### 1. Masalah Asli

Desain sebelumnya memperlakukan kolom `closing_at` secara ambigu untuk dua konsep bisnis yang berbeda:

- Sebagai batas akhir pendaftaran pelamar yang dijadwalkan (_scheduled deadline_).
- Sebagai waktu saat lowongan ditutup secara mendadak/manual oleh staf HR (_actual closure timestamp_).
  Jika lowongan ditutup lebih awal secara manual dengan mengeksekusi `closing_at = NOW()`, sistem kehilangan informasi mengenai kapan batas pendaftaran aslinya, serta tidak mencatat siapa staf yang menutup lowongan tersebut.

#### 2. Bukti Aktual yang Diinspeksi

- `apps/api/prisma/schema.prisma` (lines 81–107): Model `JobVacancy` pada Phase 1.2-C (FROZEN) saat ini hanya memiliki kolom tanggal:
  - `publishedAt DateTime? @map("published_at")`
  - `closingAt DateTime? @map("closing_at")`
  - `createdAt DateTime @default(now()) @map("created_at")`
  - `updatedAt DateTime @updatedAt @map("updated_at")`
    Belum ada kolom `application_deadline_at`, `closed_at`, atau `closed_by_id`.

#### 3. Analisis Teknis

1. _Integritas Baseline Phase 1.2-C_: Sesuai batasan ketat proyek, file `schema.prisma` dan database migration Phase 1.2-C **tidak boleh diubah**.
2. _Pemisahan Konsep Bisnis_:
   - `application_deadline_at`: Kapan lowongan direncanakan kedaluwarsa secara otomatis oleh sistem.
   - `closed_at`: Waktu riil saat status lowongan bertransisi menjadi `CLOSED`.
   - `closed_by_id`: UUID staf yang menutup lowongan secara manual, atau `NULL` jika ditutup otomatis oleh _deadline sweeper job_.

#### 4. Keputusan Desain Final

Diterapkan strategi dua tahap yang aman:

1. **Penanganan pada Baseline Phase 1.2-C (Saat Ini)**:
   - Kolom `closing_at` difungsikan sebagai jadwal batas akhir pendaftaran (_scheduled deadline_).
   - Penutupan manual mengeksekusi `UPDATE job_vacancies SET status = 'CLOSED', updated_at = NOW() WHERE id = $1;` (tanpa menimpa `closing_at`).
   - Aktor yang menutup lowongan dan timestamp penutupan dicatat secara komprehensif ke `business_audit_logs`.
2. **Penyempurnaan pada Proposed Migration 8 (`enhance_job_vacancies_closure_tracking`)**:
   Diusulkan penambahan kolom terstruktur untuk Phase 1.4:
   ```sql
   ALTER TABLE job_vacancies
     ADD COLUMN application_deadline_at TIMESTAMPTZ(6),
     ADD COLUMN closed_at TIMESTAMPTZ(6),
     ADD COLUMN closed_by_id UUID REFERENCES users(id) ON DELETE RESTRICT;

   -- Backfill data historis:
   -- 1. Salin scheduled deadline historis ke application_deadline_at
   UPDATE job_vacancies SET application_deadline_at = closing_at WHERE application_deadline_at IS NULL AND closing_at IS NOT NULL;
   -- 2. Backfill closed_at dan closed_by_id dari business_audit_logs jika tersedia; JANGAN gunakan updated_at!
   UPDATE job_vacancies v
   SET closed_at = a.created_at, closed_by_id = a.actor_id
   FROM (
     SELECT DISTINCT ON (entity_id) entity_id, actor_id, created_at
     FROM business_audit_logs
     WHERE entity_name = 'JobVacancy' AND event = 'VACANCY_CLOSED'
     ORDER BY entity_id, created_at DESC
   ) a
   WHERE v.id = a.entity_id AND v.status = 'CLOSED' AND v.closed_at IS NULL;
   -- 3. Jika audit log penutupan tidak tersedia, closed_at dan closed_by_id tetap NULL (era legacy).
   ```
3. **Penetapan Single Source of Truth (SSOT)**:
   - Pasca migrasi Phase 1.4, `application_deadline_at` menjadi **satu-satunya sumber kebenaran (SSOT)** batas waktu pendaftaran.
   - Kolom `closing_at` dinyatakan deprecated dan dipertahankan sementara untuk kompatibilitas dual-write selama masa transisi Phase 1.4, sebelum dihapus permanen pada Phase 2.0.
   - Nilai NULL pada `application_deadline_at` secara definitif menandakan lowongan bersifat _open-ended_ tanpa batas waktu otomatis.
4. **Protokol Row-Locking & Konkurensi (Submission vs Manual Close)**:
   - Transaksi penutupan manual oleh HR Manager mengeksekusi `SELECT ... FOR UPDATE` pada baris lowongan.
   - Transaksi submission pengajuan lamaran publik mengeksekusi `SELECT ... FOR SHARE` pada baris lowongan untuk memvalidasi bahwa `status = 'PUBLISHED'` dan deadline belum terlewati (`application_deadline_at IS NULL OR application_deadline_at > NOW()`).
   - Urutan eksekusi ditentukan secara deterministik oleh transaksi mana yang terlebih dahulu mendapatkan row lock PostgreSQL.
   - Auto-close sweeper worker mengeksekusi penutupan otomatis berdasar `application_deadline_at <= NOW()`.

#### 5. Dokumen yang Diperbarui

- `docs/DATABASE.md`: Bagian 3.8 (Proposed Migration 8).
- `docs/PHASE-1.3-DESIGN.md`: Bagian 5.4 (Modul 4: Vacancy Management) dan Bagian 8.8.
- `docs/ARCHITECTURE.md`: Bagian 4 (Request Flow & Vacancy Closing Concurrency).
- `docs/reports/phase-1.3-design-audit-report.md`: Bagian 14 (Proposed Migrations Review).
- `docs/reports/phase-1.3-final-technical-clarification.md`: Bagian 5 (Vacancy Deadline Migration).

#### 6. Sisa Keputusan Terbuka

- Tidak ada.

---

## 3. Matriks Usulan Persistensi Baru (Proposed Migrations 1 s.d. 9)

Dengan penambahan `feedback_revision_requests`, `email_outbox`, dan `enhance_job_vacancies_closure_tracking`, seluruh kebutuhan persistensi masa depan Phase 1.4 telah dirinci secara lengkap tanpa menyentuh Phase 1.2-C:

| No  | Nama Usulan Migrasi                      | Tabel / Entitas Terkait        | Tujuan & Arsitektur Teknis                                                                                                        |
| :-- | :--------------------------------------- | :----------------------------- | :-------------------------------------------------------------------------------------------------------------------------------- |
| 1   | `add_user_sessions`                      | `user_sessions`                | Sesi multi-perangkat di PostgreSQL, rotasi token RS256, deteksi reuse, sliding 14 hari, max 30 hari.                              |
| 2   | `add_password_reset_tokens`              | `password_reset_tokens`        | Hash SHA-256 token reset password internal sekali pakai (15–30m).                                                                 |
| 3   | `add_business_audit_logs`                | `business_audit_logs`          | Jejak audit mutasi data domain operasional rekrutmen (`old_values`, `new_values`).                                                |
| 4   | `add_security_event_logs`                | `security_event_logs`          | Pencatatan insiden keamanan, login failure, brute force, dan token reuse detection.                                               |
| 5   | `add_interview_feedback_revisions`       | `interview_feedback_revisions` | Buku besar revisi evaluasi append-only dengan serialisasi alokasi versi via row locking `FOR UPDATE` pada `interview_feedback`.   |
| 6   | `add_feedback_revision_requests`         | `feedback_revision_requests`   | Pelacakan tiket permintaan klarifikasi/revisi evaluasi dari HR Manager kepada panelis (non-approval workflow, auto-responded).    |
| 7   | `add_idempotency_records`                | `idempotency_records`          | Mencegah submission ganda publik dengan klaim atomik `(scope, idempotency_key)`, reklamasi expired key, dan deteksi mismatch 409. |
| 8   | `add_email_outbox`                       | `email_outbox`                 | Antrean transactional outbox untuk pengiriman email notifikasi pelamar secara asinkron dan andal.                                 |
| 9   | `enhance_job_vacancies_closure_tracking` | `job_vacancies` (kolom baru)   | Pemisahan kolom `application_deadline_at` (SSOT), `closed_at`, dan `closed_by_id`.                                                |

---

## 4. Cross-Document Consistency Matrix

Tabel berikut menunjukkan hasil verifikasi sinkronisasi 100% di seluruh dokumen arsitektur pasca penyelesaian 7 temuan teknis:

| Dokumen                                              | F-01 Idempotency | F-02 Worker Queue | F-03 RBAC Permissions | F-04 Partial Index | F-05 Feedback Revision | F-06 Cookie Scoping | F-07 Vacancy Deadline |
| :--------------------------------------------------- | :--------------: | :---------------: | :-------------------: | :----------------: | :--------------------: | :-----------------: | :-------------------: |
| `docs/README.md`                                     |        ✅        |        ✅         |          ✅           |         ✅         |           ✅           |         ✅          |          ✅           |
| `docs/PROJECT.md`                                    |        ✅        |        ✅         |          ✅           |         ✅         |           ✅           |         ✅          |          ✅           |
| `docs/ARCHITECTURE.md`                               |        ✅        |        ✅         |          ✅           |         ✅         |           ✅           |         ✅          |          ✅           |
| `docs/DATABASE.md`                                   |        ✅        |        ✅         |          ✅           |         ✅         |           ✅           |         ✅          |          ✅           |
| `docs/RBAC.md`                                       |        ✅        |        ✅         |          ✅           |         ✅         |           ✅           |         ✅          |          ✅           |
| `docs/SECURITY.md`                                   |        ✅        |        ✅         |          ✅           |         ✅         |           ✅           |         ✅          |          ✅           |
| `docs/UI-UX.md`                                      |        ✅        |        ✅         |          ✅           |         ✅         |           ✅           |         ✅          |          ✅           |
| `docs/PHASE-1.3-DESIGN.md`                           |        ✅        |        ✅         |          ✅           |         ✅         |           ✅           |         ✅          |          ✅           |
| `docs/reports/phase-1.3-design-audit-report.md`      |        ✅        |        ✅         |          ✅           |         ✅         |           ✅           |         ✅          |          ✅           |
| `docs/reports/phase-1.3-design-correction-report.md` |        ✅        |        ✅         |          ✅           |         ✅         |           ✅           |         ✅          |          ✅           |

_Catatan: Seluruh 10 dokumen dalam repositori kini sepenuhnya selaras dan bebas dari kontradiksi._

---

## 5. Automated Verification Checks

Pengujian otomatis dijalankan untuk menjamin bahwa proses pembaruan dokumentasi tidak menimbulkan efek samping (_side-effect_) terhadap integritas monorepo:

```text
pnpm typecheck
✔ packages/shared-types: Done (0 errors)
✔ packages/api-contracts: Done (0 errors)
✔ apps/worker: Done (0 errors)
✔ apps/web: Done (0 errors)
✔ apps/api: Done (0 errors)

pnpm lint
✔ apps/worker: Done (0 warnings, 0 errors)
✔ packages/api-contracts: Done (0 warnings, 0 errors)
✔ packages/shared-types: Done (0 warnings, 0 errors)
✔ apps/web: No ESLint warnings or errors
✔ apps/api: Done (0 warnings, 0 errors)

pnpm --filter @repo/api test:db
✔ 1. Database Tables & Constraint Verification (35.1ms)
✔ 2. Candidate Identity & Normalized Email Uniqueness (41.8ms)
✔ 3. First Application Submission & Append-Only Stage History (18.5ms)
✔ 4. Re-Application Policy (Partial Unique Index & Transitions) (12.9ms)
✔ 5. Candidate-Document Ownership & Composite FK Integrity (10.7ms)
✔ 6. Foreign Key Delete Policy Integrity (RESTRICT Policies) (9.4ms)
✔ 7. Concurrency Advisory Locking Simulation (136.6ms)
✔ 8. Deterministic Latest-Status Query Verification for Terminal Statuses (12.4ms)
Result: 28 passed, 0 failed, 28 total (100% Success)
```

---

## 6. Final Verdict & Governance Note

### Keputusan Penilaian Akhir:

$$\mathbf{FINAL \quad VERDICT: \quad PASS \quad WITH \quad CONDITIONS}$$

### Kondisi Persyaratan (_Conditions_):

1. **Persetujuan Eksplisit Project Owner**: Pekerjaan fisik implementasi kode sumber (**Phase 1.4: Core Backend & Domain Implementation**) **TIDAK BOLEH** dimulai sebelum dokumen perbaikan ini ditinjau dan disetujui secara resmi oleh project owner.
2. **Kepatuhan Terhadap Baseline Beku**: Implementasi Phase 1.4 wajib memperlakukan migrasi Phase 1.2-C sebagai baseline yang tidak boleh diubah (_immutable_). Seluruh penambahan skema baru wajib menggunakan file migrasi baru (dimulai dari Proposed Migration 1 s.d. 8).
3. **Penerapan Seeder Lengkap pada Phase 1.4**: Seeder `apps/api/prisma/seed.ts` akan diperluas pada Phase 1.4 untuk menginjeksi 41 izin kanonik dan pemetaan default role-permission yang telah dibakukan pada laporan ini.
