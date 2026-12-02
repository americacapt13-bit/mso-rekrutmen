# PHASE 1.2-C — RECRUITMENT DATABASE SCHEMA DESIGN FINALIZATION REPORT

## (Final Targeted Correction — Concurrency, Worker Filesystem Fencing & Schema Consistency)

**Status**: DESIGN REVIEW — PENDING OWNER APPROVAL  
**Database**: PostgreSQL 18.3 (`mso_recruitment` on `localhost:5432`)  
**ORM**: Prisma `6.19.3`  
**Target File**: `docs/reports/phase-1.2-c-database-design-final.md`  
**Otoritas Desain**: _Single Source of Truth_ (`docs/PROJECT.md`, `docs/ARCHITECTURE.md`, `docs/DATABASE.md`, `docs/RBAC.md`, `docs/SECURITY.md`, `docs/UI-UX.md`)

---

## 1. Executive Summary

Dokumen ini merupakan **spesifikasi final desain database Phase 1.2-C (Recruitment Database Schema)** yang telah diselaraskan secara menyeluruh berdasarkan temuan _Final Targeted Correction Audit_. Revisi ini menyelesaikan secara definitif isu konkurensi tingkat tinggi, kanonisasi advisory lock berbasis pasangan kandidat-lowongan, protokol _filesystem fencing_ bagi worker guna mencegah _stale attempt overwrite_, penyelarasan penuh kolom metadata worker ke dalam DDL schema utama (Pilihan 1), evaluasi heuristik pembersih karantina (_quarantine reaper_), serta penetapan path direktori privat lokal resmi.

Dokumen ini memfinalisasi seluruh keputusan arsitektur, spesifikasi teknis relasional, aturan integritas data, dan strategi migrasi untuk 8 tabel rekrutmen inti:

1. `departments`
2. `job_vacancies`
3. `candidate_profiles` (Refactored)
4. `job_applications`
5. `candidate_documents` (Lengkap dengan kolom Worker Fencing & Retry)
6. `application_stage_histories`
7. `interviews`
8. `interview_feedback`

### Ringkasan Penyelarasan Akhir:

1. **Vacancy Re-Validation & Concurrency Row Locking (`FOR SHARE`)**:
   - Pemanggilan `findUniqueOrThrow()` biasa **tidak diklaim sebagai row lock**.
   - Validasi awal (_preflight_) dan validasi di dalam transaksi (_in-transaction_) sama-sama mewajibkan 4 kriteria ketat: `status = 'OPEN'`, `published_at IS NOT NULL`, `published_at <= NOW()`, dan `closing_at IS NULL OR closing_at > NOW()`. Pseudocode preflight telah diperbaiki untuk menolak lowongan yang belum dipublikasikan (`publishedAt == null`).
   - Di dalam transaksi pengajuan lamaran, validasi ulang lowongan dieksekusi menggunakan shared read lock PostgreSQL:  
     `SELECT id, status, published_at, closing_at FROM job_vacancies WHERE id = $1::uuid FOR SHARE;`
   - Koordinasi mutasi status: Recruiter yang mengubah status lowongan (`UPDATE job_vacancies SET status = 'CLOSED'`) mengambil exclusive lock (`FOR UPDATE`), sehingga terkoordinasi secara alami dengan shared lock publik (`FOR SHARE`) tanpa _dirty read_ atau perubahan status silang.
2. **Kanonisasi Advisory Lock & Penyelarasan Lock Hierarchy**:
   - Partial unique index `uq_active_application_per_candidate_vacancy` tetap menjadi **perlindungan fisik database terakhir** terhadap duplikasi lamaran aktif.
   - Advisory lock tingkat transaksi diterapkan untuk menjaga **aturan bisnis evaluasi kelayakan re-application** saat terjadi konkurensi.
   - **Kanonikal Kunci & Realitas Hash Collision**: Menggunakan fungsi PostgreSQL `pg_advisory_xact_lock(int, int)` dengan derivasi kanonikal:  
     `SELECT pg_advisory_xact_lock(hashtext(candidate_id::text), hashtext(vacancy_id::text));`  
     Mekanisme ini **bukan collision-free**. Hash collision secara matematis dapat terjadi dan hanya berakibat pada serialisasi antrean tambahan sementara (_temporary queueing_ antar-pelamar yang mengalami tabrakan hash), bukan korupsi data.
   - **Penyelarasan Urutan Operasi Realistis**: Dokumen mengakui bahwa resolusi identitas kandidat harus dieksekusi terlebih dahulu untuk memperoleh `candidate_id`. Urutan penguncian terstandar:  
     (1) Resolusi profil kandidat via email untuk memperoleh `candidate_id`,  
     (2) Canonical Advisory Lock pada pasangan `(candidate_id, vacancy_id)`,  
     (3) Vacancy Row Lock (`FOR SHARE` untuk publik, `FOR UPDATE` untuk penutupan recruiter),  
     (4) Validasi ulang 4 syarat lowongan di bawah lock,  
     (5) Kueri status lamaran terakhir deterministik (`ORDER BY applied_at DESC, created_at DESC, id DESC LIMIT 1`),  
     (6) Mutasi data profil dan insert lamaran baru dalam transaksi yang sama.
   - **Simetri Penguncian**: Submission publik dan mutasi status recruiter (transisi ke status terminal `REJECTED`, `WITHDRAWN`, `HIRED`) **wajib mengambil advisory lock yang sama** dengan urutan protokol yang konsisten.
   - **Prisma API**: Eksekusi `SELECT pg_advisory_xact_lock(...)` menggunakan `$queryRaw`, bukan `$executeRaw`.
3. **Worker Filesystem Fencing & Attempt Reaper Coordination via Row-Level Lock**:
   - Setiap attempt worker menulis ke path unik imutabel: `documents/<year>/<month>/<doc_id>/attempt-<lease_token>.<ext>`.
   - Aktivasi berkas menggunakan Conditional CAS: `UPDATE candidate_documents SET scan_status = 'CLEAN', storage_key = :attemptKey WHERE id = :id AND lease_token = :token AND lease_expires_at > CURRENT_TIMESTAMP;`.
   - **Koordinasi Atomik via `FOR UPDATE`**: Attempt reaper menggunakan transaksi dengan row-level locking (`SELECT ... FOR UPDATE`) pada record `candidate_documents` saat mengevaluasi attempt file. Hal ini mensinkronkan reaper dengan worker CAS pada tingkat database: attempt dengan lease valid atau yang sudah memenangkan CAS (`storage_key = :attemptPath`) **dilarang keras dihapus**. Jika cleanup filesystem gagal atau status ambigu, berkas diarahkan ke antrean rekonsiliasi dan tidak dipaksa dihapus.
4. **Koordinasi Defensif Quarantine Reaper & Trade-Off Tanpa Upload Reservation**:
   - Diakui secara jujur bahwa koordinasi database dan filesystem **tidak atomik**.
   - Evaluasi realistis Linux VPS: OS file lock pada Linux secara _default_ bersifat _advisory_, bukan _mandatory_, sehingga tidak dapat mendeteksi proses lain yang sedang menulis; ketiadaan perubahan _mtime_ juga hanya mencatat berhentinya penulisan fisik sesaat, bukan bukti bahwa transaksi database telah selesai atau gagal.
   - **Kombinasi usia berkas > 2 jam dan kueri exact `storage_key` bernilai `null` BUKAN bukti definitif bahwa berkas aman dihapus**, karena tidak membuktikan ketiadaan request atau transaksi database yang masih tertunda/berjalan di background dan dapat melakukan commit.
   - Karena upload reservation tidak digunakan pada MVP, berkas fisik tanpa metadata database tidak selalu dapat dibuktikan sebagai orphan aman. Berkas-berkas tersebut **WAJIB dialihkan ke Unresolved Reconciliation Queue**, dan hanya boleh dihapus jika terdapat bukti tambahan definitif yang menjamin tidak ada proses/transaksi aktif yang masih dapat melakukan commit. Jika jaminan tersebut tidak tersedia, berkas dipertahankan untuk rekonsiliasi.
   - **Trade-off Resmi Arsitektur MVP**: Keselamatan data pelamar (_zero data loss_) diprioritaskan mutlak di atas otomatisasi pembersihan berkas orphan, sembari mempertahankan keputusan MVP tanpa upload reservation.
   - Berkas berstatus `PENDING`, `SCANNING`, `CLEAN` dilindungi 100%, sedangkan `INFECTED`/`FAILED` dikelola oleh job retensi audit forensik terpisah.
5. **Safe Cleanup terhadap Hasil Transaksi Tidak Pasti (Uncertain Commit Protection)**:
   - Sistem membedakan secara eksplisit antara _definite rollback_ (kesalahan validasi domain atau constraint error deterministik sebelum commit) dan _indeterminate commit outcome_ (kegagalan jaringan, socket hangup, atau pool timeout saat/setelah `COMMIT`).
   - Untuk _definite rollback_, berkas karantina hanya boleh dihapus jika kueri verifikasi database berhasil dan metadata tidak ditemukan (`null`).
   - Untuk _indeterminate commit outcome_, kueri verifikasi yang mengembalikan `null` **TIDAK BOLEH DIANGGAP SEBAGAI BUKTI ROLLBACK** (karena kueri dari koneksi pool lain berpotensi membaca status sebelum commit pertama selesai diproses PostgreSQL). Jika outcome tidak dapat dipastikan, berkas fisik **WAJIB DIPERTAHANKAN** dan dimasukkan ke _Unresolved Reconciliation Queue_.
   - Jika metadata ditemukan, berkas fisik dipertahankan untuk pemrosesan antrean worker.
6. **Konsistensi Metadata Worker dengan DDL Utama (Pilihan 1)**:
   - Seluruh kolom yang dibutuhkan worker dimasukkan ke dalam DDL resmi Phase 1.2-C: `lease_owner`, `lease_token`, `lease_expires_at`, `retry_count`, `next_retry_at`, dan `failure_code`, lengkap dengan indeks komposit `candidate_documents_claim_idx`.
   - Seluruh contoh SQL worker berstatus _executable_ terhadap skema DDL yang didokumentasikan.
7. **Penyimpanan Berkas Resmi Proyek (Private Local Filesystem)**:
   - Local Dev (Windows): `FILE_STORAGE_ROOT=D:/mso-storage/private`
   - Production (Linux VPS): `FILE_STORAGE_ROOT=/var/lib/recruitment-management/storage/private`
   - Database hanya menyimpan relative `storage_key`. Private streaming controller dengan JWT + RBAC.

---

## 2. Existing Database Audit

Pemeriksaan aktual terhadap PostgreSQL 18.3 (`mso_recruitment`) dan riwayat migrasi yang telah diterapkan:

| Tabel Saat Ini       | Status Migrasi                  | Kondisi Struktur Fisik                                 | Analisis Kompatibilitas Phase 1.2-C                                                                                                                                                |
| -------------------- | ------------------------------- | ------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `users`              | 20261106083354 / 20261106090300 | 12 kolom, CHECK `chk_users_email_normalized` aktif     | **Kompatibel Penuh**. Induk akun internal perusahaan.                                                                                                                              |
| `candidate_profiles` | 20261106083354 / 20261106085200 | 10 kolom, `user_id NOT NULL UNIQUE FK` ke `users`      | **Perlu Refactoring Bertahap**. Relasi mandatory 1:1 dilepas menjadi opsional 1:1 (`user_id NULLABLE UNIQUE`), kolom `name` dan `email UNIQUE` ditambahkan tanpa data placeholder. |
| `roles`              | 20261106095900                  | 8 kolom, 5 initial system roles ter-seed               | **Kompatibel Penuh**. Tidak ada role Candidate.                                                                                                                                    |
| `permissions`        | 20261106095900                  | 7 kolom, CHECK `chk_permissions_key_canonical`         | **Kompatibel Penuh**. Siap menerima permission modul rekrutmen.                                                                                                                    |
| `user_roles`         | 20261106095900                  | Composite PK `(user_id, role_id)`                      | **Kompatibel Penuh**. Mendukung multi-role internal.                                                                                                                               |
| `role_permissions`   | 20261106095900                  | Composite PK `(role_id, permission_id)`                | **Kompatibel Penuh**.                                                                                                                                                              |
| `menus`              | 20261106095900                  | Self-referencing FK `parent_id` (`ON DELETE SET NULL`) | **Kompatibel Penuh**.                                                                                                                                                              |
| `menu_permissions`   | 20261106095900                  | Composite PK `(menu_id, permission_id)`                | **Kompatibel Penuh**.                                                                                                                                                              |

---

## 3. Final Business Rules

Alur perjalanan data pelamar dan aturan bisnis inti yang menjadi acuan implementasi skema:

```
[Candidate Submission Flow]
Public Visitor -> Browse Vacancies -> View Job Detail -> Submit Public Form + File
      │
      ├─> [Phase 1: Preflight Validation (Read-Only Heuristic)]
      │     ├─ Validasi Vacancy: OPEN, published_at IS NOT NULL, published_at <= NOW, closing_at > NOW
      │     ├─ Validasi Berkas: Ekstensi (.pdf/.docx), MIME type, Size <= 5MB
      │     └─ Pre-Check Eligibility: Evaluasi LATEST application via ORDER BY applied_at DESC, created_at DESC, id DESC LIMIT 1
      │
      ├─> [Phase 2: Local Quarantine File Staging (Filesystem)]
      │     └─ Tulis file ke quarantine/<uuid>.tmp di bawah FILE_STORAGE_ROOT (Di luar transaksi DB)
      │
      ├─> [Phase 3: Atomic Database Transaction (PostgreSQL Single Source of Truth)]
      │     ├─ 3.1 Resolve Candidate Identity: find/create CandidateProfile via email -> peroleh candidate_id
      │     ├─ 3.2 Acquire Canonical Advisory Lock: tx.$queryRaw `SELECT pg_advisory_xact_lock(hashtext(c_id), hashtext(v_id))`
      │     ├─ 3.3 Acquire Vacancy Shared Row Lock: SELECT ... FROM job_vacancies WHERE id = $1 FOR SHARE
      │     ├─ 3.4 Transactional Re-Validation 4-Conditions: OPEN, published_at IS NOT NULL, published_at <= NOW, closing_at > NOW
      │     ├─ 3.5 Re-validate Eligibility: Evaluasi LATEST application (applied_at DESC, created_at DESC, id DESC LIMIT 1)
      │     ├─ 3.6 Update CandidateProfile contact (HANYA jika lolos validasi)
      │     ├─ 3.7 INSERT job_applications (Snapshot nama & nomor kontak, protected by Partial Unique Index)
      │     ├─ 3.8 INSERT initial application_stage_histories (SUBMITTED)
      │     └─ 3.9 INSERT metadata candidate_documents (scan_status: PENDING, exact storage_key)
      │
      └─> [Phase 4: Post-Transaction Outcome]
            ├─ SUCCESS -> File PENDING di karantina DILINDUNGI PENUH dari reaper; menanti klaim atomik worker
            └─ FAILURE -> Rollback DB (profil aman) + Cleanup file sementara
                           (Jika cleanup gagal & file tak bertuan > 2 jam -> Heuristic Reaper Review Queue)
```

### 3.1 Kandidat & Akses Publik (MVP)

- Kandidat berinteraksi secara publik tanpa registrasi, tanpa autentikasi, dan tanpa akun pengguna internal.
- Tidak ada token, session, password hash, atau peran RBAC untuk kandidat pada MVP.
- Seluruh tindakan pengelolaan data pelamar (screening, shortlisting, penjadwalan interview, penulisan feedback, offering, dan rejection) dilakukan secara eksklusif oleh pengguna internal perusahaan yang terotentikasi dan memiliki permission RBAC.

### 3.2 Identitas Kandidat & Multi-Lamaran

- Satu alamat email yang dinormalisasi (`email = lower(trim(email))`) mewakili tepat satu profil pelamar (`candidate_profiles`).
- Seorang pelamar dapat melamar ke berbagai posisi lowongan yang berbeda secara bersamaan (_multi-vacancy application_) tanpa batasan sistem.
- Keunikan email tidak membatasi jumlah lowongan yang dapat dilamar; keunikan email murni mencegah fragmentasi data kandidat dan memastikan Partial Unique Index bekerja secara absolut.

### 3.3 Penegakan Re-Application Policy Berdasarkan Riwayat Terakhir

Penentuan kelayakan _re-application_ dihitung secara deterministik berdasarkan **status lamaran terakhir** (_latest application status_) yang diajukan oleh kandidat pada posisi lowongan yang bersangkutan:

```sql
SELECT status FROM job_applications
WHERE candidate_id = :candidateId AND vacancy_id = :vacancyId
ORDER BY applied_at DESC, created_at DESC, id DESC
LIMIT 1;
```

#### Konsistensi Validasi Preflight vs Transactional Validation

Sistem menerapkan validasi berlapis yang konsisten antara fase _preflight_ (di luar transaksi) dan fase _in-transaction_ (di dalam transaksi database):

1. **Preflight Validation (Read-Only)**: Bertujuan memberikan respon cepat (_fail-fast_) kepada pengguna jika lowongan tidak aktif atau berkas tidak valid, memvalidasi 4 kondisi:
   - `status = 'OPEN'`
   - `published_at IS NOT NULL` (menolak tegas jika `published_at` bernilai `NULL` / belum dipublikasikan)
   - `published_at <= NOW()`
   - `closing_at IS NULL OR closing_at > NOW()`
2. **Transactional Validation (Single Source of Truth)**: Karena kondisi lowongan dapat berubah antara saat preflight dijalankan dan saat transaksi dimulai (misal kuota terpenuhi, recruiter menutup lowongan, atau waktu penutupan terlampaui), transaksi PostgreSQL **wajib mengevaluasi ulang 4 kondisi yang sama** secara atomik di bawah penguncian baris `FOR SHARE`. Validasi transaksional adalah satu-satunya penentu keabsahan final pendaftaran.
3. **Simetri Penguncian dengan Mutasi Recruiter**: Staf recruiter yang memutasi status aplikasi ke status terminal (`REJECTED`, `WITHDRAWN`, `HIRED`) atau mengubah tahapan seleksi wajib mengikuti hierarki penguncian yang sama: mengidentifikasi `(candidate_id, vacancy_id)` dari aplikasi target, mengambil canonical advisory lock `(candidate_id, vacancy_id)`, lalu mengunci baris data dan mengevaluasi validitas transisi status sebelum mutasi dieksekusi. Hal ini memastikan evaluasi eligibility tidak pernah mengalami balapan (_race-free_).

Sesuai keputusan bisnis resmi, evaluasi status lamaran terakhir diatur sebagai berikut:

| Status Lamaran Terakhir  | Boleh Melamar Ulang? | Mekanisme & Penegakan Teknis                                                                                             |
| ------------------------ | :------------------: | ------------------------------------------------------------------------------------------------------------------------ |
| **Tidak pernah melamar** |        **Ya**        | Diterima. Membuat baris baru pada `job_applications`.                                                                    |
| **REJECTED**             |        **Ya**        | Diterima. Membuat baris baru pada `job_applications`. Riwayat lamaran lama tetap tersimpan permanen sebagai jejak audit. |
| **SUBMITTED**            |      **Tidak**       | Ditolak (`409 Conflict`). Dicegah via Partial Unique Index PostgreSQL: `uq_active_application_per_candidate_vacancy`.    |
| **SCREENING**            |      **Tidak**       | Ditolak (`409 Conflict`). Dicegah via Partial Unique Index PostgreSQL.                                                   |
| **SHORTLISTED**          |      **Tidak**       | Ditolak (`409 Conflict`). Dicegah via Partial Unique Index PostgreSQL.                                                   |
| **INTERVIEW**            |      **Tidak**       | Ditolak (`409 Conflict`). Dicegah via Partial Unique Index PostgreSQL.                                                   |
| **OFFER**                |      **Tidak**       | Ditolak (`409 Conflict`). Dicegah via Partial Unique Index PostgreSQL.                                                   |
| **WITHDRAWN**            |      **Tidak**       | Ditolak (`422 Unprocessable Entity`). Dicegah via Application/Domain Layer validation.                                   |
| **HIRED**                |      **Tidak**       | Ditolak (`422 Unprocessable Entity`). Dicegah via Application/Domain Layer validation.                                   |

#### Skenario Rantai Riwayat (History Chain Examples):

1. **Kasus 1 (`REJECTED`)**:
   Kandidat melamar posisi Backend Dev, diproses, dan akhirnya berstatus `REJECTED`. Status terakhir adalah `REJECTED`.
   -> **Hasil**: Kandidat **boleh** melamar kembali. Sistem membuat `JobApplication` baru.
