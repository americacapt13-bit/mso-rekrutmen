# Architecture Blueprint

## 1. Architectural Style

Gunakan **modular monolith** dengan Clean Architecture pada backend dan feature-based architecture pada frontend.

Clean Architecture dependency rule:

- Domain tidak bergantung pada framework, database, transport, atau library eksternal.
- Application bergantung pada Domain dan mendefinisikan use case serta port/interface.
- Infrastructure mengimplementasikan port menggunakan Prisma, private local filesystem storage (`FILE_STORAGE_ROOT`), email provider, dan layanan eksternal (dengan S3 dan Redis sebagai opsi pengembangan masa depan).
- Presentation menangani HTTP controller, request/response mapping, guard, dan validator.
- Dependency mengarah ke dalam; jangan membuat Domain mengimpor NestJS atau Prisma.

Hindari abstraksi berlebihan. Repository/interface digunakan ketika membantu isolasi domain, testability, atau kebutuhan persistence; jangan membuat boilerplate tanpa manfaat.

## 2. High-Level Components

```text
Browser
  |
  | HTTPS
  v
Nginx Reverse Proxy
  |----------------------|
  v                      v
Next.js Web           NestJS API
(Port 3000)          (Port 4000)
                         |
             |-----------|-----------|
             v                       v
        PostgreSQL 18.3         Private Local Filesystem
     (Relational DB, Session,   (VPS Quarantine & Clean Storage)
      Worker Polling Queue)          ^
             ^                       |
             |-----------|-----------|
                         v
               Node.js Background Worker
                     (apps/worker)
                         |
                    Email Dispatch
```

- Next.js mengonsumsi REST API NestJS melalui browser atau server-side proxy.
- NestJS adalah pemilik utama business logic, transaction boundaries, dan akses database.
- Worker adalah proses terpisah (`apps/worker`) yang menggunakan application use cases yang sama; worker tidak menggandakan business rules.
- PostgreSQL 18.3 melayani penyimpanan data relasional, sesi pengguna MVP, dan antrean polling background worker.
- PostgreSQL tidak diekspos ke internet publik (hanya bind ke `localhost` / private interface).
- Dokumen pelamar disimpan di private local filesystem pada Linux VPS (di luar public web root dan source code directory); database hanya menyimpan relative storage key dan metadata.
- Redis dan BullMQ bukan dependensi wajib MVP; arsitektur dirancang agar siap dimigrasikan ke Redis/BullMQ pada fase berikutnya tanpa mengubah domain business logic.

## 3. Backend Folder Structure

Contoh struktur modular:

```text
apps/api/src/
├── main.ts
├── app.module.ts
├── common/
│   ├── config/
│   ├── database/
│   ├── errors/
│   ├── logging/
│   ├── security/
│   └── observability/
├── modules/
│   ├── auth/
│   ├── users/
│   ├── access-control/
│   ├── candidates/
│   ├── departments/
│   ├── vacancies/
│   ├── applications/
│   ├── interviews/
│   ├── notifications/
│   ├── reports/
│   └── audit/
└── infrastructure/
    ├── persistence/
    ├── queue/
    ├── email/
    └── storage/
```

Contoh struktur satu modul:

```text
vacancies/
├── domain/
│   ├── entities/
│   ├── value-objects/
│   ├── repositories/
│   └── events/
├── application/
│   ├── use-cases/
│   ├── dto/
│   └── interfaces/
├── infrastructure/
│   ├── persistence/
│   └── repositories/
└── presentation/
    ├── controllers/
    ├── guards/
    └── validators/
```

## 4. Request Flow

### Alur Request Terpisah: Public vs Internal

Sistem membedakan secara tegas dua zona request:

1. **Public Flow (Pelamar / Publik - Tanpa Login)**:
   - Pelamar mengakses lowongan publik (`GET /api/v1/public/vacancies`) yang hanya menampilkan lowongan dengan status `PUBLISHED` dan belum melewati `closing_at`.
   - Pelamar mengisi formulir lamaran publik (`POST /api/v1/public/applications`) dan mengunggah dokumen tanpa akun pengguna (`users`).
   - Request divalidasi dengan DTO schema, rate limiting, pembatasan ukuran payload (CV maksimal 5MB), dan header `Idempotency-Key`.
   - Berkas fisik diunggah ke private local filesystem pada direktori karantina privat VPS **sebelum** transaksi database dimulai.
   - Profil kandidat (`candidate_profiles`) dan lamaran (`job_applications`) disimpan secara independen tanpa relasi ke tabel `users`.
   - Endpoint publik tidak pernah mengembalikan data pribadi pelamar lain, catatan internal, atau informasi akun perusahaan.

