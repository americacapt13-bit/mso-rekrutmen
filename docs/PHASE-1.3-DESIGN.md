# Recruitment Management System (RMS)

## Phase 1.3 — Core Application & Domain Design Specification

### Authoritative Single Source of Truth (SSOT)

**Status:** FINAL DESIGN BASELINE — AWAITING PROJECT OWNER APPROVAL  
**Versi:** 1.0.0 (Terkonsolidasi)  
**Tanggal:** 10 November 2026  
**Otoritas:** Senior Software Architect, Clean Architecture Specialist, Security Architect, Database Architect

---

## 1. Executive Overview & Scope

Dokumen ini merupakan **Single Source of Truth (SSOT)** resmi yang mengonsolidasikan seluruh keputusan arsitektur, domain logic, batasan teknis, alur persistensi, dan spesifikasi antarmuka untuk **Phase 1.3 (Core Application & Domain Implementation)** pada Recruitment Management System (RMS).

### Prinsip Utama Phase 1.3:

1. **Pre-Implementation Rule**: Dokumen ini menetapkan spesifikasi desain. Seluruh implementasi source code, migrasi SQL baru, atau modifikasi schema Prisma dilarang hingga persetujuan eksplisit diberikan oleh project owner.
2. **Phase 1.2-C Frozen Boundary**: 15 tabel relasional, constraint, composite foreign keys, trigger immutability, dan partial unique index yang telah diverifikasi pada Phase 1.2-C bersifat **FROZEN & IMMUTABLE**. Seluruh kebutuhan persistensi baru didefinisikan sebagai **Proposed New Migrations** terpisah.
3. **Clean Architecture Isolation**: Layer Domain dan Application sepenuhnya independen dari framework NestJS, database Prisma, dan transport layer.
4. **Single VPS Optimization**: Seluruh keputusan arsitektur dioptimalkan untuk berjalan pada satu Linux VPS tanpa ketergantungan wajib pada Docker/Kubernetes, Redis, atau object storage eksternal (S3) pada MVP.

---

## 2. Technology Stack & Deployment Topology

### 2.1 Stack Teknologi Resmi

| Komponen                 | Spesifikasi Resmi                 | Catatan Batasan Arsitektural                                                                                                                              |
| ------------------------ | --------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Backend API**          | NestJS (TypeScript, Strict Mode)  | Menjalankan controller, guards, filters, dan infrastruktur adapter                                                                                        |
| **Frontend Web**         | Next.js 15 (React 19, TypeScript) | Server Component + Client Component, TailwindCSS, shadcn/ui                                                                                               |
| **Background Worker**    | Node.js (TypeScript Runtime)      | Berjalan sebagai proses terpisah (`apps/worker`), polling PostgreSQL                                                                                      |
| **Database**             | PostgreSQL 18.3                   | Relational database, session store MVP, dan worker queue MVP                                                                                              |
| **ORM & Tooling**        | Prisma 6.19.3                     | Terisolasi eksklusif pada layer Infrastructure (`apps/api/src/infrastructure`)                                                                            |
| **Penyimpanan Berkas**   | Private Local Filesystem VPS      | Direktori privat di luar web root: `FILE_STORAGE_ROOT` (`D:/mso-storage/private` untuk Dev, `/var/lib/recruitment-management/storage/private` untuk Prod) |
| **Autentikasi Internal** | JWT RS256 + Refresh Token         | Asymmetric key; private key hanya di backend; cookie HttpOnly                                                                                             |
| **Password Hashing**     | Argon2id                          | Algoritma standar OWASP untuk penyimpanan password staf internal                                                                                          |
| **Monorepo Manager**     | pnpm Workspaces (pnpm 12.x)       | Mengelola dependencies dan isolasi boundary antar paket                                                                                                   |

### 2.2 Topologi Deployment (Single Linux VPS)

```text
                             [ INTERNET ]
                                  │
                          HTTPS (Port 443)
                                  ▼
                   ┌─────────────────────────────┐
                   │     Nginx Reverse Proxy     │
                   │   (TLS 1.3 Termination,     │
                   │    Security Headers, Gzip)  │
                   └──────────────┬──────────────┘
                                  │
            ┌─────────────────────┴─────────────────────┐
            │ http://127.0.0.1:3000                     │ http://127.0.0.1:4000
            ▼                                           ▼
┌───────────────────────┐                   ┌───────────────────────┐
│      Next.js Web      │                   │      NestJS API       │
│     (apps/web)        │                   │      (apps/api)       │
│ - Public Career Page  │                   │ - Core Business Logic │
│ - Internal Dashboard  │                   │ - Clean Architecture  │
│ - Client State / Form │                   │ - Auth & RBAC Guards  │
└───────────────────────┘                   └───────────┬───────────┘
                                                        │
                      ┌─────────────────────────────────┴─────────────────┐
                      │                                                   │
                      ▼                                                   ▼
┌───────────────────────────────────────────┐           ┌──────────────────────────────────────────────┐
│              PostgreSQL 18.3              │           │           Private Local Filesystem           │
│            (127.0.0.1:5432)               │           │ (/var/lib/recruitment-management/storage/...)│
│ - Relational Recruitment Data             │           │ - /quarantine/ (Uploaded, PENDING)           │
│ - user_sessions (Multi-device MVP)        │           │ - /clean/ (Verified, Finalized)              │
│ - Worker Polling Queue (SKIP LOCKED)      │           │ - chmod 0750, non-executable                 │
└─────────────────────▲─────────────────────┘           └──────────────────────▲───────────────────────┘
                      │                                                   │
                      └─────────────────┬─────────────────────────────────┘
                                        │
                                        ▼
                   ┌─────────────────────────────────────────┐
                   │        Node.js Background Worker        │
                   │             (apps/worker)               │
                   │ - Polling PENDING candidate_documents   │
                   │ - Magic bytes & ClamAV virus scanning   │
                   │ - Document relocation & finalization    │
                   │ - Asynchronous email notifications      │
                   └─────────────────────────────────────────┘
```

---

## 3. Clean Architecture & Monorepo Boundaries

### 3.1 Layer Responsibilities & Dependency Rules

Arah ketergantungan arsitektur berjalan secara mutlak **mengarah ke dalam**:
`Presentation` → `Application` → `Domain` ← `Infrastructure`.

```text
┌────────────────────────────────────────────────────────────────────────┐
│ Presentation Layer (apps/api/src/presentation/)                       │
│ - HTTP Controllers, Route Handlers                                     │
│ - Request DTOs, Response View Models, Validation Pipes (class-validator)│
│ - Guards (JwtAuthGuard, PermissionGuard, ResourceScopeGuard)           │
│ - Interceptors (ResponseTransform, Logging), Exception Filters         │
└───────────────────────────────────┬────────────────────────────────────┘
                                    │ memanggil use case
                                    ▼
┌────────────────────────────────────────────────────────────────────────┐
│ Application Layer (apps/api/src/application/)                          │
│ - Application Use Cases (Command Handlers, Query Handlers)             │
│ - Application Ports (Outbound Interfaces: Repositories, FileStorage,   │
│   TokenService, PasswordHasher, TransactionManager, Mailer)            │
│ - Transaction Boundary Coordinators                                    │
│ - Use Case Input/Output DTOs & Mappers                                 │
└───────────────────────────────────┬────────────────────────────────────┘
                                    │ mengevaluasi invariant
                                    ▼
┌────────────────────────────────────────────────────────────────────────┐
│ Domain Layer (apps/api/src/domain/)                                    │
│ - Pure Domain Entities & Aggregates (Bebas dari framework & decorator) │
│ - Value Objects (NormalizedEmail, PhoneNumber, StorageKey, Rating)     │
│ - Domain Policies & Invariants (ReApplicationPolicy, VacancyStateRules)│
│ - Domain Exceptions (DomainValidationException, InvariantViolation)    │
│ - Domain Events (ApplicationSubmittedEvent, StageTransitionedEvent)    │
└───────────────────────────────────▲────────────────────────────────────┘
                                    │ mengimplementasikan port
┌───────────────────────────────────┴────────────────────────────────────┐
│ Infrastructure Layer (apps/api/src/infrastructure/)                    │
│ - Prisma Database Repositories (Mengimplementasikan Application Ports) │
│ - PrismaService, Prisma Client, Transaction Context Adapters          │
│ - LocalFilesystemStorageService (Penyimpanan berkas lokal VPS)         │
│ - RS256JwtService (Signing & verification asymmetric token)            │
│ - Argon2idPasswordHasher (Hashing kredensial)                          │
│ - PostgresAuditLogger & PostgresSecurityLogger                         │
└────────────────────────────────────────────────────────────────────────┘
```

