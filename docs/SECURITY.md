# Security Blueprint

## 1. Security Objectives

Security is a first-class project requirement. The application stores candidate personal data, CVs, interview feedback, and internal recruitment decisions. Apply defense in depth and Security by Design.

Use these references as living baselines:

- OWASP ASVS: https://owasp.org/www-project-application-security-verification-standard/
- OWASP Top 10: https://owasp.org/www-project-top-ten/
- OWASP Cheat Sheet Series: https://cheatsheetseries.owasp.org/

Select and document an ASVS target level with the security owner before production. Do not claim compliance merely because controls in this document exist.

## 2. Authentication — Web Version 1 (FINAL BASELINE)

Autentikasi menggunakan arsitektur **Asymmetric JWT (RS256) Access Token + Refresh Token Session** khusus bagi pengguna staf internal (`users`). Pelamar kerja (kandidat) tidak memiliki login atau akun pengguna pada MVP.

### Token & Session Architecture

- **Algoritma Token**: RS256 (Asymmetric Cryptography).
  - Private key RS256 disimpan secara aman di backend API; public key digunakan untuk memverifikasi token signature.
  - Mendukung Key ID (`kid`) pada JWT header untuk memfasilitasi rotasi kunci berkala tanpa memutus sesi pengguna aktif.
- **Access Token**:
  - Masa berlaku: **15 menit**.
  - Klaim token: `sub` (user_id), `sid` (session_id), `token_use: 'access'`, `exp`, `iat`, `iss`, `aud`.
  - **Prinsip Minimalis Token**: Seluruh hak izin (permissions) **tidak ditanam ke dalam JWT** untuk menghindari token bloat dan mencegah stale permissions saat hak akses user diubah oleh administrator. Hak izin dimuat dan dievaluasi per request oleh authorization guard backend.
- **Refresh Token & Session Lifecycle**:
  - Masa berlaku sliding: **14 hari** (`token_use: 'refresh'`). Setiap penggunaan memperpanjang masa aktif 14 hari berikutnya.
  - Masa berlaku absolut (Hard Expiry): **30 hari sejak login awal**.
  - **Rumus Efektif Expiry**:
    ```typescript
    const slidingExpiry = now + 14_days;
    const effectiveExpiry = Math.min(slidingExpiry, absoluteExpiresAt);
    ```
    `absoluteExpiresAt` ditetapkan pada login pertama dan **tidak berubah** saat refresh dilakukan. Setiap refresh yang berhasil menerbitkan refresh token baru dan memperbarui sliding expiry (14 hari ke depan), namun sesi tetap berakhir mutlak maksimal 30 hari sejak login pertama.
  - Disimpan dalam bentuk hash kriptografis SHA-256 pada tabel PostgreSQL `user_sessions`.
  - Token asli (plaintext) tidak pernah disimpan di database.
- **Multi-Device Sessions & Token Family**:
  - Pengguna internal dapat memiliki sesi aktif di beberapa perangkat secara bersamaan.
  - Setiap sesi diidentifikasi dengan `token_family_id` unik.
- **Refresh Token Rotation & Reuse Detection**:
  - Setiap kali `/api/v1/auth/refresh` dipanggil, refresh token yang digunakan langsung di-revoke (`revoke_reason = 'ROTATED'`) dan diterbitkan pasangan access token + refresh token baru.
  - Jika sebuah refresh token yang telah di-revoke digunakan kembali (_token reuse attempt_):
    1. Sistem mendeteksi potensi pencurian token atau replay attack.
    2. Sistem **segera mencabut seluruh token family** pada sesi tersebut (`revoked_at = NOW()`, `revoke_reason = 'REUSE_DETECTED'`).
    3. Seluruh sesi pada perangkat tersebut gugur dan pengguna dipaksa login ulang.
    4. Peristiwa ini dicatat dengan severity `CRITICAL` ke dalam **Security Event Log**.