2. **Internal Authenticated Flow (Karyawan / Staf Internal Perusahaan)**:
   - Staf internal melakukan login melalui `/api/v1/auth/login`.
   - Nginx meneruskan request HTTPS ke NestJS API.
   - NestJS memvalidasi JWT Access Token (RS256) dari HttpOnly Cookie atau Authorization header.
   - Guard memverifikasi keberadaan dan keabsahan sesi aktif pada PostgreSQL (`user_sessions`), status user (`ACTIVE`), serta memeriksa apakah sesi telah dicabut.
   - Authentication guard menetapkan identitas internal `User`.
   - Permission guard memeriksa permission granular berdasarkan role aktif user dengan kebijakan default-deny.
   - Resource authorization memeriksa penugasan data (misal: interviewer assignment, department scope).
   - Controller memetakan request ke input use case.
   - Use case menjalankan business workflow dan normalisasi kanonik input (misalnya pembersihan dan lowercase email: `email.trim().toLowerCase()`).
   - Domain memvalidasi invariant dan transisi status (misal: state machine vacancy dan recruitment stages).
   - Repository port dipanggil; adapter Prisma melakukan persistence ke PostgreSQL.
   - Perubahan penting dicatat ke **Business Audit Log**, sedangkan insiden autentikasi/keamanan dicatat ke **Security Event Log**.
   - Response dikembalikan ke dashboard internal tanpa membocorkan detail sensitif sistem.

### Alur Spesifik: Pengajuan Lamaran & Re-Application (Public Recruitment Form)

1. Validasi `Idempotency-Key` pada request header untuk mencegah duplicate submit.
2. Simpan file CV pelamar ke private local filesystem direktori karantina privat:
   - Development Windows: `D:/rms-storage/private/quarantine/`
   - Production Linux: `/var/lib/recruitment-management/storage/private/quarantine/`
3. Mulai Prisma interactive transaction:
   - Dapatkan canonical transaction advisory lock PostgreSQL:
     ```sql
     SELECT pg_advisory_xact_lock(hashtext(candidate_email_normalized), hashtext(vacancy_id::text));
     ```
   - Lakukan shared row lock pada lowongan:
     ```sql
     SELECT id, status, published_at, closing_at FROM job_vacancies WHERE id = $1 FOR SHARE;
     ```
     Verifikasi kelayakan lowongan:
     - `status = 'PUBLISHED'`
     - `published_at IS NOT NULL AND published_at <= NOW()`
     - `closing_at IS NULL OR closing_at > NOW()`
       Jika lowongan telah di-close (`CLOSED`) oleh recruiter (yang menggunakan `FOR UPDATE`), lock submission menunggu hingga transaksi penutupan selesai, lalu membaca status `CLOSED` dan membatalkan submission secara deterministik.
   - Temukan atau buat entitas `candidate_profiles` berdasarkan normalized email pelamar (`email.trim().toLowerCase()`) tanpa membuat akun `users`.
   - Evaluasi aturan bisnis re-application pada layer domain under lock:
     - Belum ada lamaran sebelumnya untuk lowongan ini: izinkan pengajuan.
     - Lamaran terakhir berstatus `REJECTED`: izinkan pembuatan lamaran baru.
     - Ada lamaran berstatus aktif (`SUBMITTED`, `SCREENING`, `SHORTLISTED`, `INTERVIEW`, `OFFER`): tolak dengan `409 Conflict`.
     - Lamaran terakhir berstatus `WITHDRAWN` atau `HIRED`: tolak pengajuan ulang secara mutlak.
   - Buat record baru `job_applications` dengan UUID baru dan `application_number` unik baru.
   - Simpan metadata berkas di `candidate_documents` dengan `scan_status = 'PENDING'` dan relative `storage_key` menunjuk ke file karantina.
   - Buat record awal di `application_stage_histories` (`to_status = 'SUBMITTED'`).