### 3.2 Aturan Isolasi & Guardrails:

1. **Aturan Domain**: Layer Domain dilarang mengimpor `@nestjs/*`, `@prisma/client`, `express`, atau library pihak ketiga apapun kecuali fungsi utilitas murni.
2. **Aturan Application**: Layer Application mendefinisikan port (interface). Dilarang keras mengimpor `PrismaService` atau `@prisma/client` pada Application use cases. Interaksi basis data wajib melalui repository port.
3. **Aturan Presentation**: Controller tidak boleh memuat logika percabangan bisnis dan dilarang menyentuh database secara langsung. Controller hanya bertugas menerima request, memicu use case, dan memetakan output.
4. **Model Prisma vs Domain Entity**: Model Prisma (`apps/api/prisma/schema.prisma`) adalah skema persistensi tabel relasional. Domain Entity adalah class domain murni yang membungkus aturan bisnis dan status internal.

### 3.3 Berbagi Use Case Antara API dan Worker (`apps/api` & `apps/worker`)

Untuk memenuhi prinsip _"Worker menggunakan use case yang sama, bukan menduplikasi business logic"_:

- **Pola Desain Terpilih**: Application Use Cases diekspor melalui modul internal atau paket shared monorepo (`@repo/application-core` atau NestJS standalone context).
- **Eksekusi Worker**: `apps/worker` menginisialisasi NestJS Application Context (tanpa HTTP server/Express) untuk melakukan dependency injection terhadap use case yang sama persis (contoh: `FinalizeDocumentScanUseCase`).
- **Keuntungan**: Tidak terjadi duplikasi invariant bisnis; validasi leasing token dan pemindahan berkas dieksekusi secara identik oleh kernel yang sama.

---

## 4. Pembagian 8 Modul Aplikasi (Module Boundaries)

Arsitektur aplikasi dibagi menjadi 8 modul kapabilitas bisnis yang kohesif:

```mermaid
flowchart TD
    subgraph Identity_and_Access
        M1[1. Identity & Access Module\nToken, Session, Auth, Credential]
        M2[2. Access Management Module\nRoles, Permissions, Dynamic Menus]
    end

    subgraph Recruitment_Core
        M3[3. Candidate Management Module\nCandidateProfile, Normalized Email]
        M4[4. Vacancy Management Module\nJobVacancy, Department, Lifecycle]
        M5[5. Application Management Module\nJobApplication, Submission, Storage]
        M6[6. Recruitment Process Module\nStage Transitions, Immutable Audit]
        M7[7. Interview Management Module\nInterview Scheduling, Multi-Assign]
        M8[8. Evaluation Management Module\nFeedback, Rating, Revision Ledger]
    end

    M1 -->|Resolve Identity| M2
    M1 -->|User Reference| M4
    M1 -->|Recruiter Reference| M5
    M1 -->|Actor / Reviewer| M6
    M1 -->|Interviewer Identity| M7
    M1 -->|Evaluator Identity| M8

    M3 -->|Candidate Identity| M5
    M4 -->|Published Vacancy| M5
    M5 -->|Application Aggregate| M6
    M5 -->|Target Candidate| M7
    M7 -->|Interview Context| M8
```

---

## 5. Spesifikasi Detail Per Modul

### 5.1 Modul 1: Identity & Access

- **Tanggung Jawab**: Autentikasi staf internal, penerbitan dan rotasi pasangan token JWT RS256, siklus hidup sesi multi-perangkat di PostgreSQL, pencabutan sesi, dan siklus hidup reset password.
- **Batasan**: Khusus untuk pengguna internal (`users`). Pelamar kerja (kandidat) tidak menggunakan modul ini pada MVP.
- **Use Cases Utama**:
  - `LoginUseCase(email, password, userAgent, ipAddress)`
  - `RefreshSessionTokenUseCase(refreshToken, userAgent, ipAddress)`
  - `LogoutCurrentSessionUseCase(sessionId)`
  - `LogoutAllSessionsUseCase(userId)`
  - `RequestPasswordResetUseCase(email)`
  - `ResetPasswordWithTokenUseCase(token, newPassword)`
- **Alur Kriptografis & Session Lifecycle**:
  - **Access Token**: JWT bertanda tangan RS256, masa aktif **15 menit**, klaim `sub: user_id`, `sid: session_id`, `token_use: 'access'`.
  - **Refresh Token**: String kriptografis acak berkekuatan tinggi (32-byte CSPRNG base64url), masa aktif **sliding 14 hari**, batas mutlak **30 hari sejak login awal**. Disimpan di PostgreSQL dalam bentuk hash SHA-256 pada tabel `user_sessions`. Setiap rotasi token memperpanjang sesi sebesar 14 hari dari waktu rotasi, tetapi dibatasi tidak boleh melampaui `absolute_expires_at` (30 hari sejak login awal):
    ```typescript
    const slidingExpiry = now + 14 * 24 * 60 * 60 * 1000;
    const effectiveExpiry = Math.min(slidingExpiry, absoluteExpiresAt);
    ```
  - **Token Rotation & Reuse Detection**: Setiap pemanggilan refresh token menghasilkan token baru dan membatalkan token lama (`revoked_at = NOW()`, `revoke_reason = 'ROTATED'`). Penggunaan ulang token yang sudah dibatalkan memicu **pencabutan seluruh sesi dalam token family** (`revoke_reason = 'REUSE_DETECTED'`) dan pencatatan insiden ke `security_event_logs`.
  - **Pemisahan Cakupan Cookie (Separate Cookie Scoping)**:
    - **Access Token**: Cookie `access_token` dengan `Path=/api/v1`, `HttpOnly`, `Secure` (production), `SameSite=Lax`, `Max-Age=900` (15 menit). Mengakomodasi seluruh request bisnis API internal.
    - **Refresh Token**: Cookie `refresh_token` dengan `Path=/api/v1/auth/refresh`, `HttpOnly`, `Secure` (production), `SameSite=Lax`, `Max-Age=1209600` (14 hari sliding). Terisolasi eksklusif hanya pada endpoint penyegaran token.
  - **Protokol Pembersihan Cookie**: Sesuai RFC 6265, penghapusan cookie (`Max-Age=0`) wajib mengirimkan `Path` yang persis sama dengan saat pembuatannya (`Path=/api/v1` untuk access token, `Path=/api/v1/auth/refresh` untuk refresh token).
  - **CSRF Defense & Strict Origin Validation**: Custom header wajib `X-Requested-With: XMLHttpRequest` pada mutasi state serta validasi ketat header `Origin` terhadap allowlist domain frontend (`FRONTEND_URL`).