- **Browser Token Storage**:
  - **Pemisahan Cakupan Cookie (Separate Cookie Scoping)**:
    Token dikirimkan ke browser menggunakan **HttpOnly Cookie** dengan pemisahan cakupan path yang ketat:
    1. **Access Token Cookie** (`access_token`):
       - `Path=/api/v1`: Menjangkau seluruh endpoint bisnis internal (`/api/v1/candidates`, `/api/v1/vacancies`, `/api/v1/applications`, `/api/v1/interviews`, dll.).
       - `HttpOnly`: Mencegah akses via JavaScript (mitigasi XSS).
       - `Secure`: Wajib diaktifkan di production (hanya ditransmisikan via HTTPS).
       - `SameSite=Lax`: Mencegah CSRF cross-origin pada request mutasi state.
       - `Max-Age=900` (15 menit).
    2. **Refresh Token Cookie** (`refresh_token`):
       - `Path=/api/v1/auth/refresh`: Dibatasi secara presisi hanya ke endpoint penyegaran token. Endpoint bisnis tidak menerima cookie ini, meminimalisir attack surface.
       - `HttpOnly`: Ya.
       - `Secure`: Ya di production.
       - `SameSite=Lax`: Kebijakan SameSite konsisten untuk mitigasi CSRF.
       - `Max-Age=1209600` (14 hari sliding).
  - **Protokol Penghapusan Cookie (Cookie Clearing Matching Path)**:
    Sesuai RFC 6265, penghapusan cookie (`Max-Age=0`) **wajib mencocokkan path aslinya secara persis**, jika tidak maka browser akan mengabaikan penghapusan:
    - Hapus Access Token: `Set-Cookie: access_token=; Max-Age=0; Path=/api/v1; HttpOnly; SameSite=Lax`
    - Hapus Refresh Token: `Set-Cookie: refresh_token=; Max-Age=0; Path=/api/v1/auth/refresh; HttpOnly; SameSite=Lax`
- **CSRF Defense & Strict Origin Validation**:
  - Karena autentikasi memanfaatkan browser cookie, proteksi CSRF diwajibkan untuk seluruh permintaan mutasi state (`POST`, `PUT`, `PATCH`, `DELETE`).
  - Menerapkan custom header validation (`X-Requested-With: XMLHttpRequest`) yang mencegah form submission HTML cross-origin sederhana tanpa persetujuan preflight CORS.
  - Verifikasi ketat header `Origin`: Backend API memvalidasi `req.headers.origin` secara mutlak terhadap allowlist domain frontend tepercaya (`process.env.FRONTEND_URL`). Permintaan dengan Origin tak dikenal atau manipulasi langsung ditolak (`403 Forbidden`).
- **Session Revocation Policies**:
  - **Logout Current Session** (`POST /api/v1/auth/logout`): Mencabut sesi aktif di perangkat tersebut (`revoked_at = NOW()`).
  - **Logout All Sessions** (`POST /api/v1/auth/logout-all`): Mencabut seluruh sesi aktif milik user di semua perangkat.
  - **Perubahan Kredensial**: Perubahan password atau reset password otomatis mencabut seluruh sesi aktif di semua perangkat.
  - **Suspension / Deactivation**: Akun berstatus `SUSPENDED` atau `DEACTIVATED` langsung memblokir akses dan mencabut seluruh sesi.
- **Candidate Authentication**: **Tidak ada login untuk kandidat pada MVP**. Formulir lamaran diakses secara publik.

### Passwords and MFA

- Hash passwords with **Argon2id** using parameters appropriate for production hardware (memory cost, time cost, parallelism).
- `password_hash` column is sized `VARCHAR(255)` for Argon2id encoded strings; nullable for federated SSO/OAuth accounts.
- `password_hash` must never be exposed through presentational API responses or client DTOs.
- `password_changed_at` timestamp tracks credential changes to invalidate existing sessions across devices.
- Account status (`UserStatus`: `ACTIVE`, `PENDING_VERIFICATION`, `SUSPENDED`, `DEACTIVATED`) must be strictly evaluated during authentication; `SUSPENDED` and `DEACTIVATED` accounts immediately block access.
- Email normalization defense-in-depth: database CHECK constraint (`chk_users_email_normalized`) enforces `email <> '' AND email = lower(trim(email))` at the database level to prevent empty strings, normalization-bypass, account squatting, or collision attacks, while application use cases are responsible for canonical formatting.
- Password reset token policy:
  - Token bersifat one-time use (sekali pakai).
  - Terpisah sepenuhnya dari JWT.
  - Disimpan dalam bentuk hash kriptografis SHA-256 pada tabel `password_reset_tokens`.
  - Masa berlaku singkat (15–30 menit) dan otomatis hangus setelah digunakan atau saat password baru disimpan.
- Avoid account enumeration in login/reset responses (gunakan respons generik yang konsisten).
- Rate-limit login and password reset.
- MFA belum diwajibkan untuk seluruh user pada MVP, namun arsitektur dipersiapkan untuk aktivasi MFA pada Super Admin di masa mendatang.

## 3. Authorization