4. Commit transaksi:
   - Jika transaksi commit sukses, record tersimpan dan status PENDING siap diproses oleh worker.
   - Jika transaksi gagal rollback, jalankan safe cleanup file karantina hanya setelah memastikan bahwa metadata tidak tersimpan di database.
5. Perlindungan ganda race condition: partial unique index `uq_active_application_per_candidate_vacancy` di PostgreSQL bertindak sebagai safety net level database mutlak.

## 5. Frontend Structure

```text
apps/web/src/
├── app/
│   ├── (public)/            # Landing page, daftar lowongan PUBLISHED, detail lowongan, form lamaran publik
│   ├── (auth)/              # Login staf internal, reset password (HttpOnly cookie session)
│   ├── (dashboard)/         # Dashboard internal manajemen rekrutmen & admin RBAC
│   └── (candidate)/         # [Post-MVP / Roadmap] Portal login & pemantauan lamaran mandiri kandidat
├── components/
│   ├── ui/
│   ├── layout/
│   └── shared/
├── features/
│   ├── auth/
│   ├── vacancies/
│   ├── candidates/
│   ├── applications/
│   ├── interviews/
│   ├── access-control/
│   └── reports/
├── lib/
│   ├── api/
│   ├── auth/
│   ├── permissions/
│   └── utils/
├── hooks/
└── styles/
```

- Gunakan TanStack Query untuk server state.
- Gunakan React Hook Form + Zod untuk form.
- UI boleh menyembunyikan elemen tanpa permission, tetapi itu bukan security boundary.
- Semua operasi dilindungi ulang oleh backend secara default-deny.

## 6. API Conventions

- Prefix: `/api/v1`.
- Gunakan resource-oriented REST endpoint.
- DTO request dan response didefinisikan secara eksplisit.
- Pagination/filter/sort memiliki format konsisten.
- Error response memiliki code stabil dan pesan aman.
- Dokumentasikan endpoint dengan OpenAPI/Swagger.
- Jangan mengembalikan field internal atau data pribadi yang tidak dibutuhkan.

Contoh endpoint:

- `GET /api/v1/public/vacancies` (Public)
- `POST /api/v1/public/applications` (Public)
- `POST /api/v1/auth/login` (Auth Internal)
- `POST /api/v1/auth/refresh` (Token Refresh Internal)
- `POST /api/v1/auth/logout` (Current Session Logout)
- `GET /api/v1/vacancies` (Internal)
- `POST /api/v1/vacancies/:id/publish` (Internal)
- `POST /api/v1/vacancies/:id/unpublish` (Internal)
- `POST /api/v1/vacancies/:id/close` (Internal)
- `GET /api/v1/applications/:id` (Internal)
- `POST /api/v1/applications/:id/stage-transitions` (Internal)
- `POST /api/v1/interviews/:id/feedback` (Internal)
- `POST /api/v1/interviews/:id/feedback/revisions` (Internal)

## 7. Authentication Decision (FINAL BASELINE)

Untuk versi web pertama (MVP):

- Autentikasi diperuntukkan **khusus bagi akun staf internal perusahaan (`users`)**. Pelamar kerja (kandidat) tidak memiliki akun atau sesi login pada MVP.
- **Mekanisme Token**: JWT Access Token + Refresh Token berbasis **RS256** (Asymmetric Cryptography).
  - Private key RS256 disimpan secara aman di backend API; public key digunakan untuk memverifikasi signature.
  - Access Token expiry: **15 menit** (`token_use = 'access'`).
  - Refresh Token sliding expiry: **14 hari** (`token_use = 'refresh'`).
  - Absolute session lifetime: **30 hari sejak login awal**.
  - **Rumus Efektif Expiry**:
    ```typescript
    const slidingExpiry = now + 14_days;
    const effectiveExpiry = Math.min(slidingExpiry, absoluteExpiresAt);
    ```
    `absoluteExpiresAt` ditetapkan pada login pertama dan **tidak berubah** saat refresh dilakukan. Setiap refresh yang berhasil menerbitkan refresh token baru dan memperbarui sliding expiry (14 hari ke depan), namun sesi tetap berakhir mutlak maksimal 30 hari sejak login pertama.