2. **Kasus 2 (`REJECTED` kemudian `WITHDRAWN`)**:
   Kandidat pernah ditolak (`REJECTED`) pada lamaran ke-1, kemudian mengajukan lamaran ke-2 pada posisi yang sama, namun di tengah proses kandidat mengundurkan diri sehingga lamaran ke-2 berstatus `WITHDRAWN`. Status lamaran terakhir adalah `WITHDRAWN`.
   -> **Hasil**: Kandidat **tidak boleh** melamar ulang (`422 Unprocessable Entity`).
3. **Kasus 3 (`REJECTED` kemudian `HIRED`)**:
   Kandidat pernah ditolak (`REJECTED`) pada lamaran ke-1, mengajukan lamaran ke-2, dan berhasil diterima bekerja (`HIRED`). Status lamaran terakhir adalah `HIRED`.
   -> **Hasil**: Kandidat **tidak boleh** melamar ulang (`422 Unprocessable Entity`).
4. **Kasus 4 (Lamaran Masih Aktif)**:
   Kandidat memiliki lamaran yang sedang berjalan pada tahap `INTERVIEW`.
   -> **Hasil**: Kandidat **tidak boleh** melamar ulang (`409 Conflict`).

PostgreSQL Partial Unique Index:

```sql
CREATE UNIQUE INDEX uq_active_application_per_candidate_vacancy
ON job_applications (candidate_id, vacancy_id)
WHERE status IN ('SUBMITTED', 'SCREENING', 'SHORTLISTED', 'INTERVIEW', 'OFFER');
```

---

## 4. Final Database Schema Overview

Skema modul rekrutmen Phase 1.2-C dirancang menggunakan tipe data native PostgreSQL, integritas relasional berindeks, dan PostgreSQL CHECK constraints:

```text
+-----------------------+           1:N           +-----------------------+
|      departments      | ----------------------< |     job_vacancies     |
+-----------------------+                         +-----------------------+
                                                              |
                                                              | 1:N
                                                              v
+-----------------------+           1:N           +-----------------------+
|  candidate_profiles   | ----------------------< |   job_applications    |
+-----------------------+                         +-----------------------+
            |                                                 |
            | 1:N                                     +-------+-------+
            v                                         | 1:N           | 1:N
+-----------------------+                             v               v
|  candidate_documents  | <................... +--------------+ +---------------+
+-----------------------+  Composite FK Match  | stage_history| |  interviews   |
                         (app_id, cand_id)     +--------------+ +---------------+
                                                                        |
                                                                        | 1:N
                                                                        v
                                                                +---------------+
                                                                |interview_feedb|
                                                                +---------------+
```

---

## 5. Detailed Table & Column Specification

### 5.1 Tabel `departments`

_Tujuan_: Master data unit kerja / departemen perusahaan.

| Kolom         | PostgreSQL Type  | Prisma Type      | Nullable | Default             | Constraints & Rules                               |
| ------------- | ---------------- | ---------------- | :------: | ------------------- | ------------------------------------------------- |
| `id`          | `UUID`           | `String @id`     |    NO    | `gen_random_uuid()` | Primary Key                                       |
| `name`        | `VARCHAR(100)`   | `String`         |    NO    | -                   | Nama departemen (e.g. "Technology & Engineering") |
| `code`        | `VARCHAR(20)`    | `String @unique` |    NO    | -                   | Unique uppercase identifier (e.g. "ENG")          |
| `description` | `TEXT`           | `String?`        |   YES    | `NULL`              | Ringkasan fungsi kerja departemen                 |
| `is_active`   | `BOOLEAN`        | `Boolean`        |    NO    | `true`              | Status keaktifan operasional                      |
| `created_at`  | `TIMESTAMPTZ(6)` | `DateTime`       |    NO    | `CURRENT_TIMESTAMP` | Audit timestamp                                   |
| `updated_at`  | `TIMESTAMPTZ(6)` | `DateTime`       |    NO    | -                   | Audit timestamp otomatis                          |

- **Check Constraints**:
  - `chk_departments_code_format`: `CHECK ("code" <> '' AND "code" = upper(trim("code")))`
- **Indexes**: `departments_pkey` (PK), `departments_code_key` (UNIQUE), `departments_is_active_idx`.

---

### 5.2 Tabel `job_vacancies`

_Tujuan_: Menyimpan lowongan pekerjaan, deskripsi, persyaratan, kuota, batas waktu, dan status publikasi.

| Kolom             | PostgreSQL Type  | Prisma Type      | Nullable | Default             | Constraints & Rules                         |
| ----------------- | ---------------- | ---------------- | :------: | ------------------- | ------------------------------------------- |
| `id`              | `UUID`           | `String @id`     |    NO    | `gen_random_uuid()` | Primary Key                                 |
| `department_id`   | `UUID`           | `String`         |    NO    | -                   | FK ke `departments(id)` ON DELETE RESTRICT  |
| `title`           | `VARCHAR(255)`   | `String`         |    NO    | -                   | Judul posisi pekerjaan                      |
| `slug`            | `VARCHAR(255)`   | `String @unique` |    NO    | -                   | URL slug publik unik (normalized lowercase) |
| `description`     | `TEXT`           | `String`         |    NO    | -                   | Deskripsi pekerjaan & tanggung jawab        |
| `requirements`    | `TEXT`           | `String`         |    NO    | -                   | Persyaratan kualifikasi kompetensi          |
| `employment_type` | `VARCHAR(50)`    | `String`         |    NO    | `'FULL_TIME'`       | Tipe ikatan kerja                           |
| `work_location`   | `VARCHAR(100)`   | `String`         |    NO    | -                   | Lokasi penugasan (e.g. "Jakarta (Hybrid)")  |
| `status`          | `VARCHAR(30)`    | `String`         |    NO    | `'DRAFT'`           | Status lowongan                             |
| `quota`           | `INTEGER`        | `Int?`           |   YES    | `NULL`              | Target kuota rekrutmen                      |
| `published_at`    | `TIMESTAMPTZ(6)` | `DateTime?`      |   YES    | `NULL`              | Tanggal dan waktu publikasi                 |
| `closing_at`      | `TIMESTAMPTZ(6)` | `DateTime?`      |   YES    | `NULL`              | Tanggal dan waktu penutupan pendaftaran     |
| `created_by_id`   | `UUID`           | `String`         |    NO    | -                   | FK ke `users(id)` ON DELETE RESTRICT        |
| `created_at`      | `TIMESTAMPTZ(6)` | `DateTime`       |    NO    | `CURRENT_TIMESTAMP` | Audit timestamp                             |
| `updated_at`      | `TIMESTAMPTZ(6)` | `DateTime`       |    NO    | -                   | Audit timestamp otomatis                    |

- **Check Constraints**:
  - `chk_job_vacancies_slug_normalized`: `CHECK ("slug" <> '' AND "slug" = lower(trim("slug")))`
  - `chk_job_vacancies_status`: `CHECK ("status" IN ('DRAFT', 'OPEN', 'PAUSED', 'CLOSED', 'ARCHIVED'))`
  - `chk_job_vacancies_employment_type`: `CHECK ("employment_type" IN ('FULL_TIME', 'PART_TIME', 'CONTRACT', 'INTERNSHIP'))`
  - `chk_job_vacancies_dates`: `CHECK ("closing_at" IS NULL OR "published_at" IS NULL OR "closing_at" > "published_at")`
  - `chk_job_vacancies_quota`: `CHECK ("quota" IS NULL OR "quota" > 0)`
- **Indexes**: `job_vacancies_pkey`, `job_vacancies_slug_key` (UNIQUE), `job_vacancies_department_id_idx`, `job_vacancies_status_idx`, `job_vacancies_published_at_idx`, `job_vacancies_lookup_idx` (`status, published_at DESC`).

---

### 5.3 Tabel `candidate_profiles` (Refactored)

_Tujuan_: Menyimpan profil pelamar kerja secara independen dari tabel pengguna internal perusahaan (`users`).

| Kolom           | PostgreSQL Type  | Prisma Type       | Nullable | Default             | Constraints & Rules                                              |
| --------------- | ---------------- | ----------------- | :------: | ------------------- | ---------------------------------------------------------------- |
| `id`            | `UUID`           | `String @id`      |    NO    | `gen_random_uuid()` | Primary Key                                                      |
| `user_id`       | `UUID`           | `String? @unique` |   YES    | `NULL`              | Relasi opsional 1:1 ke `users(id)` ON DELETE SET NULL (Post-MVP) |
| `name`          | `VARCHAR(255)`   | `String`          |    NO    | -                   | Nama lengkap kandidat                                            |
| `email`         | `VARCHAR(255)`   | `String @unique`  |    NO    | -                   | Email kontak utama unik (normalized lowercase, trimmed)          |
| `phone`         | `VARCHAR(30)`    | `String?`         |   YES    | `NULL`              | Nomor telepon / WhatsApp pelamar                                 |
| `date_of_birth` | `DATE`           | `DateTime?`       |   YES    | `NULL`              | Tanggal lahir (kalender murni)                                   |
| `address`       | `TEXT`           | `String?`         |   YES    | `NULL`              | Domisili tempat tinggal (UU PDP minimized)                       |
| `linkedin_url`  | `VARCHAR(255)`   | `String?`         |   YES    | `NULL`              | URL profil LinkedIn                                              |
| `portfolio_url` | `VARCHAR(255)`   | `String?`         |   YES    | `NULL`              | URL portofolio / personal website                                |
| `summary`       | `TEXT`           | `String?`         |   YES    | `NULL`              | Ringkasan pengalaman profesional                                 |
| `created_at`    | `TIMESTAMPTZ(6)` | `DateTime`        |    NO    | `CURRENT_TIMESTAMP` | Waktu pertama kali profil dibuat                                 |
| `updated_at`    | `TIMESTAMPTZ(6)` | `DateTime`        |    NO    | -                   | Waktu pembaruan profil terakhir                                  |

- **Konsistensi Relasi Opsional 1:1 `user_id`**:
  - Kolom `user_id` bersifat nullable (`UUID NULL`).
  - Index unik:
    ```sql
    CREATE UNIQUE INDEX "candidate_profiles_user_id_key" ON "candidate_profiles"("user_id");
    ```
  - Sesuai standar SQL dan perilaku bawaan PostgreSQL (`NULLS DISTINCT`), sebuah unique index/constraint mengizinkan banyak baris bernilai `NULL`. Ketika sebuah baris memiliki nilai non-null, unique index memastikan tidak ada baris lain yang menggunakan `user_id` yang sama.
  - Hal ini selaras 100% dengan deklarasi Prisma `@unique(map: "candidate_profiles_user_id_key")` tanpa kustomisasi partial index.
- **Check Constraints**:
  - `chk_candidate_profiles_email_normalized`: `CHECK ("email" <> '' AND "email" = lower(trim("email")))`
  - `chk_candidate_profiles_name_not_empty`: `CHECK ("name" <> '' AND "name" = trim("name"))`
- **Indexes**: `candidate_profiles_pkey`, `candidate_profiles_email_key` (UNIQUE), `candidate_profiles_user_id_key` (UNIQUE).

---

### 5.4 Tabel `job_applications`

_Tujuan_: Menyimpan data berkas pengajuan lamaran, snapshot identitas saat melamar, persetujuan privasi, dan status seleksi.

| Kolom                      | PostgreSQL Type  | Prisma Type      | Nullable | Default             | Constraints & Rules                                          |
| -------------------------- | ---------------- | ---------------- | :------: | ------------------- | ------------------------------------------------------------ |
| `id`                       | `UUID`           | `String @id`     |    NO    | `gen_random_uuid()` | Primary Key                                                  |
| `application_number`       | `VARCHAR(50)`    | `String @unique` |    NO    | -                   | Nomor registrasi unik terstandar (e.g. `APP-20261109-7K8M9`) |
| `vacancy_id`               | `UUID`           | `String`         |    NO    | -                   | FK ke `job_vacancies(id)` ON DELETE RESTRICT                 |
| `candidate_id`             | `UUID`           | `String`         |    NO    | -                   | FK ke `candidate_profiles(id)` ON DELETE RESTRICT            |
| `candidate_name_snapshot`  | `VARCHAR(255)`   | `String`         |    NO    | -                   | Snapshot nama kandidat saat lamaran dikirim                  |
| `candidate_phone_snapshot` | `VARCHAR(30)`    | `String?`        |   YES    | `NULL`              | Snapshot nomor kontak saat lamaran dikirim                   |
| `status`                   | `VARCHAR(30)`    | `String`         |    NO    | `'SUBMITTED'`       | Status lamaran terkini                                       |
| `applied_at`               | `TIMESTAMPTZ(6)` | `DateTime`       |    NO    | `CURRENT_TIMESTAMP` | Waktu pengajuan formulir publik                              |
| `current_stage_changed_at` | `TIMESTAMPTZ(6)` | `DateTime`       |    NO    | `CURRENT_TIMESTAMP` | Waktu mutasi status terakhir                                 |
| `assigned_recruiter_id`    | `UUID`           | `String?`        |   YES    | `NULL`              | FK ke `users(id)` ON DELETE SET NULL (Recruiter PIC)         |
| `cover_letter`             | `TEXT`           | `String?`        |   YES    | `NULL`              | Surat motivasi pelamar                                       |
| `rejection_reason`         | `TEXT`           | `String?`        |   YES    | `NULL`              | Alasan penolakan jika REJECTED                               |
| `withdrawn_reason`         | `TEXT`           | `String?`        |   YES    | `NULL`              | Alasan pengunduran diri jika WITHDRAWN                       |
| `privacy_consent_at`       | `TIMESTAMPTZ(6)` | `DateTime`       |  **NO**  | **NO DEFAULT**      | **Waktu persetujuan privasi (wajib dari server validation)** |
| `privacy_policy_version`   | `VARCHAR(20)`    | `String`         |    NO    | -                   | Versi kebijakan privasi yang disetujui (e.g. "v1.0")         |
| `created_at`               | `TIMESTAMPTZ(6)` | `DateTime`       |    NO    | `CURRENT_TIMESTAMP` | Timestamp pembuatan                                          |
| `updated_at`               | `TIMESTAMPTZ(6)` | `DateTime`       |    NO    | -                   | Timestamp pembaruan                                          |

- **Composite Unique Constraint**:
  - `job_applications_id_candidate_key`: `UNIQUE ("id", "candidate_id")` -> _Pondasi untuk Composite FK integritas kepemilikan dokumen._
- **Check Constraints**:
  - `chk_job_applications_status`: `CHECK ("status" IN ('SUBMITTED', 'SCREENING', 'SHORTLISTED', 'INTERVIEW', 'OFFER', 'REJECTED', 'WITHDRAWN', 'HIRED'))`
  - `chk_job_applications_policy_version`: `CHECK ("privacy_policy_version" <> '' AND "privacy_policy_version" = trim("privacy_policy_version"))`
  - `chk_job_applications_name_snapshot`: `CHECK ("candidate_name_snapshot" <> '' AND "candidate_name_snapshot" = trim("candidate_name_snapshot"))`
- **Partial Unique Index (Re-Application Policy)**:
  ```sql
  CREATE UNIQUE INDEX uq_active_application_per_candidate_vacancy
  ON job_applications (candidate_id, vacancy_id)
  WHERE status IN ('SUBMITTED', 'SCREENING', 'SHORTLISTED', 'INTERVIEW', 'OFFER');
  ```
- **Indexes**: `job_applications_pkey`, `job_applications_application_number_key` (UNIQUE), `job_applications_id_candidate_key` (UNIQUE), `uq_active_application_per_candidate_vacancy` (PARTIAL UNIQUE), `job_applications_candidate_id_idx`, `job_applications_pipeline_idx` (`vacancy_id, status`), `job_applications_assigned_recruiter_id_idx`.

---

### 5.5 Tabel `candidate_documents`

_Tujuan_: Menyimpan metadata berkas CV, sertifikat, dan lampiran di private storage dengan jaminan integritas kepemilikan, protokol fencing worker, dan penjadwalan retry (Pilihan 1 — DDL Resmi Terintegrasi).

| Kolom               | PostgreSQL Type  | Prisma Type      | Nullable | Default             | Constraints & Rules                                                                                      |
| ------------------- | ---------------- | ---------------- | :------: | ------------------- | -------------------------------------------------------------------------------------------------------- |
| `id`                | `UUID`           | `String @id`     |    NO    | `gen_random_uuid()` | Primary Key                                                                                              |
| `candidate_id`      | `UUID`           | `String`         |    NO    | -                   | FK ke `candidate_profiles(id)` ON DELETE RESTRICT                                                        |
| `application_id`    | `UUID`           | `String?`        |   YES    | `NULL`              | FK ke `job_applications(id)` ON DELETE RESTRICT                                                          |
| `document_type`     | `VARCHAR(50)`    | `String`         |    NO    | `'CV'`              | Jenis berkas (`CV`, `COVER_LETTER`, `PORTFOLIO`, dll)                                                    |
| `original_filename` | `VARCHAR(255)`   | `String`         |    NO    | -                   | Nama asli berkas dari perangkat pelamar                                                                  |
| `storage_key`       | `VARCHAR(500)`   | `String @unique` |    NO    | -                   | Relatif path privat file (e.g. `quarantine/<uuid>.tmp` atau `documents/2026/11/<id>/attempt-<uuid>.pdf`) |
| `mime_type`         | `VARCHAR(100)`   | `String`         |    NO    | -                   | MIME type tervalidasi (e.g. `application/pdf`)                                                           |
| `size_bytes`        | `BIGINT`         | `BigInt`         |    NO    | -                   | Ukuran berkas dalam bytes (Maksimal 5MB untuk CV)                                                        |
| `checksum_sha256`   | `VARCHAR(64)`    | `String?`        |   YES    | `NULL`              | Hash SHA-256 verifikasi integritas fisik berkas                                                          |
| `scan_status`       | `VARCHAR(30)`    | `String`         |    NO    | `'PENDING'`         | Status scan malware (`PENDING`, `SCANNING`, `CLEAN`, `INFECTED`, `FAILED`)                               |
| `lease_owner`       | `VARCHAR(100)`   | `String?`        |   YES    | `NULL`              | Identitas unik instance worker pemegang klaim sewa                                                       |
| `lease_token`       | `UUID`           | `String?`        |   YES    | `NULL`              | Token fencing unik per attempt pemrosesan dokumen                                                        |
| `lease_expires_at`  | `TIMESTAMPTZ(6)` | `DateTime?`      |   YES    | `NULL`              | Batas kedaluwarsa sewa klaim pemrosesan worker (10 menit)                                                |
| `retry_count`       | `INT`            | `Int`            |    NO    | `0`                 | Frekuensi percobaan worker yang telah dijalankan                                                         |
| `next_retry_at`     | `TIMESTAMPTZ(6)` | `DateTime?`      |   YES    | `NULL`              | Waktu scheduling berikutnya untuk retry transient failure                                                |
| `failure_code`      | `VARCHAR(50)`    | `String?`        |   YES    | `NULL`              | Kode kegagalan terstandarisasi (`FILE_NOT_FOUND`, `CHECKSUM_MISMATCH`, dll)                              |
| `uploaded_at`       | `TIMESTAMPTZ(6)` | `DateTime`       |    NO    | `CURRENT_TIMESTAMP` | Waktu selesai upload                                                                                     |
| `created_at`        | `TIMESTAMPTZ(6)` | `DateTime`       |    NO    | `CURRENT_TIMESTAMP` | Timestamp pembuatan                                                                                      |
| `updated_at`        | `TIMESTAMPTZ(6)` | `DateTime`       |    NO    | -                   | Timestamp pembaruan                                                                                      |

- **Composite Foreign Key (Cross-Ownership Integrity Guarantee)**:
  ```sql
  CONSTRAINT candidate_documents_application_candidate_fkey
  FOREIGN KEY (application_id, candidate_id)
  REFERENCES job_applications(id, candidate_id)
  ON DELETE RESTRICT ON UPDATE CASCADE
  ```
- **Check Constraints**:
  - `chk_candidate_documents_size`: `CHECK ("size_bytes" > 0 AND "size_bytes" <= 5242880)`
  - `chk_candidate_documents_type`: `CHECK ("document_type" IN ('CV', 'COVER_LETTER', 'PORTFOLIO', 'CERTIFICATE', 'TRANSCRIPT', 'OTHER'))`
  - `chk_candidate_documents_scan`: `CHECK ("scan_status" IN ('PENDING', 'SCANNING', 'CLEAN', 'INFECTED', 'FAILED'))`
  - `chk_candidate_documents_retry_count`: `CHECK ("retry_count" >= 0)`
  - `chk_candidate_documents_failure_code`: `CHECK ("failure_code" IS NULL OR "failure_code" IN ('FILE_NOT_FOUND', 'CHECKSUM_MISMATCH', 'INVALID_PAYLOAD', 'SCAN_TIMEOUT', 'MALWARE_DETECTED', 'EXCEEDED_MAX_RETRIES', 'AV_ENGINE_ERROR'))`