- Default deny: seluruh tindakan bisnis dan endpoint backend tertutup secara default kecuali user memiliki permission yang sesuai.
- Use RBAC permissions and resource-level authorization.
- Check authorization on every protected backend request.
- Frontend menu/button hiding is not a security boundary; menu visibility (`menu_permissions` OR semantics) is purely for UI navigation convenience.
- Database-level RBAC integrity: junction tables (`user_roles`, `role_permissions`, `menu_permissions`) use composite primary keys to physically prevent duplicate assignments; foreign keys enforce referential integrity with explicit cascade policies; CHECK constraints enforce normalized slugs and canonical permission keys (`resource.action`).
- Check object ownership, assignment, department scope, or other data boundary in backend.
- Avoid trusting `user_id`, `role_id`, permission, or owner values supplied by the client.
- Revoke sessions or refresh authorization state after account/role changes.
- Cache permission data only with reliable invalidation/versioning.
- Protect the last active Super Admin and system roles.
- Log role, permission, and menu-access changes.

## 4. API and Web Security

- Use HTTPS only in production.
- Configure CORS with exact trusted origins; do not use wildcard origins with credentials.
- Apply CSRF defense for cookie-authenticated state-changing requests.
- Set security headers using Helmet or equivalent.
- Validate all input on the backend with explicit DTO/schema validation.
- Reject unexpected fields where possible.
- Use parameterized queries/Prisma safely; never concatenate untrusted input into SQL.
- Public Endpoint Exposure Restrictions:
  - Public endpoints are strictly limited to published vacancy inquiries (`GET /api/v1/public/vacancies`) and application submissions (`POST /api/v1/public/applications`).
  - Public endpoints must NEVER expose candidate profiles, application lists, internal notes, evaluation feedback, or internal employee lists.
  - Avoid predictable enumeration: candidate profiles and applications use UUIDv4 identifiers.
- Public Application Submission & Anti-Spam Protections:
  - Apply strict IP-based rate limiting on public submission endpoints.
  - Require and enforce `Idempotency-Key` headers on application submission to prevent duplicate processing on network retries.
  - Enforce payload and file size limits (e.g. max 5MB for CV).
  - Prevent race conditions on candidate submissions using transactional checks and database partial unique indexes (`uq_active_application_per_candidate_vacancy`).
- Rate-limit login, password reset, public submissions, exports, and expensive endpoints.
- Set request body/file size limits.
- Use safe error responses; never expose stack traces, SQL, secrets, or internal paths.
- Validate redirects and outbound URLs; defend against SSRF.
- Avoid unsafe HTML rendering; sanitize content if rich HTML is required.
- Use secure cache controls for sensitive responses.
- Apply API versioning and document endpoints.

## 5. File Upload and Storage (MVP Local Storage Baseline)

Berkas kandidat (CV dan portofolio) adalah data privat dan konfidensial:

- **Lokasi Penyimpanan**: Disimpan di **Private Local Filesystem pada Linux VPS** (bukan di public web root, bukan di folder source code, dan object storage bukan bagian dari MVP).
  - Konfigurasi Root:
    - Windows Development: `FILE_STORAGE_ROOT=D:/rms-storage/private`
    - Linux Production: `FILE_STORAGE_ROOT=/var/lib/recruitment-management/storage/private`
  - Direktori Karantina: `/var/lib/recruitment-management/storage/private/quarantine/` (permission POSIX: `0750`, owner non-root node user).
  - Direktori Berkas Bersih: `/var/lib/recruitment-management/storage/private/clean/` (permission POSIX: `0750`, owner non-root node user).
  - _Catatan Otoritatif_: Dilarang menggunakan `/var/opt/rms/storage/` sebagai production path. Storage root wajib berada di `/var/lib/recruitment-management/storage/private`.
- **Validasi Ketat**:
  - Batas ukuran berkas: maksimal **5 MB** (ditegakkan via database CHECK constraint `chk_candidate_documents_size` dan middleware validasi ukuran payload).
  - Allowlist format berkas: PDF (`application/pdf`) dan DOCX (`application/vnd.openxmlformats-officedocument.wordprocessingml.document`).
  - Verifikasi file signatures / magic bytes (jangan mempercayai `Content-Type` yang dikirim oleh browser).
  - Generate storage key acak berbasis UUID; jangan pernah menggunakan nama file asli sebagai path disk (mencegah path traversal dan file overwrite).
- **Alur Karantina & Pemrosesan Worker**:
  - File yang baru diunggah langsung disimpan di folder karantina dengan metadata database `scan_status = 'PENDING'`.
  - Background worker mengambil tugas pemrosesan via PostgreSQL row locking, memverifikasi integritas berkas, memindai potensi malware (ClamAV), dan menghitung SHA-256 checksum.
  - Berkas yang bersih dipindahkan ke folder penyimpanan bersih dan status diubah menjadi `'CLEAN'`.
  - Berkas yang terinfeksi atau tidak valid ditandai `'INFECTED'` / `'FAILED'` dan dijadwalkan untuk dihapus oleh quarantine cleanup reaper.