- **Session Storage MVP**: Disimpan di PostgreSQL melalui tabel `user_sessions` (Redis dapat dipertimbangkan untuk iterasi post-MVP).
- **Multi-Device Policy**: Pengguna internal dapat login dari beberapa perangkat sekaligus. Setiap login menghasilkan record sesi baru dengan `token_family_id` unik.
- **Token Rotation & Reuse Detection**:
  - Setiap pemanggilan `/api/v1/auth/refresh` merotasi refresh token (token lama di-revoke dan digantikan token baru dalam family yang sama).
  - Jika refresh token yang sudah pernah di-revoke digunakan kembali (_reuse attempt_), sistem mendeteksi pencurian token dan **segera mencabut seluruh token family** pada sesi tersebut serta mencatat insiden ke **Security Event Log**.
- **Browser Token Storage & Cookie Scoping**:
  - Token disimpan di browser menggunakan **HttpOnly Cookie** dengan pemisahan cakupan path:
    - **Access Token** (`access_token`): `Path=/api/v1`, `HttpOnly`, `Secure` (production), `SameSite=Lax`, `Max-Age=900` (15 menit). Mengakomodasi seluruh request bisnis ke `/api/v1/vacancies`, `/api/v1/applications`, `/api/v1/interviews`, dll.
    - **Refresh Token** (`refresh_token`): `Path=/api/v1/auth/refresh`, `HttpOnly`, `Secure` (production), `SameSite=Lax`, `Max-Age=1209600` (14 hari sliding). Terisolasi eksklusif hanya untuk endpoint penyegaran token.
  - **Pembersihan Cookie**: Penghapusan cookie pada saat logout atau invalidasi wajib mengirimkan `Max-Age=0` dengan parameter `Path` yang identik (`Path=/api/v1` untuk access token, `Path=/api/v1/auth/refresh` untuk refresh token).
- **CSRF Protection & Strict Origin Validation**:
  - Karena autentikasi memanfaatkan cookie browser, proteksi CSRF diwajibkan untuk seluruh request mutasi (`POST`, `PUT`, `PATCH`, `DELETE`).
  - Menerapkan custom header validation `X-Requested-With: XMLHttpRequest` serta validasi ketat header `Origin` terhadap allowlist domain frontend (`process.env.FRONTEND_URL`).
- **Logout Scope**:
  - `POST /api/v1/auth/logout`: Mencabut sesi saat ini (_current session_).
  - `POST /api/v1/auth/logout-all`: Mencabut seluruh sesi aktif milik user di semua perangkat.
- **Password Hashing**: Menggunakan **Argon2id** dengan parameter aman yang disesuaikan dengan hardware VPS.
- **Password Reset**: Menggunakan one-time token acak dengan masa berlaku singkat (15–30 menit), disimpan dalam bentuk hash SHA-256 di database (`password_reset_tokens`), dan terpisah sepenuhnya dari JWT.
- **Candidate Authentication**: **Tidak tersedia pada MVP**.

## 8. Background Jobs & Worker Architecture (FINAL BASELINE)

Project owner menetapkan arsitektur worker MVP:

**PostgreSQL Polling dengan Row Locking (Tanpa Redis/BullMQ)**

1. **Struktur Worker**:
   - Berjalan sebagai proses background mandiri di `apps/worker` pada Linux VPS yang sama.
   - Menggunakan connection pool PostgreSQL terpisah.
2. **Claim Job & Concurrency Safety**:
   - Mengambil tugas pemrosesan berkas (`candidate_documents`) menggunakan row locking non-blocking:
     ```sql
     SELECT id, storage_key, mime_type, size_bytes
     FROM candidate_documents
     WHERE scan_status = 'PENDING'
       AND (next_retry_at IS NULL OR next_retry_at <= NOW())
       AND (lease_expires_at IS NULL OR lease_expires_at < NOW())
     ORDER BY created_at ASC
     LIMIT 5
     FOR UPDATE SKIP LOCKED;
     ```
   - Klaim job dilakukan dalam transaksi singkat dengan menetapkan:
     - `scan_status = 'SCANNING'`
     - `lease_owner = worker_instance_id`
     - `lease_token = gen_random_uuid()`
     - `lease_expires_at = NOW() + INTERVAL '5 minutes'`
3. **Pemrosesan di Luar Transaksi**:
   - Pemindaian berkas (validasi magic bytes, antivirus scan, komputasi SHA-256) dilakukan **di luar transaksi database** agar tidak menahan koneksi database.