- **Indexes**:
  - `candidate_documents_pkey` (`id` PRIMARY KEY)
  - `candidate_documents_storage_key_key` (`storage_key` UNIQUE)
  - `candidate_documents_candidate_id_idx` (`candidate_id`)
  - `candidate_documents_application_id_idx` (`application_id`)
  - `candidate_documents_claim_idx` (`scan_status`, `next_retry_at`, `lease_expires_at`, `created_at`)
  - `candidate_documents_lease_token_idx` (`lease_token`)

---

### 5.6 Tabel `application_stage_histories`

_Tujuan_: Menyimpan catatan audit append-only yang tidak dapat diubah (_immutable audit trail_) untuk setiap mutasi tahapan seleksi.

| Kolom            | PostgreSQL Type  | Prisma Type  | Nullable | Default             | Constraints & Rules                                                   |
| ---------------- | ---------------- | ------------ | :------: | ------------------- | --------------------------------------------------------------------- |
| `id`             | `UUID`           | `String @id` |    NO    | `gen_random_uuid()` | Primary Key                                                           |
| `application_id` | `UUID`           | `String`     |    NO    | -                   | FK ke `job_applications(id)` ON DELETE RESTRICT                       |
| `from_status`    | `VARCHAR(30)`    | `String?`    |   YES    | `NULL`              | Status sebelum mutasi (`NULL` saat aplikasi baru dibuat)              |
| `to_status`      | `VARCHAR(30)`    | `String`     |    NO    | -                   | Status sesudah mutasi                                                 |
| `changed_by_id`  | `UUID`           | `String?`    |   YES    | `NULL`              | FK ke `users(id)` ON DELETE RESTRICT (`NULL` jika dari submit publik) |
| `reason`         | `TEXT`           | `String?`    |   YES    | `NULL`              | Catatan/justifikasi mutasi tahapan seleksi                            |
| `created_at`     | `TIMESTAMPTZ(6)` | `DateTime`   |    NO    | `CURRENT_TIMESTAMP` | Waktu pencatatan mutasi (immutable)                                   |

- **Check Constraints**:
  - `chk_stage_histories_to_status`: `CHECK ("to_status" IN ('SUBMITTED', 'SCREENING', 'SHORTLISTED', 'INTERVIEW', 'OFFER', 'REJECTED', 'WITHDRAWN', 'HIRED'))`
  - `chk_stage_histories_from_status`: `CHECK ("from_status" IS NULL OR "from_status" IN ('SUBMITTED', 'SCREENING', 'SHORTLISTED', 'INTERVIEW', 'OFFER', 'REJECTED', 'WITHDRAWN', 'HIRED'))`
- **Indexes**: `stage_histories_pkey`, `stage_histories_application_id_idx`, `stage_histories_created_at_idx`.

---

### 5.7 Tabel `interviews`

_Tujuan_: Menyimpan sesi wawancara pelamar untuk aplikasi tertentu.

| Kolom             | PostgreSQL Type  | Prisma Type  | Nullable | Default             | Constraints & Rules                                    |
| ----------------- | ---------------- | ------------ | :------: | ------------------- | ------------------------------------------------------ |
| `id`              | `UUID`           | `String @id` |    NO    | `gen_random_uuid()` | Primary Key                                            |
| `application_id`  | `UUID`           | `String`     |    NO    | -                   | FK ke `job_applications(id)` ON DELETE RESTRICT        |
| `scheduled_by_id` | `UUID`           | `String`     |    NO    | -                   | FK ke `users(id)` ON DELETE RESTRICT (staf scheduler)  |
| `title`           | `VARCHAR(255)`   | `String`     |    NO    | -                   | Judul sesi interview (e.g. "User Technical Interview") |
| `round`           | `INTEGER`        | `Int`        |    NO    | `1`                 | Putaran wawancara (skala >= 1)                         |
| `starts_at`       | `TIMESTAMPTZ(6)` | `DateTime`   |    NO    | -                   | Waktu mulai sesi                                       |
| `ends_at`         | `TIMESTAMPTZ(6)` | `DateTime`   |    NO    | -                   | Waktu berakhir sesi                                    |
| `location_or_url` | `VARCHAR(500)`   | `String?`    |   YES    | `NULL`              | Lokasi fisik atau tautan video meeting online          |
| `status`          | `VARCHAR(30)`    | `String`     |    NO    | `'SCHEDULED'`       | Status sesi wawancara                                  |
| `notes`           | `TEXT`           | `String?`    |   YES    | `NULL`              | Catatan briefing atau instruksi interview              |
| `created_at`      | `TIMESTAMPTZ(6)` | `DateTime`   |    NO    | `CURRENT_TIMESTAMP` | Timestamp pembuatan                                    |
| `updated_at`      | `TIMESTAMPTZ(6)` | `DateTime`   |    NO    | -                   | Timestamp pembaruan                                    |

- **Check Constraints**:
  - `chk_interviews_time_range`: `CHECK ("ends_at" > "starts_at")`
  - `chk_interviews_status`: `CHECK ("status" IN ('SCHEDULED', 'COMPLETED', 'CANCELLED', 'RESCHEDULED'))`
  - `chk_interviews_round`: `CHECK ("round" >= 1)`
- **Indexes**: `interviews_pkey`, `interviews_application_id_idx`, `interviews_starts_at_idx`, `interviews_status_idx`.

---

### 5.8 Tabel `interview_feedback`

_Tujuan_: Menyimpan formulir evaluasi, penilaian terstruktur, dan rekomendasi hasil wawancara dari setiap interviewer.

| Kolom            | PostgreSQL Type  | Prisma Type  | Nullable | Default             | Constraints & Rules                                     |
| ---------------- | ---------------- | ------------ | :------: | ------------------- | ------------------------------------------------------- |
| `id`             | `UUID`           | `String @id` |    NO    | `gen_random_uuid()` | Primary Key                                             |
| `interview_id`   | `UUID`           | `String`     |    NO    | -                   | FK ke `interviews(id)` ON DELETE RESTRICT               |
| `interviewer_id` | `UUID`           | `String`     |    NO    | -                   | FK ke `users(id)` ON DELETE RESTRICT (staf pewawancara) |
| `rating`         | `INTEGER`        | `Int`        |    NO    | -                   | Skor keseluruhan (Skala 1 - 5)                          |
| `recommendation` | `VARCHAR(50)`    | `String`     |    NO    | -                   | Rekomendasi seleksi                                     |
| `strengths`      | `TEXT`           | `String?`    |   YES    | `NULL`              | Kelebihan kandidat                                      |
| `weaknesses`     | `TEXT`           | `String?`    |   YES    | `NULL`              | Area perbaikan/kekurangan kandidat                      |
| `comments`       | `TEXT`           | `String?`    |   YES    | `NULL`              | Ulasan komprehensif pewawancara                         |
| `submitted_at`   | `TIMESTAMPTZ(6)` | `DateTime`   |    NO    | `CURRENT_TIMESTAMP` | Waktu evaluasi difinalisasi                             |
| `created_at`     | `TIMESTAMPTZ(6)` | `DateTime`   |    NO    | `CURRENT_TIMESTAMP` | Timestamp pembuatan                                     |
| `updated_at`     | `TIMESTAMPTZ(6)` | `DateTime`   |    NO    | -                   | Timestamp pembaruan                                     |

- **Composite Unique Constraint**:
  - `interview_feedback_interview_interviewer_key`: `UNIQUE ("interview_id", "interviewer_id")`
- **Check Constraints**:
  - `chk_interview_feedback_rating`: `CHECK ("rating" >= 1 AND "rating" <= 5)`
  - `chk_interview_feedback_recommendation`: `CHECK ("recommendation" IN ('STRONG_HIRE', 'HIRE', 'NO_HIRE', 'STRONG_NO_HIRE'))`
- **Indexes**: `interview_feedback_pkey`, `interview_feedback_interview_interviewer_key` (UNIQUE), `interview_feedback_interview_id_idx`, `interview_feedback_interviewer_id_idx`.

---

## 6. Final Relationship & Cardinality

### Matriks Relasi Antar-Entitas:

| Entitas Asal         | Entitas Tujuan                |    Kardinalitas    | Foreign Key                                          | Kebijakan ON DELETE | Alasan Kebijakan & Perlindungan                                                                                       |
| -------------------- | ----------------------------- | :----------------: | ---------------------------------------------------- | :-----------------: | --------------------------------------------------------------------------------------------------------------------- |
| `departments`        | `job_vacancies`               |      `1 : N`       | `job_vacancies.department_id`                        |    **RESTRICT**     | Mencegah penghapusan departemen yang masih memiliki lowongan                                                          |
| `users`              | `job_vacancies`               |      `1 : N`       | `job_vacancies.created_by_id`                        |    **RESTRICT**     | Menjaga rekam jejak staf pembuat lowongan                                                                             |
| `candidate_profiles` | `job_applications`            |      `1 : N`       | `job_applications.candidate_id`                      |    **RESTRICT**     | Menjaga riwayat lamaran dan keabsahan partial unique index                                                            |
| `job_vacancies`      | `job_applications`            |      `1 : N`       | `job_applications.vacancy_id`                        |    **RESTRICT**     | Lowongan yang memiliki pelamar tidak boleh dihapus fisik                                                              |
| `users`              | `job_applications`            |      `1 : N`       | `job_applications.assigned_recruiter_id`             |    **SET NULL**     | Jika akun recruiter PIC dinonaktifkan/dihapus, lamaran tetap bertahan                                                 |
| `candidate_profiles` | `candidate_documents`         |      `1 : N`       | `candidate_documents.candidate_id`                   |    **RESTRICT**     | Dokumen kandidat tidak boleh terhapus secara cascade                                                                  |
| `job_applications`   | `candidate_documents`         |      `1 : N`       | `candidate_documents.(application_id, candidate_id)` |    **RESTRICT**     | Menjamin integritas kepemilikan dokumen tidak tertukar                                                                |
| `job_applications`   | `application_stage_histories` |      `1 : N`       | `application_stage_histories.application_id`         |    **RESTRICT**     | Jejak audit tahapan seleksi wajib dipertahankan permanen                                                              |
| `users`              | `application_stage_histories` |      `1 : N`       | `application_stage_histories.changed_by_id`          |    **RESTRICT**     | Staf pengubah status seleksi wajib tercatat permanen                                                                  |
| `job_applications`   | `interviews`                  |      `1 : N`       | `interviews.application_id`                          |    **RESTRICT**     | Riwayat sesi wawancara wajib dipertahankan                                                                            |
| `users`              | `interviews`                  |      `1 : N`       | `interviews.scheduled_by_id`                         |    **RESTRICT**     | Staf pengatur jadwal wawancara wajib tercatat permanen                                                                |
| `interviews`         | `interview_feedback`          |      `1 : N`       | `interview_feedback.interview_id`                    |    **RESTRICT**     | Arsip penilaian wawancara tidak boleh terhapus                                                                        |
| `users`              | `interview_feedback`          |      `1 : N`       | `interview_feedback.interviewer_id`                  |    **RESTRICT**     | Identitas penilai wawancara wajib tercatat permanen                                                                   |
| `users`              | `candidate_profiles`          | `1 : 1` (Opsional) | `candidate_profiles.user_id`                         |    **SET NULL**     | Tautan akun portal kandidat masa depan (_Post-MVP_) via Unique Index standar (mengizinkan banyak baris bernilai NULL) |

---

## 7. Mermaid ERD

```mermaid
erDiagram
    users ||--o{ user_roles : "has"
    roles ||--o{ user_roles : "assigned"
    roles ||--o{ role_permissions : "granted"
    permissions ||--o{ role_permissions : "mapped"
    menus ||--o{ menu_permissions : "requires"
    permissions ||--o{ menu_permissions : "controls"
    menus ||--o{ menus : "parent_of"

    departments ||--o{ job_vacancies : "categorizes"
    users ||--o{ job_vacancies : "authors"

    candidate_profiles ||--o{ job_applications : "submits"
    job_vacancies ||--o{ job_applications : "targets"
    users ||--o{ job_applications : "manages"

    candidate_profiles ||--o{ candidate_documents : "owns"
    job_applications ||--o{ candidate_documents : "attaches_verified"

    job_applications ||--o{ application_stage_histories : "audited_by"
    users ||--o{ application_stage_histories : "transitions"

    job_applications ||--o{ interviews : "schedules"
    users ||--o{ interviews : "coordinates"

    interviews ||--o{ interview_feedback : "evaluated_by"
    users ||--o{ interview_feedback : "evaluates"

    users ||--o| candidate_profiles : "linked_post_mvp_optional_1to1"

    departments {
        uuid id PK
        varchar name
        varchar code UK
        boolean is_active
        timestamptz created_at
        timestamptz updated_at
    }

    job_vacancies {
        uuid id PK
        uuid department_id FK
        varchar title
        varchar slug UK
        varchar employment_type
        varchar work_location
        varchar status
        int quota
        timestamptz published_at
        timestamptz closing_at
        uuid created_by_id FK
        timestamptz created_at
        timestamptz updated_at
    }

    candidate_profiles {
        uuid id PK
        uuid user_id FK "nullable unique post-mvp"
        varchar name
        varchar email UK
        varchar phone
        date date_of_birth
        text address
        varchar linkedin_url
        varchar portfolio_url
        text summary
        timestamptz created_at
        timestamptz updated_at
    }

    job_applications {
        uuid id PK
        varchar application_number UK
        uuid vacancy_id FK
        uuid candidate_id FK
        varchar candidate_name_snapshot
        varchar candidate_phone_snapshot
        varchar status
        timestamptz applied_at
        timestamptz current_stage_changed_at
        uuid assigned_recruiter_id FK
        timestamptz privacy_consent_at "no default"
        varchar privacy_policy_version
        timestamptz created_at
        timestamptz updated_at
    }

    candidate_documents {
        uuid id PK
        uuid candidate_id FK
        uuid application_id FK
        varchar document_type
        varchar original_filename
        varchar storage_key UK
        varchar mime_type
        bigint size_bytes
        varchar checksum_sha256
        varchar scan_status
        timestamptz uploaded_at
        timestamptz created_at
        timestamptz updated_at
    }

    application_stage_histories {
        uuid id PK
        uuid application_id FK
        varchar from_status
        varchar to_status
        uuid changed_by_id FK
        text reason
        timestamptz created_at
    }

    interviews {
        uuid id PK
        uuid application_id FK
        uuid scheduled_by_id FK
        varchar title
        int round
        timestamptz starts_at
        timestamptz ends_at
        varchar location_or_url
        varchar status
        text notes
        timestamptz created_at
        timestamptz updated_at
    }

    interview_feedback {
        uuid id PK
        uuid interview_id FK
        uuid interviewer_id FK
        int rating
        varchar recommendation
        text strengths
        text weaknesses
        text comments
        timestamptz submitted_at
        timestamptz created_at
        timestamptz updated_at
    }
```

---

## 8. Constraint & Index Matrix

Matriks komparasi kepatuhan aturan bisnis dengan DDL SQL, deklarasi Prisma Schema, dan validasi layer aplikasi:

| Aturan Bisnis                               | Mekanisme Constraint   | Implementasi SQL DDL                                                                                                                                | Deklarasi Prisma Schema                              | Validasi Application / Domain Layer                   |
| ------------------------------------------- | ---------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------- | ----------------------------------------------------- |
| **Kode Departemen Huruf Besar & Unik**      | Unique & CHECK         | `UNIQUE (code)`, `CHECK (code <> '' AND code = upper(trim(code)))`                                                                                  | `code String @unique`                                | Zod regex `^[A-Z0-9_-]+$`                             |
| **Slug Lowongan Huruf Kecil & Unik**        | Unique & CHECK         | `UNIQUE (slug)`, `CHECK (slug <> '' AND slug = lower(trim(slug)))`                                                                                  | `slug String @unique`                                | Canonical slug generator lib                          |
| **Status Lowongan Valid**                   | CHECK                  | `CHECK (status IN ('DRAFT', 'OPEN', 'PAUSED', 'CLOSED', 'ARCHIVED'))`                                                                               | `status String`                                      | Zod enum validation                                   |
| **Tipe Kerja Lowongan Valid**               | CHECK                  | `CHECK (employment_type IN ('FULL_TIME', 'PART_TIME', 'CONTRACT', 'INTERNSHIP'))`                                                                   | `employmentType String`                              | Zod enum validation                                   |
| **Tanggal Lowongan Konsisten**              | CHECK                  | `CHECK (closing_at IS NULL OR published_at IS NULL OR closing_at > published_at)`                                                                   | Custom SQL Migration                                 | Domain entity invariant                               |
| **Kuota Lowongan Positif**                  | CHECK                  | `CHECK (quota IS NULL OR quota > 0)`                                                                                                                | `quota Int?`                                         | Zod `@Min(1)`                                         |
| **Email Kandidat Unik & Normal**            | Unique & CHECK         | `UNIQUE (email)`, `CHECK (email <> '' AND email = lower(trim(email)))`                                                                              | `email String @unique`                               | `email.trim().toLowerCase()`                          |
| **Nama Kandidat Tidak Kosong**              | CHECK                  | `CHECK (name <> '' AND name = trim(name))`                                                                                                          | `name String`                                        | DTO `@IsNotEmpty()`                                   |
| **User ID Opsional 1:1**                    | Unique Index Standar   | `CREATE UNIQUE INDEX candidate_profiles_user_id_key ON candidate_profiles(user_id)`                                                                 | `userId String? @unique`                             | Service mapping 1:1 opsional                          |
| **Status Lamaran Valid**                    | CHECK                  | `CHECK (status IN ('SUBMITTED', 'SCREENING', 'SHORTLISTED', 'INTERVIEW', 'OFFER', 'REJECTED', 'WITHDRAWN', 'HIRED'))`                               | `status String`                                      | Domain state transition validator                     |
| **Versi Kebijakan Privasi Tidak Kosong**    | CHECK                  | `CHECK (privacy_policy_version <> '' AND privacy_policy_version = trim(privacy_policy_version))`                                                    | `privacyPolicyVersion String`                        | DTO `@IsNotEmpty()`                                   |
| **Snapshot Nama Pelamar Wajib**             | CHECK                  | `CHECK (candidate_name_snapshot <> '' AND candidate_name_snapshot = trim(candidate_name_snapshot))`                                                 | `candidateNameSnapshot String`                       | DTO `@IsNotEmpty()`                                   |
| **Re-Application Policy (Status Aktif)**    | Partial Unique Index   | `CREATE UNIQUE INDEX uq_active_application_per_candidate_vacancy ON job_applications (candidate_id, vacancy_id) WHERE status IN ('SUBMITTED', ...)` | Custom SQL Migration                                 | Evaluasi query status aktif -> `409 Conflict`         |
| **Re-Application Policy (Status Terminal)** | Domain / Advisory Lock | Status terminal (`WITHDRAWN`, `HIRED`) dievaluasi via advisory lock                                                                                 | N/A                                                  | Evaluasi histori deterministik -> `422 Unprocessable` |
| **Integritas Dokumen ke Lamaran**           | Composite Foreign Key  | `FOREIGN KEY (application_id, candidate_id) REFERENCES job_applications(id, candidate_id) ON DELETE RESTRICT`                                       | Custom SQL Migration + `@@unique([id, candidateId])` | Use case ownership check                              |
| **Batas Ukuran Dokumen (1 B s.d. 5 MB)**    | CHECK                  | `CHECK (size_bytes > 0 AND size_bytes <= 5242880)`                                                                                                  | `sizeBytes BigInt`                                   | Multer limit (5MB)                                    |
| **Tipe Dokumen Valid**                      | CHECK                  | `CHECK (document_type IN ('CV', 'COVER_LETTER', 'PORTFOLIO', 'CERTIFICATE', 'TRANSCRIPT', 'OTHER'))`                                                | `documentType String`                                | Zod enum validation                                   |
| **Status Scan Dokumen Valid**               | CHECK                  | `CHECK (scan_status IN ('PENDING', 'SCANNING', 'CLEAN', 'INFECTED', 'FAILED'))`                                                                     | `scanStatus String`                                  | Zod enum validation                                   |
| **Status Tahapan Histori Valid**            | CHECK                  | `CHECK (to_status IN (...)) AND CHECK (from_status IS NULL OR from_status IN (...))`                                                                | Custom SQL Migration                                 | Domain stage machine                                  |
| **Jadwal Wawancara Konsisten**              | CHECK                  | `CHECK (ends_at > starts_at)`                                                                                                                       | Custom SQL Migration                                 | DTO validator `endsAt > startsAt`                     |
| **Status Wawancara Valid**                  | CHECK                  | `CHECK (status IN ('SCHEDULED', 'COMPLETED', 'CANCELLED', 'RESCHEDULED'))`                                                                          | `status String`                                      | Zod enum validation                                   |
| **Putaran Wawancara Valid**                 | CHECK                  | `CHECK (round >= 1)`                                                                                                                                | `round Int`                                          | DTO `@Min(1)`                                         |
| **Rating Interview 1 s.d. 5**               | CHECK                  | `CHECK (rating >= 1 AND rating <= 5)`                                                                                                               | `rating Int`                                         | DTO `@Min(1) @Max(5)`                                 |
| **Rekomendasi Interview Valid**             | CHECK                  | `CHECK (recommendation IN ('STRONG_HIRE', 'HIRE', 'NO_HIRE', 'STRONG_NO_HIRE'))`                                                                    | `recommendation String`                              | Zod enum validation                                   |
| **Satu Feedback per Interviewer**           | Composite Unique       | `UNIQUE (interview_id, interviewer_id)`                                                                                                             | `@@unique([interviewId, interviewerId])`             | Use case idempotency                                  |
| **Persetujuan Privasi Wajib (UU PDP)**      | NOT NULL (No Default)  | `privacy_consent_at TIMESTAMPTZ NOT NULL`                                                                                                           | `privacyConsentAt DateTime`                          | Verifikasi server boolean `consent === true`          |