- **Penyajian Berkas**:
  - Berkas tidak boleh memiliki URL publik langsung.
  - Pengunduhan berkas hanya dapat diakses melalui endpoint terproteksi internal (`GET /api/v1/applications/:id/documents/:docId/download`) setelah melalui validasi permission dan resource-level authorization.
  - Set header HTTP aman saat streaming file: `Content-Disposition: attachment; filename="..."` dan `X-Content-Type-Options: nosniff`.
  - Nonaktifkan eksekusi skrip pada direktori penyimpanan di level Nginx dan filesystem (`noexec` mount flag jika memungkinkan).

## 6. Database and Secrets

- PostgreSQL harus bind ke `127.0.0.1` (localhost) dan tidak diekspos ke publik.
- Gunakan least-privilege database runtime account (revoke TRUNCATE dan DDL untuk runtime application user di production).
- Private key RS256 disimpan di file system lokal dengan izin baca terbatas (`chmod 0600`) atau via environment variable rahasia; jangan pernah memasukkan private key ke Git.
- Database readiness endpoints (`/api/v1/health/readiness`) dilarang membocorkan connection string, kredensial, host internal, maupun detail exception SQL pada respons kegagalan (HTTP 503).
- Startup environment validator memverifikasi keberadaan `DATABASE_URL` tanpa mencetak nilai string ke console log.
- Jangan gunakan data produksi nyata pada environment development lokal.

## 7. Infrastructure Security

Initial single-VPS deployment (Linux VPS):

- Nginx reverse proxy dengan HTTPS (TLS 1.2 / TLS 1.3).
- Expose only required public ports (port 80 HTTP redirect, port 443 HTTPS, dan port SSH yang dibatasi).
- SSH key authentication; disable direct root login; batasi IP sumber jika memungkinkan.
- Firewall (UFW) aktif dan memblokir seluruh port database (5432) dan internal application ports (3000, 4000).
- Jalankan proses Node.js (Web, API, Worker) di bawah user non-root (misal: `rms-app`).
- Konfigurasi log rotation otomatis dan disk space monitoring.
- Backup harian database (`pg_dump`) dan berkas lokal privat terenkripsi disimpan secara berkala ke lokasi off-site cadangan.

## 8. Logging, Audit, and Monitoring (FINAL BASELINE)

Pemisahan tegas diterapkan antara **Business Audit Log** dan **Security Event Log**:

### A. Business Audit Log (`business_audit_logs`)

Bertujuan mencatat seluruh aktivitas bisnis dan perubahan entitas rekrutmen:

- Perubahan profil kandidat (pembaruan email kandidat oleh staf internal).
- Publikasi, unpublish, dan penutupan lowongan kerja.
- Perubahan tahapan lamaran (`application_stage_histories`).
- Penjadwalan dan pembatalan interview.
- Penyerahan dan revisi evaluasi/feedback interview.
- Perubahan konfigurasi RBAC (role, permission, dan menu).

### B. Security Event Log (`security_event_logs`)

Bertujuan mencatat peristiwa keamanan sistem dan deteksi potensi serangan:

- Percobaan login (berhasil dan gagal).
- Rotasi refresh token dan deteksi insiden token reuse (`CRITICAL`).
- Pencabutan sesi (current session logout dan revoke all sessions).
- Perubahan password dan eksekusi password reset.
- Percobaan akses ditolak (HTTP 403 / unauthorized).
- Pemicuan rate limiting atau proteksi brute force.
- Aktivasi, suspensi, dan deaktivasi akun pengguna.

### C. Kebijakan Redaksi & Kerahasiaan Log (Log Redaction Policy)

Dilarang keras memasukkan data berikut ke dalam log aplikasi maupun tabel audit/security log:

- Password plaintext maupun Argon2id hash.
- Raw Refresh Token, JWT Access Token, atau session secrets.
- Data pribadi kandidat yang berlebihan (alamat lengkap, nomor NIK/KTP).
- Isi lengkap berkas CV / dokumen.
- Connection string database dan private key RS256.

Logs must not contain:

- Passwords.
- Session IDs or tokens.
- Full CV/document contents.
- Unnecessary personal data.
- Secret keys or connection strings.

Use structured logs, access control, retention limits, and alerting for suspicious activity. Audit logs should be append-only or tamper-evident to the extent practical.

## 9. Privacy and Data Protection