### 5.2 Modul 2: Access Management

- **Tanggung Jawab**: Manajemen 5 system roles (`super-admin`, `hr-manager`, `recruiter`, `interviewer`, `management`), katalog 41 izin kanonik granular (`resource.action`), penetapan role ke pengguna, struktur hierarki menu navigasi dinamis, dan evaluasi izin default-deny.
- **Standar Izin Kanonik**: Menggunakan standar kanonik `resource.action` dengan kata kerja baca `read` (`applications.read`, `candidates.read`, `candidates.read_pii`, `interviews.read`, `interviews.submit_feedback`, `roles.manage`, `roles.assign`, `menus.manage`).
- **Prinsip Otorisasi**:
  - **Default-Deny**: Seluruh endpoint internal tertutup kecuali diizinkan secara eksplisit oleh permission guard.
  - **Multiple Roles**: Pengguna internal dapat memiliki beberapa role sekaligus. Efektif permission dihitung dari gabungan (_union_) seluruh role aktif pengguna.
  - **Pemisahan Menu vs Keamanan**: Visibilitas menu (`menu_permissions` dengan semantik OR) murni untuk pengalaman pengguna (UX) di frontend; otorisasi perimeter backend selalu memeriksa izin aktual per request.
  - **Resource-Level Authorization**: Pemeriksaan kepemilikan data, departemen, dan penugasan interviewer (contoh: interviewer hanya dapat mengakses interview yang ditugaskan padanya).

### 5.3 Modul 3: Candidate Management

- **Tanggung Jawab**: Pengelolaan profil kandidat pelamar kerja yang mandiri dan independen dari akun pengguna internal.
- **Aturan Bisnis Resmi**:
  - `CandidateProfile.userId` bersifat **nullable** dan dibiarkan null pada MVP (tidak ada login kandidat).
  - Profil kandidat dicari atau dibuat otomatis (_find-or-create_) saat pengajuan lamaran publik berdasarkan **Normalized Email**.
  - **Normalisasi Email**: Input email wajib dibersihkan menggunakan `trim()` dan `toLowerCase()`. Karakter alias `+` dan tanda titik `.` **wajib dipertahankan** (tidak boleh diubah atau dihapus).
  - Satu email ternormalisasi mewakili tepat satu `CandidateProfile` di database.
  - **Pembaruan Profil**: Email kandidat dapat diperbarui oleh staf internal yang memiliki izin (`candidates.update_email`) dengan validasi keunikan ketat dan pencatatan ke `business_audit_logs`.
  - **Penghapusan Profil**: **Dilarang menyediakan fitur DeleteCandidateProfile sebagai CRUD normal**. Profil kandidat yang memiliki riwayat lamaran dilindungi oleh foreign key RESTRICT untuk integritas jejak audit hukum.

### 5.4 Modul 4: Vacancy Management

- **Tanggung Jawab**: Mengelola siklus hidup lowongan pekerjaan, departemen, kuota pelamar, masa pendaftaran, dan paparan lowongan publik.
- **Siklus Hidup Resmi (FINAL)**:
  $$\text{DRAFT} \rightleftarrows \text{PUBLISHED} \longrightarrow \text{CLOSED} \longrightarrow \text{ARCHIVED}$$
  - `DRAFT` → `PUBLISHED`: Dipublikasikan langsung oleh HR Manager atau Recruiter berwenang (tanpa approval Management).
  - `PUBLISHED` → `DRAFT`: Fitur **Unpublish** untuk menarik lowongan kembali ke draft demi revisi internal.
  - `PUBLISHED` → `CLOSED`: Penutupan lowongan (manual oleh staf berwenang atau otomatis saat melewati deadline).
  - `CLOSED` → `ARCHIVED`: Pengarsipan historis lowongan yang telah ditutup.
  - **Aturan Terminal**: Status `CLOSED` bersifat **terminal mutlak**. Tidak ada fitur `ReopenVacancy`. Jika perusahaan membuka kembali posisi yang sama setelah ditutup, wajib membuat record lowongan baru. Status `OPEN` dan `PAUSED` ditiadakan.
- **Pemisahan Konsep Deadline vs Waktu Penutupan Aktual**:
  - Pada baseline Phase 1.2-C (FROZEN), kolom `closing_at` difungsikan sebagai jadwal batas akhir pendaftaran (_scheduled deadline_).
  - Untuk memisahkan secara presisi antara scheduled deadline, waktu aktual penutupan permanen, dan aktor yang menutup lowongan, diusulkan Proposed Migration 8 (`enhance_job_vacancies_closure_tracking`): `application_deadline_at`, `closed_at`, dan `closed_by_id`.
  - Pada masa sebelum migrasi tersebut diterapkan: penutupan manual memperbarui status menjadi `CLOSED` dan mencatat aktor penutup ke `business_audit_logs`, sementara `closing_at` tetap dipertahankan sebagai jejak deadline pendaftaran awal.
- **Kontrak Konkurensi & Row Locking Antara Penutupan Lowongan dan Submission**:
  - `CloseVacancyUseCase` mengunci baris lowongan dengan exclusive lock:
    ```sql
    SELECT id, status FROM job_vacancies WHERE id = $1 FOR UPDATE;
    UPDATE job_vacancies SET status = 'CLOSED', updated_at = NOW() WHERE id = $1;
    ```
  - `SubmitPublicApplicationUseCase` membaca lowongan dengan shared lock:
    ```sql
    SELECT id, status, published_at, closing_at FROM job_vacancies WHERE id = $1 FOR SHARE;
    ```
  - **Resolusi Deterministik**: Transaksi yang memperoleh lock terlebih dahulu menentukan hasil akhir. Jika penutupan menang, submission berikutnya dibatalkan dengan error bahwa lowongan telah ditutup. Jika submission menang, lamaran diproses hingga selesai sebelum penutupan dieksekusi.

### 5.5 Modul 5: Application Management

- **Tanggung Jawab**: Menerima pengajuan lamaran publik, verifikasi idempotency, koordinasi transaksi atomik, penegakan kebijakan re-application, pembuatan snapshot pelamar, dan penanganan unggahan dokumen karantina.
- **Protokol Idempotensi Mandiri (Independent Idempotency Claim)**:
  - _Penting_: Advisory lock kandidat-lowongan `(candidate_email, vacancy_id)` **TIDAK** menjamin serialisasi request yang menggunakan idempotency key yang sama dengan payload berbeda atau manipulasi parameter. Idempotency memiliki mekanisme serialisasi mandiri.
  - Setiap request submission publik wajib menyertakan header `Idempotency-Key`.
  - Sistem melakukan klaim atomik ke tabel `idempotency_records`:
    ```sql
    INSERT INTO idempotency_records (scope, idempotency_key, request_hash, status)
    VALUES ('public_application_submit', $key, $request_hash, 'PROCESSING')
    ON CONFLICT (scope, idempotency_key) DO NOTHING
    RETURNING id;
    ```
  - **Payload Conflict**: Jika record sudah ada tetapi `existing.request_hash <> incoming_request_hash`, sistem segera melempar `409 Conflict` (_Idempotency key reuse with different request payload is forbidden_).
  - **Response Replay**: Jika status record `COMPLETED`, use case langsung me-replay respons tersimpan (`response_code`, `response_body`) dengan header `Idempotent-Replayed: true` tanpa mengeksekusi ulang use case.
  - **Concurrent PROCESSING & In-Transaction Co-Location**: Permintaan paralel dengan key yang sama akan terblokir pada level indeks unik PostgreSQL hingga transaksi pertama selesai. Jika transaksi pertama commit, request kedua membaca status `COMPLETED` dan me-replay respons. Jika transaksi pertama gagal/crash, transaksi di-rollback sehingga baris `PROCESSING` musnah seketika (status `FAILED` bukan merupakan status persisten di basis data), dan retry diproses bersih. Jika lock timeout (5s) terlewati, sistem mengembalikan HTTP `503 Service Unavailable` dengan header `Retry-After: 2`. Mekanisme lease takeover 2 menit dieliminasi sepenuhnya.
  - **Penyimpanan response_body**: Kolom `response_body` (JSONB) hanya menyimpan data minimum untuk replay (`application_id`, `reference_number`, `status`, `submitted_at`); DILARANG menyimpan PII atau byte konten berkas.
  - **Retensi 48 Jam**: Record idempotensi diretensi selama 48 jam (`expires_at = NOW() + INTERVAL '48 hours'`) dan dibersihkan oleh worker harian.