4. **Finalisasi & Fencing Token**:
   - Saat pemrosesan selesai, worker memindahkan berkas dari quarantine ke clean permanent storage di VPS.
   - Worker memperbarui database dengan menyertakan fencing token:
     ```sql
     UPDATE candidate_documents
     SET scan_status = 'CLEAN',
         storage_key = :clean_storage_key,
         checksum_sha256 = :sha256,
         lease_token = NULL,
         lease_expires_at = NULL,
         updated_at = NOW()
     WHERE id = :document_id AND lease_token = :claimed_lease_token;
     ```
   - Jika `lease_token` tidak cocok (karena lease telah kedaluwarsa dan diklaim ulang oleh worker lain), update diabaikan untuk mencegah race condition.
5. **Retry & Backoff**:
   - Kegagalan sementara dijadwalkan ulang dengan exponential backoff melalui kolom `retry_count` dan `next_retry_at`.
   - Kegagalan permanen (malware terdeteksi, file korup) menandai `scan_status = 'INFECTED'` atau `'FAILED'` dengan `failure_code`.
6. **Pemisahan Tugas Worker (Job Separation)**:
   - **Pemindaian Berkas**: Menggunakan polling langsung pada tabel `candidate_documents` (kolom leasing bawaan Phase 1.2-C). Tidak membutuhkan tabel antrean tambahan.
   - **Pengiriman Email Transaksional**: Menggunakan tabel usulan `email_outbox` (Proposed Migration 7) dengan pola transactional outbox agar pengiriman email tidak memblokir HTTP response dan tahan terhadap kegagalan SMTP sementara.
   - **Eliminasi Antrean Generik**: Penggunaan tabel antrean generik seperti `worker_tasks` ditiadakan pada MVP untuk menghindari over-engineering dan menjaga arsitektur tetap lean.
7. **Path Menuju Redis/BullMQ**:
   - Layer Domain dan Application Use Cases dirancang independen dari mekanisme antrean, sehingga transisi ke Redis/BullMQ di masa depan hanya memerlukan penggantian adapter tanpa merombak business logic.

## 9. Deployment Topology

Awal: Satu Linux VPS (misal Ubuntu 24.04 LTS), tanpa Docker/Kubernetes untuk MVP.

- **Nginx Reverse Proxy**:
  - Menangani TLS/HTTPS termination.
  - Memetakan `/` dan rute web ke Next.js (`localhost:3000`).
  - Memetakan `/api/` ke NestJS API (`localhost:4000`).
  - Menerapkan header keamanan HTTP (HSTS, CSP, X-Frame-Options, X-Content-Type-Options).
- **Proses Aplikasi**:
  - Next.js Web, NestJS API, dan Node.js Worker dijalankan sebagai service systemd terpisah atau via PM2.
- **Penyimpanan Lokal**:
  - PostgreSQL 18.3 bind ke `127.0.0.1:5432`.
  - Konfigurasi Root Storage (di luar web root dan deployment dir):
    - Windows Development: `FILE_STORAGE_ROOT=D:/rms-storage/private`
    - Linux Production: `FILE_STORAGE_ROOT=/var/lib/recruitment-management/storage/private`
  - Direktori file lokal privat:
    - Karantina: `/var/lib/recruitment-management/storage/private/quarantine/` (`chmod 0750`, non-executable).
    - Berkas Bersih: `/var/lib/recruitment-management/storage/private/clean/` (`chmod 0750`, non-executable).
- **Firewall (UFW)**: Hanya membuka port 80 (HTTP redirect) dan 443 (HTTPS), serta SSH port terbatas. Port database dan internal API diblokir dari akses luar.
- **Backup**: Otomatisasi pg_dump berkala dan backup arsip dokumen lokal ke media penyimpanan cadangan terpisah.

## 10. Architecture Guardrails

- **Domain Isolation**: Domain tidak boleh mengimpor NestJS, Prisma, Express, atau library pihak ketiga.
- **Application Isolation**: Use case di Application Layer berinteraksi dengan database hanya melalui Repository Interfaces (Ports). Application dilarang mengimpor `PrismaService` atau `@prisma/client`.
- **Infrastructure Implementation**: Seluruh implementasi repository, filesystem storage adapter, JWT signing, dan password hashing berada di layer Infrastructure.
- **Controller Responsibilities**: Controller hanya menangani pemetaan HTTP DTO, pemanggilan use case, dan status code respons. Controller dilarang memuat business logic.
- **Worker & API Code Sharing**: Worker dan API menggunakan paket atau use case yang sama. Worker tidak boleh membuat versi business logic sendiri.
- **Model vs Entity**: Model Prisma adalah persistence schema tabel, bukan domain entity.
- **Liveness vs Readiness Probe**: Dipisahkan agar kegagalan database tidak menyebabkan Nginx/systemd mematikan server HTTP secara prematur.
- **Re-application Invariant**: Wajib divalidasi di layer Domain/Application under advisory lock dan dikawal oleh partial unique index database.
- **Pemisahan Audit**: Business Audit Log dan Security Event Log wajib dipisahkan menjadi dua alur persistensi yang berbeda.