- Apply data minimization.
- Document purpose and lawful basis for candidate data processing with the company's legal/privacy owner.
- Define retention and deletion rules for candidate profiles, CVs, interview feedback, and audit records.
- Restrict access to sensitive data by job responsibility.
- Provide processes for access/correction/deletion requests as applicable.
- Review obligations under Indonesia's Personal Data Protection Law (UU PDP) and other applicable regulations with qualified company counsel.
- Do not assume that a generic consent checkbox alone satisfies all legal requirements.

## 10. Dependency and Secure Development

- Pin and review dependencies.
- Run dependency vulnerability scans in CI.
- Review package provenance and maintainer trust for critical dependencies.
- Do not install packages solely because an AI agent suggests them.
- Use lint, typecheck, unit, integration, and E2E tests.
- Add negative authorization tests for every protected feature.
- Conduct security review and penetration testing before production and after material changes.
- Do not disable security controls to make tests pass.

## 11. Security Test Scenarios

At minimum test:

1. Unauthenticated user cannot access internal API.
2. User without permission receives 403.
3. User cannot access another candidate's application by changing ID (IDOR/BOLA).
4. Interviewer cannot access unassigned interviews/candidates.
5. Public/unauthenticated user cannot query, view, or download candidate profiles, applications, or documents (all candidate data requires authenticated internal user with proper permissions).
6. CSRF attempt is rejected.
7. XSS payload is safely handled.
8. SQL injection payload does not alter query behavior.
9. Login throttling and lockout behave as intended.
10. Session ID rotates after authentication.
11. Logout/revocation invalidates the session.
12. Suspended user cannot use an existing session.
13. Malicious or mismatched file uploads are rejected/quarantined.
14. Private documents cannot be downloaded without authorization.
15. Role/permission changes are audited and invalidate relevant caches.
16. Last Super Admin safeguards work.
17. Error responses do not disclose secrets or stack traces.
18. Backup restoration is successful.
19. Re-application policy test suite:
    - First application is accepted (201 Created).
    - Re-application after previous application status `REJECTED` is accepted (creates new record, new application number).
    - Duplicate application while previous application status is `SUBMITTED` is rejected (409 Conflict).
    - Re-application while previous status is `SCREENING`, `SHORTLISTED`, `INTERVIEW`, or `OFFER` is rejected (409 Conflict).
    - Re-application after previous status is `WITHDRAWN` is rejected.
    - Re-application after previous status is `HIRED` is rejected.
    - Concurrent submissions cannot create duplicate active applications (race condition thwarted by partial unique index).
    - Previous application history, interviews, and feedback remain immutable and unchanged after re-application.
    - Re-application is rejected if the vacancy is closed, archived, or unpublished.

## 12. Production Security Gate

Do not deploy publicly until:

- Authentication/session and CSRF tests pass.
- All protected endpoints have authorization tests.
- Resource-level authorization is tested.
- File upload/storage controls are active.
- HTTPS, firewall, and private service binding are verified.
- Secrets are externalized and rotated from development values.
- Backups and restore have been tested.
- Dependency scans and security review are complete.
- Audit logging and operational monitoring are active.
- Privacy/retention policy has an owner and approval.

## 13. AI Agent Security Rules

The AI agent must:

- Never bypass or remove guards, validation, CSRF, rate limits, or tests.
- Never add hardcoded secrets or real candidate data.
- Never expose private storage.
- Never trust frontend-only authorization.
- Never add an unprotected endpoint for convenience.
- Never run destructive migrations or production data operations without explicit approval.
- Explain security tradeoffs before introducing authentication or authorization changes.
- Add tests for both allowed and denied access paths.

---

## 14. Product Owner Amendment — Local Private Storage & Archive Validation (3 December 2026 — Decision PO-4B.5-01)