- **Alur Transaksi Submission Publik**:
  1. **Pre-Transaction File Quarantine**: Berkas CV diterima via multipart form, divalidasi ukuran (maks 5MB) dan ekstensi (PDF/DOCX), lalu ditulis ke filesystem privat lokal direktori karantina: `${FILE_STORAGE_ROOT}/quarantine/{uuid}.pdf` (Development: `D:/mso-storage/private/quarantine/{uuid}.pdf`, Production: `/var/lib/recruitment-management/storage/private/quarantine/{uuid}.pdf`).
  2. **Interactive Database Transaction**:
     - Ambil canonical advisory lock PostgreSQL untuk kandidat-lowongan:
       ```sql
       SELECT pg_advisory_xact_lock(hashtext(normalized_email), hashtext(vacancy_id::text));
       ```
     - Validasi status lowongan via `FOR SHARE` (`status = 'PUBLISHED' AND (closing_at IS NULL OR closing_at > NOW())`).
     - Cari atau buat `candidate_profiles` berdasarkan normalized email (`trim().toLowerCase()`).
     - **Evaluasi Dua Lapis Kebijakan Re-Application (Defense-in-Depth)**:
       - _Lapis 1 — Validasi Lapisan Aplikasi_:
         Mengevaluasi lamaran terakhir milik kandidat pada lowongan tersebut via query `SELECT id, status FROM job_applications WHERE candidate_id = $1 AND vacancy_id = $2 ORDER BY created_at DESC LIMIT 1`.
         - Tidak ada lamaran sebelumnya: Diizinkan.
         - Lamaran terakhir berstatus `REJECTED`: Diizinkan (membuat record lamaran baru dengan riwayat lama utuh).
         - Lamaran berstatus aktif (`SUBMITTED`, `SCREENING`, `SHORTLISTED`, `INTERVIEW`, `OFFER`): Ditolak (`409 Conflict`).
         - Lamaran terakhir berstatus `WITHDRAWN` atau `HIRED`: **Ditolak secara permanen**. Karena `WITHDRAWN` dan `HIRED` adalah status non-aktif/terminal, penolakan ini ditegakkan mutlak pada lapisan aplikasi (`ReApplicationPolicyViolationException`) di dalam transaksi.
       - _Lapis 2 — Partial Unique Index Baseline Phase 1.2-C (PostgreSQL Kernel Guard)_:
         ```sql
         CREATE UNIQUE INDEX "uq_active_application_per_candidate_vacancy"
         ON "job_applications" ("candidate_id", "vacancy_id")
         WHERE "status" IN ('SUBMITTED', 'SCREENING', 'SHORTLISTED', 'INTERVIEW', 'OFFER');
         ```
         Menjadi benteng pertahanan fisik tingkat kernel terhadap duplikasi lamaran aktif.
     - Buat record baru `job_applications` dengan format nomor unik `APP-YYYYMMDD-XXXXX` (menggunakan 5 karakter uppercase alphanumeric acak berbasis cryptographically secure random generator, tanpa sequential counter).
     - Buat record metadata `candidate_documents` (`scan_status = 'PENDING'`, relative storage key mengarah ke karantina).
     - Buat record awal pada `application_stage_histories` (`to_status = 'SUBMITTED'`).
     - Simpan respons status dan body ke `idempotency_records` (`status = 'COMPLETED'`).
  3. **Post-Transaction Compensation**: Jika transaksi database gagal rollback, sistem menjalankan verifikasi aman sebelum menghapus file karantina (mencegah penghapusan jika metadata sempat ter-commit akibat timeout network).

### 5.6 Modul 6: Recruitment Process

- **Tanggung Jawab**: Mengatur transisi tahapan seleksi lamaran dari `SUBMITTED` hingga keputusan akhir (`HIRED` atau `REJECTED`).
- **Status Lamaran Resmi**:
  - **Status Aktif**: `SUBMITTED`, `SCREENING`, `SHORTLISTED`, `INTERVIEW`, `OFFER`.
  - **Status Terminal**: `REJECTED`, `WITHDRAWN`, `HIRED`.
- **Aturan State Machine & Otorisasi**:
  - Transisi status hanya dapat dilakukan oleh HR Manager atau Recruiter yang memiliki izin `applications.change_stage`.
  - Interviewer dilarang mengubah status lamaran rekrutmen.
  - **Strict Separation of Duties**: Keputusan penetapan `OFFER` dan penerimaan akhir `HIRED` berada secara EKSKLUSIF di bawah wewenang HR Manager. Super Admin, Recruiter, dan Custom Roles dilarang keras melakukan transisi operasional ke `OFFER` atau `HIRED`.
  - Batas waktu lowongan (_deadline_) bersifat **eksklusif**: lamaran publik hanya diterima jika `now < applicationDeadlineAt` (pada waktu `now === applicationDeadlineAt` atau `now > applicationDeadlineAt`, lamaran ditolak). Kolom `closing_at` pada Phase 1.2-C berfungsi sebagai pemetaan kompatibilitas ke `applicationDeadlineAt`.
  - Status terminal (`REJECTED`, `WITHDRAWN`, `HIRED`) bersifat **tidak dapat dibatalkan** (_irreversible_). Lamaran yang sudah terminal dilarang dipindahkan kembali ke status aktif.
  - **Audit Immutability**: Setiap perubahan tahapan wajib mencatat record ke `application_stage_histories` dalam transaksi yang sama. Tabel ini dilindungi oleh trigger PostgreSQL `trg_protect_stage_histories_immutability` yang menolak mutasi UPDATE dan DELETE.

### 5.7 Modul 7: Interview Management

- **Tanggung Jawab**: Penjadwalan sesi wawancara, penugasan multiple interviewer, pengelolaan jadwal bentrok, pemantauan status interview, dan pembatalan interview.
- **Aturan Bisnis Resmi**:
  - Satu lamaran dapat memiliki beberapa putaran sesi wawancara (`round` 1, 2, 3...).
  - Satu sesi wawancara dapat menugaskan beberapa staf internal aktif sebagai interviewer (_multi-interviewer_).
  - Status interview resmi: `SCHEDULED`, `COMPLETED`, `CANCELLED`.
  - **Aturan Completion (`after_feedback`)**: Status interview bertransisi menjadi `COMPLETED` **hanya setelah seluruh interviewer yang ditugaskan mengirimkan evaluasi/feedback**.
  - **Pembatalan Interview**: Pembatalan (`CANCELLED`) wajib menyertakan alasan pembatalan dan dicatat pada `business_audit_logs`. Sesi yang dibatalkan tetap disimpan untuk kebutuhan jejak historis dan tidak otomatis mengubah status lamaran pelamar.