---

## 9. Candidate Identity & Re-Application Strategy

### 9.1 Kebijakan Pembaruan Identitas & Pencegahan Side Effect

1. **Pemanfaatan Profil Induk Tunggal**:
   - Sistem melakukan pencarian berdasarkan email kanonik (`email = lower(trim(input.email))`).
   - Sistem **wajib** menggunakan kembali record `candidate_profiles` yang sudah ada (`candidate_id` yang sama). Dilarang membuat baris baru pada `candidate_profiles`.
2. **Pencegahan Mutasi Tanpa Dasar (Zero Side Effect on Failed Application)**:
   - Data kandidat tidak boleh diubah jika validasi lowongan gagal atau jika kandidat melanggar kebijakan _re-application_.
   - Oleh karena itu, mutasi profil kandidat (`update` kontak atau `create` profil baru) ditempatkan **di dalam transaksi database PostgreSQL yang sama** dengan `job_applications`.
   - Jika transaksi dibatalkan atau pengajuan ditolak (misal: kuota habis, lowongan tertutup, atau terdapat lamaran aktif), maka profil kandidat tidak mengalami mutasi data sedikit pun (_atomically rolled back_).
3. **Snapshot Lamaran untuk Kepastian Histori (Application Snapshot)**:
   - Tabel `job_applications` menyimpan `candidate_name_snapshot` dan `candidate_phone_snapshot` pada saat pengajuan disetujui masuk.
   - Dengan demikian, jika di masa depan kandidat melamar posisi lain dengan nomor telepon baru, berkas lamaran pertama **tetap menampilkan nama dan kontak asli** yang dicantumkan saat melamar lowongan pertama.

### 9.2 Penanganan Pendaftaran Konkuren & Serialisasi Re-Application

1. **Serialisasi Evaluasi Re-Application (Transaction-Level Advisory Lock)**:
   - Partial unique index `uq_active_application_per_candidate_vacancy` menjamin secara fisik pada level database PostgreSQL bahwa tidak ada dua lamaran aktif bersamaan untuk pasangan kandidat dan lowongan yang sama.
   - Namun, partial unique index saja tidak dapat mencegah kondisi balapan (_race condition_) ketika dua request konkuren membaca riwayat lamaran lama (misal: lamaran sebelumnya berstatus `REJECTED`), atau ketika staf recruiter sedang memutasi status lamaran kandidat (misal transisi ke status terminal `REJECTED`, `WITHDRAWN`, atau `HIRED`) tepat pada saat kandidat mengajukan lamaran baru. Dalam skenario tersebut, dua transaksi paralel dapat membaca status usang (_stale read_) dan keliru menganggap kandidat _eligible_.
   - Untuk menserialisasi evaluasi kelayakan secara deterministik, sistem memperoleh **PostgreSQL Transaction-Level Advisory Lock** per pasangan `(candidate_id, vacancy_id)` sebelum kueri status lamaran terakhir dieksekusi.
   - **Mekanisme Kanonikal Derivasi Kunci Lock (Canonical Lock-Key Derivation)**:  
     Seluruh alur aplikasi (baik submission publik maupun mutasi status staf recruiter) **wajib menggunakan satu mekanisme kanonikal derivasi kunci yang sama**:
     ```sql
     SELECT pg_advisory_xact_lock(hashtext(candidate_id::text), hashtext(vacancy_id::text));
     ```
     Fungsi PostgreSQL `pg_advisory_xact_lock(int, int)` menerima dua argumen bertipe signed `int32`. Derivasi kanonikal memetakan ID kandidat ke argumen integer pertama dan ID lowongan ke argumen integer kedua.
   - **Realitas Hash Collision & Penanganannya**:  
     Mekanisme ini **bukan collision-free**. Fungsi `hashtext()` menghasilkan integer 32-bit bertanda yang secara matematis memiliki kemungkinan tabrakan (_hash collision_) sesuai prinsip _pigeonhole_ dan _birthday problem_.  
     Namun, tabrakan hash pada advisory lock **hanya dapat menyebabkan serialisasi tambahan yang tidak perlu** (_unnecessary extra serialization / temporary queueing_) antara pasangan kandidat-lowongan yang tidak terkait yang secara kebetulan menghasilkan nilai hash yang identik. Hash collision **tidak dapat merusak atau mengorup data**. Integritas data terhadap duplikasi lamaran aktif tetap dijamin 100% oleh Partial Unique Index `uq_active_application_per_candidate_vacancy` di level fisik PostgreSQL.
   - **Simetri Penguncian dengan Mutasi Recruiter**:  
     Staf recruiter yang melakukan mutasi status lamaran yang memengaruhi kelayakan pendaftaran ulang (khususnya transisi ke status terminal `REJECTED`, `WITHDRAWN`, `HIRED` maupun pembatalan status) **wajib mengambil advisory lock kanonikal yang sama** untuk pasangan `(candidate_id, vacancy_id)`. Lock harus diperoleh **sebelum membaca status aplikasi sebelumnya dan sebelum melakukan perubahan status**. Kunci otomatis dilepaskan saat transaksi melakukan `COMMIT` atau `ROLLBACK`.
   - **Ketepatan Prisma Client API (`$queryRaw` vs `$executeRaw`)**:  
     Karena pemanggilan `SELECT pg_advisory_xact_lock(...)` merupakan statement SQL `SELECT` yang mengembalikan record/row ke klien, penggunaan Prisma Client API wajib menggunakan `$queryRaw`:
     ```typescript
     await tx.$queryRaw`
       SELECT pg_advisory_xact_lock(
         hashtext(${candidate.id}::text),
         hashtext(${dto.vacancyId}::text)
       );
     `;
     ```
     Menggunakan `$executeRaw` tanpa validasi adalah keliru karena API tersebut dirancang untuk operasi DML (`INSERT`/`UPDATE`/`DELETE`) yang mengembalikan jumlah baris yang terpengaruh (_affected row count_), bukan statement yang mengembalikan result set.

2. **Urutan Operasi & Pengendalian Risiko Deadlock**:  
   Deadlock dapat terjadi jika transaksi konkuren mengakses dan mengunci sumber daya dalam urutan yang berlawanan. Dokumen mengakui secara realistis bahwa **resolusi identitas pelamar harus dilakukan terlebih dahulu untuk memperoleh `candidate_id` sebelum advisory lock dapat dihitung**.  
   Untuk mengendalikan risiko deadlock, seluruh proses transaksi dalam sistem diwajibkan mematuhi **protokol urutan penguncian 6 tahap terstandar**:
   - **Tahap 1: Resolusi Identitas**:  
     Pencarian atau pembuatan `candidate_profiles` via email ternormalisasi di dalam transaksi untuk memperoleh `candidate_id`.
   - **Tahap 2: Canonical Advisory Lock**:  
     Dapatkan advisory lock transaksi pada pasangan kandidat-lowongan:  
     `SELECT pg_advisory_xact_lock(hashtext(candidate_id::text), hashtext(vacancy_id::text));`
   - **Tahap 3: Vacancy Row Lock**:
     - Alur Publik (Candidate Submission): `SELECT id, status, published_at, closing_at FROM job_vacancies WHERE id = $1 FOR SHARE;` (shared lock, non-blocking antar-pelamar).
     - Alur Internal (Recruiter Update/Close Vacancy): `SELECT id, status FROM job_vacancies WHERE id = $1 FOR UPDATE;` (exclusive lock).
   - **Tahap 4: Validasi Ulang Lowongan**:  
     Evaluasi ulang 4 syarat wajib: `status = 'OPEN'`, `published_at IS NOT NULL`, `published_at <= NOW()`, dan `closing_at IS NULL OR closing_at > NOW()`.
   - **Tahap 5: Kueri Status Lamaran Terakhir Deterministik**:  
     Kueri lamaran terakhir kandidat pada posisi ini:  
     `ORDER BY applied_at DESC, created_at DESC, id DESC LIMIT 1`. Evaluasi kelayakan status.
   - **Tahap 6: Eksekusi Mutasi Relasional**:  
     Pembaruan kontak profil kandidat (hanya jika lolos), insert `job_applications`, insert `application_stage_histories`, dan insert metadata `candidate_documents`.

   **Protokol Simetris untuk Recruiter Status Mutation**:  
   Staf recruiter yang memutasi status lamaran yang memengaruhi kelayakan pendaftaran ulang (transisi ke status terminal `REJECTED`, `WITHDRAWN`, `HIRED`) diwajibkan mengikuti protokol penguncian yang simetris:
   1. Identifikasi `candidate_id` dan `vacancy_id` dari baris `job_applications` yang dituju.
   2. Ambil Canonical Advisory Lock `(candidate_id, vacancy_id)` terlebih dahulu.
   3. Ambil Row Lock `FOR UPDATE` pada baris aplikasi/lowongan terkait.
   4. Evaluasi keabsahan transisi status terhadap riwayat tahapan.
   5. Eksekusi `UPDATE job_applications SET status = :newStatus` dan `INSERT INTO application_stage_histories`.  
      Dengan mendisiplinkan urutan pengambilan lock dari (1) Resolve ID -> (2) Advisory Lock -> (3) Row Lock -> (4) DML di seluruh alur sistem, siklus saling tunggu sirkular (_circular wait_) dapat dicegah secara sistematis.

3. **Keunikan Email Kandidat (`candidate_profiles_email_key`)**:
   - Jika dua transaksi bersamaan mencoba melakukan insert pada email baru yang sama, salah satu akan berhasil dan yang lain akan mengalami Prisma `P2002` pada target `candidate_profiles_email_key`.
   - Transaksi yang gagal di-rollback penuh oleh PostgreSQL. Use Case menangkap error `P2002` khusus target email tersebut, lalu melakukan retry di luar transaksi gagal dalam _bounded retry loop_ (maksimal 3 kali).

---

## 10. Document Ownership & Storage Strategy

### 10.1 Pencegahan Anomali Cross-Candidate Dokumen

Untuk mencegah bug di mana dokumen milik Pelamar A tidak sengaja tertaut ke berkas lamaran milik Pelamar B:

1. `job_applications` mendefinisikan composite unique constraint:
   ```sql
   ALTER TABLE "job_applications" ADD CONSTRAINT "job_applications_id_candidate_key" UNIQUE ("id", "candidate_id");
   ```
2. `candidate_documents` mengikat kunci komposit tersebut:
   ```sql
   ALTER TABLE "candidate_documents" ADD CONSTRAINT "candidate_documents_application_candidate_fkey"
   FOREIGN KEY ("application_id", "candidate_id") REFERENCES "job_applications"("id", "candidate_id")
   ON DELETE RESTRICT ON UPDATE CASCADE;
   ```
3. **Kepatuhan Standar SQL MATCH SIMPLE**:
   Jika `application_id` bernilai `NULL` (misalnya CV umum yang diunggah pelamar mandiri), integritas tetap terjaga via FK tunggal `candidate_id`. Namun apabila `application_id` diisi, pasangan `(application_id, candidate_id)` wajib cocok 100%.

### 10.2 MVP File Storage: Private Local Filesystem & Future Object Storage Roadmap

Sesuai keputusan arsitektur resmi RMS:

#### A. Arsitektur MVP (Private Local Filesystem Storage)

Sesuai keputusan resmi proyek:

- **Lokasi Penyimpanan Resmi (Di Luar Source Code & Deployment Root)**:
  - **Local Development (Windows)**:
    ```env
    FILE_STORAGE_DRIVER=local
    FILE_STORAGE_ROOT=D:/mso-storage/private
    ```
  - **Production (Linux VPS)**:
    ```env
    FILE_STORAGE_DRIVER=local
    FILE_STORAGE_ROOT=/var/lib/recruitment-management/storage/private
    ```
- **Isolasi Penuh dari Web Root**: Seluruh berkas fisik disimpan secara privat di luar web root publik (misal di luar direktori web server Nginx / Apache / frontend). Berkas **sama sekali tidak memiliki URL publik statis**.
- **Akses Terproteksi (Authorized Streaming Controller)**: Pengguna internal (HR, recruiter, interviewer) hanya dapat mengunduh atau melihat dokumen melalui endpoint aplikasi backend terproteksi (`GET /api/v1/recruitment/applications/:appId/documents/:docId/download`) yang menerapkan validasi JWT authentication dan RBAC authorization guard sebelum mengalirkan data (_file streaming_).
- **Format dan Batas Ukuran**:
  - Ekstensi: `.pdf`, `.docx`.
  - MIME type: `application/pdf`, `application/vnd.openxmlformats-officedocument.wordprocessingml.document`.
  - Ukuran maksimal CV: 5 MB (`5242880` bytes), ditegakkan oleh Multer filter di layer API dan PostgreSQL CHECK constraint `chk_candidate_documents_size`.
- **Database Non-Binary**: Database PostgreSQL **hanya menyimpan relative `storage_key`** (e.g. `quarantine/<uuid>.tmp` atau `documents/2026/11/<id>/attempt-<uuid>.pdf`), bukan absolute path sistem operasi dan bukan URL publik. Tidak ada binary BLOB di dalam database.
- **Strategi Backup Terpisah**: Direktori penyimpanan fisik lokal dibackup secara terpisah (misalnya menggunakan rsync atau storage snapshot harian) dengan prosedur pemulihan (_restore_) yang disinkronkan dengan dump PostgreSQL.

#### B. Future Enhancement Roadmap (Object Storage Abstraction)

- **Desain Bebas Vendor (Clean Architecture)**: Application Layer dan Domain Logic **tidak boleh bergantung langsung** pada API filesystem (`fs/promises`) maupun SDK cloud vendor (AWS S3, MinIO, GCP Cloud Storage).
- **Abstraksi Infrastructure Layer**:
  ```typescript
  export interface FileStorageService {
    saveToQuarantine(
      file: Express.Multer.File,
    ): Promise<QuarantineUploadResult>;
    deleteQuarantineFile(tempPath: string): Promise<void>;
    moveToPermanent(tempPath: string, permanentKey: string): Promise<void>;
    fileExists(storageKey: string): Promise<boolean>;
    calculateChecksum(storageKey: string): Promise<string>;
    getFileStream(storageKey: string): Promise<Readable>;
    deleteFile(storageKey: string): Promise<void>;
  }
  ```
- **Implementasi Awal**: Menggunakan `LocalStorageAdapter` yang mengimplementasikan interface di atas untuk membaca/menulis ke local disk VPS sesuai konfigurasi `FILE_STORAGE_ROOT`.
- **Migrasi Masa Depan**: Ketika sistem siap beralih ke Object Storage (Post-MVP), tim pengembang cukup menambahkan `S3StorageAdapter` yang mengimplementasikan interface yang sama tanpa perlu mengubah logika bisnis pada use case atau merusak foreign key dan metadata dokumen di database.

#### C. Alur Karantina, Staging, dan Penanganan Orphan File

1. **Temporary Quarantine Staging**: Berkas yang diunggah melalui formulir publik disimpan terlebih dahulu ke subdirektori karantina privat (`quarantine/<uuid>.tmp` relatif terhadap `FILE_STORAGE_ROOT`). Status dokumen pada database tercatat `scan_status = 'PENDING'` dengan kunci `storage_key` persis.
2. **Kompensasi Kegagalan (Cleanup on Rollback)**: Jika transaksi database PostgreSQL gagal (misal: validasi re-application gagal atau partial index konflik), use case secara proaktif mengeksekusi kompensasi pembersihan dengan menghapus berkas sementara dari disk karantina.
3. **Keterbatasan Atomisitas Database vs Filesystem & Evaluasi Upload Reservation**:
   Operasi database relasional (PostgreSQL) dan operasi sistem berkas (OS Filesystem) adalah **dua storage engine independen** yang tidak dapat dibungkus dalam satu transaksi ACID terdistribusi. Kondisi balapan (_race condition_) tetap berpotensi terjadi ketika berkas fisik sudah ditulis ke disk tetapi transaksi database belum sempat di-commit (misal: web request lambat, I/O backlog, atau proses crash).

   _Evaluasi Mekanisme Upload Reservation / Staging Record_:
   - **Konsep Reservation**: Sebelum stream berkas ditulis ke disk, sistem membuat record reservasi sementara di database (misal status `RESERVED` dengan `expires_at = NOW() + INTERVAL '15 minutes'`). Setelah transaksi pendaftaran berhasil, record diubah menjadi `PENDING` dan diikat ke `job_applications`. Jika transaksi gagal/crash, record reservasi kedaluwarsa dan menjadi penanda eksplisit bagi reaper.
   - **Keputusan Arsitektur MVP**: Upload reservation **tidak digunakan pada MVP** untuk menjaga kesederhanaan skema, menghindari overhead latensi HTTP round-trip ekstra sebelum upload berkas, dan meniadakan beban pembersihan tabel reservasi transien.
   - **Keterbatasan & Protokol Keselamatan Tanpa Reservation**:
     - **Evaluasi Realistis OS File Lock pada Linux VPS**: Pada sistem operasi berbasis POSIX/Linux, mekanisme penguncian berkas (`flock`, `fcntl`) secara _default_ bersifat **advisory** (sukarela), bukan _mandatory_. Alur upload HTTP standar (seperti stream Multer / `fs.createWriteStream`) **tidak melakukan penguncian kernel mandatory**. Oleh karena itu, reaper proses terpisah **tidak dapat mengasumsikan bahwa berkas yang sedang aktif ditulis otomatis memiliki OS lock yang dapat dideteksi**. Pengecekan via `lsof` atau `/proc/*/fd` bersifat _racy_, berat secara komputasi, dan tidak dapat mendeteksi proses pada arsitektur multi-container/cluster.
     - **Evaluasi Realistis mtime**: Waktu modifikasi berkas (_mtime_) yang tidak berubah hanya membuktikan bahwa penulisan byte fisik ke disk telah terhenti pada saat tertentu. Hal ini **sama sekali tidak membuktikan bahwa transaksi database yang menyertai berkas tersebut sudah selesai atau gagal**. Proses aplikasi bisa saja mengalami jeda garbage collection, antrean thread pool, atau latensi jaringan ke PostgreSQL sebelum sempat mengeksekusi `COMMIT`.
     - **Usia Berkas > 2 Jam + Metadata `null` Bukan Bukti Definitif**: Kombinasi berkas karantina berusia > 2 jam dan kueri exact `storage_key` menghasilkan `null` **belum membuktikan tidak ada request atau transaksi database yang masih berjalan lambat/tertunda dan masih dapat melakukan commit**. Tanpa _upload reservation_, tidak ada penanda eksplisit di database yang mengaitkan berkas transien dengan siklus hidup transaksi.
     - **Konsekuensi Arsitektur Tanpa Reservation**: Karena upload reservation tidak digunakan pada MVP, berkas karantina tanpa record database tidak selalu dapat dibuktikan sebagai orphan yang aman dihapus. Berkas-berkas tersebut **DILARANG DIHAPUS OTOMATIS HANYA BERDASARKAN USIA, MTIME, ATAU KUERI METADATA `NULL`!**
     - **Protokol Unresolved Reconciliation Queue**: Seluruh berkas tanpa metadata yang masih memiliki kemungkinan transaksi tertunda **wajib masuk ke Unresolved Reconciliation Queue** (`storage/quarantine/unresolved_review/` atau audit review log).
     - **Syarat Mutlak Penghapusan Berkas**: Berkas fisik hanya boleh dihapus jika terdapat **bukti tambahan yang menjamin tidak ada proses, request, atau transaksi aktif yang masih dapat melakukan commit terhadap berkas tersebut** (misalnya konfirmasi server web telah di-restart/mati secara definitif, worker proses telah dimatikan, atau verifikasi audit manual oleh administrator sistem). Jika jaminan tersebut tidak tersedia, berkas **wajib dipertahankan untuk rekonsiliasi**, bukan dihapus.
     - **Trade-Off Arsitektural Resmi**: Keputusan MVP memprioritaskan **keselamatan data pelamar (_zero data loss_) secara mutlak di atas otomatisasi pembersihan orphan**. Sistem memilih menanggung overhead peninjauan rekonsiliasi berkas daripada mengambil risiko menghapus resume pelamar sah. Keputusan MVP tanpa upload reservation tetap dipertahankan guna menjaga skema ramping dan meminimalkan latensi formulir publik.
     - _Catatan Keputusan_: Jika di masa depan volume upload sangat masif dan owner memutuskan reservation otomatis wajib diterapkan, konsekuensi skema adalah penambahan tabel `upload_reservations` atau status `RESERVED` sementara pada `candidate_documents` yang membutuhkan revisi skema dan migrasi terpisah.

