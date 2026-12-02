# Laporan Konsolidasi Dokumentasi Desain (Phase 1.3)

## Recruitment Management System (RMS)

**Tanggal:** 10 November 2026  
**Auditor / Arsitek:** Senior Software Architect, Clean Architecture Specialist, Security Architect, Database Architect  
**Repositori:** `mso-rektrutmen`  
**Status Tahap:** DESIGN PHASE — DOCUMENTATION CONSOLIDATION ONLY  
**Hasil Konsolidasi:** **DOCUMENTATION CONSOLIDATION COMPLETE**

---

## 1. Executive Summary

Proses konsolidasi dokumentasi desain arsitektur untuk **Phase 1.3 (Core Application & Domain Design)** pada Recruitment Management System (RMS) telah selesai dilaksanakan secara menyeluruh. Konsolidasi ini mengacu langsung pada:

1. Keputusan resmi dan arahan otoritatif project owner.
2. Hasil audit repositori dan asesmen kesiapan tanggal 10 November 2026.
3. Batasan ketat bahwa Phase 1.2-C telah berstatus **ACCEPTED & FROZEN**.
4. Keputusan tambahan mengenai background worker (PostgreSQL Polling tanpa Redis/BullMQ) dan logging (pemisahan Business Audit Log vs Security Event Log).

Seluruh inkonsistensi, kontradiksi konseptual, dan kesenjangan spesifikasi yang sebelumnya tersebar pada dokumen blueprint lama telah diselaraskan ke dalam satu kerangka kerja yang koheren, terpadu, dan siap menjadi **Single Source of Truth (SSOT)** tanpa ada satu baris pun kode aplikasi atau skema basis data yang diubah secara prematur.

---

## 2. Daftar File Dokumentasi yang Dibuat / Diubah

Hanya file dokumentasi yang diizinkan yang dibuat atau dimodifikasi:

| No  | Path File                                                                                                                                              | Jenis Perubahan                 | Ringkasan Aksi                                                                                                                                                                                  |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | [`docs/PHASE-1.3-DESIGN.md`](file:///d:/laragon/www/mso-rektrutmen/docs/PHASE-1.3-DESIGN.md)                                                           | **Dibuat Baru (Master SSOT)**   | Dokumen spesifikasi desain master arsitektur, domain 8 modul, alur autentikasi JWT RS256, worker polling, logging, permission catalog, dan proposal migrasi baru                                |
| 2   | [`docs/README.md`](file:///d:/laragon/www/mso-rektrutmen/docs/README.md)                                                                               | **Diperbarui**                  | Pembaruan indeks dokumen pack dan rangkuman keputusan baseline resmi Phase 1.3                                                                                                                  |
| 3   | [`docs/PROJECT.md`](file:///d:/laragon/www/mso-rektrutmen/docs/PROJECT.md)                                                                             | **Diperbarui**                  | Penyelarasan tech stack (PostgreSQL session MVP, local private storage, Node.js polling worker) dan lingkup fungsional 8 modul                                                                  |
| 4   | [`docs/ARCHITECTURE.md`](file:///d:/laragon/www/mso-rektrutmen/docs/ARCHITECTURE.md)                                                                   | **Diperbarui**                  | Penyelarasan diagram topologi, alur request public vs internal, vacancy lifecycle (`DRAFT` → `PUBLISHED` → `CLOSED` → `ARCHIVED`), concurrency locking, JWT RS256 auth, dan worker architecture |
| 5   | [`docs/DATABASE.md`](file:///d:/laragon/www/mso-rektrutmen/docs/DATABASE.md)                                                                           | **Diperbarui**                  | Penegasan 15 tabel Phase 1.2-C sebagai Frozen Baseline, penghapusan status open/paused, spesifikasi Proposed New Migrations, dan aturan konkurensi vacancy closing                              |
| 6   | [`docs/RBAC.md`](file:///d:/laragon/www/mso-rektrutmen/docs/RBAC.md)                                                                                   | **Diperbarui**                  | Penegasan tepat 5 internal system roles, katalog izin kanonik `resource.action`, Default Role-Permission Matrix, dan semantik otorisasi default-deny                                            |
| 7   | [`docs/SECURITY.md`](file:///d:/laragon/www/mso-rektrutmen/docs/SECURITY.md)                                                                           | **Diperbarui**                  | Penyelarasan arsitektur token JWT RS256, token family rotation & reuse detection, CSRF protection, local storage isolation, dan pemisahan security event logs                                   |
| 8   | [`docs/UI-UX.md`](file:///d:/laragon/www/mso-rektrutmen/docs/UI-UX.md)                                                                                 | **Diperbarui**                  | Penyelarasan siklus hidup lowongan internal, dialog revisi feedback append-only, dan layar manajemen sesi multi-perangkat                                                                       |
| 9   | [`docs/reports/phase-1.3-design-consolidation-report.md`](file:///d:/laragon/www/mso-rektrutmen/docs/reports/phase-1.3-design-consolidation-report.md) | **Dibuat Baru (Laporan Resmi)** | Laporan hasil audit konsolidasi dan verifikasi kepatuhan batasan                                                                                                                                |

---

## 3. Ringkasan Isi Perubahan Per File

### 3.1 `docs/PROJECT.md`

- **Stack Teknologi**: Mengganti ketergantungan Redis dan BullMQ pada tabel stack menjadi PostgreSQL session store (MVP), Node.js worker polling (MVP), dan private local filesystem pada Linux VPS.
- **Lingkup Fitur**: Memperjelas siklus hidup lowongan `DRAFT` → `PUBLISHED` → `CLOSED` → `ARCHIVED`. Menegaskan interview selesai setelah seluruh interviewer mengirimkan feedback (`after_feedback`). Menyatakan feedback terkunci dan koreksi menggunakan buku besar append-only.
- **Pemisahan Log**: Menambahkan pemisahan antara Business Audit Log dan Security Event Log pada ringkasan fitur internal.

### 3.2 `docs/ARCHITECTURE.md`

- **Diagram Arsitektur**: Memperbarui diagram komponen high-level dari Redis/BullMQ/S3 menjadi Nginx, Next.js Web, NestJS API, PostgreSQL 18.3, Local Storage, dan Node.js Background Worker.
- **Alur Request**: Menegaskan status lowongan publik hanya `PUBLISHED`. Mengatur alur locking lowongan (`FOR SHARE` pada pengajuan lamaran vs `FOR UPDATE` pada penutupan lowongan).
- **Keputusan Autentikasi**: Mengganti konsep opaque session Redis menjadi Asymmetric JWT RS256 (Access Token 15 menit, Refresh Token sliding 14 hari, absolute session lifetime 30 hari sejak login awal) dengan session tracking di PostgreSQL `user_sessions`.
- **Worker Architecture**: Mendokumentasikan mekanisme PostgreSQL polling menggunakan `FOR UPDATE SKIP LOCKED`, leasing token, fencing token, dan pemrosesan berkas di luar transaksi database.
- **Clean Architecture Guardrails**: Menegaskan pemisahan layer Presentation, Application, Domain, dan Infrastructure, serta mekanisme penggunaan use case bersama antara API dan Worker.

### 3.3 `docs/DATABASE.md`

- **Frozen Schema vs Proposed Migrations**: Memisahkan 15 tabel terverifikasi Phase 1.2-C sebagai baseline beku yang tidak boleh diubah.
- **Koreksi Status Lowongan**: Mengubah status `draft/open/paused/closed/archived` menjadi status resmi: `DRAFT`, `PUBLISHED`, `CLOSED`, `ARCHIVED`.
- **Spesifikasi Persistensi Baru**: Menyusun detail kolom, primary key, foreign key, index, dan constraint untuk 6 tabel usulan: `user_sessions`, `password_reset_tokens`, `business_audit_logs`, `security_event_logs`, `interview_feedback_revisions`, dan `idempotency_records`.
- **Aturan Konkurensi**: Mendokumentasikan koordinasi row locking deterministik antara penutupan lowongan dan pengajuan lamaran.

### 3.4 `docs/RBAC.md`

- **System Roles**: Memperjelas secara tegas bahwa sistem memiliki tepat 5 peran internal awal (Super Admin, HR Manager, Recruiter, Interviewer, Management). Role Candidate ditiadakan.
- **Katalog Izin Kanonik**: Menyusun 41 canonical permission strings dengan format `resource.action` mencakup seluruh kebutuhan fungsional 8 modul.
- **Role-Permission Matrix**: Menyusun matriks default izin untuk 5 peran internal, termasuk batasan khusus (_resource-level scoping_ untuk Interviewer dan _stage policy limit_ untuk Recruiter).

### 3.5 `docs/SECURITY.md`

- **Spesifikasi JWT RS256**: Mendokumentasikan private key signing di backend, verifikasi public key, rotasi refresh token, dan deteksi token reuse yang mencabut seluruh token family.
- **Cookie & CSRF**: Menetapkan cookie HttpOnly, Secure, SameSite=Lax, serta mekanisme verifikasi header `X-Requested-With` dan Origin.
- **Penyimpanan Berkas Privat**: Mendokumentasikan alur karantina lokal VPS (`FILE_STORAGE_ROOT/quarantine/`, Production: `/var/lib/recruitment-management/storage/private/quarantine/`), izin direktori POSIX `0750`, validasi magic bytes, batas ukuran 5MB, dan larangan URL publik langsung.
- **Pemisahan Audit**: Menjabarkan tujuan, audiens, dan event catalog untuk Business Audit Log vs Security Event Log, serta kebijakan redaksi PII.

### 3.6 `docs/UI-UX.md`

- **Siklus Hidup Lowongan**: Menyelaraskan tombol aksi manajemen lowongan: Buat Draft, Publish (tanpa approval), Unpublish (kembali ke Draft), Close (terminal), dan Archive.
- **Evaluasi Wawancara**: Menyesuaikan tampilan pengisian feedback yang terkunci dan pembukaan dialog revisi append-only.
- **Manajemen Sesi Multi-Perangkat**: Menambahkan antarmuka daftar perangkat aktif di pengaturan profil dengan aksi pencabutan sesi saat ini dan pencabutan seluruh perangkat lain.

### 3.7 `docs/PHASE-1.3-DESIGN.md` (Dokumen Master Baru)

- Berfungsi sebagai **Master SSOT** teknis terlengkap yang merangkum seluruh aspek Phase 1.3 secara komprehensif, mencakup 8 modul aplikasi, Clean Architecture layering, alur kerja worker polling, pemisahan logging, proposed migrations, dan open design decisions.

---

## 4. Keputusan Final yang Telah Dikonsolidasikan

Berikut rangkuman konsolidasi keputusan final yang telah resmi menjadi rujukan arsitektur RMS:

1. **Tech Stack & Deployment**: Backend NestJS, Frontend Next.js, Worker Node.js, Database PostgreSQL 18.3, ORM Prisma 6.19.3. Deployment pada Single Linux VPS tanpa Docker/Kubernetes pada MVP.
2. **Autentikasi Internal**: Asymmetric JWT RS256. Access Token 15 menit, Refresh Token sliding 14 hari, absolute session lifetime 30 hari sejak login awal. Disimpan di PostgreSQL `user_sessions`. Multi-device session didukung. Token rotation dan reuse detection aktif. Transport via HttpOnly Cookie dengan proteksi CSRF. Password di-hash menggunakan Argon2id. Password reset token terpisah dari JWT.
3. **Kandidat Tanpa Akun**: Pelamar kerja tidak memiliki akun pengguna atau sesi login pada MVP. `CandidateProfile` independen dengan `userId = null`. Profil dibuat/diambil via normalized email (`trim()` dan `toLowerCase()`, karakter `+` dan `.` dipertahankan).
4. **Siklus Hidup Lowongan**: `DRAFT` → `PUBLISHED` → `CLOSED` → `ARCHIVED`. Istilah `OPEN` dan `PAUSED` ditiadakan. Publish tidak memerlukan approval Management. Unpublish mengembalikan ke Draft. Closed bersifat terminal mutlak (tidak ada Reopen).
5. **Kebijakan Re-Application**: Pelamar boleh melamar lowongan yang sama HANYA jika status sebelumnya `REJECTED`. Status aktif ditolak HTTP 409 via partial unique index `uq_active_application_per_candidate_vacancy`. Status `WITHDRAWN` dan `HIRED` ditolak mutlak. Setiap pengajuan membuat record `job_applications` baru; riwayat lama tetap utuh.
6. **Penyimpanan Berkas Privat**: Berkas disimpan di private local filesystem pada Linux VPS (`/var/lib/recruitment-management/storage/private`, Dev: `D:/rms-storage/private`) di luar web root. Menggunakan direktori karantina dan finalisasi berkas bersih. Database hanya menyimpan relative storage key. Batas ukuran berkas maksimal 5 MB.
7. **Penyelesaian Interview & Evaluasi**: Sesi interview berstatus `COMPLETED` hanya setelah seluruh assigned interviewer mengirimkan feedback (`after_feedback`). Feedback terkunci setelah submit. Revisi menggunakan buku besar append-only (`interview_feedback_revisions`). Keputusan akhir penerimaan berada pada HR Manager.
8. **Background Worker MVP**: Berjalan sebagai proses terpisah (`apps/worker`) berbasis PostgreSQL polling dengan row locking `FOR UPDATE SKIP LOCKED`, leasing, dan fencing token. Tidak ada dependensi ke Redis/BullMQ pada MVP.
9. **Pemisahan Audit**: `business_audit_logs` dan `security_event_logs` dipisahkan secara struktural.
10. **RBAC & Otorisasi**: Tepat 5 system roles internal. Format izin kanonik `resource.action`. Default-deny perimeter.

---

## 5. Daftar Proposed New Migrations

Seluruh kebutuhan persistensi baru untuk Phase 1.3 telah dirinci sebagai spesifikasi teknis terpisah:

| No  | Nama Usulan Migrasi                | Tabel Terkait                  | Tujuan Bisnis & Arsitektural                                                                                                                                   |
| --- | ---------------------------------- | ------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | `add_user_sessions`                | `user_sessions`                | Menyimpan sesi multi-perangkat di PostgreSQL, rotasi token RS256, deteksi reuse, dan revocation tracking (dengan `revoked_at` sebagai single source of truth). |
| 2   | `add_password_reset_tokens`        | `password_reset_tokens`        | Menyimpan hash token reset password internal sekali pakai (single-use, short expiry 15-30m).                                                                   |
| 3   | `add_business_audit_logs`          | `business_audit_logs`          | Audit trail perubahan data operasional rekrutmen (vacancy, candidate email, interview, feedback, role/permission) dengan payload sebelum dan sesudah.          |
| 4   | `add_security_event_logs`          | `security_event_logs`          | Pencatatan insiden keamanan (login failure, token reuse detection, session revocation, brute force) dengan severity level.                                     |
| 5   | `add_interview_feedback_revisions` | `interview_feedback_revisions` | Buku besar revisi evaluasi append-only dengan constraint unique `(feedback_id, version)` dan trigger immutability.                                             |
| 6   | `add_idempotency_records`          | `idempotency_records`          | Mencegah pengiriman ganda pada form lamaran publik akibat retry network dengan menyimpan snapshot status dan body respons.                                     |

---

## 6. Daftar Open Design Decisions (Keputusan Desain Terbuka)

Hal-hal teknis berikut dicatat secara transparan sebagai keputusan terbuka yang belum difinalisasi dan akan diputuskan saat implementasi dimulai:

- **ODD-01: Metode Integrasi ClamAV pada VPS**: Menentukan apakah daemon `clamd` dipasang lokal pada Linux VPS dan diakses via socket/TCP, atau menggunakan utility pemindaian berbasis Node.js subprocess.
- **ODD-02: Adapter Provider Email Transaksional**: Menetapkan penyedia layanan email untuk pengiriman notifikasi pelamar pada MVP (Nodemailer SMTP lokal vs API cloud seperti AWS SES / Resend).
- **ODD-03: Skrip Inisialisasi Direktori Storage VPS**: Menentukan struktur path absolut default `/var/lib/recruitment-management/storage/private` dan script provisioning server untuk hak akses POSIX `0750` pada user runtime aplikasi.
- **ODD-04: Worker Sweeper Job untuk Idempotency**: Menentukan frekuensi cron pembersihan record idempotency yang telah kedaluwarsa (> 48 jam) pada tabel `idempotency_records`.

---

## 7. Cross-Document Consistency Verification

Pemeriksaan konsistensi silang telah dilakukan terhadap seluruh dokumen blueprint:

| Aspek Arsitektural               | `PROJECT.md` | `ARCHITECTURE.md` | `DATABASE.md` | `SECURITY.md` | `RBAC.md` | `UI-UX.md` | `PHASE-1.3-DESIGN.md` |   Status Silang    |
| -------------------------------- | :----------: | :---------------: | :-----------: | :-----------: | :-------: | :--------: | :-------------------: | :----------------: |
| **Token Auth RS256**             |      ✅      |        ✅         |      ✅       |      ✅       |    ✅     |     ✅     |          ✅           | **100% Konsisten** |
| **Session DB di PostgreSQL**     |      ✅      |        ✅         |      ✅       |      ✅       |    ✅     |     ✅     |          ✅           | **100% Konsisten** |
| **Local Private Storage (VPS)**  |      ✅      |        ✅         |      ✅       |      ✅       |    N/A    |     ✅     |          ✅           | **100% Konsisten** |
| **Worker Polling (Tanpa Redis)** |      ✅      |        ✅         |      ✅       |      ✅       |    N/A    |    N/A     |          ✅           | **100% Konsisten** |
| **Vacancy Lifecycle (4 Status)** |      ✅      |        ✅         |      ✅       |      ✅       |    ✅     |     ✅     |          ✅           | **100% Konsisten** |
| **Interview after_feedback**     |      ✅      |        ✅         |      ✅       |      ✅       |    ✅     |     ✅     |          ✅           | **100% Konsisten** |
| **Feedback Append-Only**         |      ✅      |        ✅         |      ✅       |      ✅       |    ✅     |     ✅     |          ✅           | **100% Konsisten** |
| **Pemisahan Audit vs Security**  |      ✅      |        ✅         |      ✅       |      ✅       |    ✅     |     ✅     |          ✅           | **100% Konsisten** |
| **Tepat 5 System Roles**         |      ✅      |        ✅         |      ✅       |      ✅       |    ✅     |     ✅     |          ✅           | **100% Konsisten** |

---

## 8. Daftar Konflik Lama yang Berhasil Diselesaikan

1. **Konflik Redis Session vs JWT RS256**: Sebelumnya `ARCHITECTURE.md` dan `SECURITY.md` menyatakan session disimpan di Redis dengan opaque cookie. **Diselesaikan**: Seluruh dokumen kini konsisten menetapkan Asymmetric JWT RS256 Access Token + Refresh Token Session di PostgreSQL untuk MVP.
2. **Konflik S3 Object Storage vs Local Filesystem**: Sebelumnya dokumen menyebutkan S3 Object Storage. **Diselesaikan**: Seluruh dokumen kini konsisten menetapkan Private Local Filesystem pada Linux VPS di luar web root via direktori karantina privat.
3. **Konflik Status Lowongan (`OPEN`/`PAUSED`)**: Sebelumnya terdapat referensi ke status `open` dan `paused`. **Diselesaikan**: Seluruh dokumen kini konsisten menetapkan siklus hidup resmi 4 status: `DRAFT`, `PUBLISHED`, `CLOSED`, `ARCHIVED`. Istilah `OPEN` dan `PAUSED` telah dihapus sepenuhnya.
4. **Konflik Jumlah System Roles**: Sebelumnya terdapat kerancuan antara 15 tabel database dengan jumlah peran. **Diselesaikan**: Seluruh dokumen kini konsisten menyatakan sistem memiliki **tepat 5 internal system roles** (Super Admin, HR Manager, Recruiter, Interviewer, Management).
5. **Konflik Antrean Worker (BullMQ vs Polling)**: Sebelumnya dokumen mengasumsikan BullMQ aktif di awal. **Diselesaikan**: Seluruh dokumen kini konsisten menetapkan worker MVP menggunakan PostgreSQL polling dengan row locking `FOR UPDATE SKIP LOCKED`.
6. **Konflik Audit Logging Tunggal vs Terpisah**: Sebelumnya dokumen menggabungkan audit log dalam satu tabel generik. **Diselesaikan**: Seluruh dokumen kini memisahkan Business Audit Log dan Security Event Log secara tegas.

---

## 9. Daftar File Non-Dokumentasi yang Dipastikan Tidak Berubah

Untuk mematuhi batasan ketat instruksi audit, dilakukan verifikasi bahwa **tidak ada file di luar direktori `docs/` yang tersentuh**:

- **Prisma & Database**:
  - `apps/api/prisma/schema.prisma` (**TIDAK BERUBAH**)
  - `apps/api/prisma/seed.ts` (**TIDAK BERUBAH**)
  - Seluruh file migrasi di `apps/api/prisma/migrations/*` (**TIDAK BERUBAH**)
  - Database PostgreSQL lokal (**TIDAK BERUBAH / TIDAK DIRESET**)
- **Source Code Aplikasi**:
  - `apps/api/src/*` (**TIDAK BERUBAH**)
  - `apps/web/src/*` (**TIDAK BERUBAH**)
  - `apps/worker/src/*` (**TIDAK BERUBAH**)
  - `packages/*` (**TIDAK BERUBAH**)
- **Konfigurasi & Dependensi**:
  - `package.json` dan `pnpm-lock.yaml` (**TIDAK BERUBAH**)
  - `pnpm-workspace.yaml` (**TIDAK BERUBAH**)
  - `tsconfig.json` dan `.eslintrc.js` (**TIDAK BERUBAH**)

---

## 10. Status Git & Konfirmasi Commit / Push

- Repositori lokal beroperasi tanpa melakukan aksi `git commit` maupun `git push`.
- Seluruh perubahan dibatasi secara eksklusif pada file markdown dokumentasi di dalam direktori `docs/`.

---

## 11. Status Akhir Kesiapan

**STATUS AKHIR:** **DOCUMENTATION CONSOLIDATION COMPLETE**.

Dokumentasi arsitektur, domain logic, keamanan, persistensi, dan background worker untuk RMS Phase 1.3 telah 100% terkonsolidasi, konsisten secara internal dan eksternal, bebas dari kontradiksi konseptual, dan telah siap menjadi acuan resmi (**Single Source of Truth**) untuk pelaksanaan implementasi Phase 1.3 setelah mendapatkan persetujuan akhir dari project owner.