### 5.8 Modul 8: Evaluation Management

- **Tanggung Jawab**: Menerima pengisian skor, kriteria, dan rekomendasi hasil wawancara dari interviewer yang ditugaskan, mengunci evaluasi yang telah disubmit, mengelola permintaan klarifikasi dari HR Manager, serta mengelola buku besar revisi evaluasi append-only.
- **Aturan Bisnis & Peran Resmi**:
  - Interviewer hanya dapat mengisi dan merevisi evaluasi untuk sesi wawancara yang secara resmi ditugaskan kepadanya (`interviewer_id = current_user.id`).
  - **Kewenangan HR Manager**: HR Manager meninjau seluruh lembar evaluasi panelist dan dapat meminta revisi/klarifikasi kepada interviewer terkait melalui penerbitan tiket permintaan formal (`feedback_revision_requests`), namun **dilarang mengubah atau memalsukan isi evaluasi interviewer secara sepihak**. HR Manager memegang otoritas keputusan hiring akhir secara independen.
  - **Kunci Submission (Locked Feedback)**: Feedback awal yang telah dikirimkan terkunci secara permanen (`submitted_at = NOW()`). Pengubahan langsung (`UPDATE`) atau penghapusan (`DELETE`) pada record `interview_feedback` **dilarang mutlak**.
  - **Append-Only Revision History**: Revisi evaluasi hanya dapat diajukan oleh interviewer pemilik feedback melalui buku besar terpisah (`interview_feedback_revisions`). Versi awal tetap utuh dan tersimpan secara permanen.
  - **Pelacakan Permintaan Klarifikasi (`feedback_revision_requests`)**:
    - Disimpan dalam tabel usulan `feedback_revision_requests` dengan relasi `feedback_id` (FK ke `interview_feedback.id`), `requested_by_id` (HR Manager), dan `interviewer_id` (pemilik evaluasi).
    - Status: `REQUESTED`, `RESPONDED`, `CLOSED`.
    - Mengharuskan validasi backend: `interviewer_id` wajib persis sama dengan pemilik feedback asli, HR Manager hanya dapat meminta revisi dalam cakupan rekrutmen yang sah, dan interviewer hanya dapat merevisi feedback miliknya sendiri.
    - **Ketiadaan Approval Workflow**: Revisi langsung berstatus aktif seketika setelah disubmit oleh interviewer tanpa memerlukan approval (`PENDING_APPROVAL` atau `APPROVED`). Seluruh open request pada feedback tersebut otomatis berubah menjadi `'RESPONDED'` secara atomik saat revisi di-commit.
    - **Revisi Mandiri**: Interviewer tetap diperbolehkan menyerahkan revisi secara proaktif tanpa tiket permintaan sebelumnya.
  - **Serialisasi Alokasi Versi & Anti-Race Condition**:
    Mencegah tabrakan versi concurrent tanpa mengunci tabel. Transaksi revisi wajib mengeksekusi:
    ```sql
    -- 1. Kunci baris induk feedback secara eksklusif
    SELECT id, interviewer_id FROM interview_feedback WHERE id = $feedback_id FOR UPDATE;
    -- 2. Hitung versi berikutnya secara serial di bawah lock
    SELECT COALESCE(MAX(version), 1) + 1 AS next_version FROM interview_feedback_revisions WHERE feedback_id = $feedback_id;
    -- 3. Insert versi baru ke append-only ledger
    INSERT INTO interview_feedback_revisions (
      feedback_id, version, rating, recommendation, strengths, weaknesses, comments, revised_by_id, revision_reason, created_at
    ) VALUES (...);
    -- 4. Mutasi seluruh open request menjadi RESPONDED (jika ada)
    UPDATE feedback_revision_requests SET status = 'RESPONDED', responded_at = NOW() WHERE feedback_id = $feedback_id AND status = 'REQUESTED';
    ```
  - **Penentuan Versi Aktif**: Dievaluasi deterministik via `SELECT * FROM interview_feedback_revisions WHERE feedback_id = $1 ORDER BY version DESC LIMIT 1`. Jika tidak ada revisi, gunakan feedback induk (versi 1).
  - **Pemisahan Evaluasi dari Transisi Lamaran**: Rekomendasi interviewer (`STRONG_HIRE`, `HIRE`, `HOLD`, `NO_HIRE`, `STRONG_NO_HIRE`) tidak pernah secara otomatis mengubah status lamaran rekrutmen. Keputusan penerimaan kerja berada sepenuhnya di bawah kewenangan HR Manager.

---

## 6. Spesifikasi Background Worker & Pemrosesan Berkas (PostgreSQL Polling)

Project owner telah menetapkan bahwa Background Worker berjalan **menggunakan PostgreSQL Polling murni tanpa Redis/BullMQ pada MVP**.

### 6.1 Siklus Klaim Job (Worker Lease & Fencing Token)

```mermaid
sequenceDiagram
    autonumber
    participant W as apps/worker
    participant DB as PostgreSQL (candidate_documents)
    participant FS as Local Filesystem (VPS)

    Note over W,DB: Polling loop setiap 5 detik
    W->>DB: BEGIN TX; SELECT ... WHERE scan_status='PENDING' FOR UPDATE SKIP LOCKED LIMIT 5;
    W->>DB: UPDATE candidate_documents SET scan_status='SCANNING', lease_owner=:worker_id, lease_token=:uuid, lease_expires_at=NOW()+'5 min'::interval;
    W->>DB: COMMIT TX; (Koneksi database dilepas segera)

    Note over W,FS: Pemrosesan berkas di luar transaksi database
    W->>FS: Baca file di /quarantine/{storage_key}
    W->>W: Verifikasi magic bytes & hitung checksum SHA-256
    W->>W: Pindai berkas menggunakan ClamAV scanner

    alt Berkas Bersih (Clean)
        W->>FS: Pindahkan berkas: /quarantine/ -> /clean/{new_storage_key}
        W->>DB: UPDATE candidate_documents SET scan_status='CLEAN', storage_key=:new_key, checksum_sha256=:sha256, lease_token=NULL, lease_expires_at=NULL WHERE id=:id AND lease_token=:claimed_token;
        Note over W,DB: Validasi fencing token mencegah penimpaan hasil jika lease kedaluwarsa
    else Berkas Terinfeksi / Korup
        W->>DB: UPDATE candidate_documents SET scan_status='INFECTED', failure_code='MALWARE_DETECTED', lease_token=NULL WHERE id=:id AND lease_token=:claimed_token;
    end
```

### 6.2 Aturan Keselamatan Worker:

1. **Short Transaction Claim**: Transaksi database untuk mengklaim job hanya berlangsung beberapa milidetik. Transaksi **segera di-commit** sebelum pemindaian berkas dimulai.
2. **Fencing Token Validation**: Saat memperbarui hasil scan, worker wajib menyertakan klausa `WHERE id = :id AND lease_token = :claimed_token`. Jika token tidak cocok (karena worker hang dan lease kedaluwarsa sehingga diklaim oleh worker lain), pembaruan ditolak demi mencegah _split-brain update_.
3. **Graceful Shutdown**: Saat menerima sinyal `SIGTERM` atau `SIGINT`, worker menghentikan pengambilan job baru, menyelesaikan berkas yang sedang dalam proses pemindahan, lalu menutup koneksi database secara bersih.

### 6.3 Pemisahan Job Worker MVP & Eliminasi Antrean Generik