#### D. Protokol Worker Filesystem Fencing, CAS Finalization & Retry Scheduling (Pilihan 1 DDL Terintegrasi)

Sesuai **Pilihan 1**, seluruh kolom pendukung worker (`lease_owner`, `lease_token`, `lease_expires_at`, `retry_count`, `next_retry_at`, `failure_code`) dan indeks `candidate_documents_claim_idx` **telah dimasukkan langsung ke dalam DDL resmi Phase 1.2-C**.

Untuk mencegah _stale worker_ menimpa berkas milik worker yang lebih baru pada sistem berkas (_filesystem race condition_), worker aktivasi berkas wajib mengikuti protokol konkret berikut:

##### Urutan Proses Konkret Worker Lifecycle:

1. **Langkah 1: Atomic Claim dengan Concurrency Control (`FOR UPDATE SKIP LOCKED`)**:  
   Worker mengklaim dokumen yang siap diproses secara atomik. Klausa `SKIP LOCKED` menghindari antrean/menunggu lock pada baris yang sedang diproses oleh worker lain (namun contention tingkat database seperti I/O WAL, buffer pool, dan page latching tetap dimitigasi via indeks komposit `candidate_documents_claim_idx`):

   ```sql
   WITH claimable_doc AS (
     SELECT id
     FROM candidate_documents
     WHERE (
       -- Dokumen PENDING baru atau PENDING hasil retry yang telah jatuh tempo
       scan_status = 'PENDING'
       AND (next_retry_at IS NULL OR next_retry_at <= CURRENT_TIMESTAMP)
     ) OR (
       -- Dokumen SCANNING yang sewanya telah kedaluwarsa (Lease Takeover aman)
       scan_status = 'SCANNING'
       AND lease_expires_at < CURRENT_TIMESTAMP
     )
     ORDER BY created_at ASC
     LIMIT 1
     FOR UPDATE SKIP LOCKED
   )
   UPDATE candidate_documents cd
   SET scan_status = 'SCANNING',
       lease_owner = :workerInstanceId,
       lease_token = gen_random_uuid(),
       lease_expires_at = CURRENT_TIMESTAMP + INTERVAL '10 MINUTES',
       updated_at = CURRENT_TIMESTAMP
   FROM claimable_doc
   WHERE cd.id = claimable_doc.id
   RETURNING cd.*;
   ```

   - Setiap attempt memiliki identitas unik: `lease_token` (UUID) yang di-generate segar pada setiap klaim.
   - Jika `0 rows returned`, worker melewati dokumen dan beralih ke tugas lain.

2. **Langkah 2: Scan & Validasi (dengan Heartbeat Lease Renewal untuk Scan Lama)**:  
   Worker membaca berkas karantina dan menjalankan pemindaian antivirus (ClamAV / scanner daemon).  
   Jika pemindaian berkas berukuran besar memakan waktu mendekati batas sewa, worker secara berkala mengeksekusi perpanjangan sewa (_heartbeat / lease renewal_):

   ```sql
   UPDATE candidate_documents
   SET lease_expires_at = CURRENT_TIMESTAMP + INTERVAL '5 MINUTES',
       updated_at = CURRENT_TIMESTAMP
   WHERE id = :documentId
     AND lease_token = :workerLeaseToken
     AND lease_expires_at > CURRENT_TIMESTAMP;
   ```

   Jika pembaruan heartbeat mengembalikan `0 rows affected`, worker menyadari bahwa sewanya telah habis dan dokumen telah diambil alih oleh worker lain; worker wajib **segera membatalkan proses lokal** (_abort_) tanpa menyentuh filesystem permanen.

3. **Langkah 3: Tulis ke Path Percobaan Unik dan Imutabel (Bukan Shared Destination)**:  
   Worker **dilarang keras menulis langsung ke path bersama yang deterministik** yang dapat ditimpa oleh attempt lain.  
   Setiap attempt menulis hasil berkas bersih ke **path unik dan imutabel** berbasis `lease_token`:  
   `documents/<year>/<month>/<doc_id>/attempt-<lease_token>.<ext>` (relatif terhadap `FILE_STORAGE_ROOT`).  
   Dengan demikian, Attempt 1 dan Attempt 2 menulis ke dua berkas fisik yang sama sekali berbeda dan terisolasi di disk.

4. **Langkah 4: Conditional DB Update / Compare-And-Swap (CAS Finalization)**:  
   Setelah berkas berhasil ditulis secara lengkap ke path unik attempt dan checksum SHA-256 dihitung, worker mengeksekusi finalisasi bersyarat:

   ```sql
   UPDATE candidate_documents
   SET scan_status = 'CLEAN',
       storage_key = :attemptStorageKey, -- path unik: documents/2026/11/<id>/attempt-<lease_token>.pdf
       checksum_sha256 = :calculatedSha256,
       lease_owner = NULL,
       lease_token = NULL,
       lease_expires_at = NULL,
       updated_at = CURRENT_TIMESTAMP
   WHERE id = :documentId
     AND lease_token = :workerLeaseToken
     AND lease_expires_at > CURRENT_TIMESTAMP;
   ```

5. **Langkah 5: Percabangan Hasil CAS & Pembersihan Aman**:
   - **Jika CAS Berhasil (1 row affected)**:  
     Worker ini adalah pemenang sah (_winner attempt_). Kunci `storage_key` resmi pada database kini menunjuk ke path unik berkas ini. Worker kemudian menghapus berkas sementara dari karantina (`quarantine/<uuid>.tmp`).
   - **Jika CAS Gagal (0 rows affected)**:  
     Masa sewa worker telah kedaluwarsa atau telah diambil alih oleh worker lain (_fenced out_). Worker lama **dilarang menyentuh database atau menghapus berkas karantina**. Berkas hasil attempt yang baru ditulis di `:attemptStorageKey` dianggap sebagai _orphan attempt file_ dan langsung dihapus oleh worker tersebut. Jika worker crash sebelum menghapus, background reconciliation job akan membersihkannya karena path tersebut tidak pernah menjadi `storage_key` aktif di database.

6. **Integrasi Retry Scheduling (Exponential Backoff + Jitter)**:  
   Untuk kegagalan sementara (_transient failures_, misal socket antivirus sibuk atau I/O timeout):
   - **Formula Backoff**: $\text{delay} = \text{base\_delay} \times 2^{\text{retry\_count}} + \text{jitter}$ (base delay 30s, jitter 0-15s).
   - **Batas Maksimal**: `MAX_RETRIES = 3`.
   - **Kueri Penjadwalan Retry**:
     Jika `retry_count < MAX_RETRIES`:
     ```sql
     UPDATE candidate_documents
     SET scan_status = 'PENDING',
         retry_count = retry_count + 1,
         next_retry_at = CURRENT_TIMESTAMP + (:backoffSeconds || ' seconds')::INTERVAL,
         lease_owner = NULL,
         lease_token = NULL,
         lease_expires_at = NULL,
         updated_at = CURRENT_TIMESTAMP
     WHERE id = :documentId
       AND lease_token = :workerLeaseToken;
     ```
     Dokumen PENDING hasil retry ini hanya dapat diklaim kembali setelah `next_retry_at <= CURRENT_TIMESTAMP`.
   - Jika `retry_count >= MAX_RETRIES`: dokumen ditandai permanen `scan_status = 'FAILED'`, `failure_code = 'EXCEEDED_MAX_RETRIES'`.

7. **Klasifikasi Kegagalan Permanen Mutlak (Dilarang Masuk Retry)**:  
   Kasus-kasus berikut diperlakukan secara mutlak sebagai **Kegagalan Permanen**:
   1. Berkas fisik tidak ditemukan di storage (`FILE_NOT_FOUND`).
   2. Checksum SHA-256 tidak cocok antara metadata yang tersimpan dengan berkas fisik (`CHECKSUM_MISMATCH`).
   3. Berkas korup total / ekstensi atau magic bytes tidak sesuai (`INVALID_PAYLOAD`).
   4. Terdeteksi malware atau virus aktif (`MALWARE_DETECTED`).
   5. Batas retry maksimal terlampaui (`EXCEEDED_MAX_RETRIES`).  
      Penanganan: Langsung ditandai `scan_status = 'FAILED'` (atau `'INFECTED'` jika malware), berkas berbahaya langsung dimusnahkan jika virus, dan **dilarang dijadwalkan ulang untuk retry**.

#### E. Keamanan Quarantine Reaper (Mitigasi Heuristik, Lookup Persis & Pemisahan Aliran)

Reaper background worker bertugas membersihkan berkas tak bertuan (_orphan_) yang tertinggal akibat transaksi web yang terputus di tengah jalan. Protokol keamanan reaper dirancang secara defensif:

1. **Jeda 2 Jam sebagai Mitigasi Heuristik Konservatif**:
   - Jeda 2 jam **bukan jaminan matematis mutlak**, melainkan batas waktu toleransi konservatif yang memberikan jendela waktu aman bagi upload HTTP lambat, transaksi database yang tertunda, atau proses aplikasi yang sedang terjeda.
   - Berkas fisik yang berusia $\le$ 2 jam **dilarang disentuh oleh reaper**.
2. **Pencocokan Kunci Penyimpanan Persis (Exact Storage Key Match)**:  
   Pencocokan substring (`LIKE '%' || ...`) dilarang keras. Reaper mengeksekusi exact query:

   ```sql
   SELECT id, scan_status, created_at FROM candidate_documents
   WHERE storage_key = :exactQuarantineKey;
   ```

   - Berkas yang memiliki referensi database dengan status `PENDING`, `SCANNING`, atau `CLEAN` **DILINDUNGI 100% DAN DILARANG DIHAPUS**.

3. **Penanganan Status Ambigu (Ambiguity Handling)**:  
   Jika status kepemilikan berkas ambigu (misalnya database query mengalami timeout, sistem operasi melaporkan file lock aktif, atau metadata berkas sedang dimodifikasi), reaper **DILARANG MENGHAPUS BERKAS SECARA LANGSUNG**. Berkas tersebut ditandai dan dimasukkan ke antrean rekonsiliasi review (_unresolved reconciliation queue_) untuk ditinjau pada putaran berikutnya atau ditinjau secara manual oleh operator sistem.
4. **Pemisahan Aliran Pembersihan (Separation of Cleanup Streams)**:  
   Sistem membedakan secara tegas 3 aliran pembersihan berkas:
   - **Aliran 1: Orphan Upload Cleanup & Reconciliation (Tanpa Upload Reservation)**:  
     Berkas di direktori karantina fisik yang berusia > 2 jam dan tidak memiliki baris metadata di database (`record IS NULL`).  
     Dokumen ini menegaskan secara eksplisit bahwa **kombinasi usia berkas > 2 jam dan kueri exact `storage_key` menghasilkan `null` BUKAN bukti definitif bahwa berkas aman dihapus**, karena tidak membuktikan ketiadaan request atau transaksi database yang masih tertunda/berjalan lambat di background dan dapat melakukan commit.  
     Oleh karena itu:
     1. Seluruh berkas tanpa metadata yang masih memiliki kemungkinan transaksi tertunda **WAJIB MASUK KE UNRESOLVED RECONCILIATION QUEUE**, dan **DILARANG DIHAPUS OTOMATIS OLEH REAPER**.
     2. Berkas fisik **hanya boleh dihapus jika terdapat bukti tambahan definitif yang menjamin tidak ada proses, request, atau transaksi aktif yang masih dapat melakukan commit terhadap berkas tersebut** (misalnya proses server web/worker telah di-restart/mati secara terverifikasi, atau audit manual oleh administrator).
     3. Jika jaminan tersebut tidak tersedia, berkas **wajib dipertahankan untuk proses rekonsiliasi**.
     4. **Trade-Off**: Keselamatan data pelamar (_zero data loss_) diprioritaskan mutlak di atas otomatisasi penghapusan berkas orphan, sembari mempertahankan keputusan MVP tanpa upload reservation.
   - **Aliran 2: Orphan Attempt Files Cleanup (Koordinasi Row-Level Lock PostgreSQL `FOR UPDATE` dengan Worker CAS)**:  
     Reaper untuk attempt files **DILARANG MENGGUNAKAN KUERI READ-ONLY TANPA LOCK ATAU HANYA MEMERIKSA STATUS SECARA TERPUTUS**.  
     Untuk mengeliminasi celah waktu (_race window_) antara verifikasi database dan eksekusi penghapusan fisik di disk saat worker sedang memfinalisasi CAS, reaper wajib membuka transaksi database dan memperoleh kunci tingkat baris (_row-level exclusive lock_):

     Reaper mengekstrak `<document_id>` dan `<lease_token>` dari struktur path fisik:  
     `documents/<year>/<month>/<document_id>/attempt-<lease_token>.<ext>`.

     Reaper membuka transaksi PostgreSQL dan mengunci baris dokumen:

     ```sql
     BEGIN;
     SELECT id, storage_key, lease_token, lease_expires_at, scan_status
     FROM candidate_documents
     WHERE id = :documentId
     FOR UPDATE;
     ```

     **Mekanisme Serialisasi Mutlak dengan Worker CAS**:  
     Worker aktivasi saat memenangkan CAS mengeksekusi `UPDATE candidate_documents SET storage_key = :attemptPath ... WHERE id = :documentId` yang membutuhkan exclusive row lock pada baris yang sama. Melalui `SELECT ... FOR UPDATE`, reaper dan worker CAS diserialisasi secara deterministik oleh PostgreSQL:
     - Jika worker sedang mengeksekusi CAS, reaper tertahan menunggu transaksi worker selesai. Setelah lock dilepas worker, reaper membaca `storage_key` yang baru diperbarui dan langsung membatalkan penghapusan berkas.
     - Jika reaper memegang row lock terlebih dahulu, worker CAS akan tertahan hingga reaper selesai mengevaluasi status dan mengeksekusi unlink.

     **Aturan Keputusan & Evaluasi di Bawah Row Lock**:
     1. **Perlindungan Berkas Produksi Aktif**: Jika `storage_key = :attemptPath`, berkas ini adalah berkas yang memenangkan CAS dan sedang menjadi berkas aktif sistem. Reaper mengeksekusi `ROLLBACK;` dan **DILARANG KERAS MENGHAPUS BERKAS**.
     2. **Perlindungan Attempt Bersewa Aktif**: Jika `lease_token = :attemptToken` DAN `lease_expires_at > CURRENT_TIMESTAMP` DAN `scan_status = 'SCANNING'`, attempt ini sedang diproses oleh worker aktif dengan sewa yang sah. Reaper mengeksekusi `ROLLBACK;` dan **DILARANG KERAS MENGHAPUS BERKAS**.
     3. **Penanganan Ambiguitas & Kegagalan Database**: Jika kueri `SELECT ... FOR UPDATE` mengalami error koneksi, timeout, atau database tidak dapat diakses, transaksi di-`ROLLBACK;`, berkas fisik **DILARANG DIHAPUS**, dan path berkas dicatat ke antrean rekonsiliasi (_unresolved reconciliation queue_).
     4. **Eksekusi Unlink Aman di Bawah Perlindungan Serialisasi**: Jika baris terkunci membuktikan attempt telah kedaluwarsa (`lease_expires_at <= CURRENT_TIMESTAMP` atau `lease_token != :attemptToken`) DAN berkas bukan merupakan berkas aktif (`storage_key != :attemptPath`):
        - Sesaat sebelum melepaskan lock, reaper mengeksekusi unlink berkas attempt pada filesystem.
        - Jika unlink berhasil: reaper mengeksekusi `COMMIT;` (atau `ROLLBACK;` aman) untuk melepaskan row lock.
        - Jika unlink gagal (misal file terkunci OS atau error I/O disk): reaper mengeksekusi `ROLLBACK;`, tidak memaksakan penghapusan, dan mencatat berkas ke antrean rekonsiliasi.

   - **Aliran 3: Security & Forensic Retention Purge**: Dokumen berstatus `INFECTED` dan `FAILED` yang memiliki record database **tidak disentuh oleh reaper orphan**, melainkan dikelola oleh _Security Retention Job_ terpisah dengan masa retensi isolasi 14 s.d. 30 hari untuk kebutuhan audit forensik keamanan.

5. **Prinsip Keselamatan Cleanup**:  
   Proses pembersihan apa pun **DILARANG MENGHAPUS** berkas fisik yang path-nya sedang aktif direferensikan oleh kolom `storage_key` pada tabel `candidate_documents`.

---

## 11. Historical Data, Retention Policy & Stage History Immutability

### 11.1 Perlindungan Immutability `application_stage_histories`

Tabel `application_stage_histories` dirancang sebagai buku besar audit (_immutable audit trail_). Dokumen ini membedakan secara tegas 3 lapisan pertahanan:

1. **Lapisan 1: Relational Deletion Protection (Database FK Constraint)**:
   - Ditegakkan melalui `ON DELETE RESTRICT` pada `application_id` dan `changed_by_id`.
   - Menjamin bahwa record audit tidak dapat terhapus secara tidak sengaja akibat penghapusan data induk.
2. **Lapisan 2: Application-Layer & Architectural Enforcement (Clean Architecture)**:
   - Repository `ApplicationStageHistoryRepository` secara arsitektural bersifat **append-only**.
   - Tidak ada antarmuka `update()`, `patch()`, atau `delete()` dalam kontrak repository maupun use case domain.
   - Tidak ada endpoint REST API di API Gateway / Controller yang mengizinkan mutasi histori.
3. **Lapisan 3: Database-Level Protection (PostgreSQL Trigger)**:
   - Untuk memberikan jaminan mutlak di level RDBMS terhadap manipulasi langsung dari koneksi SQL atau script dev/ops:

   ```sql
   CREATE OR REPLACE FUNCTION prevent_stage_history_mutation()
   RETURNS TRIGGER AS $$
   BEGIN
       RAISE EXCEPTION 'IMMUTABILITY VIOLATION: application_stage_histories is an append-only audit trail and cannot be updated or deleted (Operation: %)', TG_OP;
   END;
   $$ LANGUAGE plpgsql;

   CREATE TRIGGER trg_protect_stage_histories_immutability
   BEFORE UPDATE OR DELETE ON "application_stage_histories"
   FOR EACH ROW EXECUTE FUNCTION prevent_stage_history_mutation();
   ```

   - **Evaluasi Realistis untuk MVP**:
     - _Dampak Prisma_: Trigger ini tidak mengganggu operasi `INSERT` atau query `findMany` Prisma. Namun trigger akan memblokir update/delete tak terduga.
     - _Keputusan MVP_: Untuk implementasi Phase 1.2-C, **Lapisan 1 dan Lapisan 2 merupakan pertahanan operasional utama**. Skrip trigger di Lapisan 3 dimasukkan ke dalam SQL migration sebagai _hardening guardrail_ resmi. Jika DBA memerlukan koreksi darurat akibat kerusakan data ekstrem, trigger dapat dinonaktifkan sementara secara terisolir (`ALTER TABLE application_stage_histories DISABLE TRIGGER trg_protect_stage_histories_immutability;`).

### 11.2 Pemisahan Kebijakan Deletion & Retensi UU PDP:

1. **Hard Delete (Fisik)**: Ditolak secara default via `ON DELETE RESTRICT` pada seluruh relasi utama.
2. **Soft Delete**: Digunakan pada lowongan (`status = 'ARCHIVED'`), departemen (`is_active = false`), dan user (`deleted_at IS NOT NULL`).
3. **Anonymization & Redaction (UU PDP Compliance)**:
   Jika pelamar menuntut hak penghapusan data (_Right to Erasure_):
   - Record `candidate_profiles` diredaksi: `name = 'REDACTED CANDIDATE'`, `email = 'redacted_<uuid>@anonymized.local'`, `phone = NULL`, `address = NULL`.
   - Snapshot pada `job_applications` diredaksi: `candidate_name_snapshot = 'REDACTED CANDIDATE'`, `candidate_phone_snapshot = NULL`.
   - Berkas fisik pada local private storage dihapus permanen, dan `original_filename` diubah menjadi `'redacted_document.pdf'`.
   - Seluruh baris `job_applications`, `application_stage_histories`, dan `interview_feedback` **tetap dipertahankan** demi keabsahan data statistik rekrutmen dan audit internal.

---

## 12. Transaction, Concurrency & Upsert Strategy

Pola implementasi use case yang mencerminkan pemisahan operasi filesystem karantina, _preflight validation_, hierarki penguncian bebas deadlock (_advisory lock_ + _shared row lock_), validasi status lamaran terakhir deterministik, transaksi database PostgreSQL atomik tunggal, serta protokol pembersihan aman (_safe cleanup_) yang membedakan _definite rollback_ dan _indeterminate commit outcome_:

```typescript
// src/modules/recruitment/application/use-cases/submit-public-application.use-case.ts
@Injectable()
export class SubmitPublicApplicationUseCase {
  private readonly MAX_RETRIES = 3;

  constructor(
    private readonly prisma: PrismaService,
    private readonly fileStorage: FileStorageService,
    private readonly applicationNumberGenerator: ApplicationNumberGenerator,
    private readonly reconciliationService: ReconciliationService,
    private readonly logger: Logger,
  ) {}

  async execute(
    dto: SubmitPublicApplicationDto,
    file: Express.Multer.File,
  ): Promise<SubmitApplicationResponseDto> {
    const normalizedEmail = dto.email.trim().toLowerCase();
    const serverConsentTimestamp = new Date();

    // -------------------------------------------------------------------------
    // TAHAP 1: PREFLIGHT VALIDATION (READ-ONLY, TANPA ROW LOCK / TANPA MUTASI DATA)
    // -------------------------------------------------------------------------
    // 1.1 Validasi awal lowongan: harus berstatus OPEN dan berada dalam periode aktif
    const vacancy = await this.prisma.jobVacancy.findUnique({
      where: { id: dto.vacancyId },
      select: { id: true, status: true, publishedAt: true, closingAt: true },
    });

    if (!vacancy || vacancy.status !== "OPEN" || !vacancy.publishedAt) {
      throw new BadRequestException(
        "Lowongan pekerjaan ini tidak sedang membuka pendaftaran.",
      );
    }
    const now = new Date();
    if (vacancy.publishedAt > now) {
      throw new BadRequestException(
        "Lowongan pekerjaan ini belum resmi dibuka.",
      );
    }
    if (vacancy.closingAt && vacancy.closingAt <= now) {
      throw new BadRequestException(
        "Batas waktu pendaftaran untuk lowongan ini telah berakhir.",
      );
    }

    // 1.2 Pre-check kelayakan re-application BERDASARKAN STATUS LAMARAN TERAKHIR (DETERMINISTIK: id DESC)
    const existingCandidate = await this.prisma.candidateProfile.findUnique({
      where: { email: normalizedEmail },
      select: { id: true },
    });

    if (existingCandidate) {
      const latestAppPreflight = await this.prisma.jobApplication.findFirst({
        where: { candidateId: existingCandidate.id, vacancyId: dto.vacancyId },
        orderBy: [{ appliedAt: "desc" }, { createdAt: "desc" }, { id: "desc" }],
      });

      if (latestAppPreflight) {
        const activeStatuses = [
          "SUBMITTED",
          "SCREENING",
          "SHORTLISTED",
          "INTERVIEW",
          "OFFER",
        ];
        if (activeStatuses.includes(latestAppPreflight.status)) {
          throw new ConflictException(
            "Anda telah memiliki lamaran aktif untuk posisi ini.",
          );
        }
        if (["WITHDRAWN", "HIRED"].includes(latestAppPreflight.status)) {
          throw new UnprocessableEntityException(
            `Lamaran untuk posisi ini tidak dapat diajukan kembali karena riwayat lamaran terakhir Anda berstatus ${latestAppPreflight.status}.`,
          );
        }
        // Jika latestAppPreflight.status === 'REJECTED' -> Diizinkan lanjut
      }
    }

    // -------------------------------------------------------------------------
    // TAHAP 2: SIMPAN BERKAS KE TEMPORARY QUARANTINE (FILESYSTEM OUTSIDE DB TX)
    // -------------------------------------------------------------------------
    // Operasi filesystem tidak menahan koneksi transaksi database
    const quarantineFile = await this.fileStorage.saveToQuarantine(file);

    // -------------------------------------------------------------------------
    // TAHAP 3: EKSEKUSI TRANSAKSI DATABASE ATOMIK (DENGAN BOUNDED RETRY)
    // -------------------------------------------------------------------------
    let attempt = 0;
    while (attempt < this.MAX_RETRIES) {
      attempt++;
      try {
        return await this.executeDatabaseTransaction(
          dto,
          quarantineFile,
          normalizedEmail,
          serverConsentTimestamp,
        );
      } catch (error) {
        // Tangani collision nomor aplikasi yang jarang terjadi dengan retry
        if (
          error instanceof Prisma.PrismaClientKnownRequestError &&
          error.code === "P2002" &&
          this.isTargetMatch(error, "job_applications_application_number_key")
        ) {
          if (attempt >= this.MAX_RETRIES) {
            await this.safeCleanupQuarantine(
              quarantineFile.tempStorageKey,
              error,
            );
            throw new InternalServerErrorException(
              "Gagal menghasilkan nomor registrasi unik. Silakan coba lagi.",
            );
          }
          continue; // Ulangi percobaan nomor aplikasi baru
        }

        // Tangani race condition pendaftaran konkuren pada email kandidat
        if (
          error instanceof Prisma.PrismaClientKnownRequestError &&
          error.code === "P2002" &&
          this.isTargetMatch(error, "candidate_profiles_email_key", "email")
        ) {
          if (attempt >= this.MAX_RETRIES) {
            await this.safeCleanupQuarantine(
              quarantineFile.tempStorageKey,
              error,
            );
            throw new ConflictException(
              "Terjadi konflik konkurensi data pelamar. Silakan coba lagi.",
            );
          }
          continue; // Ulangi transaksi; percobaan berikutnya akan mendeteksi profil yang baru dibuat
        }

        // Jika transaksi gagal karena alasan domain, database, atau network error,
        // jalankan safeCleanupQuarantine dengan verifikasi status commit database
        await this.safeCleanupQuarantine(quarantineFile.tempStorageKey, error);
        throw error;
      }
    }

    await this.safeCleanupQuarantine(
      quarantineFile.tempStorageKey,
      new Error("Max retries reached"),
    );
    throw new InternalServerErrorException("Percobaan melebihi batas.");
  }

  private async executeDatabaseTransaction(
    dto: SubmitPublicApplicationDto,
    quarantineFile: QuarantineUploadResult,
    normalizedEmail: string,
    serverConsentTimestamp: Date,
  ): Promise<SubmitApplicationResponseDto> {
    return await this.prisma.$transaction(async (tx) => {
      // -----------------------------------------------------------------------
      // PROTOKOL PENGUNCIAN 6 TAHAP (DEADLOCK-CONTROLLED LOCK HIERARCHY)
      // -----------------------------------------------------------------------
      // Tahap 1: Resolusi Identitas Pelamar untuk memperoleh candidate_id
      let candidate = await tx.candidateProfile.findUnique({
        where: { email: normalizedEmail },
      });

      if (!candidate) {
        candidate = await tx.candidateProfile.create({
          data: {
            name: dto.name.trim(),
            email: normalizedEmail,
            phone: dto.phone?.trim() ?? null,
            address: dto.address?.trim() ?? null,
            linkedinUrl: dto.linkedinUrl?.trim() ?? null,
            portfolioUrl: dto.portfolioUrl?.trim() ?? null,
          },
        });
      }

      // Tahap 2: Canonical Advisory Lock pada pasangan (candidate.id, vacancyId)
      // Menggunakan 2 integer keys 32-bit kanonikal. Bukan collision-free; collision hanya memicu antrean sementara tanpa korupsi data.
      // Menggunakan $queryRaw karena statement SELECT mengembalikan record/row ke klien Prisma.
      // Kunci yang sama wajib diperoleh saat recruiter melakukan mutasi status lamaran kandidat sebelum evaluasi status.
      await tx.$queryRaw`
        SELECT pg_advisory_xact_lock(hashtext(${candidate.id}::text), hashtext(${dto.vacancyId}::text));
      `;

      // Tahap 3: Shared Row Lock pada lowongan (FOR SHARE)
      // Mencegah perubahan status lowongan (UPDATE ... FOR UPDATE) bersamaan dengan pengajuan publik
      const lockedVacancies = await tx.$queryRaw<
        Array<{
          id: string;
          status: string;
          published_at: Date | null;
          closing_at: Date | null;
        }>
      >`
        SELECT id, status, published_at, closing_at 
        FROM job_vacancies 
        WHERE id = ${dto.vacancyId}::uuid 
        FOR SHARE;
      `;

      if (!lockedVacancies || lockedVacancies.length === 0) {
        throw new BadRequestException("Lowongan pekerjaan tidak ditemukan.");
      }
      const lockedVacancy = lockedVacancies[0];

      // Tahap 4: Re-validasi 4 syarat wajib lowongan di bawah penguncian FOR SHARE (Single Source of Truth)
      const now = new Date();
      if (
        lockedVacancy.status !== "OPEN" ||
        !lockedVacancy.published_at ||
        lockedVacancy.published_at > now ||
        (lockedVacancy.closing_at && lockedVacancy.closing_at <= now)
      ) {
        throw new BadRequestException(
          "Lowongan pekerjaan tidak sedang aktif menerima pendaftaran.",
        );
      }

      // Tahap 5: Kueri status lamaran terakhir secara deterministik (tie-breaker: id DESC) di bawah advisory lock
      const latestApplication = await tx.jobApplication.findFirst({
        where: { candidateId: candidate.id, vacancyId: dto.vacancyId },
        orderBy: [{ appliedAt: "desc" }, { createdAt: "desc" }, { id: "desc" }],
      });

      if (latestApplication) {
        const activeStatuses = [
          "SUBMITTED",
          "SCREENING",
          "SHORTLISTED",
          "INTERVIEW",
          "OFFER",
        ];
        if (activeStatuses.includes(latestApplication.status)) {
          throw new ConflictException(
            "Anda telah memiliki lamaran aktif untuk posisi ini.",
          );
        }
        if (["WITHDRAWN", "HIRED"].includes(latestApplication.status)) {
          throw new UnprocessableEntityException(
            `Lamaran untuk posisi ini tidak dapat diajukan kembali karena riwayat lamaran terakhir Anda berstatus ${latestApplication.status}.`,
          );
        }
        // Jika latestApplication.status === 'REJECTED' -> Diizinkan membuat lamaran baru
      }

      // Tahap 6: Update profil (HANYA jika lolos validasi) & insert record aplikasi baru dalam transaksi sama
      candidate = await tx.candidateProfile.update({
        where: { id: candidate.id },
        data: {
          name: dto.name.trim(),
          phone: dto.phone?.trim() ?? candidate.phone,
          linkedinUrl: dto.linkedinUrl?.trim() ?? candidate.linkedinUrl,
          portfolioUrl: dto.portfolioUrl?.trim() ?? candidate.portfolioUrl,
        },
      });

      // 6. Generate Application Number Terstandar
      const applicationNumber =
        await this.applicationNumberGenerator.generate();

      // 7. Insert Job Application Baru dengan Snapshot Identitas
      // Dilindungi oleh Partial Unique Index uq_active_application_per_candidate_vacancy
      let application;
      try {
        application = await tx.jobApplication.create({
          data: {
            applicationNumber,
            vacancyId: dto.vacancyId,
            candidateId: candidate.id,
            candidateNameSnapshot: dto.name.trim(),
            candidatePhoneSnapshot: dto.phone?.trim() ?? null,
            status: "SUBMITTED",
            coverLetter: dto.coverLetter?.trim() ?? null,
            privacyConsentAt: serverConsentTimestamp,
            privacyPolicyVersion: dto.privacyPolicyVersion.trim(),
          },
        });
      } catch (error) {
        if (
          error instanceof Prisma.PrismaClientKnownRequestError &&
          error.code === "P2002" &&
          this.isTargetMatch(
            error,
            "uq_active_application_per_candidate_vacancy",
          )
        ) {
          throw new ConflictException(
            "Anda telah memiliki lamaran aktif untuk posisi ini.",
          );
        }
        throw error;
      }

      // 8. Catat Stage History Awal (Append-Only Audit Log)
      await tx.applicationStageHistory.create({
        data: {
          applicationId: application.id,
          fromStatus: null,
          toStatus: "SUBMITTED",
          changedById: null,
          reason: "Initial public application submission",
        },
      });

      // 9. Simpan Metadata Dokumen Karantina (scan_status: PENDING, exact storage_key)
      await tx.candidateDocument.create({
        data: {
          candidateId: candidate.id,
          applicationId: application.id,
          documentType: "CV",
          originalFilename: quarantineFile.originalFilename,
          storageKey: quarantineFile.tempStorageKey,
          mimeType: quarantineFile.mimeType,
          sizeBytes: BigInt(quarantineFile.sizeBytes),
          checksumSha256: quarantineFile.checksumSha256,
          scanStatus: "PENDING",
        },
      });

      return {
        applicationId: application.id,
        applicationNumber: application.applicationNumber,
        status: application.status,
        appliedAt: application.appliedAt,
      };
    });
  }

  /**
   * Protokol Pembersihan Aman Berkas Karantina:
   * Membedakan secara eksplisit antara Definite Rollback dan Indeterminate Commit Outcome.
   *
   * ATURAN KESELAMATAN MUTLAK:
   * 1. Kueri verifikasi exact storage_key di database terlebih dahulu.
   * 2. Jika record DITEMUKAN di database:
   *    Commit PostgreSQL nyata berhasil! Berkas fisik karantina DILARANG DIHAPUS karena valid
   *    milik aplikasi dan sedang menunggu giliran scan antivirus worker.
   * 3. Jika kueri verifikasi database error, timeout, atau status tidak dapat diakses:
   *    Status AMBIGU. Berkas fisik DILARANG DIHAPUS dan dialihkan ke Unresolved Reconciliation Queue.
   * 4. Jika record TIDAK DITEMUKAN (null):
   *    - Untuk INDETERMINATE COMMIT OUTCOME (timeout/connection drop/socket hangup):
   *      Hasil 'null' TIDAK BOLEH dianggap sebagai bukti rollback!
   *      Pada kondisi connection drop atau timeout ketika COMMIT masih diproses PostgreSQL, kueri verifikasi
   *      dari koneksi pool lain dapat membaca 'null' sebelum transaksi pertama selesai commit.
   *      Oleh karena itu, berkas fisik DILARANG DIHAPUS dan WAJIB DIPERTAHANKAN ke Unresolved Reconciliation Queue!
   *    - Untuk DEFINITE ROLLBACK (error validasi domain / constraint deterministik yang terbukti gagal sebelum commit):
   *      Penghapusan berkas fisik HANYA diizinkan jika terbukti definite rollback DAN metadata tidak ditemukan di database.
   */
  private async safeCleanupQuarantine(
    tempStorageKey: string,
    cause?: unknown,
  ): Promise<void> {
    // 1. Verifikasi status database secara eksplisit (Exact Storage Key Match)
    let existingDoc = null;
    try {
      existingDoc = await this.prisma.candidateDocument.findUnique({
        where: { storageKey: tempStorageKey },
        select: { id: true, scanStatus: true },
      });

      if (existingDoc) {
        // COMMIT NYATA BERHASIL DI POSTGRESQL:
        // Transaksi berhasil disimpan di database meskipun klien mengalami error timeout/network drop pasca-commit.
        // Berkas fisik ini SAH milik sistem dan menunggu pemrosesan worker.
        // DILARANG KERAS MENGHAPUS BERKAS FISIK!
        this.logger.warn(
          `UNCERTAIN COMMIT RESOLUTION: Berkas karantina ${tempStorageKey} telah tercatat di database (Document ID: ${existingDoc.id}, Status: ${existingDoc.scanStatus}). Berkas fisik dilindungi untuk worker aktivasi.`,
        );
        return;
      }
    } catch (dbCheckError) {
      // DATABASE TIDAK DAPAT DIAKSES ATAU TIMEOUT: HASIL PEMERIKSAAN AMBIGU!
      // Menghapus berkas saat status database tidak dapat dipastikan berisiko memicu data loss parah
      // jika ternyata transaksi sebelumnya committed. DILARANG MENGHAPUS BERKAS FISIK!
      this.logger.error(
        `AMBIGUOUS COMMIT OUTCOME: Gagal memverifikasi status database untuk ${tempStorageKey}. Berkas fisik dilindungi dari penghapusan dan dialihkan ke unresolved reconciliation queue.`,
        dbCheckError,
      );
      await this.reconciliationService.logAmbiguousFile({
        storageKey: tempStorageKey,
        reason: "DB_UNREACHABLE_DURING_CLEANUP_VERIFICATION",
        cause: String(cause ?? dbCheckError),
        detectedAt: new Date(),
      });
      return;
    }

    // 2. Evaluasi Hasil Kueri 'null' (Metadata Tidak Ditemukan):
    // JANGAN PERNAH MENGASUMSIKAN lookup 'null' SELALU MEMBUKTIKAN ROLLBACK!
    const isDefinite = this.isDefiniteRollback(cause);

    if (!isDefinite) {
      // KASUS INDETERMINATE COMMIT OUTCOME:
      // Error transaksi berupa connection drop, timeout, atau crash saat COMMIT.
      // Kueri verifikasi yang menghasilkan 'null' belum tentu membuktikan rollback (PostgreSQL mungkin masih
      // sedang memproses commit transaksi awal atau commit WAL belum terlihat di snapshot koneksi baru).
      // DILARANG MENGHAPUS BERKAS FISIK! Berkas dialihkan ke Unresolved Reconciliation Queue.
      this.logger.warn(
        `INDETERMINATE COMMIT OUTCOME: Kueri menghasilkan null namun error transaksi tidak terbukti definite rollback (${String(cause)}). Berkas ${tempStorageKey} dipertahankan dan dialihkan ke unresolved reconciliation queue.`,
      );
      await this.reconciliationService.logAmbiguousFile({
        storageKey: tempStorageKey,
        reason: "INDETERMINATE_COMMIT_OUTCOME_NULL_METADATA",
        cause: String(cause),
        detectedAt: new Date(),
      });
      return;
    }

    // 3. DEFINITE ROLLBACK TERBUKTI:
    // Transaksi terbukti gagal sebelum commit (misal domain exception / constraint violation deterministik)
    // DAN kueri verifikasi database berhasil membuktikan tidak ada baris metadata.
    // HANYA pada kondisi ini berkas karantina aman untuk dihapus dari filesystem.
    try {
      await this.fileStorage.deleteQuarantineFile(tempStorageKey);
      this.logger.log(
        `Berkas karantina berhasil dibersihkan setelah definite rollback: ${tempStorageKey}`,
      );
    } catch (cleanupError) {
      // Jika penghapusan filesystem lokal gagal (misal file terkunci OS atau error I/O disk)
      this.logger.error(
        `ORPHAN FILE DETECTED: Gagal menghapus berkas karantina ${tempStorageKey} dari filesystem. Berkas dialihkan ke unresolved reconciliation queue.`,
        cleanupError,
      );
      await this.reconciliationService.logAmbiguousFile({
        storageKey: tempStorageKey,
        reason: "FILESYSTEM_UNLINK_FAILED",
        cause: String(cleanupError),
        detectedAt: new Date(),
      });
    }
  }

  /**
   * Helper Evaluasi: Membedakan Definite Rollback vs Indeterminate Outcome.
   * Definite Rollback terjadi jika error dilempar sebelum transaksi commit atau akibat constraint violation PostgreSQL.
   * Error koneksi, driver timeout, socket hangup, atau crash saat COMMIT adalah Indeterminate!
   */
  private isDefiniteRollback(error: unknown): boolean {
    if (
      error instanceof BadRequestException ||
      error instanceof ConflictException ||
      error instanceof UnprocessableEntityException
    ) {
      return true; // Validasi domain dilempar sebelum commit
    }
    if (error instanceof Prisma.PrismaClientKnownRequestError) {
      // Constraint violation PostgreSQL (P2002, P2003, P2004, dll) pasti menggugurkan transaksi
      return ["P2002", "P2003", "P2004", "P2000", "P2006"].includes(error.code);
    }
    return false; // Error timeout, connection drop, socket hangup, unknown error -> Indeterminate!
  }

  private isTargetMatch(
    error: Prisma.PrismaClientKnownRequestError,
    ...targets: string[]
  ): boolean {
    const meta = error.meta as { target?: string[] | string } | undefined;
    if (!meta?.target) return false;
    if (Array.isArray(meta.target)) {
      return targets.some((t) => meta.target?.includes(t));
    }
    return targets.includes(meta.target);
  }
}
```