- **Monorepo Default Storage Root:** Default local private storage root is `<repository-root>/storage/app/private` (`quarantine/resumes/`, `clean/resumes/`), configurable via `FILE_STORAGE_ROOT` (resolved deterministically independent of `process.cwd()`). Runtime storage files are excluded via `.gitignore` and `storage/.gitignore`.
- **DOCX Archive Safety Thresholds (Stage 4B.5):** Bounded in-memory ZIP/OOXML validation enforces: max `200` entries, max `10 MiB` per entry uncompressed, max `25 MiB` total uncompressed, max `100x` compression expansion ratio (entries > `1 KiB`), max `5 MiB` XML inspection, CRC-32 verification, local-vs-central-directory filename parity, rejection of encrypted/ZIP64/traversal/duplicate/macro (`vbaProject.bin` / `macroEnabled`) entries, and rejection of `<!DOCTYPE`, `<!ENTITY`, and `TargetMode="External"`.
- **Signature Validation Boundary:** PDF/DOCX validation is format and structural validation only, NOT antivirus scanning. Newly stored files remain `PENDING` in `quarantine/resumes/` until Stage 4F antivirus scanning promotes clean files.
- **Storage Root, Directory Initialization & Promotion Hardening (Stage 4B.5 Final Review Fix):**
  - `storage.config.ts` and `LocalPrivateFileStorageAdapter.initializeDirectories()` validate both lexical and canonical (`realpath`) paths across the **entire existing ancestor chain** from filesystem root down to the nearest existing ancestor, rejecting higher-ancestor or leaf symlinks/junctions, public web directories/ancestors, repository/workspace roots, filesystem roots, UNC paths, and Windows drive-relative paths before creating missing segments sequentially (`recursive: false`). Residual TOCTOU limitation under Node.js `fs/promises` (no portable `openat`/`O_NOFOLLOW`) is mitigated by pre/post validation, `wx` exclusive creation, and OS-level directory permissions.
  - `moveToClean()` and `saveToQuarantine()` verify device+inode (`dev` + `ino`) file identity before any compensation unlink, refusing to delete pre-existing destinations, replacement files, or the sole remaining valid copy, preserving original errors, and logging relative storage keys only (zero absolute paths or candidate PII).
- **DOCX Parser Integration (PO-4B.5-05 / R-01 / R-09):** Upgraded `ResumeFileValidator` to `yauzl@3.4.0` + `fast-xml-parser@5.12.1` + native `node:zlib.crc32` with bounded sequential streaming decompression of every archive entry (zero disk extraction), local-vs-central header CRC32/size/flags/method/filename parity, signed (16-byte) and unsigned (12-byte) data-descriptor consistency verification, overlapping-range detection, Unix symlink entry rejection, UTF-8/UTF-16 BOM encoding validation, linear pre-parse XML nesting (`64`) and element-count (`50,000`) complexity guards, `<!DOCTYPE`/`<!ENTITY` & `TargetMode="External"` rejection, and lexical namespace-URI resolution for Transitional OOXML (`[Content_Types].xml`, `_rels/.rels`, `word/document.xml`). Format validation is not antivirus scanning (Stage 4F).
- **Multi-Instance Note:** Local filesystem storage does not provide shared storage across multiple production servers; multi-instance deployments require a shared persistent volume or an approved object storage adapter behind `IFileStoragePort`.

---

## 15. Pre-Existing Dependency Security Remediation Backlog (Tracked Technical Debt — 3 December 2026)

`pnpm audit --prod` on 3 December 2026 reported **26 pre-existing findings** (`1 critical`, `11 high`, `12 moderate`, `2 low`). **Zero** findings originate from the Stage 4B.5 approved dependencies (`yauzl@3.4.0`, `fast-xml-parser@5.12.1`, `@types/yauzl@3.4.0`) or their transitives. No unapproved dependency upgrades were performed during Stage 4B.5.