- **Pemindaian Berkas**: Beroperasi via polling langsung pada tabel `candidate_documents` yang telah memiliki indeks komposit `candidate_documents_claim_idx` dan kolom leasing bawaan Phase 1.2-C (`scan_status`, `lease_owner`, `lease_token`, `lease_expires_at`, `retry_count`, `next_retry_at`, `failure_code`). Tidak memerlukan tabel antrean perantara.
- **Pengiriman Email Transaksional**: Diisolasi pada tabel usulan `email_outbox` (Proposed Migration 7) dengan pola transactional outbox agar pengiriman notifikasi pelamar tidak menahan response HTTP dan tahan terhadap kegagalan jaringan sementara.
- **Eliminasi Antrean Generik**: Penggunaan tabel generik seperti `worker_tasks` ditiadakan pada MVP untuk menyederhanakan arsitektur dan menghindari redundansi data.

---

## 7. Pemisahan Business Audit Log dan Security Event Log

Project owner menetapkan bahwa **Business Audit Log dan Security Event Log wajib dipisahkan** menjadi dua alur persistensi terpisah demi integritas kepatuhan dan analisis keamanan.

### 7.1 Matriks Perbandingan Logging

| Aspek                  | Business Audit Log (`business_audit_logs`)                                           | Security Event Log (`security_event_logs`)                                        |
| ---------------------- | ------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------- |
| **Tujuan**             | Mencatat perubahan data bisnis operasional rekrutmen                                 | Mencatat peristiwa autentikasi, integritas sesi, dan deteksi ancaman              |
| **Audiens Utama**      | HR Manager, Auditor Kepatuhan Bisnis                                                 | Super Admin, Security Engineer, SOC                                               |
| **Target Resource**    | Lowongan, Pelamar, Lamaran, Interview, Evaluasi, Role                                | Akun User, Sesi Perangkat, Token Family, IP Address                               |
| **Karakteristik Data** | Menyimpan payload state sebelum & sesudah (`payload_before`, `payload_after`)        | Menyimpan metadata teknis keamanan (`event_type`, `severity`, `ip`, `user_agent`) |
| **Retensi Data**       | Retensi jangka panjang sesuai siklus retensi hukum data rekrutmen (misal: 3–5 tahun) | Retensi berbasis kepatuhan keamanan teknis (misal: 90–365 hari)                   |

### 7.2 Event Catalog Awal:

- **Business Audit Events**:
  - `CANDIDATE_EMAIL_UPDATED` (Pembaruan email kandidat oleh staf)
  - `VACANCY_CREATED`, `VACANCY_UPDATED`, `VACANCY_PUBLISHED`, `VACANCY_UNPUBLISHED`, `VACANCY_CLOSED`, `VACANCY_ARCHIVED`
  - `APPLICATION_ASSIGNED_RECRUITER`, `APPLICATION_STAGE_CHANGED`, `APPLICATION_REJECTED`
  - `INTERVIEW_SCHEDULED`, `INTERVIEW_RESCHEDULED`, `INTERVIEW_CANCELLED`
  - `EVALUATION_SUBMITTED`, `EVALUATION_REVISED`
  - `ROLE_CREATED`, `ROLE_UPDATED`, `ROLE_PERMISSIONS_ASSIGNED`, `USER_ROLES_MODIFIED`
  - `MENU_CONFIGURATION_CHANGED`
- **Security Events**:
  - `AUTH_LOGIN_SUCCESS`, `AUTH_LOGIN_FAILED`
  - `AUTH_REFRESH_TOKEN_ROTATED`
  - `AUTH_REFRESH_TOKEN_REUSE_DETECTED` (Severity: `CRITICAL`)
  - `AUTH_SESSION_REVOKED_CURRENT`, `AUTH_SESSION_REVOKED_ALL`
  - `AUTH_PASSWORD_CHANGED`, `AUTH_PASSWORD_RESET_REQUESTED`, `AUTH_PASSWORD_RESET_COMPLETED`
  - `AUTH_ACCOUNT_SUSPENDED`, `AUTH_ACCOUNT_DEACTIVATED`
  - `SECURITY_RATE_LIMIT_TRIGGERED`, `SECURITY_CSRF_VIOLATION`
  - `SECURITY_UNAUTHORIZED_ACCESS_ATTEMPT` (HTTP 403)

### 7.3 Kebijakan Redaksi Data Pribadi & Rahasia (PII Redaction):

1. **Dilarang Mutlak**: Password plaintext, hash password Argon2id, raw refresh token, JWT access token signature, private key RS256, dan kredensial basis data dilarang dicatat pada log manapun.
2. **Redaksi PII Kandidat**: Payload audit bisnis yang memuat nomor KTP, data alamat lengkap, atau riwayat pribadi kandidat wajib diredaksi sebelum disimpan ke kolom JSONB (`old_values`/`new_values`).

---

## 8. Spesifikasi Proposed New Migrations

Sembilan spesifikasi persistensi baru dirancang untuk melengkapi kebutuhan Phase 1.3 tanpa merusak atau mengubah skema Phase 1.2-C:

### 8.1 Migration Proposal 1: `add_user_sessions`

- **Tujuan Bisnis**: Menyimpan sesi internal multi-perangkat di PostgreSQL untuk memvalidasi status pencabutan sesi dan rotasi refresh token RS256.
- **Ownership**: Modul Identity & Access.
- **Rancangan Skema Kolom**:
  - `id`: UUID PRIMARY KEY (default `gen_random_uuid()`)
  - `user_id`: UUID NOT NULL REFERENCES `users(id)` ON DELETE CASCADE
  - `token_family_id`: UUID NOT NULL
  - `refresh_token_hash`: VARCHAR(255) NOT NULL UNIQUE
  - `user_agent`: VARCHAR(500) NULL
  - `ip_address`: VARCHAR(45) NULL
  - `expires_at`: TIMESTAMPTZ(6) NOT NULL (Sliding limit 14 hari, `LEAST(NOW() + INTERVAL '14 days', absolute_expires_at)`)
  - `absolute_expires_at`: TIMESTAMPTZ(6) NOT NULL (Absolute limit 30 hari)
  - `revoked_at`: TIMESTAMPTZ(6) NULL (**Single source of truth** status pencabutan; evaluasi `is_revoked` ditiadakan demi integritas data tunggal)
  - `revoke_reason`: VARCHAR(100) NULL (`ROTATED`, `USER_LOGOUT`, `REUSE_DETECTED`, `PASSWORD_CHANGED`, `ADMIN_REVOCATION`)
  - `last_used_at`: TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP
  - `created_at`: TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP
- **Indeks**:
  - `CREATE INDEX user_sessions_user_id_idx ON user_sessions(user_id, revoked_at);`
  - `CREATE INDEX user_sessions_token_family_idx ON user_sessions(token_family_id);`
  - `CREATE INDEX user_sessions_expires_at_idx ON user_sessions(expires_at);`

### 8.2 Migration Proposal 2: `add_password_reset_tokens`

- **Tujuan Bisnis**: Mengelola siklus hidup token reset password sekali pakai untuk user internal.
- **Ownership**: Modul Identity & Access.
- **Rancangan Skema Kolom**:
  - `id`: UUID PRIMARY KEY (default `gen_random_uuid()`)
  - `user_id`: UUID NOT NULL REFERENCES `users(id)` ON DELETE CASCADE
  - `token_hash`: VARCHAR(255) NOT NULL UNIQUE (Hash SHA-256 dari token acak)
  - `expires_at`: TIMESTAMPTZ(6) NOT NULL (15–30 menit)
  - `used_at`: TIMESTAMPTZ(6) NULL
  - `created_at`: TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP
- **Indeks**: `CREATE INDEX password_reset_tokens_user_idx ON password_reset_tokens(user_id);`

