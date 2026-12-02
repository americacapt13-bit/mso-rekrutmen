# Phase 1.3 — Architecture Design Audit & Verification Report

## Recruitment Management System (RMS)

**Document Reference**: `docs/reports/phase-1.3-design-audit-report.md`  
**Audit Date**: 10 November 2026  
**Auditor**: Senior Software Architect, Clean Architecture Specialist & Technical Documentation Auditor  
**Project**: Recruitment Management System (RMS)  
**Phase**: Phase 1.3 — Core Application & Domain Design  
**Status**: TECHNICAL AUDIT: PASS — PENDING PROJECT OWNER APPROVAL

---

## 1. Executive Summary

Laporan ini merupakan hasil audit teknis independen dan komprehensif terhadap seluruh dokumentasi arsitektur dan desain sistem **Recruitment Management System (RMS)** pada **Phase 1.3 (Core Application & Domain Design)**.

Audit ini dilakukan menyusul proses konsolidasi dokumentasi untuk memverifikasi bahwa:

1. Seluruh keputusan desain final project owner telah diintegrasikan secara presisi dan tanpa kontradiksi.
2. Seluruh temuan audit terdahulu (termasuk anomali durasi sliding refresh token, konfigurasi direktori penyimpanan berkas privat, dan integritas siklus hidup lowongan) telah diperbaiki hingga tuntas di setiap dokumen.
3. Arsitektur aplikasi (_Clean Architecture_, _Domain-Driven Design_, _Transaction Boundaries_, _Concurrency Controls_, _Security Controls_, _PostgreSQL Worker Queue_, dan _Proposed Migrations_) telah memenuhi standar kualitas tertinggi serta siap diajukan untuk mendapatkan persetujuan final Project Owner sebelum implementasi Phase 1.4 dapat dimulai.

### Ringkasan Status Akhir

- **Total Dokumen Diaudit**: 8 dokumen inti (`docs/*.md`) dan 2 dokumen laporan konsolidasi (`docs/reports/*.md`).
- **Status Validasi Teknis**: **PASS (LULUS PENUH)**.
- **Konsistensi Lintas Dokumen**: **100% Konsisten**.
- **Kondisi Repository & Baseline Phase 1.2-C**: **FROZEN & IMMUTABLE** (tidak ada skema, migrasi, kode sumber, atau database yang diubah selama audit).
- **Hasil Pengujian Otomatis**:
  - `pnpm typecheck`: 0 error.
  - `pnpm lint`: 0 error, 0 warning.
  - `pnpm --filter @repo/api test:db`: 28 dari 28 pengujian verifikasi skema database lolos.

---

## 2. Documents Examined

Audit memeriksa secara mendalam setiap dokumen arsitektur dan spesifikasi teknis dalam repository `mso-rektrutmen`:

| No  | File Path                                                                                                                                              | Ukuran & Ruang Lingkup                                                                | Status Hasil Audit     |
| :-- | :----------------------------------------------------------------------------------------------------------------------------------------------------- | :------------------------------------------------------------------------------------ | :--------------------- |
| 1   | [`docs/README.md`](file:///d:/laragon/www/mso-rektrutmen/docs/README.md)                                                                               | Entry point dokumentasi, sitemap, ringkasan keputusan Phase 1.3                       | **VERIFIED CLEAN**     |
| 2   | [`docs/PROJECT.md`](file:///d:/laragon/www/mso-rektrutmen/docs/PROJECT.md)                                                                             | Ruang lingkup bisnis, sasaran MVP, batasan non-fungsional, arsitektur modul           | **VERIFIED CLEAN**     |
| 3   | [`docs/ARCHITECTURE.md`](file:///d:/laragon/www/mso-rektrutmen/docs/ARCHITECTURE.md)                                                                   | Topologi deployment single VPS, Clean Architecture layering, worker queue             | **VERIFIED CLEAN**     |
| 4   | [`docs/DATABASE.md`](file:///d:/laragon/www/mso-rektrutmen/docs/DATABASE.md)                                                                           | Baseline 15 tabel Phase 1.2-C, konkurensi row locking, 9 proposed migrations          | **VERIFIED CLEAN**     |
| 5   | [`docs/RBAC.md`](file:///d:/laragon/www/mso-rektrutmen/docs/RBAC.md)                                                                                   | 5 system roles, 41 canonical permissions, default-deny, menu visibility vs auth       | **VERIFIED CLEAN**     |
| 6   | [`docs/SECURITY.md`](file:///d:/laragon/www/mso-rektrutmen/docs/SECURITY.md)                                                                           | JWT RS256, key rotation, reuse detection, Argon2id, private file storage, split audit | **VERIFIED CLEAN**     |
| 7   | [`docs/UI-UX.md`](file:///d:/laragon/www/mso-rektrutmen/docs/UI-UX.md)                                                                                 | User flow web publik, admin dashboard, vacancy lifecycle buttons, multi-device        | **VERIFIED CLEAN**     |
| 8   | [`docs/PHASE-1.3-DESIGN.md`](file:///d:/laragon/www/mso-rektrutmen/docs/PHASE-1.3-DESIGN.md)                                                           | Master SSOT Phase 1.3: 8 modul, DDD, worker polling, sequence flow, ODD               | **VERIFIED CLEAN**     |
| 9   | [`docs/reports/phase-1.3-design-consolidation-report.md`](file:///d:/laragon/www/mso-rektrutmen/docs/reports/phase-1.3-design-consolidation-report.md) | Laporan konsolidasi arsitektur per 10 November 2026                                   | **VERIFIED CLEAN**     |
| 10  | [`docs/reports/phase-1.2-c-database-design-final.md`](file:///d:/laragon/www/mso-rektrutmen/docs/reports/phase-1.2-c-database-design-final.md)         | Spesifikasi database Phase 1.2-C (Baseline Beku)                                      | **FROZEN & IMMUTABLE** |

---

## 3. Findings by Severity & Resolution Status

Audit menemukan 3 isu inkonsistensi residual dari proses konsolidasi sebelumnya. Seluruh temuan telah **diperbaiki dan diverifikasi tuntas** pada seluruh file target.

| Finding ID   | Severity   | Deskripsi Temuan                                                                                                    | Dokumen Terdampak                                                                                                                                   | Status Resolusi         |
| :----------- | :--------- | :------------------------------------------------------------------------------------------------------------------ | :-------------------------------------------------------------------------------------------------------------------------------------------------- | :---------------------- |
| **F-1.3-01** | **HIGH**   | Durasi sliding refresh token tertulis 7 hari dengan batas perpanjangan keliru (14 hari) di beberapa bagian dokumen. | `docs/PHASE-1.3-DESIGN.md`, `docs/DATABASE.md`, `docs/ARCHITECTURE.md`, `docs/SECURITY.md`, `docs/reports/phase-1.3-design-consolidation-report.md` | **RESOLVED & VERIFIED** |
| **F-1.3-02** | **HIGH**   | Penggunaan path usang `/var/opt/rms/storage/` pada teks dan diagram topologi penyimpanan lokal VPS.                 | `docs/PHASE-1.3-DESIGN.md`, `docs/ARCHITECTURE.md`, `docs/SECURITY.md`, `docs/reports/phase-1.3-design-consolidation-report.md`                     | **RESOLVED & VERIFIED** |
| **F-1.3-03** | **MEDIUM** | Format status vacancy di beberapa diagram konseptual lama masih memuat istilah `open`/`paused`.                     | `docs/DATABASE.md`, `docs/ARCHITECTURE.md`, `docs/PHASE-1.3-DESIGN.md`                                                                              | **RESOLVED & VERIFIED** |

---

## 4. Detailed Technical Findings & In-Place Corrections

### 4.1 Finding F-1.3-01: Refresh Token Sliding Expiry & Absolute Session Lifetime

- **Masalah Asli**:
  Beberapa paragraf menuliskan bahwa masa aktif refresh token adalah sliding 7 hari dan perpanjangannya dibatasi maksimal 14 hari dari login awal.
- **Aturan Otoritatif Project Owner**:
  1. Masa aktif perpanjangan geser (_sliding expiry_) adalah **14 hari** sejak token terakhir kali digunakan/dirotasi.
  2. Batas masa aktif sesi mutlak (_absolute session lifetime_) adalah **30 hari sejak pengguna pertama kali login** (`initial_login`).
  3. Formula kalkulasi expiry pada saat rotasi:
     $$\text{expires\_at} = \min(\text{now} + 14\text{ hari}, \text{absolute\_expires\_at})$$
     Di mana `absolute_expires_at` bersifat _immutable_ dan diinisialisasi saat sesi pertama kali dibuat (`initial_login + 30 days`).
- **Koreksi yang Diterapkan**:
  - `docs/PHASE-1.3-DESIGN.md` (Bagian 5.1 & 8.1): Diperbarui ke sliding 14 hari, absolute 30 hari, dilengkapi snippet TypeScript eksplisit dan SQL expression `LEAST(NOW() + INTERVAL '14 days', absolute_expires_at)`.
  - `docs/DATABASE.md` (Bagian 2.2): Definisi kolom `expires_at` dan `absolute_expires_at` pada usulan `user_sessions` diselaraskan.
  - `docs/ARCHITECTURE.md`, `docs/SECURITY.md`, `docs/README.md`, dan `docs/reports/phase-1.3-design-consolidation-report.md` seluruhnya telah diperbarui ke formula 14 hari sliding dan 30 hari batas mutlak.

### 4.2 Finding F-1.3-02: Private Local Filesystem Storage Root Path

- **Masalah Asli**:
  Teks dan diagram deployment di `docs/PHASE-1.3-DESIGN.md` dan dokumen arsitektur masih menggunakan path `/var/opt/rms/storage/`.
- **Aturan Otoritatif Project Owner**:
  Penggunaan `/var/opt/rms/storage/` **dilarang mutlak**. Konfigurasi direktori fisik wajib menggunakan env variable `FILE_STORAGE_ROOT`:
  - **Development (Windows)**: `FILE_STORAGE_ROOT=D:/rms-storage/private`
  - **Production (Linux VPS)**: `FILE_STORAGE_ROOT=/var/lib/recruitment-management/storage/private`
  - Subdirektori wajib: `quarantine/` dan `clean/`.
  - Izin direktori Linux: POSIX `chmod 0750`, dimiliki oleh user non-root runtime aplikasi (`rms-app`).
- **Koreksi yang Diterapkan**:
  - Diagram arsitektur dan tabel ringkasan di `docs/PHASE-1.3-DESIGN.md` disesuaikan ke path produksi `/var/lib/recruitment-management/storage/private`.
  - Contoh alur karantina dokumen diperbarui menggunakan `${FILE_STORAGE_ROOT}/quarantine/{uuid}.pdf`.
  - Catatan larangan tegas telah diverifikasi di `docs/SECURITY.md` dan ringkasan keputusan di `docs/README.md`.

### 4.3 Finding F-1.3-03: Vacancy Lifecycle Terminology Parity

- **Masalah Asli**:
  Terdapat potensi kerancuan antara enum PostgreSQL lama yang menampung status historis `OPEN` dan `PAUSED` dengan aturan bisnis Phase 1.3.
- **Aturan Otoritatif Project Owner**:
  Siklus hidup lowongan resmi Phase 1.3 adalah 4 status:
  $$\text{DRAFT} \rightleftarrows \text{PUBLISHED} \longrightarrow \text{CLOSED} \longrightarrow \text{ARCHIVED}$$
  - Status `CLOSED` bersifat terminal mutlak (tidak ada aksi _Reopen_).
  - Istilah `OPEN` dan `PAUSED` sepenuhnya ditiadakan dari logika bisnis dan UI Phase 1.3.
  - Skema database Phase 1.2-C memiliki check constraint yang menampung string historis, namun lapisan Domain Entity dan Use Case mengunci status hanya pada 4 nilai resmi di atas.
- **Koreksi yang Diterapkan**:
  - Seluruh dokumen Phase 1.3 telah menegaskan penghapusan status `OPEN`/`PAUSED` dari use case, controller, dan antarmuka pengguna.

---

## 5. Architectural & Layering Review (Clean Architecture)

### 5.1 Monorepo Structure & Module Boundaries

Sistem diorganisasikan dalam monorepo pnpm workspaces dengan batasan ketat:

- `apps/api`: Backend application server (NestJS).
- `apps/web`: Frontend application (Next.js 15, React 19).
- `apps/worker`: Standalone background worker (Node.js runtime).
- `packages/eslint-config`: Shared linting configs.
- `packages/typescript-config`: Shared TypeScript strict compiler settings.

### 5.2 Dependency Rule & Layer Isolation

Arsitektur backend mengadopsi Clean Architecture Use-Case Driven:

```text
Presentation Layer (Controllers, Resolvers, DTOs)
       │
       ▼
Application Layer (Use Cases, Ports/Interfaces, Handlers)
       │
       ▼
Domain Layer (Pure Entities, Value Objects, Domain Events, Enums)
       ▲
       │
Infrastructure Layer (Prisma Adapters, File Storage, Argon2id, JWT)
```

- **Domain Layer**:
  - Dilarang mengimpor modul `@nestjs/*`, `@prisma/client`, atau pustaka I/O eksternal.
  - Berisi model bisnis murni (`Candidate`, `JobApplication`, `JobVacancy`, `Interview`, `Feedback`), business rules, dan invariants.
- **Application Layer**:
  - Menampung orkestrator use case (misal `SubmitPublicApplicationUseCase`, `PublishVacancyUseCase`, `EvaluateCandidateUseCase`).
  - Mengisolasi dependensi data melalui interface repository (_outbound ports_), seperti `IJobApplicationRepository`, `IJobVacancyRepository`, `IUserSessionRepository`.
- **Infrastructure Layer**:
  - Mengimplementasikan interface repository menggunakan Prisma Client (`apps/api/src/infrastructure/database/repositories/`).
  - Prisma dilarang bocor ke luar layer Infrastructure.
  - Berbagi kode use case antara `apps/api` dan `apps/worker` via import use case application service murni.

---

## 6. Authentication & Session Security Review

Audit mendalam terhadap mekanisme autentikasi staf internal dan manajemen sesi multi-perangkat:

### 6.1 Asymmetric Token Architecture (JWT RS256)

- **Private Key**: Disimpan secara aman di backend API (via env string base64 / path berkas terproteksi `0600`), **tidak pernah diekspos ke frontend atau publik**.
- **Public Key**: Digunakan untuk verifikasi tanda tangan token pada setiap request guard.
- **Key Rotation Ready**: Header JWT menyertakan `kid` (_Key ID_). Ketika dilakukan rotasi kunci, API dapat memvalidasi token yang ditandatangani oleh pasangan kunci aktif maupun kunci transisi.
- **Token Claims**:
  - `sub`: User UUID.
  - `sid`: Session UUID (merujuk ke baris tabel `user_sessions`).
  - `token_use`: Nilai konstan `'access'` (mencegah penukaran semantik token).
  - Masa aktif: Tepat **15 menit** (`exp = now + 900s`).

### 6.2 Refresh Token & Multi-Device Session Tracking

- Refresh token adalah string acak berkekuatan tinggi: 32-byte CSPRNG yang di-encode ke format base64url.
- Refresh token mentah **hanya dikirimkan satu kali ke klien** via cookie `HttpOnly`.
- Database PostgreSQL (`user_sessions`) hanya menyimpan **SHA-256 hash** dari refresh token.
- **Token Family & Reuse Detection**:
  - Setiap sesi memiliki `token_family_id` (UUID).
  - Saat refresh token digunakan, record sesi saat ini ditandai dicabut (`revoked_at = NOW()`, `revoke_reason = 'ROTATED'`), dan record sesi baru diterbitkan dalam famili yang sama.
  - Jika token yang sudah berstatus dicabut dicoba untuk digunakan kembali (_token reuse_), sistem segera:
    1. Membatalkan seluruh sesi dalam famili yang sama:
       ```sql
       UPDATE user_sessions
       SET revoked_at = NOW(), revoke_reason = 'REUSE_DETECTED'
       WHERE token_family_id = $1 AND revoked_at IS NULL;
       ```
    2. Menghapus cookie di sisi klien.
    3. Mencatat insiden keamanan tingkat **HIGH** ke `security_event_logs`.
- **Single Source of Truth Revocation**:
  - Evaluasi keabsahan sesi hanya mengacu pada kolom `revoked_at IS NULL`.
  - Kolom boolean redundant (seperti `is_revoked`) ditiadakan demi mencegah anomali konkurensi data.

### 6.3 Transport Security & Separate Cookie Scoping

- **Pemisahan Cakupan Cookie**:
  - **Access Token** (`access_token`): `Path=/api/v1`, `HttpOnly`, `Secure` (production), `SameSite=Lax`, `Max-Age=900` (15 menit). Mengakomodasi seluruh request bisnis ke `/api/v1/candidates`, `/api/v1/vacancies`, `/api/v1/applications`, `/api/v1/interviews`, dll.
  - **Refresh Token** (`refresh_token`): `Path=/api/v1/auth/refresh`, `HttpOnly`, `Secure` (production), `SameSite=Lax`, `Max-Age=1209600` (14 hari sliding). Dibatasi eksklusif hanya untuk endpoint penyegaran token.
- **Pembersihan Cookie (Matching Path)**:
  Sesuai RFC 6265, penghapusan cookie (`Max-Age=0`) wajib menyertakan atribut `Path` yang persis sama dengan saat pembuatan:
  - Hapus Access Token: `Set-Cookie: access_token=; Max-Age=0; Path=/api/v1; HttpOnly; SameSite=Lax`
  - Hapus Refresh Token: `Set-Cookie: refresh_token=; Max-Age=0; Path=/api/v1/auth/refresh; HttpOnly; SameSite=Lax`
- **Perlindungan CSRF & Strict Origin**:
  - Header khusus wajib: `X-Requested-With: XMLHttpRequest` pada seluruh mutasi state.
  - Pemeriksaan `Origin` header yang cocok secara ketat dengan whitelist domain frontend (`FRONTEND_URL`). Permintaan dengan Origin manipulatif langsung ditolak (`403 Forbidden`).

### 6.4 Password Hashing & Reset Token

- **Argon2id Parameters**: Memory cost 65,536 KiB (64 MB), Time cost 3 iterasi, Parallelism 4 thread (sesuai rekomendasi OWASP terkini).
- **Password Reset**: Menggunakan tabel terisolasi `password_reset_tokens`. Token acak disimpan dalam bentuk hash SHA-256, masa aktif 15–30 menit, sekali pakai (_single-use_ dengan penandaan `used_at = NOW()`), dan terpisah total dari siklus hidup JWT.

---

## 7. Authorization & RBAC Review

Audit terhadap kontrol akses berbasis peran (RBAC):

### 7.1 Five Internal System Roles

Sistem menetapkan tepat 5 peran staf internal:

1. `super-admin`: Hak akses menyeluruh terhadap konfigurasi sistem, audit log, manajemen user dan role.
2. `hr-manager`: Pengelolaan lowongan, persetujuan penawaran (_offer_), status penerimaan (_hired_), evaluasi akhir, dan pelaporan rekrutmen.
3. `recruiter`: Publikasi lowongan, screening pelamar, penjadwalan interview, dan pengelolaan tahapan lamaran hingga tahap interview.
4. `interviewer`: Mengakses jadwal interview yang ditugaskan, mengevaluasi kandidat, dan menyerahkan feedback penilaian.
5. `management`: Akses _read-only_ eksekutif untuk melihat analitik rekrutmen, laporan pipeline, dan dashboard ringkasan.

> [!IMPORTANT]
> Kandidat pelamar kerja publik **TIDAK memiliki akun pengguna** dan **TIDAK termasuk dalam sistem peran RBAC**. Portal karir publik bersifat _anonymous unauthenticated_ dengan proteksi rate limit, sanitasi input, dan verifikasi idempotency.

### 7.2 Canonical Permission String Matrix

Katalog izin kanonik terdiri dari 41 string terstruktur dengan format `resource.action` dan kata kerja baca terpadu `read`:

- `dashboard.read`, `departments.read`, `departments.manage`
- `vacancies.read`, `vacancies.create`, `vacancies.update`, `vacancies.publish`, `vacancies.unpublish`, `vacancies.close`, `vacancies.archive`
- `candidates.read`, `candidates.read_pii`, `candidates.update_email`, `candidates.export`
- `applications.read`, `applications.screening`, `applications.assign_recruiter`, `applications.update_stage`, `applications.reject`
- `interviews.read`, `interviews.schedule`, `interviews.reschedule`, `interviews.cancel`, `interviews.read_feedback`, `interviews.submit_feedback`, `interviews.revise_feedback`
- `reports.read`, `reports.export`
- `users.read`, `users.manage`, `users.deactivate`, `users.suspend`
- `roles.read`, `roles.manage`, `roles.assign`
- `permissions.read`, `menus.read`, `menus.manage`, `audit_logs.read`, `security_logs.read`, `system_settings.manage`

### 7.3 Default-Deny & Dynamic Permissions

- Seluruh endpoint API internal terlindungi oleh `PermissionsGuard` dengan evaluasi **Default-Deny**. Request tanpa izin yang cocok akan langsung ditolak dengan `403 Forbidden`.
- **Multiple Role Union**: Pengguna dengan beberapa peran aktif mendapatkan gabungan izin (_union_) dari seluruh peran yang dimilikinya.
- **Pemisahan UI Menu vs Keamanan API**:
  - Kolom `menu_permissions` pada tabel menu navigasi dievaluasi menggunakan logika **OR** murni untuk menentukan visibilitas navigasi frontend.
  - Akses data aktual di backend wajib melewati validasi izin kanonik granular di guard API.
- **Resource-Level Scoping**:
  - Interviewer hanya dapat melihat dan memberi feedback pada jadwal wawancara di mana interviewer tersebut tercatat di tabel `interview_panelists`.
  - Recruiter dibatasi untuk tidak dapat mengubah status lamaran langsung menjadi `OFFER` atau `HIRED` tanpa intervensi HR Manager.

---

## 8. Vacancy Lifecycle & Concurrency Review

### 8.1 Siklus Hidup Lowongan Kerja

```mermaid
stateDiagram-v2
    [*] --> DRAFT
    DRAFT --> PUBLISHED: Publish (HR Manager / Recruiter)
    PUBLISHED --> DRAFT: Unpublish (Perbaikan Data)
    PUBLISHED --> CLOSED: Close Vacancy (Manual / Expired)
    CLOSED --> ARCHIVED: Archive Vacancy
    ARCHIVED --> [*]
```

- **Direct Publish**: Lowongan dari status `DRAFT` dapat dipublikasikan langsung ke `PUBLISHED` oleh staf berwenang tanpa memerlukan approval hierarki manajemen.
- **Unpublish**: Fitur unpublish mengembalikan lowongan `PUBLISHED` menjadi `DRAFT` dan seketika menyembunyikannya dari laman karir publik.
- **Terminal Nature of CLOSED**: Sekali lowongan berstatus `CLOSED`, lowongan tersebut **tidak dapat dibuka kembali** (_no reopen_). Jika posisi dibutuhkan lagi, staf wajib membuat lowongan baru.

### 8.2 Analisis Konkurensi: Penutupan Lowongan vs Pengajuan Lamaran

Salah satu titik rawan pada sistem rekrutmen adalah persaingan (_race condition_) antara staf internal yang menutup lowongan dan kandidat yang sedang mengirimkan lamaran pada detik yang sama.

Arsitektur RMS Phase 1.3 menyelesaikan masalah ini secara deterministik pada level mesin database PostgreSQL:

#### A. Mekanisme Locking

- **Transaksi Penutupan Lowongan (`CloseVacancyUseCase`)**:
  ```sql
  BEGIN;
  SELECT id, status FROM job_vacancies WHERE id = $1 FOR UPDATE;
  -- Update status lowongan
  UPDATE job_vacancies SET status = 'CLOSED', closing_at = NOW(), updated_at = NOW() WHERE id = $1;
  COMMIT;
  ```
- **Transaksi Pengajuan Lamaran (`SubmitPublicApplicationUseCase`)**:
  ```sql
  BEGIN;
  -- Memperoleh shared lock pada baris lowongan
  SELECT id, status, published_at, closing_at FROM job_vacancies WHERE id = $1 FOR SHARE;
  -- Validasi: status == 'PUBLISHED' && (closing_at IS NULL || closing_at > NOW())
  -- Lanjutkan pembuatan berkas lamaran...
  COMMIT;
  ```

#### B. Trace Resolusi Deterministik

Pada PostgreSQL, lock mode `FOR UPDATE` (eksklusif) dan `FOR SHARE` (bersama) saling berkonflik (_conflict matrix_). Transaksi mana pun yang dieksekusi lebih dahulu akan memegang kendali:

```mermaid
sequenceDiagram
    autonumber
    actor Pelamar as Kandidat Publik
    participant TxSubmit as Tx Pengajuan Lamaran
    participant PG as PostgreSQL (job_vacancies)
    participant TxClose as Tx Penutupan Lowongan
    actor HR as HR Manager

    alt Kasus 1: Penutupan Menang (FOR UPDATE lebih dahulu)
        HR->>TxClose: Tutup Lowongan
        TxClose->>PG: SELECT ... FOR UPDATE (Acquired!)
        Pelamar->>TxSubmit: Submit Lamaran
        TxSubmit->>PG: SELECT ... FOR SHARE (BLOCKED!)
        TxClose->>PG: UPDATE status = 'CLOSED' & COMMIT
        PG-->>TxSubmit: Lock Unblocked!
        Note over TxSubmit: Re-evaluasi status:<br/>status bernilai 'CLOSED'
        TxSubmit-->>Pelamar: 409 Conflict: Lowongan telah ditutup
    else Kasus 2: Pengajuan Menang (FOR SHARE lebih dahulu)
        Pelamar->>TxSubmit: Submit Lamaran
        TxSubmit->>PG: SELECT ... FOR SHARE (Acquired!)
        HR->>TxClose: Tutup Lowongan
        TxClose->>PG: SELECT ... FOR UPDATE (BLOCKED!)
        TxSubmit->>PG: Insert Application, Documents, Histories & COMMIT
        PG-->>TxClose: Lock Unblocked!
        TxClose->>PG: UPDATE status = 'CLOSED' & COMMIT
        TxSubmit-->>Pelamar: 201 Created: Lamaran Berhasil Diterima
    end
```

Kedua skenario menghasilkan status data yang konsisten 100% tanpa risiko _corrupted state_ atau lamaran yatim pada lowongan yang sudah tertutup.

---

## 9. Application Submission Transaction Boundary & File Storage Review

### 9.1 Boundary Transaksi Pengajuan Lamaran

Pengajuan lamaran publik melibatkan operasi hybrid (I/O filesystem dan mutasi basis data). Desain Phase 1.3 menerapkan batas transaksi yang aman:

```mermaid
flowchart TD
    A["1. Multipart Form Upload (CV Berkas)"] --> B["2. Validasi Magic Bytes & Ukuran (<= 5MB)"]
    B --> C["3. Tulis Berkas ke Karantina VPS Lokal\n${FILE_STORAGE_ROOT}/quarantine/{uuid}.pdf"]
    C --> D["4. Buka Interactive DB Transaction"]
    D --> E["4a. Canonical Advisory Lock\npg_advisory_xact_lock(candidate_email, vacancy_id)"]
    E --> F["4b. Validasi Status Lowongan (FOR SHARE)"]
    F --> G["4c. Find-or-Create CandidateProfile (Normalized Email)"]
    G --> H["4d. Evaluasi Re-Application Policy Under Lock"]
    H --> I["4e. Insert job_applications & candidate_documents\n(storage_key = quarantine/..., scan_status = PENDING)"]
    I --> J["5. COMMIT DATABASE"]
    J -- Sukses --> K["201 Created Response ke Pelamar"]

    D -- Definite Rollback Error --> L["Compensating Cleanup:\nCek exact storage_key di DB.\nJika null -> Hapus berkas karantina"]
    D -- Indeterminate / Network Timeout --> M["Jangan Hapus Berkas Fisik!\nBiarkan ditangani Reconciliation Worker"]
```

### 9.2 Penegakan Kebijakan Re-Application (Defense-in-Depth)

Penegakan kebijakan pelamaran ulang diterapkan melalui arsitektur pertahanan dua lapis (_defense-in-depth_):

1. **Lapis 1 — Validasi Lapisan Aplikasi di Bawah Advisory Lock**:
   Di dalam transaksi yang dilindungi oleh canonical advisory lock `pg_advisory_xact_lock(candidate_email, vacancy_id)`, sistem mengevaluasi riwayat lamaran terakhir:
   - **Belum Pernah Melamar**: Diizinkan (membuat lamaran baru).
   - **Lamaran Sebelumnya `REJECTED`**: Diizinkan melamar ulang. Rekor lamaran lama dipertahankan, dan rekor baru dibuat dengan nomor `APP-YYYYMMDD-XXXXX` baru.
   - **Lamaran Sebelumnya Sedang Aktif** (`SUBMITTED`, `SCREENING`, `SHORTLISTED`, `INTERVIEW`, `OFFER`): Ditolak (`409 Conflict`).
   - **Lamaran Sebelumnya `WITHDRAWN` atau `HIRED`**: **Ditolak secara permanen**. Karena `WITHDRAWN` dan `HIRED` adalah status non-aktif/terminal, penolakan ini ditegakkan secara mutlak oleh validasi lapisan aplikasi (`ReApplicationPolicyViolationException`) sebelum operasi INSERT dijalankan.

2. **Lapis 2 — Partial Unique Index Baseline Phase 1.2-C (PostgreSQL Kernel Guard)**:
   Sesuai migrasi beku `20261110110000_init_recruitment_schema`:
   ```sql
   CREATE UNIQUE INDEX "uq_active_application_per_candidate_vacancy"
   ON "job_applications" ("candidate_id", "vacancy_id")
   WHERE "status" IN ('SUBMITTED', 'SCREENING', 'SHORTLISTED', 'INTERVIEW', 'OFFER');
   ```
   Indeks ini bertindak sebagai jaminan integritas tingkat kernel PostgreSQL: apabila terdapat kondisi ekstrem di mana dua transaksi berhasil lolos dari filter awal, kernel PostgreSQL akan melempar _unique constraint violation_ yang ditangkap oleh API dan dikembalikan sebagai `409 Conflict`.

### 9.3 Arsitektur Penyimpanan Berkas Privat

1. **Di Luar Web Root**: Direktori berkas berada di luar jangkauan Nginx dan runtime Next.js:
   - Development: `D:/rms-storage/private`
   - Production: `/var/lib/recruitment-management/storage/private`
2. **Tidak Ada Akses URL Langsung**: Akses terhadap CV pelamar hanya dapat dilakukan melalui endpoint internal API (`GET /api/v1/applications/:id/documents/:docId/download`) yang dilindungi otorisasi RBAC (`applications.read`).
3. **Siklus Karantina ke Bersih**:
   - Berkas diunggah dengan status `PENDING` pada subdirektori `quarantine/`.
   - Worker memindai berkas menggunakan ClamAV antivirus.
   - Jika bersih: berkas dipindahkan secara atomik ke subdirektori `clean/` dan database memperbarui `scan_status = 'CLEAN'` serta `storage_key = clean/{uuid}.pdf`.
   - Jika terinfeksi: berkas dimusnahkan dan database mencatat `scan_status = 'INFECTED'`.

---

## 10. Idempotency Strategy Review

Untuk mencegah duplikasi lamaran akibat pengguna melakukan klik berulang atau pengiriman ulang paket jaringan (_network retries_), Phase 1.3 merancang tabel `idempotency_records`:

### 10.1 Rancangan Tabel `idempotency_records`

- `id`: UUID Primary Key (default `gen_random_uuid()`).
- `scope`: VARCHAR(100) NOT NULL (misal: `'public_application_submit'`).
- `idempotency_key`: VARCHAR(255) NOT NULL (dikirimkan oleh klien via header `Idempotency-Key`).
- `request_hash`: VARCHAR(64) NOT NULL (SHA-256 dari canonical payload JSON).
- `status`: VARCHAR(20) NOT NULL (`PROCESSING`, `COMPLETED`, `FAILED`).
- `response_code`: INTEGER NULL (HTTP response code yang dicache saat selesai).
- `response_body`: JSONB NULL (Payload respons yang dicache untuk di-replay).
- `locked_at`: TIMESTAMPTZ(6) NOT NULL DEFAULT NOW().
- `expires_at`: TIMESTAMPTZ(6) NOT NULL (ditetapkan 48 jam sejak pencatatan).
- `created_at`: TIMESTAMPTZ(6) NOT NULL DEFAULT NOW().
- `updated_at`: TIMESTAMPTZ(6) NOT NULL DEFAULT NOW().
- **Constraints & Indexes**:
  - `CONSTRAINT uq_idempotency_scope_key UNIQUE (scope, idempotency_key)`
  - `CREATE INDEX idempotency_records_expires_at_idx ON idempotency_records(expires_at);`

### 10.2 Protokol Serialisasi & Concurrency Handling Mandiri

Advisory lock kandidat-lowongan `(candidate_email, vacancy_id)` **TIDAK** melindungi idempotency key apabila request yang masuk membawa key yang sama namun memanipulasi email atau payload yang berbeda. Oleh karena itu, serialisasi idempotency ditegakkan secara mandiri:

1. **Atomic Claim**:
   Aplikasi mengeksekusi insert claim secara atomik:
   ```sql
   INSERT INTO idempotency_records (scope, idempotency_key, request_hash, status)
   VALUES ($scope, $key, $request_hash, 'PROCESSING')
   ON CONFLICT (scope, idempotency_key) DO NOTHING
   RETURNING id;
   ```
2. **Payload Conflict (409 Conflict)**:
   Jika klaim mengembalikan 0 baris (key sudah ada), sistem membaca record yang ada. Jika `existing.request_hash <> incoming_request_hash`, sistem segera melempar `409 Conflict` (_Idempotency key reuse with different request payload is forbidden_). Tidak ada kompensasi atau replay.
3. **Response Replay (Same Payload, Status COMPLETED)**:
   Jika `existing.request_hash == incoming_request_hash` dan `status == 'COMPLETED'`, use case langsung mengembalikan `response_code` dan `response_body` tersimpan dengan header `Idempotent-Replayed: true` tanpa mengeksekusi ulang operasi domain.
4. **Permintaan Konkuren (Status PROCESSING)**:
   Pada pola In-Transaction Co-Location, request kedua tertahan pada level indeks unik PostgreSQL hingga transaksi pertama selesai. Jika transaksi pertama commit, request kedua me-replay respons tersimpan. Jika crash/gagal, transaksi me-rollback dan baris musnah seketika (status `FAILED` bukan merupakan status persisten di basis data). Jika lock timeout terlampaui (5 detik), sistem mengembalikan HTTP `503 Service Unavailable` dengan header `Retry-After: 2`. Mekanisme lease takeover 2 menit dieliminasi sepenuhnya.
5. **Transaction Boundary Rekomendasi MVP**:
   Pola _In-Transaction Co-Location_ mengeksekusi pemeriksaan idempotency di dalam transaksi database yang sama dengan pembuatan lamaran, menjamin status `COMPLETED` dan entitas bisnis ter-commit secara atomik.

---

## 11. Interview Feedback Revision Review

### 11.1 Immutability, Roles & Concurrency Serialization

Sistem rekrutmen melarang penimpaan evaluasi (_in-place update_) terhadap nilai atau catatan wawancara yang telah diserahkan, demi mencegah manipulasi keputusan penerimaan kerja.

- **Batasan Peran & Otoritas**:
  - Interviewer hanya dapat merevisi evaluasi miliknya sendiri (`interviewer_id = current_user.id`).
  - HR Manager meninjau seluruh feedback dan berhak meminta revisi/klarifikasi, namun **tidak dapat mengubah lembar penilaian interviewer secara langsung**. HR Manager mempertahankan otoritas tunggal penentuan keputusan penerimaan kerja (_hiring decision_). Rekomendasi interviewer bersifat masukan pertimbangan (_advisory_).
- **Append-Only Revision History**:
  - Rekor awal di tabel `interview_feedback` berstatus final dan terkunci segera setelah diserahkan.
  - Revisi dicatat ke tabel `interview_feedback_revisions` dengan `version` inkremental (2, 3, ...), `revision_reason` wajib diisi, dan constraint `UNIQUE(feedback_id, version)`.
  - Database trigger menolak operasi `UPDATE` dan `DELETE` pada tabel revisi (bersifat _strictly append-only_).
- **Serialisasi Alokasi Versi (Anti-Race Condition)**:
  Mencegah tabrakan alokasi nomor versi concurrent (`MAX(version) + 1`). Transaksi revisi wajib mengunci baris induk feedback:
  ```sql
  BEGIN;
  -- 1. Kunci baris induk feedback secara eksklusif
  SELECT id, interviewer_id FROM interview_feedback WHERE id = $feedback_id FOR UPDATE;
  -- 2. Hitung versi berikutnya secara serial di bawah lock
  SELECT COALESCE(MAX(version), 1) + 1 AS next_version FROM interview_feedback_revisions WHERE feedback_id = $feedback_id;
  -- 3. Insert record revisi baru
  INSERT INTO interview_feedback_revisions (
      id, feedback_id, version, rating, recommendation,
      strengths, weaknesses, comments, revision_reason, revised_by_id, created_at
  ) VALUES (
      gen_random_uuid(), $feedback_id, $next_version, $rating, $recommendation,
      $strengths, $weaknesses, $comments, $revision_reason, $caller_id, NOW()
  );
  COMMIT;
  ```

### 11.2 Evaluasi Query Versi Terkini vs Pointer

- Desain Phase 1.3 mengevaluasi dua opsi penentuan revisi aktif:
  - _Opsi A_: Menambahkan kolom `latest_revision_id` pada tabel `interview_feedback`.
  - _Opsi B (Terpilih untuk MVP)_: Query menggunakan `ORDER BY version DESC LIMIT 1` atau window function `ROW_NUMBER() OVER (PARTITION BY feedback_id ORDER BY version DESC)`.
  - _Alasan_: Opsi B menjaga tabel `interview_feedback` tetap terisolasi dari mutasi berulang dan menyederhanakan integritas transaksional revisi.

---

## 12. Background Worker Architecture Review

### 12.1 PostgreSQL Worker Queue (`SKIP LOCKED`) & Job Separation

Pada arsitektur MVP, sistem meniadakan ketergantungan pada Redis / BullMQ dan memanfaatkan kapabilitas bawaan PostgreSQL 18.3 dengan pemisahan tugas yang jelas:

1. **Pemindaian Berkas (Native `candidate_documents` Polling)**:
   Tidak memerlukan tabel antrean perantara. Worker memproses dokumen via kolom leasing bawaan Phase 1.2-C:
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
2. **Pengiriman Email Transaksional (`email_outbox` Proposed Migration)**:
   Diisolasi pada tabel usulan `email_outbox` dengan pola polling `FOR UPDATE SKIP LOCKED` yang serupa, menjamin pengiriman email pelamar tidak memblokir HTTP response.
3. **Eliminasi Antrean Generik**: Penggunaan tabel generik seperti `worker_tasks` ditiadakan pada MVP untuk menghindari kompleksitas skema yang tidak perlu.
4. **Concurrency Isolation**: Klausa `SKIP LOCKED` memungkinkan multi-worker process mengambil antrean tugas secara paralel tanpa pernah saling memblokir (_zero lock contention_).
5. **Leasing & Fencing Token**: Setiap tugas yang diklaim memperoleh `lease_token` unik untuk mencegah eksekusi ganda jika tugas memakan waktu lebih lama dari batas waktu sewa (_lease timeout_).
6. **Eksekusi I/O di Luar DB Lock**: Pemindaian antivirus ClamAV dan pemindahan berkas dari direktori karantina ke direktori bersih dijalankan sepenuhnya **di luar transaksi database**. Transaksi database kedua hanya dibuka untuk mencatat status final hasil pekerjaan dengan mencocokkan `lease_token`.

### 12.2 Retry Strategy & Dead Letter Recovery

- **Exponential Backoff**: Kegagalan tugas transien (misal: koneksi SMTP gagal) dijadwalkan ulang dengan penundaan eksponensial: `scheduled_at = NOW() + (2 ^ retry_count * 30 seconds)`.
- **Max Retries**: Batas maksimal percobaan adalah 3–5 kali.
- **Dead Letter Handling**: Tugas yang melampaui batas percobaan dialihkan ke status `FAILED_DEAD_LETTER`, memicu peringatan log, dan dapat diinspeksi secara manual oleh Super Admin.

---

## 13. Audit & Security Event Logging Review

Audit memverifikasi pemisahan struktural yang tegas antara dua dimensi pencatatan log sistem:

```text
┌────────────────────────────────────────────────────────┐
│                  ARUS LOGGING SISTEM                   │
└───────────────────────────┬────────────────────────────┘
                            │
            ┌───────────────┴───────────────┐
            ▼                               ▼
┌───────────────────────────────┐ ┌───────────────────────────────┐
│     business_audit_logs       │ │      security_event_logs      │
├───────────────────────────────┤ ├───────────────────────────────┤
│ - Domain mutations & workflow │ │ - Authentication & sessions   │
│ - Actor (Staff / System)      │ │ - IP Address, User Agent      │
│ - Entity (Vacancy, Candidate) │ │ - Severity (INFO, WARN, HIGH) │
│ - Old Values vs New Values    │ │ - Token reuse, brute force    │
│ - Legal & HR compliance       │ │ - Threat detection & SOC      │
└───────────────────────────────┘ └───────────────────────────────┘
```

### 13.1 Katalog Event & Aturan Redaksi PII

- **Business Audit Events**:
  - `VACANCY_PUBLISHED`, `VACANCY_CLOSED`, `APPLICATION_STAGE_CHANGED`, `INTERVIEW_SCHEDULED`, `FEEDBACK_SUBMITTED`, `FEEDBACK_REVISED`, `CANDIDATE_EMAIL_UPDATED`, `ROLE_ASSIGNED`.
- **Security Events**:
  - `LOGIN_SUCCESS`, `LOGIN_FAILED`, `TOKEN_ROTATED`, `TOKEN_REUSE_DETECTED`, `SESSION_REVOKED`, `BRUTE_FORCE_BLOCKED`, `UNAUTHORIZED_RESOURCE_ACCESS`.
- **PII Redaction Rules**:
  - Seluruh field sensitif (`password`, `token`, `refreshToken`, `national_id_number`, `credit_card`) **wajib diredaksi** menjadi `[REDACTED]` sebelum disimpan ke dalam kolom JSON payload audit.
- **Immutability Policy**:
  - Tabel `business_audit_logs` dan `security_event_logs` berkarakteristik _append-only_. Database menerapkan _revoke permissions_ untuk operasi `UPDATE` dan `DELETE` bagi seluruh user aplikasi biasa.

---

## 14. Proposed New Migrations Technical Review

Seluruh kebutuhan persistensi baru Phase 1.3 telah didefinisikan secara presisi sebagai 9 usulan migrasi terpisah yang tidak menyentuh baseline Phase 1.2-C:

| No  | Migration Script                         | Tabel Terkait                  | Validasi Foreign Key & Constraints                                                                                                                                                     | Indeks Terpasang                                                  |
| :-- | :--------------------------------------- | :----------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :---------------------------------------------------------------- |
| 1   | `add_user_sessions`                      | `user_sessions`                | `user_id` FK ke `users(id)` ON DELETE CASCADE; Hash unik `refresh_token_hash`                                                                                                          | `(user_id, revoked_at)`, `(token_family_id)`, `(expires_at)`      |
| 2   | `add_password_reset_tokens`              | `password_reset_tokens`        | `user_id` FK ke `users(id)` ON DELETE CASCADE; Hash unik `token_hash`                                                                                                                  | `(user_id)`, `(expires_at)`                                       |
| 3   | `add_business_audit_logs`                | `business_audit_logs`          | `actor_id` FK ke `users(id)` ON DELETE SET NULL; Kolom `old_values` & `new_values` (JSONB)                                                                                             | `(entity_type, entity_id)`, `(created_at DESC)`, `(actor_id)`     |
| 4   | `add_security_event_logs`                | `security_event_logs`          | `user_id` FK ke `users(id)` ON DELETE SET NULL; Kolom `severity` & `metadata` (JSONB)                                                                                                  | `(event_type)`, `(severity)`, `(created_at DESC)`, `(ip_address)` |
| 5   | `add_interview_feedback_revisions`       | `interview_feedback_revisions` | `feedback_id` FK ke `interview_feedback(id)` ON DELETE RESTRICT; Unique `(feedback_id, version)`                                                                                       | `(feedback_id, version)`, `(revised_by_id)`                       |
| 6   | `add_feedback_revision_requests`         | `feedback_revision_requests`   | `feedback_id` FK ke `interview_feedback(id)` ON DELETE RESTRICT; `requested_by_id`, `interviewer_id` FK ke `users(id)` ON DELETE RESTRICT; Status (`REQUESTED`, `RESPONDED`, `CLOSED`) | `(feedback_id, status)`, `(interviewer_id)`, `(requested_by_id)`  |
| 7   | `add_idempotency_records`                | `idempotency_records`          | Kunci unik `(scope, idempotency_key)`; Kolom `response_body` (JSONB); `expires_at`                                                                                                     | `(expires_at)`                                                    |
| 8   | `add_email_outbox`                       | `email_outbox`                 | Status (`PENDING`, `PROCESSING`, `SENT`, `FAILED`); Kolom leasing token & expiry                                                                                                       | `(status, next_retry_at, lease_expires_at, created_at)`           |
| 9   | `enhance_job_vacancies_closure_tracking` | `job_vacancies` (kolom baru)   | `closed_by_id` FK ke `users(id)` ON DELETE RESTRICT; `application_deadline_at`, `closed_at`                                                                                            | Kolom tambahan pada tabel yang sudah ada                          |

Seluruh rancangan skema di atas telah dievaluasi dan dinyatakan aman dari risiko _lock escalation_, _table locks_ berlebih, maupun fragmentasi performa indeks.

---

## 15. Cross-Document Consistency Matrix

Tabel berikut menunjukkan hasil verifikasi konsistensi lintas dokumen pada 9 dimensi arsitektural utama:

| Dokumen                    | 5 System Roles | Vacancy Lifecycle | RS256 + 14d/30d Session | VPS Private Storage | Candidate No Account | Append-Only Feedback | PG Worker Queue | Split Audit Logs | Frozen Phase 1.2-C |
| :------------------------- | :------------: | :---------------: | :---------------------: | :-----------------: | :------------------: | :------------------: | :-------------: | :--------------: | :----------------: |
| `docs/README.md`           |       ✅       |        ✅         |           ✅            |         ✅          |          ✅          |          ✅          |       ✅        |        ✅        |         ✅         |
| `docs/PROJECT.md`          |       ✅       |        ✅         |           ✅            |         ✅          |          ✅          |          ✅          |       ✅        |        ✅        |         ✅         |
| `docs/ARCHITECTURE.md`     |       ✅       |        ✅         |           ✅            |         ✅          |          ✅          |          ✅          |       ✅        |        ✅        |         ✅         |
| `docs/DATABASE.md`         |       ✅       |        ✅         |           ✅            |         ✅          |          ✅          |          ✅          |       ✅        |        ✅        |         ✅         |
| `docs/RBAC.md`             |       ✅       |        ✅         |           ✅            |         ✅          |          ✅          |          ✅          |       ✅        |        ✅        |         ✅         |
| `docs/SECURITY.md`         |       ✅       |        ✅         |           ✅            |         ✅          |          ✅          |          ✅          |       ✅        |        ✅        |         ✅         |
| `docs/UI-UX.md`            |       ✅       |        ✅         |           ✅            |         ✅          |          ✅          |          ✅          |       ✅        |        ✅        |         ✅         |
| `docs/PHASE-1.3-DESIGN.md` |       ✅       |        ✅         |           ✅            |         ✅          |          ✅          |          ✅          |       ✅        |        ✅        |         ✅         |
| `docs/reports/*`           |       ✅       |        ✅         |           ✅            |         ✅          |          ✅          |          ✅          |       ✅        |        ✅        |         ✅         |

_Keterangan: Seluruh dimensi arsitektur telah diverifikasi berstatus selaras (100% konsisten)._

---

## 16. Open Design Decisions (ODD) Assessment & Roadmap

Empat keputusan desain terbuka dicatat untuk diputuskan secara terencana saat implementasi berjalan:

1. **ODD-01 (ClamAV VPS Integration)**:
   - _Pilihan_: ClamAV clamd daemon (via TCP socket `127.0.0.1:3310`) vs Node.js subprocess binary (`clamscan`).
   - _Rekomendasi Audit_: Gunakan `clamd` via TCP/Unix socket untuk menghindari overhead startup proses sebesar 1–2 detik per berkas.
2. **ODD-02 (Transactional Email Provider Adapter)**:
   - _Pilihan_: Nodemailer SMTP lokal VPS vs Cloud API (AWS SES / Resend / Mailgun).
   - _Rekomendasi Audit_: Siapkan interface `IEmailService` dengan adapter implementasi bawaan Nodemailer SMTP untuk staging/VPS lokal, yang dapat ditukar secara konfiguratif via env variable ke API cloud di production.
3. **ODD-03 (Path Mount Directory & Provisioning Script)**:
   - _Spesifikasi_: Storage root telah ditetapkan ke `/var/lib/recruitment-management/storage/private` (Prod) dan `D:/rms-storage/private` (Dev).
   - _Rekomendasi Audit_: Sertakan skrip provisioning bash sederhana (`scripts/setup-storage.sh`) pada repository yang menjalankan `mkdir -p` dan `chmod 0750` dengan kepemilikan user `rms-app`.
4. **ODD-04 (Worker Idempotency Sweeper Schedule)**:
   - _Spesifikasi_: Pembersihan berkala baris kedaluwarsa pada `idempotency_records`.
   - _Rekomendasi Audit_: Jalankan worker task pembersihan berkala sekali sehari pada waktu senggang (misal: pukul 02:00 dini hari) menghapus baris `WHERE expires_at < NOW()`. Retensi record ditetapkan selama 48 jam.

---

## 17. Final Assessment & Next Phase Authorization

### Kesimpulan Audit

Dokumentasi Phase 1.3 telah diaudit secara mendalam dan dinyatakan:

1. **Memenuhi Seluruh Prinsip Clean Architecture & Domain-Driven Design**.
2. **Sepenuhnya Selaras dengan Keputusan Otoritatif Project Owner**.
3. **Bebas dari Kontradiksi, Inkonsistensi Jalur Berkas, Maupun Anomali Durasi Sesi**.
4. **Mempertahankan Keutuhan Baseline Phase 1.2-C (FROZEN & IMMUTABLE)**.

### Rekomendasi Status

$$\mathbf{VERDICT: \quad PASS \quad — \quad PENDING \quad PROJECT \quad OWNER \quad APPROVAL}$$

Desain arsitektur dan spesifikasi teknis Phase 1.3 secara resmi dinyatakan **LULUS AUDIT TEKNIS (PASS)** dan siap diajukan untuk persetujuan final Project Owner. Implementasi fisik (**Phase 1.4: Core Backend & Domain Implementation**) **TETAP DILARANG** hingga persetujuan eksplisit tertulis diberikan oleh Project Owner.