---

## 11. Product Owner Architecture Amendment — Local Private Filesystem Storage (3 December 2026)

- **Decision:** CV upload remains a **mandatory** feature of the public application workflow (PDF and DOCX, max 5 MiB). The Product Owner has approved Laravel-inspired private local filesystem storage inside the RMS monorepo. External object/bucket storage (AWS S3, MinIO, cloud buckets) is **deferred** and not required at this time.
- **Planned Monorepo Directory Structure (initialized in Stage 4B.5):**
  - Default storage root: `<repository-root>/storage/app/private`
  - Quarantine resumes: `storage/app/private/quarantine/resumes/`
  - Clean resumes: `storage/app/private/clean/resumes/`
  - Repository exclusion: `storage/.gitignore` (uploaded files must never be committed to Git).
- **Mandatory Controls:**
  - Configurable `FILE_STORAGE_ROOT` resolved consistently regardless of API or worker working directory.
  - PostgreSQL stores only relative storage keys and metadata (never machine-specific absolute paths or CV binary content).
  - Initial uploaded documents remain `PENDING` until scanned by the Stage 4F worker; private download access requires `candidates.read_pii` + resource scope + `scanStatus === 'CLEAN'` (Stage 4F).
  - Existing `IFileStoragePort` abstraction is preserved so future migration to external object storage does not require rewriting domain entities or application use cases.
- **Stage Boundaries:**
  - **Stage 4B.4:** Database metadata repository (`PrismaCandidateDocumentRepository`) only; no physical directories or filesystem I/O.
  - **Stage 4B.5:** Private local filesystem storage adapter (`LocalPrivateFileStorageAdapter`), directory initialization, PDF/DOCX signature & bounded OOXML validation (`ResumeFileValidator`), RFC 8785 request fingerprinting (`Rfc8785RequestFingerprintService`), and cryptographic `MSO-YYMMDD-XXXXX` (WIB, UTC+7) application number generation (`CryptoApplicationNumberGenerator`).
  - **Stage 4B.6:** Public application use-case orchestration, same-transaction idempotency claim/finalization, vacancy eligibility check after `FOR SHARE` lock, collision retry (max 5 attempts), and file ownership compensation (replay removes retry file; confirmed rollback removes attempt file; commit retains file; ambiguous commit retains file until reconciliation).
  - **Stage 4F:** Antivirus scanning, protected document download, scheduled orphan-file reaper, and email outbox consumer processing.
- **Deployment & Multi-Instance Note:** Local private filesystem storage is designed for single-host / single-VPS deployments with persistent volume backup. It does **not** automatically provide shared storage across multiple horizontally scaled servers; future multi-instance deployment requires a shared persistent volume or an approved external object storage strategy via `IFileStoragePort`.
- **Manual Orphan-File Recovery Procedure (Pre-4F):** Before the Stage 4F scheduled reaper is active, operators may identify orphan quarantine files older than transaction timeout by comparing filenames under `quarantine/resumes/` against `candidate_documents.storage_key` in PostgreSQL and removing only unreferenced files after verifying no active transaction holds them.

## 12. Product Owner Amendment — Node.js Runtime Standardization & Stage 4B.5 Hardening (3 December 2026 — Decision PO-4B.5-04)