### 8.3 Migration Proposal 3: `add_business_audit_logs`

- **Tujuan Bisnis**: Jejak audit kepatuhan bisnis rekrutmen.
- **Ownership**: Modul Audit & Compliance.
- **Rancangan Skema Kolom**:
  - `id`: UUID PRIMARY KEY (default `gen_random_uuid()`)
  - `actor_id`: UUID NULL REFERENCES `users(id)` ON DELETE SET NULL
  - `action`: VARCHAR(100) NOT NULL
  - `resource_type`: VARCHAR(50) NOT NULL
  - `resource_id`: UUID NOT NULL
  - `payload_before`: JSONB NULL
  - `payload_after`: JSONB NULL
  - `ip_address`: VARCHAR(45) NULL
  - `user_agent`: VARCHAR(500) NULL
  - `created_at`: TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP
- **Indeks**:
  - `CREATE INDEX business_audit_logs_resource_idx ON business_audit_logs(resource_type, resource_id);`
  - `CREATE INDEX business_audit_logs_actor_idx ON business_audit_logs(actor_id);`
  - `CREATE INDEX business_audit_logs_created_at_idx ON business_audit_logs(created_at DESC);`

### 8.4 Migration Proposal 4: `add_security_event_logs`

- **Tujuan Bisnis**: Log peristiwa keamanan dan forensik deteksi serangan.
- **Ownership**: Modul Identity & Security.
- **Rancangan Skema Kolom**:
  - `id`: UUID PRIMARY KEY (default `gen_random_uuid()`)
  - `user_id`: UUID NULL REFERENCES `users(id)` ON DELETE SET NULL
  - `event_type`: VARCHAR(100) NOT NULL
  - `severity`: VARCHAR(20) NOT NULL DEFAULT 'INFO'
  - `ip_address`: VARCHAR(45) NULL
  - `user_agent`: VARCHAR(500) NULL
  - `metadata`: JSONB NULL
  - `created_at`: TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP
- **Indeks**:
  - `CREATE INDEX security_event_logs_event_type_idx ON security_event_logs(event_type, severity);`
  - `CREATE INDEX security_event_logs_user_id_idx ON security_event_logs(user_id);`
  - `CREATE INDEX security_event_logs_created_at_idx ON security_event_logs(created_at DESC);`

### 8.5 Migration Proposal 5: `add_interview_feedback_revisions`

- **Tujuan Bisnis**: Buku besar revisi evaluasi wawancara append-only (immutable history).
- **Ownership**: Modul Evaluation Management.
- **Rancangan Skema Kolom**:
  - `id`: UUID PRIMARY KEY (default `gen_random_uuid()`)
  - `feedback_id`: UUID NOT NULL REFERENCES `interview_feedback(id)` ON DELETE RESTRICT
  - `version`: INT NOT NULL (incrementing: 2, 3...)
  - `rating`: INT NOT NULL
  - `recommendation`: VARCHAR(50) NOT NULL
  - `strengths`: TEXT NULL
  - `weaknesses`: TEXT NULL
  - `comments`: TEXT NULL
  - `revised_by_id`: UUID NOT NULL REFERENCES `users(id)` ON DELETE RESTRICT
  - `revision_reason`: TEXT NOT NULL
  - `created_at`: TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP
- **Constraint & Immutability**:
  - `CONSTRAINT uq_feedback_revisions_feedback_version UNIQUE (feedback_id, version)`
  - Database trigger untuk menolak mutasi UPDATE dan DELETE pada tabel revisi.
- **Strategi Serialisasi Versi**: Mengunci feedback induk via `SELECT id FROM interview_feedback WHERE id = $1 FOR UPDATE` sebelum komputasi `MAX(version) + 1` guna mencegah collision versi concurrent.

### 8.6 Migration Proposal 6: `add_feedback_revision_requests`

- **Tujuan Bisnis**: Pelacakan komunikasi formal permintaan klarifikasi/revisi evaluasi dari HR Manager kepada panelis interviewer.
- **Ownership**: Modul Evaluation Management.
- **Rancangan Skema Kolom**:
  - `id`: UUID PRIMARY KEY (default `gen_random_uuid()`)
  - `feedback_id`: UUID NOT NULL REFERENCES `interview_feedback(id)` ON DELETE RESTRICT
  - `requested_by_id`: UUID NOT NULL REFERENCES `users(id)` ON DELETE RESTRICT (HR Manager)
  - `interviewer_id`: UUID NOT NULL REFERENCES `users(id)` ON DELETE RESTRICT (Panelis pemilik evaluasi)
  - `request_reason`: TEXT NOT NULL (Poin evaluasi yang perlu diperjelas)
  - `status`: VARCHAR(20) NOT NULL DEFAULT 'REQUESTED' (`REQUESTED`, `RESPONDED`, `CLOSED`)
  - `requested_at`: TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP
  - `responded_at`: TIMESTAMPTZ(6) NULL (Timestamp saat interviewer menyerahkan revisi baru)
  - `created_at`: TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP
  - `updated_at`: TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP
- **Constraints & Indeks**:
  - `CREATE INDEX feedback_revision_requests_feedback_status_idx ON feedback_revision_requests(feedback_id, status);`
  - `CREATE INDEX feedback_revision_requests_interviewer_idx ON feedback_revision_requests(interviewer_id);`
  - `CREATE INDEX feedback_revision_requests_requested_by_idx ON feedback_revision_requests(requested_by_id);`
- **Aturan Otorisasi & Workflow**:
  - `requested_by_id` diverifikasi memiliki wewenang HR Manager.
  - `interviewer_id` **wajib persis sama dengan pemilik feedback** (`interview_feedback.interviewer_id`).
  - Interviewer hanya dapat merevisi feedback miliknya sendiri (`caller.user_id === interview_feedback.interviewer_id`).
  - Tidak ada approval workflow (`PENDING_APPROVAL` atau `APPROVED`). Revisi langsung aktif seketika setelah disubmit interviewer.
  - Seluruh open requests (`REQUESTED`) otomatis berubah menjadi `'RESPONDED'` saat revisi di-commit.
  - Revisi mandiri tanpa tiket request didukung penuh.

### 8.7 Migration Proposal 7: `add_idempotency_records`

- **Tujuan Bisnis**: Mencegah pengiriman ganda form lamaran publik pada kondisi retry network.
- **Ownership**: Modul Application Management.
- **Rancangan Skema Kolom**:
  - `id`: UUID PRIMARY KEY (default `gen_random_uuid()`)
  - `scope`: VARCHAR(100) NOT NULL (misal: `'public_application_submit'`)
  - `idempotency_key`: VARCHAR(255) NOT NULL
  - `request_hash`: VARCHAR(64) NOT NULL (SHA-256 payload ternormalisasi + SHA-256 byte file)
  - `status`: VARCHAR(20) NOT NULL (`PROCESSING` uncommitted, `COMPLETED`)
  - `response_code`: INT NULL
  - `response_body`: JSONB NULL (Hanya payload minimum: application_id, reference_number, status, submitted_at; DILARANG menyimpan PII atau byte file)
  - `locked_at`: TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP
  - `expires_at`: TIMESTAMPTZ(6) NOT NULL (retensi 48 jam)
  - `created_at`: TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP
  - `updated_at`: TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP
- **Constraints & Indeks**:
  - `CONSTRAINT uq_idempotency_scope_key UNIQUE (scope, idempotency_key)`
  - `CREATE INDEX idempotency_records_expires_at_idx ON idempotency_records(expires_at);`