---

## 13. Migration & Rollback Plan

### 13.1 Tahapan Migrasi SQL Non-Destruktif & Sinkron 100%

```sql
-- ========================================================================
-- TAHAP 1: PREFLIGHT VALIDATION & SAFE CANDIDATE_PROFILE REFACTORING
-- ========================================================================

-- 1.1 Tambahkan kolom identitas baru sebagai NULLABLE terlebih dahulu
ALTER TABLE "candidate_profiles"
ADD COLUMN IF NOT EXISTS "name" VARCHAR(255),
ADD COLUMN IF NOT EXISTS "email" VARCHAR(255);

-- 1.2 Backfill data identitas murni dari tabel users relasional yang sudah ada
UPDATE "candidate_profiles" cp
SET
    "name" = trim(u."name"),
    "email" = lower(trim(u."email"))
FROM "users" u
WHERE cp."user_id" = u."id";

-- 1.3 PREFLIGHT CHECK KETAT: Periksa anomali sebelum membuat constraint NOT NULL & UNIQUE
DO $$
DECLARE
    v_orphan_count INTEGER;
    v_invalid_email_count INTEGER;
    v_duplicate_email_count INTEGER;
    v_empty_name_count INTEGER;
BEGIN
    -- Periksa data profil tanpa user valid
    SELECT COUNT(*) INTO v_orphan_count
    FROM "candidate_profiles" cp
    WHERE cp."user_id" IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM "users" u WHERE u."id" = cp."user_id");

    IF v_orphan_count > 0 THEN
        RAISE EXCEPTION 'PREFLIGHT CHECK FAILED: Ditemukan % baris candidate_profiles tanpa data user valid. Migrasi dibatalkan. Lakukan resolusi manual.', v_orphan_count;
    END IF;

    -- Periksa email kosong atau tidak berformat dasar dari candidate_profiles
    -- Catatan: Validasi regex ini merupakan pemeriksaan format struktural dasar, bukan validasi penuh RFC 5322
    SELECT COUNT(*) INTO v_invalid_email_count
    FROM "candidate_profiles" cp
    WHERE cp."email" IS NULL
       OR trim(cp."email") = ''
       OR cp."email" !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$';

    IF v_invalid_email_count > 0 THEN
        RAISE EXCEPTION 'PREFLIGHT CHECK FAILED: Ditemukan % baris candidate_profiles dengan email kosong atau malformed. Migrasi dibatalkan.', v_invalid_email_count;
    END IF;

    -- Periksa nama kosong dari users
    SELECT COUNT(*) INTO v_empty_name_count
    FROM "candidate_profiles" cp
    WHERE cp."name" IS NULL OR trim(cp."name") = '';

    IF v_empty_name_count > 0 THEN
        RAISE EXCEPTION 'PREFLIGHT CHECK FAILED: Ditemukan % baris candidate_profiles dengan nama kosong. Migrasi dibatalkan.', v_empty_name_count;
    END IF;

    -- Periksa duplikasi email setelah normalisasi kanonik
    SELECT COUNT(*) INTO v_duplicate_email_count
    FROM (
        SELECT lower(trim("email")) AS norm_email
        FROM "candidate_profiles"
        GROUP BY lower(trim("email"))
        HAVING COUNT(*) > 1
    ) duplicates;

    IF v_duplicate_email_count > 0 THEN
        RAISE EXCEPTION 'PREFLIGHT CHECK FAILED: Ditemukan % duplikasi email setelah normalisasi pada candidate_profiles. Automated merging/deletion dilarang. Lakukan resolusi DBA manual.', v_duplicate_email_count;
    END IF;
END $$;

-- 1.4 Setelah 100% data valid, terapkan NOT NULL dan UNIQUE INDEX
ALTER TABLE "candidate_profiles"
ALTER COLUMN "name" SET NOT NULL,
ALTER COLUMN "email" SET NOT NULL;

CREATE UNIQUE INDEX "candidate_profiles_email_key" ON "candidate_profiles"("email");

-- 1.5 Lepas keterikatan mandatory 1:1 ke users
ALTER TABLE "candidate_profiles" DROP CONSTRAINT IF EXISTS "candidate_profiles_user_id_fkey";
ALTER TABLE "candidate_profiles" DROP CONSTRAINT IF EXISTS "candidate_profiles_user_id_key";
ALTER TABLE "candidate_profiles" ALTER COLUMN "user_id" DROP NOT NULL;

-- 1.6 Pasang Foreign Key baru (ON DELETE SET NULL) dan UNIQUE INDEX STANDAR untuk Post-MVP
ALTER TABLE "candidate_profiles" ADD CONSTRAINT "candidate_profiles_user_id_fkey"
FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Unique index standar mengizinkan banyak baris bernilai NULL (NULLS DISTINCT default di PostgreSQL)
CREATE UNIQUE INDEX "candidate_profiles_user_id_key" ON "candidate_profiles"("user_id");

-- 1.7 Pasang CHECK constraints pada candidate_profiles (Sintaks divalidasi presisi)
ALTER TABLE "candidate_profiles" ADD CONSTRAINT "chk_candidate_profiles_email_normalized"
CHECK ("email" <> '' AND "email" = lower(trim("email")));

ALTER TABLE "candidate_profiles" ADD CONSTRAINT "chk_candidate_profiles_name_not_empty"
CHECK ("name" <> '' AND "name" = trim("name"));

-- ========================================================================
-- TAHAP 2: PEMBUATAN TABEL REKRUTMEN BESERTA CHECK CONSTRAINTS LENGKAP
-- ========================================================================

-- 2.1 Tabel departments
CREATE TABLE "departments" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "name" VARCHAR(100) NOT NULL,
    "code" VARCHAR(20) NOT NULL,
    "description" TEXT,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    CONSTRAINT "departments_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "departments_code_key" ON "departments"("code");
CREATE INDEX "departments_is_active_idx" ON "departments"("is_active");
ALTER TABLE "departments" ADD CONSTRAINT "chk_departments_code_format"
CHECK ("code" <> '' AND "code" = upper(trim("code")));

-- 2.2 Tabel job_vacancies
CREATE TABLE "job_vacancies" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "department_id" UUID NOT NULL,
    "title" VARCHAR(255) NOT NULL,
    "slug" VARCHAR(255) NOT NULL,
    "description" TEXT NOT NULL,
    "requirements" TEXT NOT NULL,
    "employment_type" VARCHAR(50) NOT NULL DEFAULT 'FULL_TIME',
    "work_location" VARCHAR(100) NOT NULL,
    "status" VARCHAR(30) NOT NULL DEFAULT 'DRAFT',
    "quota" INTEGER,
    "published_at" TIMESTAMPTZ(6),
    "closing_at" TIMESTAMPTZ(6),
    "created_by_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    CONSTRAINT "job_vacancies_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "job_vacancies_slug_key" ON "job_vacancies"("slug");
CREATE INDEX "job_vacancies_department_id_idx" ON "job_vacancies"("department_id");
CREATE INDEX "job_vacancies_status_idx" ON "job_vacancies"("status");
CREATE INDEX "job_vacancies_published_at_idx" ON "job_vacancies"("published_at");
CREATE INDEX "job_vacancies_lookup_idx" ON "job_vacancies"("status", "published_at" DESC);
ALTER TABLE "job_vacancies" ADD CONSTRAINT "job_vacancies_department_id_fkey"
FOREIGN KEY ("department_id") REFERENCES "departments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "job_vacancies" ADD CONSTRAINT "job_vacancies_created_by_id_fkey"
FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- CHECK constraints job_vacancies
ALTER TABLE "job_vacancies" ADD CONSTRAINT "chk_job_vacancies_slug_normalized"
CHECK ("slug" <> '' AND "slug" = lower(trim("slug")));
ALTER TABLE "job_vacancies" ADD CONSTRAINT "chk_job_vacancies_status"
CHECK ("status" IN ('DRAFT', 'OPEN', 'PAUSED', 'CLOSED', 'ARCHIVED'));
ALTER TABLE "job_vacancies" ADD CONSTRAINT "chk_job_vacancies_employment_type"
CHECK ("employment_type" IN ('FULL_TIME', 'PART_TIME', 'CONTRACT', 'INTERNSHIP'));
ALTER TABLE "job_vacancies" ADD CONSTRAINT "chk_job_vacancies_dates"
CHECK ("closing_at" IS NULL OR "published_at" IS NULL OR "closing_at" > "published_at");
ALTER TABLE "job_vacancies" ADD CONSTRAINT "chk_job_vacancies_quota"
CHECK ("quota" IS NULL OR "quota" > 0);

-- 2.3 Tabel job_applications
CREATE TABLE "job_applications" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "application_number" VARCHAR(50) NOT NULL,
    "vacancy_id" UUID NOT NULL,
    "candidate_id" UUID NOT NULL,
    "candidate_name_snapshot" VARCHAR(255) NOT NULL,
    "candidate_phone_snapshot" VARCHAR(30),
    "status" VARCHAR(30) NOT NULL DEFAULT 'SUBMITTED',
    "applied_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "current_stage_changed_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "assigned_recruiter_id" UUID,
    "cover_letter" TEXT,
    "rejection_reason" TEXT,
    "withdrawn_reason" TEXT,
    "privacy_consent_at" TIMESTAMPTZ(6) NOT NULL,
    "privacy_policy_version" VARCHAR(20) NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    CONSTRAINT "job_applications_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "job_applications_id_candidate_key" UNIQUE ("id", "candidate_id")
);
CREATE UNIQUE INDEX "job_applications_application_number_key" ON "job_applications"("application_number");
CREATE INDEX "job_applications_candidate_id_idx" ON "job_applications"("candidate_id");
CREATE INDEX "job_applications_status_idx" ON "job_applications"("status");
CREATE INDEX "job_applications_pipeline_idx" ON "job_applications"("vacancy_id", "status");
CREATE INDEX "job_applications_assigned_recruiter_id_idx" ON "job_applications"("assigned_recruiter_id");
ALTER TABLE "job_applications" ADD CONSTRAINT "job_applications_vacancy_id_fkey"
FOREIGN KEY ("vacancy_id") REFERENCES "job_vacancies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "job_applications" ADD CONSTRAINT "job_applications_candidate_id_fkey"
FOREIGN KEY ("candidate_id") REFERENCES "candidate_profiles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "job_applications" ADD CONSTRAINT "job_applications_assigned_recruiter_id_fkey"
FOREIGN KEY ("assigned_recruiter_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Partial Unique Index Re-Application Policy
CREATE UNIQUE INDEX "uq_active_application_per_candidate_vacancy"
ON "job_applications" ("candidate_id", "vacancy_id")
WHERE "status" IN ('SUBMITTED', 'SCREENING', 'SHORTLISTED', 'INTERVIEW', 'OFFER');

-- CHECK constraints job_applications
ALTER TABLE "job_applications" ADD CONSTRAINT "chk_job_applications_status"
CHECK ("status" IN ('SUBMITTED', 'SCREENING', 'SHORTLISTED', 'INTERVIEW', 'OFFER', 'REJECTED', 'WITHDRAWN', 'HIRED'));
ALTER TABLE "job_applications" ADD CONSTRAINT "chk_job_applications_policy_version"
CHECK ("privacy_policy_version" <> '' AND "privacy_policy_version" = trim("privacy_policy_version"));
ALTER TABLE "job_applications" ADD CONSTRAINT "chk_job_applications_name_snapshot"
CHECK ("candidate_name_snapshot" <> '' AND "candidate_name_snapshot" = trim("candidate_name_snapshot"));

-- 2.4 Tabel candidate_documents (Pilihan 1 — Termasuk Kolom Worker Fencing & Retry)
CREATE TABLE "candidate_documents" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "candidate_id" UUID NOT NULL,
    "application_id" UUID,
    "document_type" VARCHAR(50) NOT NULL DEFAULT 'CV',
    "original_filename" VARCHAR(255) NOT NULL,
    "storage_key" VARCHAR(500) NOT NULL,
    "mime_type" VARCHAR(100) NOT NULL,
    "size_bytes" BIGINT NOT NULL,
    "checksum_sha256" VARCHAR(64),
    "scan_status" VARCHAR(30) NOT NULL DEFAULT 'PENDING',
    "lease_owner" VARCHAR(100),
    "lease_token" UUID,
    "lease_expires_at" TIMESTAMPTZ(6),
    "retry_count" INT NOT NULL DEFAULT 0,
    "next_retry_at" TIMESTAMPTZ(6),
    "failure_code" VARCHAR(50),
    "uploaded_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    CONSTRAINT "candidate_documents_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "candidate_documents_storage_key_key" ON "candidate_documents"("storage_key");
CREATE INDEX "candidate_documents_candidate_id_idx" ON "candidate_documents"("candidate_id");
CREATE INDEX "candidate_documents_application_id_idx" ON "candidate_documents"("application_id");
CREATE INDEX "candidate_documents_claim_idx" ON "candidate_documents"("scan_status", "next_retry_at", "lease_expires_at", "created_at");
CREATE INDEX "candidate_documents_lease_token_idx" ON "candidate_documents"("lease_token");
ALTER TABLE "candidate_documents" ADD CONSTRAINT "candidate_documents_candidate_id_fkey"
FOREIGN KEY ("candidate_id") REFERENCES "candidate_profiles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "candidate_documents" ADD CONSTRAINT "candidate_documents_application_candidate_fkey"
FOREIGN KEY ("application_id", "candidate_id") REFERENCES "job_applications"("id", "candidate_id")
ON DELETE RESTRICT ON UPDATE CASCADE;

-- CHECK constraints candidate_documents
ALTER TABLE "candidate_documents" ADD CONSTRAINT "chk_candidate_documents_size"
CHECK ("size_bytes" > 0 AND "size_bytes" <= 5242880);
ALTER TABLE "candidate_documents" ADD CONSTRAINT "chk_candidate_documents_type"
CHECK ("document_type" IN ('CV', 'COVER_LETTER', 'PORTFOLIO', 'CERTIFICATE', 'TRANSCRIPT', 'OTHER'));
ALTER TABLE "candidate_documents" ADD CONSTRAINT "chk_candidate_documents_scan"
CHECK ("scan_status" IN ('PENDING', 'SCANNING', 'CLEAN', 'INFECTED', 'FAILED'));
ALTER TABLE "candidate_documents" ADD CONSTRAINT "chk_candidate_documents_retry_count"
CHECK ("retry_count" >= 0);
ALTER TABLE "candidate_documents" ADD CONSTRAINT "chk_candidate_documents_failure_code"
CHECK ("failure_code" IS NULL OR "failure_code" IN ('FILE_NOT_FOUND', 'CHECKSUM_MISMATCH', 'INVALID_PAYLOAD', 'SCAN_TIMEOUT', 'MALWARE_DETECTED', 'EXCEEDED_MAX_RETRIES', 'AV_ENGINE_ERROR'));

-- 2.5 Tabel application_stage_histories
CREATE TABLE "application_stage_histories" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "application_id" UUID NOT NULL,
    "from_status" VARCHAR(30),
    "to_status" VARCHAR(30) NOT NULL,
    "changed_by_id" UUID,
    "reason" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "application_stage_histories_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "stage_histories_application_id_idx" ON "application_stage_histories"("application_id");
CREATE INDEX "stage_histories_created_at_idx" ON "application_stage_histories"("created_at");
ALTER TABLE "application_stage_histories" ADD CONSTRAINT "stage_histories_application_id_fkey"
FOREIGN KEY ("application_id") REFERENCES "job_applications"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "application_stage_histories" ADD CONSTRAINT "stage_histories_changed_by_id_fkey"
FOREIGN KEY ("changed_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- CHECK constraints application_stage_histories
ALTER TABLE "application_stage_histories" ADD CONSTRAINT "chk_stage_histories_to_status"
CHECK ("to_status" IN ('SUBMITTED', 'SCREENING', 'SHORTLISTED', 'INTERVIEW', 'OFFER', 'REJECTED', 'WITHDRAWN', 'HIRED'));
ALTER TABLE "application_stage_histories" ADD CONSTRAINT "chk_stage_histories_from_status"
CHECK ("from_status" IS NULL OR "from_status" IN ('SUBMITTED', 'SCREENING', 'SHORTLISTED', 'INTERVIEW', 'OFFER', 'REJECTED', 'WITHDRAWN', 'HIRED'));

-- Immutability Trigger Protection for stage histories
CREATE OR REPLACE FUNCTION prevent_stage_history_mutation()
RETURNS TRIGGER AS $$
BEGIN
    RAISE EXCEPTION 'IMMUTABILITY VIOLATION: application_stage_histories is an append-only audit trail and cannot be updated or deleted (Operation: %)', TG_OP;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_protect_stage_histories_immutability
BEFORE UPDATE OR DELETE ON "application_stage_histories"
FOR EACH ROW EXECUTE FUNCTION prevent_stage_history_mutation();

-- 2.6 Tabel interviews
CREATE TABLE "interviews" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "application_id" UUID NOT NULL,
    "scheduled_by_id" UUID NOT NULL,
    "title" VARCHAR(255) NOT NULL,
    "round" INTEGER NOT NULL DEFAULT 1,
    "starts_at" TIMESTAMPTZ(6) NOT NULL,
    "ends_at" TIMESTAMPTZ(6) NOT NULL,
    "location_or_url" VARCHAR(500),
    "status" VARCHAR(30) NOT NULL DEFAULT 'SCHEDULED',
    "notes" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    CONSTRAINT "interviews_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "interviews_application_id_idx" ON "interviews"("application_id");
CREATE INDEX "interviews_starts_at_idx" ON "interviews"("starts_at");
CREATE INDEX "interviews_status_idx" ON "interviews"("status");
ALTER TABLE "interviews" ADD CONSTRAINT "interviews_application_id_fkey"
FOREIGN KEY ("application_id") REFERENCES "job_applications"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "interviews" ADD CONSTRAINT "interviews_scheduled_by_id_fkey"
FOREIGN KEY ("scheduled_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- CHECK constraints interviews
ALTER TABLE "interviews" ADD CONSTRAINT "chk_interviews_time_range"
CHECK ("ends_at" > "starts_at");
ALTER TABLE "interviews" ADD CONSTRAINT "chk_interviews_status"
CHECK ("status" IN ('SCHEDULED', 'COMPLETED', 'CANCELLED', 'RESCHEDULED'));
ALTER TABLE "interviews" ADD CONSTRAINT "chk_interviews_round"
CHECK ("round" >= 1);

-- 2.7 Tabel interview_feedback
CREATE TABLE "interview_feedback" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "interview_id" UUID NOT NULL,
    "interviewer_id" UUID NOT NULL,
    "rating" INTEGER NOT NULL,
    "recommendation" VARCHAR(50) NOT NULL,
    "strengths" TEXT,
    "weaknesses" TEXT,
    "comments" TEXT,
    "submitted_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    CONSTRAINT "interview_feedback_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "interview_feedback_interview_interviewer_key" UNIQUE ("interview_id", "interviewer_id")
);
CREATE INDEX "interview_feedback_interview_id_idx" ON "interview_feedback"("interview_id");
CREATE INDEX "interview_feedback_interviewer_id_idx" ON "interview_feedback"("interviewer_id");
ALTER TABLE "interview_feedback" ADD CONSTRAINT "interview_feedback_interview_id_fkey"
FOREIGN KEY ("interview_id") REFERENCES "interviews"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "interview_feedback" ADD CONSTRAINT "interview_feedback_interviewer_id_fkey"
FOREIGN KEY ("interviewer_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- CHECK constraints interview_feedback
ALTER TABLE "interview_feedback" ADD CONSTRAINT "chk_interview_feedback_rating"
CHECK ("rating" >= 1 AND "rating" <= 5);
ALTER TABLE "interview_feedback" ADD CONSTRAINT "chk_interview_feedback_recommendation"
CHECK ("recommendation" IN ('STRONG_HIRE', 'HIRE', 'NO_HIRE', 'STRONG_NO_HIRE'));
```

