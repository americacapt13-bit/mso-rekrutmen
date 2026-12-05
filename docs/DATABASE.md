# Database Blueprint

## 1. Database Principles

- PostgreSQL sebagai relational database utama.
- Prisma sebagai ORM dan migration tooling.
- Gunakan UUID primary key untuk entitas utama.
- Gunakan `timestamptz` untuk timestamp yang mewakili waktu absolut.
- Simpan waktu dalam UTC; tampilkan sesuai timezone pengguna/perusahaan.
- Terapkan foreign key, unique constraint, check constraint, dan index sesuai kebutuhan.
- Hindari menyimpan file binary CV di database; simpan file di private local filesystem (`FILE_STORAGE_ROOT`) di luar web root pada VPS (dengan S3/MinIO sebagai opsi pengembangan masa depan).
- Jangan menambahkan index tanpa memahami pola query dan biaya write.
- Semua migration harus versioned, direview, dan dapat diuji di staging.

## 2. Domain Modules and Core Tables

### A. Implemented & Frozen Database Schema (Phase 1.2-C Baseline)

Skema database berikut telah selesai diimplementasikan, diverifikasi, dan dibekukan (**FROZEN**). Dilarang mengubah migration yang telah diterapkan.

#### Identity and Access Control (F1.2-A, F1.2-B)

- `users`: Akun staf/karyawan internal perusahaan.
- `roles`: Definisi peran (5 initial system roles: `super-admin`, `hr-manager`, `recruiter`, `interviewer`, `management`).
- `permissions`: Hak izin granular dengan format `resource.action`.
- `user_roles`: Pemetaan many-to-many pengguna dan peran (composite PK).
- `role_permissions`: Pemetaan many-to-many peran dan izin (composite PK).
- `menus`: Struktur hierarki pohon navigasi menu dinamis.
- `menu_permissions`: Pemetaan menu dan izin visibilitas (composite PK).

#### Recruitment Core (F1.2-C)

- `departments`: Departemen/divisi perusahaan.
- `job_vacancies`: Lowongan pekerjaan dengan status resmi: `DRAFT`, `PUBLISHED`, `CLOSED`, `ARCHIVED`.
- `candidate_profiles`: Profil pelamar publik independen (berdiri sendiri tanpa akun `users`, `userId` nullable).
- `job_applications`: Lamaran pekerjaan dengan `application_number` unik, composite unique `(id, candidate_id)`, dan proteksi partial unique index `uq_active_application_per_candidate_vacancy`.
- `candidate_documents`: Metadata dokumen dengan composite FK `(application_id, candidate_id)`, relative storage key ke private local filesystem VPS, serta kolom worker lease & retry fencing.
- `application_stage_histories`: Audit trail tahapan seleksi dengan trigger immutability `trg_protect_stage_histories_immutability` (menolak UPDATE dan DELETE).
- `interviews`: Penjadwalan interview (status: `SCHEDULED`, `COMPLETED`, `CANCELLED`).
- `interview_feedback`: Evaluasi feedback interviewer dengan unique constraint `(interview_id, interviewer_id)`.

---

### B. Proposed New Migrations (Spesifikasi Persistensi Tambahan Phase 1.3)

Sembilan usulan migrasi terpisah dirancang untuk mendukung kapabilitas fungsional Phase 1.3 dan **TIDAK MENGUBAH** tabel baseline Phase 1.2-C:

1. `add_user_sessions`: Penyimpanan sesi internal multi-perangkat dan rotasi token RS256 di PostgreSQL (MVP).
2. `add_password_reset_tokens`: Siklus hidup token reset password sekali pakai untuk pengguna internal (hashed at rest).
3. `add_business_audit_logs`: Pencatatan jejak audit operasional bisnis rekrutmen (append-only).
4. `add_security_event_logs`: Pencatatan log peristiwa keamanan dan deteksi ancaman (terpisah dari audit bisnis, append-only).
5. `add_interview_feedback_revisions`: Buku besar revisi evaluasi append-only dengan FK ke `interview_feedback.id` (immutable history).
6. `add_feedback_revision_requests`: Pelacakan permintaan klarifikasi/revisi evaluasi dari HR Manager kepada panelis interviewer (non-approval workflow).
7. `add_idempotency_records`: Penyimpanan snapshot respon, pencegahan submission ganda publik, dan atomic reclamation kunci kedaluwarsa.
8. `add_email_outbox`: Antrean pesan keluar asinkron untuk pengiriman email transaksional pelamar dan staf.
9. `enhance_job_vacancies_closure_tracking`: Penambahan kolom `application_deadline_at`, `closed_at`, dan `closed_by_id` FK ke `users(id)` untuk audit penutupan lowongan.

## 3. Suggested Fields

Fields berikut adalah baseline konseptual. Sesuaikan dengan kebutuhan bisnis sebelum migration final.

### users

Tabel `users` khusus digunakan untuk akun pengguna internal perusahaan (karyawan/staf) yang terautentikasi pada MVP. Kandidat publik tidak menggunakan tabel ini.

- `id` UUID PK (default `gen_random_uuid()`)
- `email` VARCHAR(255) UNIQUE (normalized lowercase)
- `username` VARCHAR(50) UNIQUE nullable
- `name` VARCHAR(255)
- `password_hash` VARCHAR(255) nullable (Argon2id format; nullable untuk akun SSO/OAuth)
- `status` `user_status` ENUM:
  - `ACTIVE`: Akun aktif dan dapat login serta mengakses fitur sesuai permission.
  - `PENDING_VERIFICATION`: Akun baru dibuat, menunggu verifikasi email/aktivasi; login dibatasi sebelum verifikasi.
  - `SUSPENDED`: Akun dibekukan oleh administrator karena pelanggaran/alasan keamanan; login ditolak segera.
  - `DEACTIVATED`: Akun dinonaktifkan oleh pengguna atau administrator; sesi aktif di-revoke.
- `email_verified_at` TIMESTAMPTZ(6) nullable
- `password_changed_at` TIMESTAMPTZ(6) nullable (digunakan untuk memicu session revocation jika password diubah)
- `last_login_at` TIMESTAMPTZ(6) nullable
- `created_at` TIMESTAMPTZ(6) default CURRENT_TIMESTAMP
- `updated_at` TIMESTAMPTZ(6)
- `deleted_at` TIMESTAMPTZ(6) nullable (soft delete untuk retensi hukum dan audit trail)
- **Indexes**: `users_pkey`, `users_email_key` (UNIQUE), `users_username_key` (UNIQUE), `users_status_idx`. _(Catatan: index non-unique tambahan pada `email` telah dihapus karena kolom tersebut sudah dilindungi oleh unique index)._

#### Strategi Normalisasi & Keunikan Email (Two-Layer Defense):

1. **Database Layer (Hard Invariant)**:
   - Standar PostgreSQL `VARCHAR(255) UNIQUE` (`users_email_key`) menjamin tidak ada email ganda.
   - Database CHECK constraint `chk_users_email_normalized`:
     ```sql
     ALTER TABLE "users" ADD CONSTRAINT "chk_users_email_normalized"
     CHECK (
         "email" <> ''
         AND "email" = lower(trim("email"))
     );
     ```
     Constraint ini menolak secara mutlak setiap percobaan insert/update nilai email yang berupa string kosong (`''`), mengandung huruf kapital, atau memiliki spasi di awal/akhir (leading/trailing whitespace).
   - **Alasan Tidak Menggunakan CITEXT**: Menghindari dependensi pada ekstensi eksternal PostgreSQL yang mensyaratkan hak `SUPERUSER` pada beberapa platform database terkelola (AWS RDS, GCP Cloud SQL, Supabase), menjaga portabilitas DDL 100%, serta menghindari inkonsistensi perilaku collation lintas platform.