- **Official Runtime Baseline:** Node.js `v24.22.2` (Node.js 24 LTS, `engines.node: ">=24.22.2 <25"`, pinned via `.nvmrc`). Supersedes historical Node.js 20 minimum compatibility. Native `node:zlib.crc32` is permitted.
- **Storage Root & Initialization Safety (R-02 / R-03):** `resolveFileStorageRoot()` and `LocalPrivateFileStorageAdapter.initializeDirectories()` enforce both lexical and canonical (`realpath`) validation across the **entire existing ancestor chain** from the filesystem root down to the nearest existing ancestor—rejecting public web directories, public web ancestors, higher-ancestor or leaf symlink/junction aliases, repository/workspace roots, filesystem roots, UNC paths, and Windows drive-relative paths without mutating the filesystem, before creating missing segments sequentially (`recursive: false`). Residual TOCTOU limitation: Node.js `fs/promises` lacks portable `openat`/`O_NOFOLLOW` directory-fd syscalls, so OS-level directory permissions remain required defense-in-depth.
- **File Promotion & Partial-Write Identity Contract (R-07):** `moveToClean()` uses atomic `link()` + `unlink()`, tracks ownership (`destCreatedByThisCall`), and verifies device+inode (`dev` + `ino`) file identity on both source and destination before compensating—never overwriting or deleting pre-existing destinations, replacement files, or the only remaining valid copy. `saveToQuarantine()` verifies handle file identity (`handle.stat({ bigint: true })`) before partial-write cleanup. Original errors are preserved and diagnostics log relative storage keys only.
- **Fingerprint & Application Number Hardening (R-04 / R-06):** `Rfc8785RequestFingerprintService` enforces strict runtime `typeof privacyConsent === 'boolean'` and verifies SHA-256 consistency whenever both `resumeContent` and `resumeSha256` are provided. Legacy fixed-suffix `ApplicationNumber.generate()` has been removed; production numbering uses `CryptoApplicationNumberGenerator` via `IApplicationNumberGenerator`.
- **Approved DOCX Validation Dependencies (PO-4B.5-05 / R-01):** Product Owner approved exact additions `yauzl@3.4.0` (with devDependency `@types/yauzl@3.4.0`) and `fast-xml-parser@5.12.1` in `apps/api/package.json`. `ResumeFileValidator.validate()` is now asynchronous, streaming every ZIP archive entry via `yauzl` with bounded decompression, native `node:zlib.crc32` verification, supplementary local-vs-central header & overlapping-range checks, strict UTF-8 filename decoding, Unix symlink entry rejection, and `fast-xml-parser` well-formedness + lexical namespace-scope OOXML validation (`[Content_Types].xml`, `_rels/.rels`, `word/document.xml`).

## 13. Stage 4B.6 Application Use Cases Amendment (3 December 2026)

- **Stage 4B.5 Closure:** Stage 4B.5 is **APPROVED & CLOSED** (`fb1d8309e22319bff2aa8654d14783e85aa97a30`).
- **Implemented Use Cases (Stage 4B.6):**
  - `SubmitPublicApplicationUseCase` (`apps/api/src/modules/application/application/use-cases/submit-public-application.use-case.ts`): fail-closed privacy policy validation (`EnvPrivacyPolicyProvider` returning `null` until PO configures `PRIVACY_POLICY_VERSION`), immutable byte snapshot (`Uint8Array.from`), async `IResumeFileValidator`, vacancy slug lookup before replay, RFC 8785 + SHA-256 fingerprint via `IRequestFingerprintService`, private quarantine persistence outside DB transaction, atomic `UnitOfWork` (idempotency claim -> advisory lock -> vacancy `FOR SHARE` -> fresh post-lock clock -> atomic candidate find-or-create -> `ApplicationReapplicationPolicy` -> `MSO-YYMMDD-XXXXX` up to 5 whole-`UnitOfWork` retries on confirmed `DUPLICATE_APPLICATION_NUMBER` rollback -> `CV` `PENDING` document -> null-actor initial `SUBMITTED` history -> non-PII `APPLICATION_SUBMITTED` audit -> `application_confirmation` email outbox -> same-tx idempotency finalization), and outcome-aware filesystem compensation (retains on commit and ambiguous commit; deletes owned file on replay and confirmed rollback).
  - `ListCandidatesUseCase` (`candidates.read` + query-level resource scope: `hr-manager` global, `recruiter` assigned-only, `super-admin`/`interviewer` denied without scope; strict pagination `1..100`, default `20`; restricted 5-field summary projection).
  - `GetCandidateDetailUseCase` (`candidates.read_pii` + resource scope without candidate existence oracle; lossless approved profile projection excluding private storage keys/CV bytes).