---

### 13.2 Keamanan Transaksi Migrasi, Diagnostik & Rencana Rollback

#### A. Kemampuan Atomik Transaksional PostgreSQL

- **Transactional DDL**: PostgreSQL mendukung eksekusi DDL transaksional penuh. Pernyataan `CREATE TABLE`, `ALTER TABLE`, `ADD CONSTRAINT`, dan `CREATE INDEX` standar dapat dieksekusi secara atomik di dalam satu blok `BEGIN ... COMMIT`. Jika terjadi `RAISE EXCEPTION` pada preflight check atau error sintaksis, seluruh perubahan skema otomatis di-rollback ke titik awal sebelum migrasi dimulai.
- **Batasan Operasi Non-Transaksional**: Sintaks `CREATE INDEX CONCURRENTLY` **tidak dapat dijalankan** di dalam blok transaksi (`ERROR: 25001`). Oleh karena itu, seluruh indeks dalam skrip migrasi Phase 1.2-C menggunakan `CREATE INDEX` standar, memastikan kompatibilitas 100% dengan runner transaksi Prisma Migrate.

#### B. Query Diagnostik Pra-Migrasi (DBA Pre-Check)

Sebelum menjalankan migrasi, pengembang/DBA disarankan menjalankan query diagnostik berikut secara manual:

```sql
-- 1. Deteksi CandidateProfile tanpa relasi user
SELECT cp.id, cp.user_id
FROM candidate_profiles cp
LEFT JOIN users u ON cp.user_id = u.id
WHERE cp.user_id IS NOT NULL AND u.id IS NULL;

-- 2. Deteksi Format Email Invalid pada Users (Pemeriksaan Format Struktural Dasar)
-- Catatan: Kueri regex ini adalah basic structural validation untuk mendeteksi data rusak/terpotong, bukan RFC 5322 penuh
SELECT u.id, u.email
FROM candidate_profiles cp
JOIN users u ON cp.user_id = u.id
WHERE u.email IS NULL
   OR trim(u.email) = ''
   OR u.email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$';

-- 3. Deteksi Duplikasi Email Kanonik Antar Pelamar
SELECT lower(trim(u.email)) AS normalized_email, COUNT(*)
FROM candidate_profiles cp
JOIN users u ON cp.user_id = u.id
GROUP BY lower(trim(u.email))
HAVING COUNT(*) > 1;
```

#### C. Penanganan Kegagalan Migrasi (Failure Recovery)

Jika migrasi mengalami kegagalan di tengah jalan (misal: preflight check menemukan duplikasi data):

1. Periksa status migrasi menggunakan:
   ```bash
   pnpm --filter @repo/api exec prisma migrate status
   ```
2. Database tidak berada dalam kondisi setengah jadi (_dirty schema_) karena PostgreSQL melakukan _atomic rollback_. Namun Prisma mencatat baris kegagalan di tabel `_prisma_migrations`.
3. Bersihkan status kegagalan di Prisma runner:
   ```bash
   pnpm --filter @repo/api exec prisma migrate resolve --rolled-back "<migration_folder_name>"
   ```
4. Lakukan resolusi manual terhadap anomali data (misal: berkoordinasi dengan pengguna terkait email duplikat), lalu jalankan kembali `prisma migrate deploy`.

#### D. Kebijakan Rollback: Development vs Production

- **Lingkungan Development**:
  Rollback bersih dapat dilakukan dengan script teardown berikut jika diperlukan pengujian ulang:

  ```sql
  -- Rollback Khusus Development (Hanya jika belum ada live traffic)
  DROP TABLE IF EXISTS "interview_feedback" CASCADE;
  DROP TABLE IF EXISTS "interviews" CASCADE;
  DROP TABLE IF EXISTS "application_stage_histories" CASCADE;
  DROP TABLE IF EXISTS "candidate_documents" CASCADE;
  DROP TABLE IF EXISTS "job_applications" CASCADE;
  DROP TABLE IF EXISTS "job_vacancies" CASCADE;
  DROP TABLE IF EXISTS "departments" CASCADE;
  DROP FUNCTION IF EXISTS prevent_stage_history_mutation() CASCADE;

  -- Rollback CandidateProfile Struktur Legacy
  ALTER TABLE "candidate_profiles" DROP CONSTRAINT IF EXISTS "candidate_profiles_user_id_fkey";
  ALTER TABLE "candidate_profiles" DROP CONSTRAINT IF EXISTS "chk_candidate_profiles_email_normalized";
  ALTER TABLE "candidate_profiles" DROP CONSTRAINT IF EXISTS "chk_candidate_profiles_name_not_empty";
  DROP INDEX IF EXISTS "candidate_profiles_email_key";
  DROP INDEX IF EXISTS "candidate_profiles_user_id_key";
  ALTER TABLE "candidate_profiles" DROP COLUMN IF EXISTS "name";
  ALTER TABLE "candidate_profiles" DROP COLUMN IF EXISTS "email";
  ALTER TABLE "candidate_profiles" ALTER COLUMN "user_id" SET NOT NULL;
  ALTER TABLE "candidate_profiles" ADD CONSTRAINT "candidate_profiles_user_id_key" UNIQUE ("user_id");
  ALTER TABLE "candidate_profiles" ADD CONSTRAINT "candidate_profiles_user_id_fkey"
  FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  ```

- **Lingkungan Production**:
  - **DILARANG KERAS** menjalankan `DROP COLUMN name, email` atau `DROP TABLE` secara otomatis pada production setelah ada berkas lamaran yang masuk!
  - Menghapus kolom identitas atau tabel lamaran pada production akan mengakibatkan hilangnya data pelamar secara permanen, memicu pelanggaran UU PDP, dan menghancurkan rekam jejak legal perusahaan.
  - Jika ditemukan _bug_ atau kebutuhan perubahan setelah deploy ke production, prosedur resmi adalah **Forward-Fix Migration** (membuat migrasi baru non-destruktif untuk perbaikan), bukan melakukan _destructive rollback_.

---

## 14. Security & Privacy Considerations

1. **Kepatuhan Regulasi Privasi (UU PDP No. 27/2022)**:
   - Data pelamar dilindungi dari paparan publik. Alamat rumah dan telepon bersifat opsional pada formulir dasar untuk meminimalkan paparan data pribadi (_data minimization_).
   - Kolom `privacy_consent_at` mewajibkan bukti timestamp eksplisit dari server, bukan default database otomatis.
   - Kolom `privacy_policy_version` mencatat versi persetujuan legal yang disepakati subjek data.
2. **Pemberian Hak Penghapusan (Right to Erasure)**:
   - Apabila kandidat meminta hak penghapusan data sesuai Pasal 8 UU PDP, sistem menjalankan prosedur anonymization/redaction:
     - `candidate_profiles` dan snapshot lamaran diredaksi menjadi data anonim.
     - Berkas fisik pada local private storage dihapus permanen.
     - Relasi `ON DELETE RESTRICT` pada `job_applications`, `application_stage_histories`, dan `interview_feedback` memastikan data audit agregat hiring tetap utuh tanpa kebocoran data personal.
3. **Penyimpanan Berkas Privat & Keamanan Akses Streaming**:
   - Berkas resume/CV disimpan pada filesystem privat VPS dengan UUID path acak di luar direktori web publik. Akses hanya diberikan melalui _Authorized Streaming Controller_ setelah otentikasi JWT dan otorisasi RBAC staf diverifikasi.

---

## 15. Outstanding Risks & Open Decisions

Semua aspek arsitektur dan bisnis telah terdefinisi secara presisi:

1. `application_number`: Format `APP-YYYYMMDD-XXXXX` telah disepakati.
2. Kebijakan Retensi: `ON DELETE RESTRICT` pada semua data historis telah disepakati.
3. Integritas Dokumen: Composite FK `(application_id, candidate_id)` telah disepakati.
4. Identitas Kandidat: 1 Email = 1 Profile (`UNIQUE`), mendukung multi-lamaran posisi berbeda.
5. Re-application: Diizinkan jika status terakhir `REJECTED`, dicegah jika status terakhir aktif atau terminal penutup (`WITHDRAWN`/`HIRED`), diserialisasi via canonical two-key `pg_advisory_xact_lock(hashtext(candidate_id::text), hashtext(vacancy_id::text))`.
6. User Relation: Relasi opsional 1:1 ditegakkan via unique index standar `candidate_profiles_user_id_key` (mengizinkan banyak baris dengan `user_id = NULL`).
7. File Storage MVP: Private local filesystem storage (`D:/mso-storage/private` pada Dev Windows dan `/var/lib/recruitment-management/storage/private` pada Prod Linux VPS) dengan abstraksi interface `FileStorageService`, siap mendukung Object Storage (S3/MinIO) pada Post-MVP.
8. Worker Fencing & DDL Integration (Pilihan 1): Seluruh kolom worker dimasukkan ke dalam DDL resmi Phase 1.2-C, alur pemrosesan menggunakan attempt path unik imutabel, CAS finalization, heartbeat lease renewal, dan quarantine reaper dengan pencocokan persis serta penanganan ambiguitas.

_Risiko Operasional & Mitigasi Teknis_:

1. **Hash Collision pada Advisory Lock**:
   - Fungsi `hashtext()` menghasilkan integer bertanda 32-bit. Menggabungkan dua integer memberikan ruang $2^{64}$, namun **bukan collision-free**.
   - Mitigasi: Collision hanya memicu serialisasi antrean tambahan sementara (_temporary queueing_) antar-pelamar yang tidak terkait tanpa korupsi data. Integritas data terhadap duplikasi lamaran aktif dijamin 100% oleh Partial Unique Index `uq_active_application_per_candidate_vacancy` di level fisik PostgreSQL.
2. **Pengendalian Risiko Deadlock**:
   - Urutan penguncian didisiplinkan secara seragam di seluruh alur: (1) Advisory Lock kandidat-lowongan, (2) Vacancy Row Lock, (3) Kueri lamaran terakhir, (4) DML. Urutan yang konsisten ini mengendalikan risiko saling tunggu (_circular wait_).
3. **Keterbatasan Atomisitas Database vs Filesystem**:
   - PostgreSQL dan OS filesystem adalah dua engine berbeda. Mitigasi: Worker menulis ke path percobaan unik imutabel (`documents/.../attempt-<token>.<ext>`), lalu melakukan conditional CAS update di database. Hanya attempt pemenang CAS yang menjadi aktif; attempt yang gagal terpagari (_fenced out_) dan berkasnya dibersihkan secara aman tanpa risiko menimpa berkas attempt lain.
4. **Orphan Quarantine Reaper & Trade-Off Tanpa Upload Reservation**:
   - Usia berkas > 2 jam dan kueri exact `storage_key` bernilai `null` bukan bukti definitif bahwa berkas aman dihapus, karena tidak membuktikan ketiadaan request atau transaksi database yang masih tertunda/lambat dan masih dapat melakukan commit.
   - Mitigasi: Seluruh berkas tanpa metadata yang masih memiliki potensi transaksi tertunda wajib masuk ke _Unresolved Reconciliation Queue_. Berkas hanya boleh dihapus jika terdapat bukti tambahan definitif yang menjamin tidak ada proses, request, atau transaksi aktif yang masih dapat melakukan commit. Jika jaminan tidak tersedia, berkas dipertahankan untuk rekonsiliasi.
   - Trade-off resmi: Keselamatan data pelamar (_zero data loss_) diprioritaskan mutlak di atas otomatisasi penghapusan orphan, sembari mempertahankan keputusan MVP tanpa upload reservation.
5. **Hasil Commit Transaksi Tidak Pasti (Uncertain Commit Outcome)**:
   - Error koneksi, socket hangup, atau driver timeout saat mengeksekusi `COMMIT` tidak membuktikan transaksi telah dibatalkan di database. PostgreSQL mungkin telah berhasil menyimpan baris metadata `candidate_documents`.
   - Mitigasi: Sistem membedakan secara eksplisit antara _definite rollback_ dan _indeterminate commit outcome_. Pada indeterminate commit outcome, metadata tidak ditemukan (`null`) TIDAK BOLEH dianggap sebagai bukti rollback (karena kueri dari koneksi lain dapat membaca `null` sebelum commit pertama selesai). Berkas fisik wajib dipertahankan dan dialihkan ke _Unresolved Reconciliation Queue_. Berkas fisik hanya boleh dihapus jika terbukti definite rollback DAN metadata tidak ditemukan di database. Jika metadata ditemukan, berkas dilindungi untuk antrean worker aktivasi.
6. **Keterbatasan OS File Lock & mtime pada Linux VPS**:
   - Sistem operasi POSIX/Linux secara default menggunakan _advisory file locking_, bukan _mandatory_. Alur upload HTTP standar tidak memegang mandatory kernel lock. Ketiadaan OS lock dan mtime yang statis hanya membuktikan I/O byte fisik berhenti sesaat, bukan bukti transaksi database telah gagal.
   - Mitigasi: Tanpa upload reservation di MVP, berkas karantina tanpa record database tidak boleh diasumsikan 100% aman dihapus hanya karena ketiadaan lock, mtime statis, atau usia berkas; berkas wajib dialihkan ke antrean rekonsiliasi (_unresolved reconciliation queue_).
7. **Race Condition Attempt Reaper vs Worker CAS**:
   - Celah waktu antara pemeriksaan database dan eksekusi unlink filesystem saat worker sedang memfinalisasi CAS.
   - Mitigasi: Attempt reaper membuka transaksi database dan memperoleh penguncian tingkat baris `SELECT ... FOR UPDATE` pada `candidate_documents`. Penguncian ini menserialisasi reaper dengan worker CAS secara atomik. Jika attempt sedang memiliki lease aktif atau telah menjadi `storage_key` aktif, penghapusan dibatalkan. Jika unlink filesystem gagal, transaksi di-rollback dan dialihkan ke rekonsiliasi.

---

## 16. Final Implementation Readiness Checklist

Evaluasi kejujuran kesiapan teknis (_Honest Readiness Assessment_):

- [x] **Safe Cleanup terhadap Uncertain Commit Outcome**: `safeCleanupQuarantine()` membedakan secara eksplisit antara definite rollback dan indeterminate commit outcome; untuk definite rollback, penghapusan hanya dilakukan jika verifikasi database berhasil dan metadata tidak ditemukan; untuk indeterminate commit outcome, metadata `null` TIDAK BOLEH dianggap bukti rollback sehingga berkas fisik wajib dipertahankan dan dialihkan ke Unresolved Reconciliation Queue; jika metadata ditemukan, berkas dilindungi untuk antrean worker.
- [x] **Orphan Quarantine Reaper & Trade-Off Tanpa Upload Reservation**: Menolak anggapan bahwa usia berkas > 2 jam + metadata `null` adalah bukti aman dihapus; seluruh berkas tanpa metadata yang memiliki kemungkinan transaksi tertunda wajib masuk ke Unresolved Reconciliation Queue; penghapusan fisik hanya diizinkan jika ada bukti tambahan definitif yang menjamin tidak ada proses/transaksi aktif yang dapat commit; mempertahankan keputusan MVP tanpa upload reservation dengan memprioritaskan keselamatan data pelamar (zero data loss) di atas otomatisasi orphan reaper.
- [x] **Evaluasi Realistis OS File Lock & mtime pada Linux VPS**: Pengakuan tegas keterbatasan advisory lock POSIX dan mtime statis, mempertahankan keputusan MVP tanpa upload reservation, serta mengalihkan berkas yang tak dapat dibuktikan aman ke unresolved reconciliation queue alih-alih dihapus agresif.
- [x] **Koordinasi Attempt Reaper & Worker CAS via Row-Level Lock**: Attempt reaper mengunci baris dokumen secara eksklusif via `SELECT ... FOR UPDATE` di dalam transaksi PostgreSQL, menserialisasi eksekusi dengan worker CAS, melindungi sewa aktif dan berkas aktif, serta me-rollback dan mengalihkan ke rekonsiliasi jika terjadi kegagalan unlink.
- [x] **Vacancy Row Locking Nyata**: Re-validasi lowongan di dalam transaksi dieksekusi menggunakan shared read lock `FOR SHARE` dan mengevaluasi ulang 4 kondisi wajib yang konsisten dengan preflight sebagai Single Source of Truth.
- [x] **Kanonisasi Advisory Lock Pasangan Candidate-Vacancy**: Advisory lock tingkat transaksi dieksekusi dengan derivasi kanonikal `pg_advisory_xact_lock(hashtext(c_id), hashtext(v_id))` via `$queryRaw`, simetris antara public submission dan recruiter mutation, dengan pengakuan jujur potensi hash collision dan peran partial unique index sebagai benteng fisik database terakhir.
- [x] **Deterministic Ordering Riwayat Lamaran**: Kueri status lamaran terakhir menggunakan unique tie-breaker `ORDER BY applied_at DESC, created_at DESC, id DESC LIMIT 1` pada preflight dan in-transaction setelah lock diperoleh.
- [x] **Worker Filesystem Fencing Terjamin**: Worker menulis berkas ke path percobaan unik dan imutabel (`attempt-<lease_token>`), memvalidasi sewa via heartbeat jika scan lama, dan melakukan CAS finalization bersyarat sehingga stale attempt tidak dapat menimpa berkas attempt baru.
- [x] **Konsistensi DDL Worker Metadata (Pilihan 1)**: Seluruh kolom worker (`lease_owner`, `lease_token`, `lease_expires_at`, `retry_count`, `next_retry_at`, `failure_code`), indeks komposit `candidate_documents_claim_idx`, dan CHECK constraint telah dimasukkan ke DDL utama Phase 1.2-C.
- [x] **Quarantine Reaper Defensif & Bebas Kontradiksi**: Perlindungan 100% seluruh dokumen bereferensi sah (`PENDING`, `SCANNING`, `CLEAN` dilindungi penuh; `INFECTED`, `FAILED` dipisahkan ke job retensi audit); pencocokan exact storage key; jeda 2 jam diperlakukan sebagai mitigasi heuristik konservatif dengan mekanisme review untuk status ambigu.
- [x] **Konfigurasi Path Storage Resmi**: Menggunakan `D:/mso-storage/private` (Dev Windows) dan `/var/lib/recruitment-management/storage/private` (Prod Linux VPS) di luar source code dan web root publik, streaming terproteksi, batas ukuran 5 MB, dan relative `storage_key` di database.
- [x] **Transaction Boundary Aman**: Operasi filesystem dipisahkan ke temporary quarantine; transaksi database PostgreSQL murni mengelola data relasional secara atomik.
- [x] **Zero Side Effect CandidateProfile**: Validasi preflight memeriksa ketersediaan lowongan dan re-application; mutasi profil kandidat berada dalam transaksi yang sama dengan lamaran sehingga ikut rollback jika gagal.
- [x] **CHECK Constraints Terintegrasi**: 100% CHECK constraints tercantum di SQL DDL Bagian 13.1, spesifikasi kolom Bagian 5, dan matriks Bagian 8 dengan sintaks seimbang dan valid.
- [x] **Relasi Opsional 1:1 Terkoreksi**: Unique index standar `candidate_profiles_user_id_key` terdefinisi di SQL (mengizinkan banyak baris NULL) dan dipetakan konsisten dengan Prisma `@unique`.
- [x] **Immutability Histori Dijamin**: Tiga lapis perlindungan (FK RESTRICT, append-only repository, dan trigger DDL) telah didefinisikan secara transparan.
- [x] **Preflight Check Nir-Placeholder**: Validasi pra-migrasi menolak data yatim, format email invalid (via regex struktural dasar), dan duplikasi email dengan abort yang aman.
- [x] **Keamanan Transaksi & Rollback**: DDL transaksional terverifikasi, batasan CONCURRENTLY dihindari, dan pemisahan dev rollback vs prod forward-fix ditegaskan.
- [x] **Keputusan Bisnis Terjaga**: Kandidat tanpa akun, 1 email = 1 profil, re-application terproteksi partial index, composite FK dokumen aktif.

---

**STATUS AKHIR**: DESIGN REVIEW — PENDING OWNER APPROVAL  
Seluruh temuan audit teknis (A s.d. G) telah diselaraskan ke dalam dokumen desain. Dokumen ini diserahkan untuk peninjauan dan persetujuan resmi project owner sebelum implementasi skema (Phase 1.2-C / Phase 1.3) dapat dimulai.