2. **Application / Use Case Layer (Fase 1.3+)**:
   - Menjadi tanggung jawab use case (misalnya `CreateUserUseCase`, `AuthenticateUseCase`) untuk secara kanonik membersihkan dan menormalisasi input pengguna menggunakan `email.trim().toLowerCase()` sebelum query atau operasi persistensi dieksekusi.
   - Database CHECK constraint bertindak sebagai safety net level terendah apabila terjadi bug pada application layer atau query manual dari database tool.

### candidate_profiles

Tabel `candidate_profiles` menyimpan profil dan data pelamar kerja yang diajukan melalui public recruitment form secara independen dari tabel `users`. Pada MVP, kandidat tidak memiliki akun login pengguna dan tidak memiliki entri pada tabel `users`.

- `id` UUID PK (default `gen_random_uuid()`)
- `name` VARCHAR(255) (nama lengkap pelamar)
- `email` VARCHAR(255) (normalized lowercase; kontak utama pelamar)
- `phone` VARCHAR(30) nullable
- `date_of_birth` DATE nullable (hanya tanggal, tanpa komponen waktu/zona)
- `address` TEXT nullable (diminimalkan sesuai prinsip UU PDP)
- `linkedin_url` VARCHAR(255) nullable
- `portfolio_url` VARCHAR(255) nullable
- `summary` TEXT nullable
- `created_at` TIMESTAMPTZ(6) default CURRENT_TIMESTAMP
- `updated_at` TIMESTAMPTZ(6)
- **Indexes**: `candidate_profiles_pkey`, `candidate_profiles_email_idx`.
- **Relasi**: Entitas kandidat berdiri sendiri (_standalone_) dan independen dari `users`. Tidak ada relasi wajib `user_id` antara `users` dan `candidate_profiles` pada MVP.
- **Kompatibilitas Akun Kandidat Masa Depan (Post-MVP)**: Jika portal kandidat mandiri dengan autentikasi diimplementasikan di masa depan, relasi akun dapat diperkenalkan dengan menambahkan kolom opsional `user_id UUID UNIQUE nullable FK ke users(id) ON DELETE SET NULL` melalui migrasi terpisah yang disetujui, tanpa merusak identitas profil kandidat maupun riwayat lamaran yang sudah ada.

### roles

Tabel `roles` mendefinisikan kelompok hak akses pengguna internal.

- `id` UUID PK (default `gen_random_uuid()`)
- `name` VARCHAR(100) NOT NULL (nama tampilan role, e.g. "HR Manager")
- `slug` VARCHAR(50) UNIQUE NOT NULL (canonical identifier, e.g. "hr-manager")
- `description` VARCHAR(255) nullable
- `is_system` BOOLEAN NOT NULL DEFAULT true (true untuk initial system roles; false untuk custom roles buatan administrator)
- `is_active` BOOLEAN NOT NULL DEFAULT true
- `created_at` TIMESTAMPTZ(6) default CURRENT_TIMESTAMP
- `updated_at` TIMESTAMPTZ(6)
- **Constraints & Indexes**:
  - `roles_pkey` (PRIMARY KEY)
  - `roles_slug_key` (UNIQUE INDEX)
  - `roles_is_active_idx` (INDEX)
  - `chk_roles_slug_normalized`: CHECK (`slug <> '' AND slug = lower(trim(slug))`)
- **Initial System Roles**:
  - `super-admin`: Full system administration, security, and access control.
  - `hr-manager`: Recruitment workflow oversight, stage decisions, and department coordination.
  - `recruiter`: Candidate screening, application pipeline management, and interview coordination.
  - `interviewer`: Conducting candidate interviews and submitting structured evaluation feedback.
  - `management`: Executive reporting, recruitment analytics, and hiring overview.
    _(Catatan: Role Candidate ditiadakan dari initial seed)._
- **Seed Behaviour**: Dijalankan secara idempoten via `pnpm db:seed` (`apps/api/prisma/seed.ts`), menggunakan upsert pada slug sehingga aman dijalankan berulang tanpa duplikasi atau menimpa modifikasi custom role.

### permissions

Tabel `permissions` mendefinisikan hak izin granular pada tindakan dan resource bisnis.

- `id` UUID PK (default `gen_random_uuid()`)
- `resource` VARCHAR(50) NOT NULL (identifier resource, e.g. "vacancies", "applications")
- `action` VARCHAR(50) NOT NULL (identifier aksi, e.g. "view", "create", "screening")
- `key` VARCHAR(100) UNIQUE NOT NULL (canonical key format `resource.action`, e.g. "vacancies.view")
- `description` VARCHAR(255) nullable
- `created_at` TIMESTAMPTZ(6) default CURRENT_TIMESTAMP
- `updated_at` TIMESTAMPTZ(6)
- **Constraints & Indexes**:
  - `permissions_pkey` (PRIMARY KEY)
  - `permissions_key_key` (UNIQUE INDEX)
  - `permissions_resource_action_key` (COMPOSITE UNIQUE INDEX pada `(resource, action)`)
  - `chk_permissions_key_canonical`: CHECK (`resource <> '' AND resource = lower(trim(resource)) AND action <> '' AND action = lower(trim(action)) AND key = (resource || '.' || action)`)

### user_roles

Tabel junction yang menghubungkan akun staf internal (`users`) dengan peran hak akses (`roles`).

- `user_id` UUID NOT NULL (FK ke `users.id` ON DELETE CASCADE)
- `role_id` UUID NOT NULL (FK ke `roles.id` ON DELETE CASCADE)
- `created_at` TIMESTAMPTZ(6) default CURRENT_TIMESTAMP
- **Constraints & Indexes**:
  - `user_roles_pkey`: Composite Primary Key `(user_id, role_id)`. Mencegah penugasan role ganda yang identik pada satu pengguna.
  - `user_roles_role_id_idx`: B-Tree index untuk pencarian pengguna berdasarkan role.
- **Dukungan Multiple Roles**: Seorang staf internal dapat memiliki satu atau lebih peran hak akses secara fleksibel (misal: seorang Recruiter sekaligus diberi peran Interviewer).

### role_permissions

Tabel junction yang menetapkan daftar izin (`permissions`) ke dalam peran (`roles`).

- `role_id` UUID NOT NULL (FK ke `roles.id` ON DELETE CASCADE)
- `permission_id` UUID NOT NULL (FK ke `permissions.id` ON DELETE CASCADE)
- `created_at` TIMESTAMPTZ(6) default CURRENT_TIMESTAMP
- **Constraints & Indexes**:
  - `role_permissions_pkey`: Composite Primary Key `(role_id, permission_id)`. Mencegah duplikasi mapping izin pada role yang sama.
  - `role_permissions_permission_id_idx`: B-Tree index untuk reverse lookup role berdasarkan permission.

### menus

Tabel `menus` mendefinisikan struktur navigasi hirarkis dinamis untuk antarmuka pengguna internal.

- `id` UUID PK (default `gen_random_uuid()`)
- `parent_id` UUID nullable (self-referencing FK ke `menus.id` ON DELETE SET NULL)
- `label` VARCHAR(100) NOT NULL (label navigasi menu)
- `route_name` VARCHAR(100) nullable (nama rute aplikasi yang valid)
- `icon` VARCHAR(50) nullable (identifier ikon dari allowlist frontend)
- `sort_order` INTEGER NOT NULL DEFAULT 0
- `is_visible` BOOLEAN NOT NULL DEFAULT true
- `is_active` BOOLEAN NOT NULL DEFAULT true
- `created_at` TIMESTAMPTZ(6) default CURRENT_TIMESTAMP
- `updated_at` TIMESTAMPTZ(6)
- **Constraints & Indexes**:
  - `menus_pkey` (PRIMARY KEY)
  - `menus_parent_id_idx` (INDEX untuk query anak-menu)
  - `menus_sort_order_idx` (INDEX untuk pengurutan tampilan menu)
  - `chk_menus_no_direct_self_reference`: CHECK (`parent_id IS NULL OR id <> parent_id`). Mencegah menu menjadi parent dari dirinya sendiri secara langsung.