- **Deferred Boundaries:** HTTP controllers, multipart/Multer integration (gated by `docs/SECURITY.md` Section 15 `multer <2.5.0` remediation), HTTP error mapping, and `Idempotent-Replayed` headers remain **Stage 4B.7**; HTTP E2E remains **Stage 4B.8**; pipeline transitions remain **Stage 4C**; interviewer assignment remains **Stage 4D**; AV scanning, CV download, orphan reaper, and SMTP worker remain **Stage 4F**.

## 14. Stage 4B.6 Review Fix & Product Owner Decisions Amendment (5 December 2026 — PO-4B.6-01..08)

- **Single-Statement Scoped Candidate Queries (R-01 / PO-4B.6-01 / PO-4B.6-02):** `ICandidateRepository.findScopedDetailById()` and `findPaginatedSummaries()` enforce recruiter assignment filtering on both candidate visibility and `_count.applications` within a single PostgreSQL statement, eliminating authorization consistency windows and preventing cross-recruiter count leakage. Centralized `hr-manager` retains full cross-department counts; `super-admin` and `interviewer` receive no implicit scope bypass.
- **Exception & Compensation Safety (R-02 / R-03 / R-04):** Advisory lock key derivation runs before quarantine persistence; diagnostic logging uses non-throwing `safeWarn()`; stored replay validation requires `responseCode === 201`, canonical UUIDs, `ApplicationNumber` VO validation (preserving historical `APP-` compatibility), and canonical UTC ISO-8601 `appliedAt`; pagination enforces `Number.isSafeInteger` and PostgreSQL `INT4` offset bound (`<= 2,147,483,647`); resume size (`1..5,242,880` bytes) is checked prior to `Uint8Array.from` snapshot allocation.
- **Privacy Policy Rotation Replay (PO-4B.6-08):** Missing active policy configuration fails closed upfront; active-version equality is enforced inside the transaction on new/reclaimed claims only, allowing identical unexpired `COMPLETED` replays to succeed across policy version rotations without modifying original consent evidence.
- **Planned Stage 4B.6A — Privacy Policy Management (PO-4B.6-05 / PO-4B.6-06 / PO-4B.6-07) & R-07 Provider Contract Prerequisite:** Future database-backed `privacy_policies` (`DRAFT → ACTIVE → ARCHIVED`, subject to final technical design), single active version enforced transactionally, immutable published content, admin/public APIs, RBAC, and audit trail. Planned initial version identifier `1.0` (no invented legal text, no unconditional fallback, no automatic activation). Not implemented in Stage 4B.6.
  - **Synchronous Provider Limitation (R-07) & Stage 4B.6A.2 Technical Design Review Fix (5 December 2026 — Pending Implementation):** The currently implemented Stage 4B.6 contract `IPrivacyPolicyProvider.getActivePolicyVersion(): string | null` (satisfied by `EnvPrivacyPolicyProvider`) is synchronous. The corrected Stage 4B.6A.2 Technical Design (`docs/STAGE-4B.6A.2-PRIVACY-POLICY-MANAGEMENT-TECHNICAL-DESIGN.md`) specifies: (1) dedicated bounded context `apps/api/src/modules/privacy-policy` (`PO-4B.6A-01`), (2) async transaction-aware `IActivePrivacyPolicyProvider` (`getActivePolicy()` + `getActivePolicyForSubmission(tx)`), (3) Strategy B concurrency coordination (`PO-4B.6A-08`, `TD-04`) via PostgreSQL's mathematically disjoint 1-`bigint` (`objsubid = 1`) advisory lock key space (`pg_advisory_xact_lock_shared` for new submissions; `pg_advisory_xact_lock` for publication; `lock_timeout = 5000ms`; mapped to `InfrastructureLockNotAvailableException`/`InfrastructureTransientDatabaseException` HTTP 503), (4) mandatory `expectedRevision` + `expectedActivePolicyId: string | null` on publish (`OD-02`, `TD-02`), and (5) full cutover to `PrismaActivePrivacyPolicyProvider` with zero env fallback (`PO-4B.6A-10`). *Status: Technical design review fix completed; implementation deferred to Stages 4B.6A.3–4B.6A.7.*
- **Planned Stage 4D — Internal & External Interviewers (PO-4B.6-03 / PO-4B.6-04):** Approved business direction for assignment-scoped internal interviewers and temporary invitation+OTP external interviewers; final technical design deferred to Stage 4D.