| Priority | Severity | Advisories | Package & Vulnerable Range | Dependency Path(s) | Exposure & Reachability | Patched Version | Compatibility / Remediation Gate |
|---|---|---|---|---|---|---|---|
| **P0 (Pre-Stage 4B.7 Gate)** | **HIGH (7)**, MODERATE (1), LOW (1) | `GHSA-xf7r-hgr6-v32p`, `GHSA-v52c-386h-88mc`, `GHSA-5528-5vmv-3xc2`, `GHSA-72gw-mp4g-v24j`, `GHSA-wc9g-mqfw-jrwm`, `GHSA-535w-7cp7-47q4`, `GHSA-q7qp-rjg7-q26m`, `GHSA-3p4h-7m6x-2hcm`, `GHSA-qvfw-j98x-7q72` | `multer` (`<2.5.0`) | `apps/api > @nestjs/platform-express > multer` | **Runtime (Deferred):** Not reachable in Stage 4B.5 (no HTTP multipart upload endpoint yet). **Directly reachable once Stage 4B.7 public multipart endpoint is introduced.** | `>=2.5.0` | Upgrade `@nestjs/platform-express` / `multer` via approved pnpm override or NestJS upgrade **before Stage 4B.7 HTTP multipart deployment**. |
| **P1 (Pre-Production Gate)** | **CRITICAL (1)** | `GHSA-ghv9-86vm-4v8m` | `cross-spawn` (`>=7.0.0 <7.1.0`) | `apps/api > argon2 > cross-env > cross-spawn`; `packages/eslint-config > eslint > cross-spawn` | **Build / Dev-Tooling:** `cross-env` is a build/CLI helper not invoked by RMS runtime code; `eslint` is dev-only. | `>=7.1.0` | Pin `cross-spawn >=7.1.0` via approved pnpm override before production release. |
| **P1 (Pre-Production Gate)** | **HIGH (1)**, LOW (1) | `GHSA-27r3-jxmh-p828`, `GHSA-v422-hmwv-36x6` | `body-parser` (`<1.20.9`) | `apps/api > @nestjs/platform-express > express > body-parser` | **Runtime API:** Reachable on JSON/urlencoded HTTP endpoints. | `>=1.20.9` | Patch via approved pnpm override or NestJS/Express minor update before production. |
| **P1 (Pre-Production Gate)** | **HIGH (1)** | `GHSA-mrhx-c7xc-m3w5` | `zod` (`<4.6.6`) | `packages/api-contracts > zod` | **Runtime Shared Contracts:** `apps/api` already uses `zod@^4.6.7`; `packages/api-contracts` resolves an older 4.x patch. | `>=4.6.6` | Align `packages/api-contracts` `zod` range to `^4.6.7` (low compatibility risk) before production. |
| **P2 (Pre-Production Gate)** | **HIGH (2)**, MODERATE (2) | `GHSA-6g55-p6wh-862q`, `GHSA-r28c-9q8g-f849`, `GHSA-qx2v-qp2m-jg93`, `GHSA-fxqj-rqcc-2cmp` | `postcss` (`<=8.5.22`) | `apps/web > next > postcss` | **Build-Time CSS:** Used during Next.js CSS compilation; not exposed to untrusted runtime user CSS. | `>=8.5.23` | Remediate via approved Next.js / `postcss` patch before production. |
| **P2 (Pre-Production Gate)** | **MODERATE (7)** | `GHSA-36xv-jgw5-4q75` (`@nestjs/core <=11.1.17`), `GHSA-5v7r-6r5c-r473` & `GHSA-j47w-4g3g-c36v` (`file-type <=21.3.1`), `GHSA-q8mj-m7cp-5q26` & `GHSA-x5fp-wj9c-mxmx` & `GHSA-4mjr-xmp4-gh2g` & `GHSA-6pq8-jhm2-2vcw` (`qs <=6.16.0`) | `@nestjs/core`, `file-type`, `qs` | `apps/api > @nestjs/*` | **Runtime API:** `@nestjs/core` & `qs` reachable on HTTP routes; `file-type` is not used by Stage 4B.5 `ResumeFileValidator`. | `@nestjs/core >=11.1.18`, `file-type >=21.3.2`, `qs >=6.16.1` | Schedule planned NestJS 11 / Express patch upgrade with full E2E regression prior to production launch. |
| **P3 (Dev Tooling)** | **MODERATE (2)** | `GHSA-g3hv-75wg-m249`, `GHSA-c859-jr93-m5j4` | `minimatch` (`<=11.0.7`) | `packages/eslint-config > @typescript-eslint/* > minimatch` | **Dev-Only:** Static linter tooling only; never deployed in production runtime. | `>=11.0.8` | Remediate during ESLint 9+ migration. |

---

## 16. Stage 4B.6 Security, Audit Reconciliation & Product Owner Decisions Addendum (5 December 2026 — PO-4B.6-04..08, R-07, R-08)