- **Perilaku Penghapusan Parent**: `ON DELETE SET NULL` memastikan jika menu induk dihapus, menu-menu anak tidak terhapus secara destruktif (_uncontrolled cascade_), melainkan berpindah menjadi root menu.

### menu_permissions

Tabel junction yang menghubungkan menu navigasi dengan hak izin yang mengontrol visibilitasnya.

- `menu_id` UUID NOT NULL (FK ke `menus.id` ON DELETE CASCADE)
- `permission_id` UUID NOT NULL (FK ke `permissions.id` ON DELETE CASCADE)
- `created_at` TIMESTAMPTZ(6) default CURRENT_TIMESTAMP
- **Constraints & Indexes**:
  - `menu_permissions_pkey`: Composite Primary Key `(menu_id, permission_id)`.
  - `menu_permissions_permission_id_idx`: B-Tree index untuk reverse lookup menu berdasarkan permission.
- **Konvensi Visibilitas Menu (OR Semantics)**: Menu yang terhubung dengan satu atau lebih permission akan terlihat jika pengguna internal memiliki setidaknya salah satu izin yang dipetakan (_OR logic_). Menu tanpa pemetaan izin terlihat oleh semua pengguna terautentikasi (selama aktif & visible). Visibilitas menu murni kebutuhan presentasi UI dan bukan pengganti otorisasi backend.

#### Kebijakan Deletion & Siklus Hidup Akun Pengguna Internal (User Lifecycle Policy):

1. **Deaktivasi Akun (`DEACTIVATED`)**:
   - Merupakan mekanisme standar dan non-destruktif untuk penutupan/penonaktifan akun staf internal oleh administrator.
   - Menetapkan status `status = 'DEACTIVATED'`. Sesi pengguna internal segera di-revoke.
   - Seluruh record `users` tetap tersimpan secara fisik di database sehingga data historis (audit logs, assignment rekrutmen, umpan balik interview) tetap utuh untuk kebutuhan audit dan kepatuhan.

2. **Soft Deletion (`deleted_at`)**:
   - Dilakukan dengan mengisi timestamp `deleted_at = CURRENT_TIMESTAMP`.
   - Record tidak dihapus secara fisik dari tabel PostgreSQL.
   - Semua use case operasional wajib memfilter record aktif menggunakan klausa `WHERE deleted_at IS NULL`.
   - Menjaga integritas relasional dan jejak audit sesuai masa retensi hukum yang disyaratkan UU Perlindungan Data Pribadi (UU PDP).

3. **Hard Deletion (Penghapusan Fisik)**:
   - Tindakan luar biasa (_exceptional administrative purge_) dan **BUKAN** mekanisme normal penutupan akun.
   - Hanya dijalankan setelah masa retensi hukum berakhir atau atas pemenuhan kewajiban hukum resmi setelah diverifikasi legal/compliance owner.
   - **Konsekuensi Data Historis**: Hard deletion akan memutus relasi pada log audit dan riwayat aktivitas jika tidak dianonimkan atau diarsipkan terlebih dahulu. Oleh sebab itu, operasional harian dilarang melakukan hard delete.

#### Kebijakan Retensi & Privasi Data Kandidat (Candidate Data Privacy):

- Data pada `candidate_profiles`, `job_applications`, dan dokumen lamaran dikelola langsung oleh staf internal yang terotorisasi.
- Hak penghapusan data kandidat (_right to erasure / right to be forgotten_) di bawah UU PDP diproses melalui alur administrasi internal secara terkontrol, dengan tetap menjaga integritas audit historis rekrutmen perusahaan.

### departments

- `id`, `name`, `code`, `description`, `is_active`, timestamps

### job_vacancies (Frozen Schema — F1.2-C)

- `id` UUID PK
- `department_id` UUID FK ke `departments.id` (ON DELETE RESTRICT)
- `title` VARCHAR(255)
- `slug` VARCHAR(255) UNIQUE
- `description` TEXT
- `requirements` TEXT
- `employment_type` VARCHAR(50) DEFAULT 'FULL_TIME'
- `work_location` VARCHAR(100)
- `status` VARCHAR(30) DEFAULT 'DRAFT' (Siklus hidup resmi: `DRAFT`, `PUBLISHED`, `CLOSED`, `ARCHIVED`)
- `quota` INTEGER nullable
- `published_at` TIMESTAMPTZ(6) nullable
- `closing_at` TIMESTAMPTZ(6) nullable
- `created_by_id` UUID FK ke `users.id` (ON DELETE RESTRICT)
- `created_at` TIMESTAMPTZ(6) default CURRENT_TIMESTAMP
- `updated_at` TIMESTAMPTZ(6)
- **Constraints & Indexes**:
  - `job_vacancies_pkey` (PRIMARY KEY)
  - `job_vacancies_slug_key` (UNIQUE INDEX)
  - `job_vacancies_lookup_idx` (COMPOSITE INDEX pada `(status, published_at DESC)`)
  - `job_vacancies_department_id_idx`
  - CHECK constraint status nilai: `DRAFT`, `PUBLISHED`, `CLOSED`, `ARCHIVED` (catatan: pada migrasi awal status disimpan sebagai VARCHAR yang memuat nilai status terstandar).

### job_applications (Frozen Schema — F1.2-C)

- `id` UUID PK
- `application_number` VARCHAR(50) UNIQUE (format terstandar kanonik: APP-YYYYMMDD-XXXXX, suffix 5 karakter uppercase alphanumeric acak)
- `vacancy_id` UUID FK ke `job_vacancies.id` (ON DELETE RESTRICT)
- `candidate_id` UUID FK ke `candidate_profiles.id` (ON DELETE RESTRICT)
- `candidate_name_snapshot` VARCHAR(255) (snapshot nama pelamar saat mengajukan lamaran)
- `candidate_phone_snapshot` VARCHAR(30) nullable
- `status` VARCHAR(30) DEFAULT 'SUBMITTED' (Active: `SUBMITTED`, `SCREENING`, `SHORTLISTED`, `INTERVIEW`, `OFFER`; Terminal: `REJECTED`, `WITHDRAWN`, `HIRED`)
- `applied_at` TIMESTAMPTZ(6) default CURRENT_TIMESTAMP
- `current_stage_changed_at` TIMESTAMPTZ(6) default CURRENT_TIMESTAMP
- `assigned_recruiter_id` UUID FK ke `users.id` nullable (ON DELETE SET NULL)
- `cover_letter` TEXT nullable
- `rejection_reason` TEXT nullable
- `withdrawn_reason` TEXT nullable
- `privacy_consent_at` TIMESTAMPTZ(6) NOT NULL
- `privacy_policy_version` VARCHAR(20) NOT NULL
- `created_at` TIMESTAMPTZ(6) default CURRENT_TIMESTAMP
- `updated_at` TIMESTAMPTZ(6)
- **Constraints & Indexes**:
  - `job_applications_pkey` (PRIMARY KEY)
  - `job_applications_application_number_key` (UNIQUE INDEX)
  - `job_applications_id_candidate_key` (COMPOSITE UNIQUE INDEX pada `(id, candidate_id)`)
  - `job_applications_pipeline_idx` (COMPOSITE INDEX pada `(vacancy_id, status)`)
  - `uq_active_application_per_candidate_vacancy` (PARTIAL UNIQUE INDEX):
    ```sql
    CREATE UNIQUE INDEX uq_active_application_per_candidate_vacancy
    ON job_applications (candidate_id, vacancy_id)
    WHERE status IN ('SUBMITTED', 'SCREENING', 'SHORTLISTED', 'INTERVIEW', 'OFFER');
    ```