- **Aturan Transaksi & Atomic Expired Key Reclamation**:
  - Klaim atomik dan reklamasi kunci yang kedaluwarsa (`expires_at < NOW()`) dieksekusi via:
    ```sql
    INSERT INTO idempotency_records (scope, idempotency_key, request_hash, status, locked_at, expires_at)
    VALUES ('public_application_submit', $key, $request_hash, 'PROCESSING', NOW(), NOW() + INTERVAL '48 hours')
    ON CONFLICT (scope, idempotency_key) DO UPDATE
      SET request_hash = EXCLUDED.request_hash, status = 'PROCESSING', response_code = NULL, response_body = NULL,
          locked_at = NOW(), expires_at = NOW() + INTERVAL '48 hours', updated_at = NOW()
      WHERE idempotency_records.expires_at < NOW()
    RETURNING id, (xmax = 0) AS is_new_insert;
    ```
  - Jika belum kedaluwarsa: hash mismatch melempar `409 Conflict`, response replay jika `COMPLETED`.
  - In-Transaction Co-Location: status `PROCESSING` bersifat uncommitted, status `FAILED` bukan merupakan status persisten di basis data. Lock timeout (5s) melempar HTTP 503 dengan header `Retry-After: 2`.

### 8.8 Migration Proposal 8: `add_email_outbox`

- **Tujuan Bisnis**: Antrean transactional outbox untuk pengiriman email konfirmasi dan notifikasi asinkron yang andal.
- **Ownership**: Modul Infrastructure & Notification.
- **Rancangan Skema Kolom**:
  - `id`: UUID PRIMARY KEY (default `gen_random_uuid()`)
  - `recipient`: VARCHAR(255) NOT NULL
  - `subject`: VARCHAR(255) NOT NULL
  - `template`: VARCHAR(100) NOT NULL
  - `payload`: JSONB NOT NULL
  - `status`: VARCHAR(20) NOT NULL DEFAULT 'PENDING' (`PENDING`, `PROCESSING`, `SENT`, `FAILED`)
  - `retry_count`: INT NOT NULL DEFAULT 0
  - `next_retry_at`: TIMESTAMPTZ(6) NULL
  - `lease_token`: UUID NULL
  - `lease_expires_at`: TIMESTAMPTZ(6) NULL
  - `sent_at`: TIMESTAMPTZ(6) NULL
  - `error_message`: TEXT NULL
  - `created_at`: TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP
- **Indeks**:
  - `CREATE INDEX email_outbox_claim_idx ON email_outbox(status, next_retry_at, lease_expires_at, created_at);`
- _Catatan_: Worker memproses pemindaian berkas langsung via `candidate_documents` tanpa tabel generik.

### 8.9 Migration Proposal 9: `enhance_job_vacancies_closure_tracking`

- **Tujuan Bisnis**: Memisahkan secara presisi jadwal batas akhir pendaftaran (_scheduled deadline_) dari waktu penutupan aktual (_actual closure timestamp_) dan aktor staf penutup.
- **Ownership**: Modul Vacancy Management.
- **Rancangan Kolom Baru pada `job_vacancies`**:
  - `application_deadline_at`: TIMESTAMPTZ(6) NULL (Batas waktu pendaftaran terjadwal)
  - `closed_at`: TIMESTAMPTZ(6) NULL (Waktu aktual lowongan ditutup secara permanen)
  - `closed_by_id`: UUID NULL REFERENCES `users(id)` ON DELETE RESTRICT (Staf yang menutup secara manual; NULL jika ditutup otomatis oleh deadline sweeper)
- _Catatan_: Baseline Phase 1.2-C tetap beku dan menggunakan `closing_at` sebagai deadline pendaftaran.

---

## 9. Ringkasan Resolusi Audit & Status Keputusan Terbuka

### 9.1 Matriks Koreksi Audit Yang Berhasil Diselesaikan

| No  | Isu Temuan Audit               | Status Lama                  | Keputusan Baseline Konsolidasi Phase 1.3                                                                 |
| --- | ------------------------------ | ---------------------------- | -------------------------------------------------------------------------------------------------------- |
| 1   | Jumlah System Roles            | Tertulis rancu 15 roles      | **Tepat 5 internal system roles**: Super Admin, HR Manager, Recruiter, Interviewer, Management.          |
| 2   | Vacancy Lifecycle              | Menggunakan open/paused      | **Resmi**: `DRAFT` → `PUBLISHED` → `CLOSED` → `ARCHIVED`. Closed bersifat terminal.                      |
| 3   | Session Storage MVP            | Redis Session                | **PostgreSQL session storage** (`user_sessions`) untuk MVP.                                              |
| 4   | Authentication Mechanism       | Opaque cookie token          | **Asymmetric JWT RS256** Access Token (15m) + Refresh Token (sliding 14 hari, batas mutlak 30 hari).     |
| 5   | File Storage MVP               | S3 Object Storage            | **Private Local Filesystem pada Linux VPS** via direktori karantina privat.                              |
| 6   | Candidate Authentication       | Tidak jelas                  | **Kandidat publik tidak memiliki akun login/registrasi pada MVP**.                                       |
| 7   | Feedback Revisions             | Penimpaan baris data         | **Append-Only Revision History** via tabel `interview_feedback_revisions`.                               |
| 8   | Interview Completion           | Selesai langsung             | **after_feedback**: Wawancara berstatus COMPLETED setelah seluruh assigned interviewer mengisi feedback. |
| 9   | Concurrency Penutupan Lowongan | Tidak berspesifikasi locking | **Row Locking**: `FOR UPDATE` saat closing vs `FOR SHARE` saat submission lamaran.                       |
| 10  | Background Worker MVP          | Membutuhkan BullMQ/Redis     | **PostgreSQL Polling dengan row locking `SKIP LOCKED`** & leasing token tanpa Redis untuk MVP.           |
| 11  | Audit Logging Strategy         | Satu tabel generik           | **Pemisahan tegas** antara `business_audit_logs` dan `security_event_logs`.                              |
| 12  | Status Phase 1.2-C             | Khawatir diubah              | **Phase 1.2-C FROZEN & IMMUTABLE**. Persistensi baru dirancang sebagai usulan migrasi terpisah.          |

### 9.2 Open Design Decisions (Keputusan Desain Terbuka)

Hal-hal berikut dicatat secara transparan sebagai keputusan terbuka yang akan disepakati saat implementasi dimulai:

1. **ODD-01 (ClamAV VPS Integration)**: Menentukan apakah daemon `clamd` dipasang lokal pada Linux VPS atau menggunakan utility pemindaian berbasis Node.js subprocess.
2. **ODD-02 (Email Provider Adapter MVP)**: Menetapkan penyedia layanan email transaksional untuk pengiriman email konfirmasi pelamar (Nodemailer SMTP lokal vs AWS SES / Resend API).
3. **ODD-03 (Path Mount Directory)**: Menentukan direktori absolut default `/var/lib/recruitment-management/storage/private` pada sistem operasi Linux VPS dan script inisialisasi permission `chmod 0750` saat bootstrap server.
4. **ODD-04 (Idempotency Cleanup Job)**: Menentukan interval pembersihan berkala baris kedaluwarsa pada tabel `idempotency_records` (misal via cron harian worker).

---

## 10. Pernyataan Persetujuan & Batasan Ketat

Dokumen ini disusun sebagai panduan arsitektur definitif. Tidak ada implementasi source code, tidak ada perubahan schema Prisma, dan tidak ada migrasi basis data yang dijalankan pada tahap ini. Pekerjaan implementasi fisik baru dapat dimulai setelah project owner menyetujui laporan konsolidasi ini secara eksplisit.