- **Strict Replay Validation & Fail-Closed Privacy Policy (R-03 / PO-4B.6-07 / PO-4B.6-08):** Completed idempotency replays require `responseCode === 201`, canonical UUIDs, `ApplicationNumber` validation (`MSO-YYMMDD-XXXXX` and historical `APP-` compatibility), `status === 'SUBMITTED'`, and canonical UTC ISO-8601 `appliedAt`, rejecting malformed records with `CorruptedIdempotencyResponseException` without leaking stored payloads. Missing active privacy policy configuration remains strictly fail-closed (`InactivePrivacyPolicyException`); identical unexpired replays succeed across policy version rotations without mutating original consent records, while all new/reclaimed submissions require the active version. Planned initial version `1.0` is an identifier only and must not be activated without approved legal content.
- **External Interviewer Security Direction (PO-4B.6-04 — Pending Stage 4D Design):** Planned invitation link + email OTP + temporary revocable assignment-scoped session with audit trail. *Security limitation note:* Invitations, OTP, watermarking, or browser controls reduce accidental exposure but cannot completely prevent intentional data disclosure by an authorized viewer.
- **Stage 4B.6A Privacy Policy Management Security & Contract Constraints (R-07):** Future `privacy_policies` feature requires RBAC, immutable published content, safe rich-text rendering/sanitization, transactional single-active-version enforcement, publication audit logging, and an explicit Stage 4B.6A technical design addressing asynchronous/transaction-aware replacement of the current synchronous `IPrivacyPolicyProvider` contract and concurrent policy publication during in-flight submissions.
- **Dependency Security Audit Reconciliation (5 December 2026 — R-08):** Zero changes occurred in `pnpm-lock.yaml` or any workspace `package.json` between Stage 4B.5 (`fb1d8309e22319bff2aa8654d14783e85aa97a30`) and Stage 4B.6 (`7182d51f01e65dca6d5483538c6c0ba12454cce8`). On 5 December 2026 (`2026-12-05T04:41:10Z`), `pnpm audit --prod --json` reported **29 production advisories** (`1 critical`, `13 high`, `13 moderate`, `2 low`, exit code `1`) and `pnpm audit --json` reported **41 total workspace advisories** (`1 critical`, `18 high`, `17 moderate`, `5 low`, exit code `1`). The `+3` production delta since 3 December 2026 (`26 -> 29`) consists of newly published GHSA advisories against pre-existing packages:
  - `cross-spawn@7.0.6`: `GHSA-m6qr-m48x-3xhh` (**HIGH**, `>=7.0.4 <7.1.0`, patched `>=7.1.0`) and `GHSA-w3gc-668g-rf8f` (**HIGH**, `>=7.0.0 <7.1.1`, patched `>=7.1.1` — superseding the earlier `>=7.1.0` patched threshold in Section 15; reachable only via `argon2 > cross-env` build helper and `eslint` dev tooling, not invoked by Stage 4B.6 runtime).
  - `glob@7.2.3`: `GHSA-c6wh-w8c3-cv3g` (**MODERATE**, `<=14.0.5`, patched `>=14.0.6`; reachable only via `packages/eslint-config > eslint > flat-cache > rimraf > glob` dev tooling).
- **Verified Mandatory Multer Security Gate (Pre-Stage 4B.7):** Installed version is `multer@2.0.2` via `apps/api > @nestjs/platform-express@10.4.22 > multer@2.0.2` with **9 advisories** (`7 high`, `1 moderate`, `1 low`), whose highest verified patched threshold is **`multer >= 2.5.0`** (`GHSA-q7qp-rjg7-q26m`, `>=2.0.0 <2.5.0`). **Public multipart upload endpoints MUST NOT be implemented or enabled until Multer security remediation (`>=2.5.0` or approved alternative) is verified and approved.** The project is not production-ready while unresolved production security gates remain.
- **Stage 4B.6A.3 Privacy Policy Phase A Database & Domain Security (5 December 2026 — Review Fix Completed; Verified in Disposable PostgreSQL; Pending Dev DB Migration Approval):**
  - Implemented and verified in disposable PostgreSQL schemas: explicitly transactional Phase A migration (`BEGIN; ... COMMIT;`), all 4 new trigger functions hardened with `SET search_path = pg_catalog` and `TG_TABLE_SCHEMA` (`pg_catalog.format(%I)` + `USING`), `trg_protect_privacy_policy_lifecycle` (incl. initial draft `updated_by_id`/`updated_at` and publish/archive `updated_at` parity), deferred `trg_enforce_replacement_on_policy_archive`, composite FK `job_applications_privacy_policy_fkey`, `trg_protect_job_application_consent_immutability`, and Phase A `trg_enforce_application_policy_published`.
  - **Content Digest Trust Boundary (`R03`):** Domain layer enforces structural SHA-256 format and paired content/digest updates only; cryptographic digest computation and pre-publish verification belong exclusively to `IPrivacyPolicyContentValidator` in Stage 4B.6A.5 (SHA-256 is an integrity digest, not a digital signature or standalone legal non-repudiation).
  - Mandatory carried-forward conditions: **TD-07** (direct SQL concurrency locking before Phase B cutover in Stage 4B.6A.5) and **TD-08** (cumulative lock wait vs `PRISMA_TX_TIMEOUT_MS = 10000` verification in Stage 4B.6A.4/5).
  - **Restricted Markdown (`PO-4B.6A-03`, `OD-04`):** `IPrivacyPolicyContentValidator` port defined; `marked` installation remains separately gated before Stage 4B.6A.5.
  - **Consent Metadata & Public Cache (`AR-05`, `PO-4B.6A-09`, `PO-4B.6A-12`, `OD-03`, `OD-05`):** Application DTO contracts (`PrivacyPolicyConsentSummary`, `PublicActivePrivacyPolicyDto`) defined; HTTP & audit enforcement scheduled for Stages 4B.6A.5–4B.6A.6.