### candidate_documents (Frozen Schema — F1.2-C)

- `id` UUID PK
- `candidate_id` UUID FK ke `candidate_profiles.id` (ON DELETE RESTRICT)
- `application_id` UUID nullable FK (bersama `candidate_id`) ke `job_applications(id, candidate_id)` via `candidate_documents_application_candidate_fkey` (ON DELETE RESTRICT)
- `document_type` VARCHAR(50) DEFAULT 'CV'
- `original_filename` VARCHAR(255)
- `storage_key` VARCHAR(500) UNIQUE (relative path pada private local filesystem VPS, misal: `clean/2026/11/doc-uuid.pdf`)
- `mime_type` VARCHAR(100)
- `size_bytes` BIGINT (CHECK: `> 0 AND <= 5242880` / maks 5 MB)
- `checksum_sha256` VARCHAR(64) nullable
- `scan_status` VARCHAR(30) DEFAULT 'PENDING' (`PENDING`, `SCANNING`, `CLEAN`, `INFECTED`, `FAILED`)
- `lease_owner` VARCHAR(100) nullable (worker instance ID)
- `lease_token` UUID nullable (fencing token worker)
- `lease_expires_at` TIMESTAMPTZ(6) nullable
- `retry_count` INT DEFAULT 0
- `next_retry_at` TIMESTAMPTZ(6) nullable
- `failure_code` VARCHAR(50) nullable
- `uploaded_at` TIMESTAMPTZ(6) default CURRENT_TIMESTAMP
- `created_at` TIMESTAMPTZ(6) default CURRENT_TIMESTAMP
- `updated_at` TIMESTAMPTZ(6)
- **Constraints & Indexes**:
  - `candidate_documents_pkey` (PRIMARY KEY)
  - `candidate_documents_storage_key_key` (UNIQUE INDEX)
  - `candidate_documents_claim_idx` (INDEX pada `(scan_status, next_retry_at, lease_expires_at, created_at)`)
  - `candidate_documents_application_candidate_fkey` (COMPOSITE FK ke `job_applications(id, candidate_id)`)

### application_stage_histories (Frozen Schema — F1.2-C)

- `id` UUID PK
- `application_id` UUID FK ke `job_applications.id` (ON DELETE RESTRICT)
- `from_status` VARCHAR(30) nullable
- `to_status` VARCHAR(30) NOT NULL
- `changed_by_id` UUID nullable FK ke `users.id` (ON DELETE RESTRICT)
- `reason` TEXT nullable
- `created_at` TIMESTAMPTZ(6) default CURRENT_TIMESTAMP
- **Immutability Protection**: Dilindungi trigger database PostgreSQL `trg_protect_stage_histories_immutability` yang secara mutlak menggagalkan operasi UPDATE dan DELETE (append-only audit trail).

### interviews (Frozen Schema — F1.2-C)

- `id` UUID PK
- `application_id` UUID FK ke `job_applications.id` (ON DELETE RESTRICT)
- `scheduled_by_id` UUID FK ke `users.id` (ON DELETE RESTRICT)
- `title` VARCHAR(255)
- `round` INT DEFAULT 1
- `starts_at` TIMESTAMPTZ(6)
- `ends_at` TIMESTAMPTZ(6)
- `location_or_url` VARCHAR(500) nullable
- `status` VARCHAR(30) DEFAULT 'SCHEDULED' (`SCHEDULED`, `COMPLETED`, `CANCELLED`)
- `notes` TEXT nullable
- timestamps

### interview_feedback (Frozen Schema — F1.2-C)

- `id` UUID PK
- `interview_id` UUID FK ke `interviews.id` (ON DELETE RESTRICT)
- `interviewer_id` UUID FK ke `users.id` (ON DELETE RESTRICT)
- `rating` INT (1–5)
- `recommendation` VARCHAR(50) (`STRONG_HIRE`, `HIRE`, `HOLD`, `NO_HIRE`, `STRONG_NO_HIRE`)
- `strengths` TEXT nullable
- `weaknesses` TEXT nullable
- `comments` TEXT nullable
- `submitted_at` TIMESTAMPTZ(6) default CURRENT_TIMESTAMP
- timestamps
- **Constraints**: Composite UNIQUE pada `(interview_id, interviewer_id)`. Feedback terkunci saat disubmit; koreksi dilakukan via tabel revisi append-only terpisah.

---

### SPESIFIKASI PERSISTENSI TAMBAHAN (PROPOSED NEW MIGRATIONS)

Tabel-tabel di bawah ini dirancang untuk melengkapi kebutuhan operasional Phase 1.3:

#### 1. user_sessions (Proposed Migration)

Penyimpanan sesi internal multi-perangkat di PostgreSQL untuk mendukung rotasi token RS256:

- `id` UUID PK (default `gen_random_uuid()`)
- `user_id` UUID NOT NULL FK ke `users.id` (ON DELETE CASCADE)
- `token_family_id` UUID NOT NULL (mengelompokkan rantai rotasi token per sesi perangkat)
- `refresh_token_hash` VARCHAR(255) NOT NULL UNIQUE (hash SHA-256 dari refresh token aktif)
- `user_agent` VARCHAR(500) nullable
- `ip_address` VARCHAR(45) nullable
- `expires_at` TIMESTAMPTZ(6) NOT NULL (sliding expiration: 14 hari dari penggunaan terakhir)
- `absolute_expires_at` TIMESTAMPTZ(6) NOT NULL (absolute limit: 30 hari sejak login awal; ditetapkan saat login pertama dan tidak berubah saat refresh)
- _Rumus Efektif Expiry_: `expires_at = LEAST(NOW() + INTERVAL '14 days', absolute_expires_at)`. Sesi berakhir mutlak saat mencapai `absolute_expires_at`.
- `revoked_at` TIMESTAMPTZ(6) nullable (**Single source of truth** untuk status pencabutan; jika `revoked_at IS NOT NULL`, sesi tidak valid)
- `revoke_reason` VARCHAR(100) nullable (`ROTATED`, `USER_LOGOUT`, `REUSE_DETECTED`, `PASSWORD_CHANGED`, `ADMIN_REVOCATION`)
- `last_used_at` TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP
- `created_at` TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP
- **Indexes**:
  - `user_sessions_user_id_idx` pada `(user_id, revoked_at)`
  - `user_sessions_refresh_token_hash_key` (UNIQUE)
  - `user_sessions_family_idx` pada `(token_family_id)`
  - `user_sessions_expires_at_idx` pada `(expires_at)`

#### 2. password_reset_tokens (Proposed Migration)

Siklus hidup token reset password sekali pakai untuk user internal:

- `id` UUID PK (default `gen_random_uuid()`)
- `user_id` UUID NOT NULL FK ke `users.id` (ON DELETE CASCADE)
- `token_hash` VARCHAR(255) NOT NULL UNIQUE (hash SHA-256 dari token acak)
- `expires_at` TIMESTAMPTZ(6) NOT NULL (15–30 menit)
- `used_at` TIMESTAMPTZ(6) nullable
- `created_at` TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP
- **Indexes**: `(token_hash)`, `(user_id)`

#### 3. business_audit_logs (Proposed Migration)

Mencatat seluruh peristiwa perubahan bisnis penting secara terstruktur:

- `id` UUID PK (default `gen_random_uuid()`)
- `actor_id` UUID nullable FK ke `users.id` (ON DELETE SET NULL)
- `action` VARCHAR(100) NOT NULL (e.g. `CANDIDATE_EMAIL_UPDATED`, `VACANCY_PUBLISHED`, `VACANCY_CLOSED`, `INTERVIEW_CANCELLED`, `ROLE_PERMISSION_UPDATED`)
- `resource_type` VARCHAR(50) NOT NULL (e.g. `JobVacancy`, `CandidateProfile`, `Interview`, `Role`)
- `resource_id` UUID NOT NULL
- `payload_before` JSONB nullable (data sebelum perubahan, PII wajib diredaksi)
- `payload_after` JSONB nullable (data setelah perubahan, PII wajib diredaksi)
- `ip_address` VARCHAR(45) nullable
- `user_agent` VARCHAR(500) nullable
- `created_at` TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP
- **Indexes**: `(resource_type, resource_id)`, `(actor_id)`, `(created_at DESC)`

#### 4. security_event_logs (Proposed Migration)

Mencatat peristiwa autentikasi, otorisasi, dan insiden keamanan secara terpisah:

- `id` UUID PK (default `gen_random_uuid()`)
- `user_id` UUID nullable FK ke `users.id` (ON DELETE SET NULL)
- `event_type` VARCHAR(100) NOT NULL (e.g. `LOGIN_SUCCESS`, `LOGIN_FAILED`, `REFRESH_TOKEN_REUSE`, `SESSION_REVOKED`, `UNAUTHORIZED_ACCESS_ATTEMPT`, `RATE_LIMIT_EXCEEDED`)
- `severity` VARCHAR(20) NOT NULL DEFAULT 'INFO' (`INFO`, `WARN`, `CRITICAL`)
- `ip_address` VARCHAR(45) nullable
- `user_agent` VARCHAR(500) nullable
- `metadata` JSONB nullable (detail teknis keamanan; dilarang menyimpan password atau raw token)
- `created_at` TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP
- **Indexes**: `(event_type, severity)`, `(user_id)`, `(created_at DESC)`

#### 5. interview_feedback_revisions (Proposed Migration)

Append-only ledger untuk mencatat riwayat perubahan penilaian interview tanpa menimpa (_in-place update_) record asli:

- `id` UUID PK (default `gen_random_uuid()`)
- `feedback_id` UUID NOT NULL FK ke `interview_feedback.id` (ON DELETE RESTRICT)
- `version` INT NOT NULL (incrementing per revision: 2, 3...)
- `rating` INT NOT NULL
- `recommendation` VARCHAR(50) NOT NULL
- `strengths` TEXT nullable
- `weaknesses` TEXT nullable
- `comments` TEXT nullable
- `revised_by_id` UUID NOT NULL FK ke `users.id` (ON DELETE RESTRICT)
- `revision_reason` TEXT NOT NULL
- `created_at` TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP
- **Constraints & Indexes**:
  - `CONSTRAINT uq_feedback_revisions_feedback_version UNIQUE (feedback_id, version)`
  - `INDEX feedback_revisions_feedback_created_idx ON interview_feedback_revisions(feedback_id, created_at DESC)`
  - `INDEX feedback_revisions_revised_by_idx ON interview_feedback_revisions(revised_by_id)`
  - Trigger immutability untuk menolak seluruh operasi UPDATE dan DELETE.
- **Workflow & Concurrency Control**:
  - Interviewer hanya dapat merevisi feedback miliknya sendiri (`interviewer_id = current_user.id`).
  - HR Manager dapat meminta klarifikasi/revisi feedback, namun tidak memiliki kewenangan mengubah lembar feedback interviewer secara sepihak. HR Manager memegang otoritas keputusan hiring akhir secara independen dari rekomendasi interviewer.
  - Rekomendasi interviewer tidak pernah mengubah status lamaran secara otomatis.
  - **Serialisasi Alokasi Versi**: Mencegah race condition versi ganda tanpa lock table. Transaksi revisi wajib mengunci baris feedback induk via:
    ```sql
    SELECT id, interviewer_id FROM interview_feedback WHERE id = $feedback_id FOR UPDATE;
    ```
    Kemudian menghitung versi baru di bawah lock:
    ```sql
    SELECT COALESCE(MAX(version), 1) + 1 AS next_version FROM interview_feedback_revisions WHERE feedback_id = $feedback_id;
    ```
    Lalu melakukan `INSERT INTO interview_feedback_revisions`.

#### 6. feedback_revision_requests (Proposed Migration)

Tabel pelacakan permintaan klarifikasi/revisi evaluasi dari HR Manager kepada panelis interviewer:

- `id` UUID PK (default `gen_random_uuid()`)
- `feedback_id` UUID NOT NULL FK ke `interview_feedback.id` (ON DELETE RESTRICT)
- `requested_by_id` UUID NOT NULL FK ke `users.id` (ON DELETE RESTRICT) (HR Manager)
- `interviewer_id` UUID NOT NULL FK ke `users.id` (ON DELETE RESTRICT) (Panelis target pemilik evaluasi)
- `request_reason` TEXT NOT NULL (Poin evaluasi yang perlu diperjelas)
- `status` VARCHAR(20) NOT NULL DEFAULT 'REQUESTED' (`REQUESTED`, `RESPONDED`, `CLOSED`)
- `requested_at` TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP
- `responded_at` TIMESTAMPTZ(6) NULL (Timestamp saat interviewer menyerahkan revisi baru)
- `created_at` TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP
- `updated_at` TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP
- **Constraints & Indexes**:
  - `INDEX feedback_revision_requests_feedback_status_idx ON feedback_revision_requests(feedback_id, status)`
  - `INDEX feedback_revision_requests_interviewer_idx ON feedback_revision_requests(interviewer_id)`
  - `INDEX feedback_revision_requests_requested_by_idx ON feedback_revision_requests(requested_by_id)`
- **Validasi & Otorisasi Backend**:
  - `requested_by_id` wajib diverifikasi sebagai HR Manager yang berwenang.
  - `interviewer_id` pada revision request **WAJIB PERSIS SAMA DENGAN PEMILIK FEEDBACK** (`interview_feedback.interviewer_id`).
  - Request revisi hanya dapat dibuat untuk evaluasi dalam cakupan proses rekrutmen sah HR Manager.
  - Interviewer hanya dapat merevisi feedback miliknya sendiri (`caller.user_id === interview_feedback.interviewer_id`).
  - Skenario revisi mandiri tanpa tiket request tetap didukung penuh.
  - Seluruh open requests (`status = 'REQUESTED'`) pada `feedback_id` tersebut otomatis dimutasi menjadi `'RESPONDED'` secara atomik saat revisi disubmit.
  - **Ketiadaan Approval Workflow**: Tidak ada status `PENDING_APPROVAL` atau `APPROVED`.

#### 7. idempotency_records (Proposed Migration)

Mencegah pengiriman ganda pada endpoint publik akibat network retry atau double-click:

- `id` UUID PK (default `gen_random_uuid()`)
- `scope` VARCHAR(100) NOT NULL (misal: `'public_application_submit'`)
- `idempotency_key` VARCHAR(255) NOT NULL (nilai header `Idempotency-Key`)
- `request_hash` VARCHAR(64) NOT NULL (SHA-256 dari payload JSON ternormalisasi)
- `status` VARCHAR(20) NOT NULL (`PROCESSING` uncommitted, `COMPLETED`)
- `response_code` INT NULL (HTTP status code yang dicache)
- `response_body` JSONB NULL (Payload respons minimum: application_id, reference_number, status, submitted_at; DILARANG menyimpan PII atau byte file)
- `locked_at` TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP
- `expires_at` TIMESTAMPTZ(6) NOT NULL (retensi konsisten 48 jam)
- `created_at` TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP
- `updated_at` TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP
- **Constraints & Indexes**:
  - `CONSTRAINT uq_idempotency_scope_key UNIQUE (scope, idempotency_key)`
  - `INDEX idempotency_records_expires_at_idx ON idempotency_records(expires_at)`
- **Protokol Transaksi & Konkurensi**:
  - **Atomic Claim & Expired Key Reclamation**: Menggunakan klausa atomik yang mampu mengklaim kunci baru sekaligus mereclaim kunci yang sudah kedaluwarsa (`expires_at < NOW()`) tanpa melanggar constraint unik:
    ```sql
    INSERT INTO idempotency_records (
      scope, idempotency_key, request_hash, status, locked_at, expires_at
    ) VALUES (
      'public_application_submit', $key, $request_hash, 'PROCESSING', NOW(), NOW() + INTERVAL '48 hours'
    )
    ON CONFLICT (scope, idempotency_key) DO UPDATE
      SET
        request_hash = EXCLUDED.request_hash,
        status = 'PROCESSING',
        response_code = NULL,
        response_body = NULL,
        locked_at = NOW(),
        expires_at = NOW() + INTERVAL '48 hours',
        updated_at = NOW()
      WHERE idempotency_records.expires_at < NOW()
    RETURNING id, (xmax = 0) AS is_new_insert;
    ```
    - Jika record belum ada: langsung ter-insert (`is_new_insert = true`).
    - Jika record sudah expired (`expires_at < NOW()`): diupdate in-place secara atomik. Dua request konkuren yang mencoba mereclaim secara bersamaan akan diserialisasi oleh row-level lock saat evaluasi conflict; pemenang update memperbarui `expires_at` ke masa depan sehingga request kedua gagal update dan beralih membaca status committed.
    - Jika record belum expired (`expires_at >= NOW()`): klausa WHERE tidak cocok, 0 baris diupdate/kembali. Transaksi melanjutkan kueri pembacaan:
      - Payload beda (`existing.request_hash <> incoming_request_hash`): return HTTP `409 Conflict`.
      - Payload sama & status `COMPLETED`: replay respons tersimpan (201 Created + header `Idempotent-Replayed: true`).
  - **Penanganan Status PROCESSING & Ketiadaan Status Persisten FAILED**: Pada pola In-Transaction Co-Location, baris berstatus `PROCESSING` disisipkan di dalam transaksi yang sama dan bersifat uncommitted. Di bawah isolasi Read Committed, baris ini invisible bagi koneksi lain, namun indeks unik menahan request paralel. Jika terjadi kegagalan atau crash, transaksi di-rollback dan baris musnah seketika dari database; status `FAILED` bukan merupakan status persisten di dalam basis data. Request retry berikutnya akan memproses secara bersih tanpa terhambat. Mekanisme lease takeover 2 menit dieliminasi sepenuhnya.
  - **Lock Timeout**: Permintaan paralel yang tertahan pada indeks unik menunggu hingga transaksi pertama selesai, atau jika timeout (5 detik) mengembalikan HTTP `503 Service Unavailable` dengan header `Retry-After: 2`.
  - **Independensi dari Sweeper**: Validasi kedaluwarsa dievaluasi dinamis per request (`expires_at < NOW()`), sehingga sistem tidak bergantung pada sweeper harian untuk integritas semantik idempotency.

#### 8. email_outbox (Proposed Migration)

Antrean pesan keluar asinkron untuk pengiriman email transaksional pelamar dan staf:

- `id` UUID PK (default `gen_random_uuid()`)
- `recipient` VARCHAR(255) NOT NULL
- `subject` VARCHAR(255) NOT NULL
- `template` VARCHAR(100) NOT NULL
- `payload` JSONB NOT NULL
- `status` VARCHAR(20) NOT NULL DEFAULT 'PENDING' (`PENDING`, `PROCESSING`, `SENT`, `FAILED`)
- `retry_count` INT NOT NULL DEFAULT 0
- `next_retry_at` TIMESTAMPTZ(6) NULL
- `lease_token` UUID NULL
- `lease_expires_at` TIMESTAMPTZ(6) NULL
- `sent_at` TIMESTAMPTZ(6) NULL
- `error_message` TEXT NULL
- `created_at` TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP
- **Indexes**: `INDEX email_outbox_claim_idx ON email_outbox(status, next_retry_at, lease_expires_at, created_at)`
- _Catatan Desain_: Untuk pemrosesan pemindaian dokumen, worker **TIDAK** menggunakan antrean generik, melainkan langsung melakukan polling pada tabel `candidate_documents` yang telah memiliki kolom leasing bawaan (`scan_status`, `lease_owner`, `lease_token`, `lease_expires_at`, `retry_count`, `next_retry_at`, `failure_code`).

#### 9. enhance_job_vacancies_closure_tracking (Proposed Migration)

Pemisahan konsep bisnis antara jadwal batas akhir pendaftaran (_scheduled deadline_) dan waktu penutupan aktual (_actual closure_):

- `application_deadline_at` TIMESTAMPTZ(6) NULL (Batas akhir pendaftaran terjadwal)
- `closed_at` TIMESTAMPTZ(6) NULL (Waktu aktual lowongan ditutup secara permanen)
- `closed_by_id` UUID NULL REFERENCES users(id) ON DELETE RESTRICT (Aktor staf yang menutup lowongan secara manual; NULL jika ditutup otomatis oleh sweeper batas waktu)
- _Catatan Baseline_: Pada Phase 1.2-C (FROZEN), tabel `job_vacancies` hanya memiliki `closing_at` yang difungsikan sebagai scheduled deadline. Penutupan manual sebelum migrasi ini diterapkan mencatat user penutup ke `business_audit_logs`. Semantik batas waktu bersifat eksklusif: lamaran publik hanya diterima jika `now < closing_at` (atau `now < application_deadline_at`).

---

## 4. Relationship Overview

```text
users 1---1 candidate_profiles (optional MVP, userId nullable)
users *---* roles              (via user_roles)
roles *---* permissions        (via role_permissions)
menus *---* permissions        (via menu_permissions)
departments 1---* job_vacancies
candidate_profiles 1---* job_applications
job_vacancies 1---* job_applications
job_applications 1---* application_stage_histories
job_applications 1---* interviews
interviews 1---* interview_feedback
interview_feedback 1---* interview_feedback_revisions (Proposed)
interview_feedback 1---* feedback_revision_requests (Proposed)
candidate_profiles 1---* candidate_documents
job_applications 1---* candidate_documents (via composite FK)
users 1---* user_sessions (Proposed)
users 1---* password_reset_tokens (Proposed)
users 1---* business_audit_logs (Proposed, via actor_id)
users 1---* security_event_logs (Proposed)
users 1---* feedback_revision_requests (Proposed, via requested_by_id & interviewer_id)
users 1---* job_vacancies (Proposed, via closed_by_id)
```

## 5. Indexing Baseline

Indeks yang telah diimplementasikan (Phase 1.2-C):

- `users(email)` UNIQUE, `users(username)` UNIQUE, `users(status)`.
- `candidate_profiles(email)` UNIQUE, `candidate_profiles(user_id)` UNIQUE nullable.
- `job_vacancies(slug)` UNIQUE, `job_vacancies(department_id)`, `job_vacancies(status, published_at DESC)`.
- `job_applications(application_number)` UNIQUE, `job_applications(id, candidate_id)` UNIQUE, `job_applications(vacancy_id, status)`, `job_applications(candidate_id)`.
- `job_applications(candidate_id, vacancy_id)` PARTIAL UNIQUE INDEX `uq_active_application_per_candidate_vacancy` WHERE status IN ('SUBMITTED', 'SCREENING', 'SHORTLISTED', 'INTERVIEW', 'OFFER').
- `candidate_documents(storage_key)` UNIQUE, `candidate_documents(scan_status, next_retry_at, lease_expires_at, created_at)`.
- `application_stage_histories(application_id)`, `application_stage_histories(created_at)`.
- `interviews(application_id)`, `interviews(starts_at)`, `interviews(status)`.
- `interview_feedback(interview_id, interviewer_id)` COMPOSITE UNIQUE.

Indeks pada skema usulan baru:

- `user_sessions(user_id, revoked_at)`, `user_sessions(token_family_id)`, `user_sessions(expires_at)`.
- `password_reset_tokens(token_hash)`, `password_reset_tokens(user_id)`.
- `business_audit_logs(resource_type, resource_id)`, `business_audit_logs(actor_id)`, `business_audit_logs(created_at DESC)`.
- `security_event_logs(event_type, severity)`, `security_event_logs(user_id)`, `security_event_logs(created_at DESC)`.
- `interview_feedback_revisions(feedback_id, created_at DESC)`, `interview_feedback_revisions(revised_by_id)`.
- `feedback_revision_requests(feedback_id, status)`, `feedback_revision_requests(interviewer_id)`, `feedback_revision_requests(requested_by_id)`.
- `idempotency_records(expires_at)`.
- `email_outbox(status, next_retry_at, lease_expires_at, created_at)`.

---

## 6. Transaction and Concurrency Rules

### A. Concurrency Kontrak Antara Penutupan Lowongan dan Pengajuan Lamaran

Ketika lowongan ditutup (`CloseVacancyUseCase`) bersamaan dengan pengajuan lamaran baru (`SubmitPublicApplicationUseCase`):

- **Submission Path**:
  Mengambil shared row lock pada lowongan:
  ```sql
  SELECT id, status, published_at, closing_at FROM job_vacancies WHERE id = $1 FOR SHARE;
  ```
  Memvalidasi status lowongan harus `PUBLISHED` dan `published_at <= NOW()` serta `closing_at IS NULL OR closing_at > NOW()`.
- **Closing Path**:
  Mengambil exclusive row lock pada lowongan:
  ```sql
  SELECT id, status FROM job_vacancies WHERE id = $1 FOR UPDATE;
  UPDATE job_vacancies SET status = 'CLOSED', closing_at = NOW(), updated_at = NOW() WHERE id = $1;
  ```
- **Hasil Deterministik**:
  - Jika Closing memperoleh lock lebih dahulu: Submission akan menunggu (_blocked_). Begitu Closing commit, status lowongan menjadi `CLOSED`. Saat submission unblock dan membaca lowongan, validasi gagal (`status != 'PUBLISHED'`), transaksi dibatalkan, dan pelamar menerima pesan bahwa lowongan telah ditutup.
  - Jika Submission memperoleh lock `FOR SHARE` lebih dahulu: Closing menunggu hingga submission selesai commit. Submission berhasil diterima, kemudian transaksi closing berjalan menutup lowongan.

### B. Concurrency Kontrak Re-Application & Evaluasi Partial Unique Index

- **Alur Transaksi & Advisory Lock**:
  Pada submission lamaran publik, aplikasi mengambil advisory lock kanonik di awal transaksi database:
  ```sql
  SELECT pg_advisory_xact_lock(hashtext(candidate_email_normalized), hashtext(vacancy_id::text));
  ```
- **Evaluasi Dua Lapis (Defense-in-Depth)**:
  1. **Lapis 1 — Validasi Lapisan Aplikasi di Bawah Advisory Lock**:
     Di bawah perlindungan advisory lock ini, aplikasi memeriksa status lamaran terakhir milik kandidat pada lowongan tersebut:
     ```sql
     SELECT id, status, created_at
     FROM job_applications
     WHERE candidate_id = $1 AND vacancy_id = $2
     ORDER BY created_at DESC
     LIMIT 1;
     ```
     - _Belum pernah melamar_: Diizinkan (membuat record lamaran baru).
     - _Lamaran terakhir `REJECTED`_: Diizinkan melamar ulang (membuat record lamaran baru dengan riwayat lama tetap utuh).
     - _Lamaran berstatus aktif (`SUBMITTED`, `SCREENING`, `SHORTLISTED`, `INTERVIEW`, `OFFER`)_: Ditolak dengan `409 Conflict`.
     - _Lamaran terakhir `WITHDRAWN` atau `HIRED`_: **Ditolak secara permanen**. Karena `WITHDRAWN` dan `HIRED` adalah status non-aktif/terminal, penolakan ini ditegakkan secara mutlak oleh validasi lapisan aplikasi (`ReApplicationPolicyViolationException`) sebelum operasi INSERT dijalankan.
  2. **Lapis 2 — Partial Unique Index Baseline Phase 1.2-C (PostgreSQL Kernel Guard)**:
     Sesuai migrasi beku `20261110110000_init_recruitment_schema`:
     ```sql
     CREATE UNIQUE INDEX "uq_active_application_per_candidate_vacancy"
     ON "job_applications" ("candidate_id", "vacancy_id")
     WHERE "status" IN ('SUBMITTED', 'SCREENING', 'SHORTLISTED', 'INTERVIEW', 'OFFER');
     ```
     Indeks ini bertindak sebagai jaminan integritas tingkat kernel PostgreSQL: apabila terdapat kondisi ekstrem di mana dua transaksi berhasil lolos dari filter awal, kernel PostgreSQL akan melempar _unique constraint violation_ yang ditangkap oleh API dan dikembalikan sebagai `409 Conflict`.
- **Rangkaian Operasi Transaksional**:
  1. Buat record baru di `job_applications` dengan UUID baru dan format `application_number` unik (`APP-YYYYMMDD-XXXXX`, suffix 5 karakter uppercase alphanumeric acak).
  2. Buat record dokumen di `candidate_documents` (`scan_status = 'PENDING'`).
  3. Buat record awal di `application_stage_histories` (`to_status = 'SUBMITTED'`).
  4. Seluruh rangkaian operasi dijalankan dalam satu transaksi atomik.
  5. Pengajuan ulang tidak pernah mengubah, menimpa, atau menghapus riwayat lamaran, interview, maupun feedback dari lamaran terdahulu.
- Perubahan stage lamaran dan pencatatan stage history harus atomik.
- Penjadwalan interview perlu validasi bentrok dan concurrency control.
- Operasi yang membuat record dan job/event terkait perlu pola transactional outbox jika kehilangan event tidak dapat diterima.
- Gunakan idempotency key untuk endpoint yang berpotensi dikirim ulang, seperti submission lamaran.
- Hindari race condition pada duplicate application dan update status.
- Gunakan optimistic locking atau row locking jika diperlukan berdasarkan alur bisnis.

## 7. Data Privacy and Retention

- Kumpulkan hanya data kandidat yang relevan.
- Tentukan tujuan pemrosesan, dasar pemrosesan, retensi, penghapusan, dan akses data.
- Batasi akses data pribadi berdasarkan role dan kebutuhan kerja.
- Sediakan prosedur permintaan akses/koreksi/penghapusan sesuai kebijakan dan hukum yang berlaku, termasuk UU Pelindungan Data Pribadi Indonesia.
- Tentukan retensi CV, feedback interview, dan audit log bersama pemilik proses/legal perusahaan.
- Enkripsi backup dan batasi aksesnya.

## 8. Migration Rules

- Jangan edit migration yang sudah diterapkan di environment bersama/production.
- Buat migration baru untuk perubahan schema.
- Uji migration pada salinan data yang representatif.
- Untuk perubahan besar, rencanakan expand-and-contract agar aplikasi tetap kompatibel.
- Migration destruktif memerlukan backup, rencana rollback/recovery, dan persetujuan.
- Seed hanya data referensi dan role/permission awal; jangan seed credential production.

## 9. Prisma & PostgreSQL Foundation (F1.1 Infrastructure)

### A. Konfigurasi Lingkungan & Driver

- **ORM**: Prisma `6.19.3` (`@prisma/client` dan `prisma`).
- **Database Engine**: PostgreSQL 18.x / 16.x / 14.x.
- **Lokasi Schema**: `apps/api/prisma/schema.prisma`.
- **Environment Variable**: `DATABASE_URL` (format: `postgresql://USER:PASSWORD@HOST:PORT/DATABASE_NAME?schema=public`).
- **Isolasi Clean Architecture**: Seluruh kode Prisma terpusat di `apps/api/src/infrastructure/database/` (`PrismaService` & `PrismaModule`). Layer Domain dan Controller dilarang mengimpor `@prisma/client` secara langsung.

### B. Perintah Alur Kerja Migrasi

```bash
# Validasi schema Prisma
pnpm --filter @repo/api prisma:validate

# Generate Prisma Client (setelah perubahan schema)
pnpm --filter @repo/api prisma:generate

# Development Migration (membuat migration baru dan menjalankannya di database dev)
pnpm --filter @repo/api db:migrate:dev --name <nama_migrasi>

# Production Migration Deployment (menjalankan migration pending di server staging/production)
pnpm --filter @repo/api db:migrate:deploy

# Membuka Prisma Studio (inspeksi GUI database development)
pnpm --filter @repo/api db:studio
```

### C. Pemisahan Liveness vs Readiness Probe

- **Liveness Probe** (`GET /api/v1/health/liveness`):
  - Memverifikasi proses HTTP NestJS berjalan.
  - Mengembalikan `200 OK` secara independen tanpa bergantung pada status database.
- **Readiness Probe** (`GET /api/v1/health/readiness`):
  - Memverifikasi konektivitas nyata ke PostgreSQL via kueri `SELECT 1` melalui `PrismaService.ping()`.
  - Mengembalikan `200 OK` (`database: "connected"`) jika PostgreSQL dapat diakses.
  - Mengembalikan `503 Service Unavailable` (`database: "disconnected"`) jika PostgreSQL mati atau tidak dapat dijangkau.
  - **Prinsip Keamanan**: Respons error 503 dilarang mengekspos connection string, kredensial, host internal, maupun stack trace error SQL.

### D. Panduan Troubleshooting

1. **Error P1001 (Can't reach database server)**:
   - Pastikan service PostgreSQL aktif (`Get-Service *postgres*` di Windows atau `systemctl status postgresql` di Linux).
   - Periksa kecocokan HOST dan PORT pada `DATABASE_URL` di file `.env`.
2. **Error P1000 (Authentication failed)**:
   - Periksa kecocokan username dan password database. Pastikan tidak ada karakter khusus yang tidak di-URL-encode jika diperlukan.
3. **Database Missing**:
   - Pastikan database target telah dibuat (misal via `CREATE DATABASE mso_recruitment;`).

---

## 8. Product Owner Amendment — Application Number Format (3 December 2026 — Decision PO-4B.5-02)

- **Canonical Format for New Applications:** `MSO-YYMMDD-XXXXX` (16 karakter, prefix tetap `MSO`, tanggal `YYMMDD` menggunakan zona waktu `Asia/Jakarta` / WIB UTC+7, dan 5 karakter acak kriptografis uppercase `A-Z0-9` tanpa modulo bias). Contoh: `MSO-261203-A7K2P`.
- **Historical Compatibility:** Format terdahulu `APP-YYYYMMDD-XXXXX` tetap didukung untuk rehydration data historis tanpa penulisan ulang atau migrasi destruktif. Kolom `job_applications.application_number` (`VARCHAR(50) NOT NULL UNIQUE`) kompatibel penuh dengan kedua format tanpa perubahan skema.
- **Database Timestamps:** Seluruh kolom timestamp PostgreSQL (`TIMESTAMPTZ(6)`) tetap mengikuti konvensi UTC.

---

## 9. Privacy Policy Management Schema — Phase A Defined & Verified in Disposable PostgreSQL (5 December 2026 — Stage 4B.6A.3 Review Fix, Pending Deployment to Primary Dev DB)

*(Status: Defined in `apps/api/prisma/schema.prisma` and explicitly transactional Phase A migration `apps/api/prisma/migrations/20261205195800_add_privacy_policy_management_phase_a/migration.sql` [SHA-256: `4707402e67e86427153a6e9ae8a04d22a4fda99cd4e85926857ebb5b29e36cf1`]; all 4 new trigger functions locked with `SET search_path = pg_catalog` and `TG_TABLE_SCHEMA` resolution; verified in disposable PostgreSQL schemas including partial-DDL rollback and shadow-schema/`pg_temp` spoofing tests; **NOT yet applied to primary development database `mso_recruitment.public`** pending separate Product Owner migration execution approval.)*

- **`privacy_policies` (Proposed Table):** Single versioned table (`DRAFT`, `ACTIVE`, `ARCHIVED`) with `id UUID PK`, `version VARCHAR(20) UNIQUE`, `UNIQUE (id, version)`, `title VARCHAR(255)`, `content TEXT` (restricted Markdown, max 256 KiB), `content_format VARCHAR(20) DEFAULT 'MARKDOWN'`, `content_sha256 CHAR(64)`, `change_notes TEXT NULL`, `revision INT DEFAULT 1`, `created_by_id`/`updated_by_id`/`published_by_id` (`ON DELETE RESTRICT`), and UTC `TIMESTAMPTZ(6)` timestamps (`created_at`, `updated_at`, `published_at`, `archived_at`).
- **Single Active Policy Invariant:** Partial unique index `uq_privacy_policies_single_active ON privacy_policies ((1)) WHERE status = 'ACTIVE'`.
- **Complete Lifecycle & Replacement-Only Archival Triggers (`TD-03`, `OD-06`):** `trg_protect_privacy_policy_lifecycle` (`BEFORE INSERT OR UPDATE OR DELETE`) enforces `INSERT → DRAFT` only, blocks `DRAFT → ARCHIVED`, preserves exact reviewed draft fields during `DRAFT → ACTIVE`, permits only `ACTIVE → ARCHIVED` (`status`, `archived_at`, `updated_at`) on `ACTIVE` rows, and blocks all edits/deletions on `ARCHIVED` rows; `trg_enforce_replacement_on_policy_archive` (`DEFERRABLE INITIALLY DEFERRED` constraint trigger) rejects standalone archival at `COMMIT` if zero `ACTIVE` policies remain.
- **Two-Phase `job_applications` Consent Reference & Immutability (`TD-01`, `PO-4B.6A-07`, `AR-03`, `AR-06`):** **Phase A (Stage 4B.6A.3)** adds nullable `privacy_policy_id UUID NULL`, composite `FOREIGN KEY (privacy_policy_id, privacy_policy_version) REFERENCES privacy_policies(id, version) ON DELETE RESTRICT ON UPDATE RESTRICT`, draft-rejection insert trigger, and `trg_protect_job_application_consent_immutability` (`BEFORE UPDATE`). **Phase B (Stage 4B.6A.5 cutover migration)** upgrades the `BEFORE INSERT` trigger on `job_applications` to require `NEW.privacy_policy_id IS NOT NULL` AND `status = 'ACTIVE'` for all new post-cutover inserts without breaking ordinary operational updates on legacy rows.
