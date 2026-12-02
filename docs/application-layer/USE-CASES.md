# Application Layer Use Cases Specification — Phase 1.4-B

**Project:** Recruitment Management System (RMS)  
**Repository:** `mso-rektrutmen`  
**Phase:** 1.4-B — Application Layer Design  
**Status:** DRAFT SPECIFICATION — PRE-IMPLEMENTATION  
**Tanggal:** 17 November 2026  
**Dokumen Pendukung:** Clean Architecture & Lightweight DDD Application Layer Specification  

---

## 1. Pendahuluan & Prinsip Desain Use Case

Dokumen ini mendefinisikan seluruh **Application Use Cases** pada Recruitment Management System (RMS). Sesuai prinsip **Clean Architecture**:
- Use case bertindak sebagai *orchestrator* alur bisnis: menerima input request DTO, melakukan validasi level aplikasi, memanggil Domain Entities dan Policies untuk menegakkan aturan bisnis (invariants), berkoordinasi dengan Repository Ports dan Service Ports dalam batas transaksi yang terdefinisi, dan mengembalikan output DTO.
- **Pemisahan Perintah dan Kueri (CQRS Pattern)**: Use cases dipisahkan secara tegas antara **Command Use Cases** (mengubah state sistem, dieksekusi dalam transaksi, mencatat audit/security log bila relevan) dan **Query Use Cases** (membaca state sistem, read-only, tanpa efek samping).
- **Zero Framework Leakage**: Tidak ada decorator framework (`@Injectable`, `@Controller`), tipe HTTP (`Request`, `Response`), maupun referensi Prisma Client pada use cases.

---

## 2. Modul 1: Identity & Access

Modul ini bertanggung jawab mengelola autentikasi staf internal, siklus hidup token JWT RS256, rotasi refresh token multi-perangkat di PostgreSQL, pencabutan sesi, serta alur reset password staf internal.

### 2.1 Command Use Cases

#### 2.1.1 `LoginUseCase`
- **Tujuan**: Mengautentikasi pengguna internal menggunakan email dan password, memvalidasi kelayakan akun, dan menerbitkan pasangan token (RS256 Access Token + CSPRNG Refresh Token) serta sesi baru di basis data.
- **Input Command**:
  ```typescript
  interface LoginCommand {
    email: string;
    passwordPlain: string;
    userAgent: string | null;
    ipAddress: string | null;
  }
  ```
- **Output Result**:
  ```typescript
  interface LoginResult {
    userId: string;
    sessionId: string;
    accessToken: string;
    refreshToken: string;
    tokenFamilyId: string;
    accessTokenExpiresAt: Date;
    refreshTokenExpiresAt: Date;
    user: {
      id: string;
      email: string;
      name: string;
      status: string;
      roles: string[];
    };
  }
  ```
- **Validasi Application-Level**:
  - `email`: Format email valid, non-empty, maksimal 255 karakter.
  - `passwordPlain`: Non-empty string.
- **Domain Objects & Policies yang Digunakan**:
  - `EmailAddress` VO: Normalisasi `.trim().toLowerCase()`.
  - `User` Entity: Metode `.ensureCanAuthenticate()`.
  - `UserAccessPolicy`: Mengevaluasi kelayakan status user (`ACTIVE`, `deletedAt === null`).
  - `UserSession` Entity: Membuat entitas sesi awal dengan `slidingWindow = 14 hari` dan `absoluteCeiling = 30 hari`.
- **Repository & Service Ports**:
  - `IUserRepository.findByEmail(normalizedEmail)`
  - `IPasswordHasher.verify(passwordPlain, passwordHash)` (Argon2id)
  - `IUserSessionRepository.create(session)`
  - `ITokenService.generateAccessToken(claims)` (RS256 JWT, masa berlaku 15 menit)
  - `ITokenService.generateRefreshToken()` (32-byte CSPRNG)
  - `ISecurityEventLogger.log(event)`
- **Transaction Boundary**: Transaksi atomik database saat insert ke `user_sessions` dan update `users.last_login_at`. Password verification dilakukan di memori sebelum transaksi dimulai.
- **Otorisasi**: Publik (unauthenticated endpoint internal login).
- **Error Handling & Mapping**:
  - `InvalidCredentialsException` $\to$ HTTP 401 Unauthorized (mencegah user enumeration: pesan generik untuk email tidak ditemukan atau password salah).
  - `UserSuspendedException` $\to$ HTTP 403 Forbidden (`ACCOUNT_SUSPENDED`).
  - `UserDeactivatedException` $\to$ HTTP 403 Forbidden (`ACCOUNT_DEACTIVATED`).
  - `UserPendingVerificationException` $\to$ HTTP 403 Forbidden (`ACCOUNT_PENDING_VERIFICATION`).
- **Interaksi Modul Lain**: Memanggil `IRoleRepository.findActiveRolesByUserId(userId)` untuk menyertakan daftar peran staf ke dalam respons UI login (JWT token claims sendiri **HANYA** memuat identitas dan informasi sesi: `sub`, `sid`, `token_use`; *permissions* dan otorisasi **TIDAK disimpan di dalam JWT**).

#### 2.1.2 `RefreshSessionTokenUseCase`
- **Tujuan**: Menerima refresh token lama, memvalidasi hash di PostgreSQL, mendeteksi token reuse (pembajakan token), membatalkan token lama (`ROTATED`), menerbitkan token baru dalam `tokenFamilyId` yang sama, memperpanjang sliding window (maksimum 30 hari absolut dari login awal), dan menerbitkan access token baru.
- **Input Command**:
  ```typescript
  interface RefreshSessionTokenCommand {
    rawRefreshToken: string;
    userAgent: string | null;
    ipAddress: string | null;
  }
  ```
- **Output Result**:
  ```typescript
  interface RefreshSessionTokenResult {
    accessToken: string;
    newRefreshToken: string;
    accessTokenExpiresAt: Date;
    refreshTokenExpiresAt: Date;
  }
  ```
- **Validasi Application-Level**: `rawRefreshToken` non-empty, string valid.
- **Domain Objects & Policies**:
  - `UserSession` Entity: Metode `.rotate(newHash, now)`.
  - Evaluasi sliding expiry (14 hari) dan absolute expiry (30 hari).
  - Deteksi token reuse (`revokedAt !== null`).
- **Repository & Service Ports**:
  - `IUserSessionRepository.findByTokenHashForUpdate(hash)`
  - `IUserSessionRepository.revokeTokenFamily(tokenFamilyId, reason)`
  - `IUserSessionRepository.update(session)`
  - `IUserRepository.findById(userId)`
  - `ITokenService.hashRefreshToken(rawToken)` (SHA-256)
  - `ITokenService.generateAccessToken(claims)` (RS256)
  - `ITokenService.generateRefreshToken()` (CSPRNG)
  - `ISecurityEventLogger.log(event)`
- **Transaction Boundary**: Single interactive transaction dengan exclusive row lock (`FOR UPDATE`) pada sesi yang sedang di-refresh. Jika token reuse terdeteksi, seluruh sesi dalam `tokenFamilyId` dicabut secara atomik (`revoke_reason = 'REUSE_DETECTED'`) dan transaksi di-commit sebelum melempar exception keamanan.
- **Otorisasi**: Cookie `refresh_token` pada path `/api/v1/auth/refresh`.
- **Error Handling & Mapping**:
  - Token reuse $\to$ HTTP 401 Unauthorized (`TOKEN_REUSE_DETECTED`), log `AUTH_REFRESH_TOKEN_REUSE_DETECTED` (Severity: `CRITICAL`).
  - Sesi kedaluwarsa / dicabut $\to$ HTTP 401 Unauthorized (`SESSION_EXPIRED` / `SESSION_REVOKED`).
  - User tidak aktif / dihapus $\to$ HTTP 403 Forbidden.

#### 2.1.3 `LogoutCurrentSessionUseCase`
- **Tujuan**: Mencabut **hanya sesi aktif pengguna saat ini** (`revoked_at = NOW()`, `revoke_reason = 'USER_LOGOUT'`).
- **Input Command**:
  ```typescript
  interface LogoutCurrentSessionCommand {
    /**
     * ActorContext dibentuk oleh trusted backend authentication layer.
     * sessionId yang dicabut WAJIB persis sama dengan actor.sessionId.
     */
    actor: ActorContext;
  }
  ```
- **Output Result**: `void`
- **Domain Objects & Policies**: `UserSession.revoke('USER_LOGOUT')`.
- **Repository & Service Ports**:
  - `IUserSessionRepository.revokeSession(actor.sessionId, 'USER_LOGOUT')`
  - `ISecurityEventLogger.log(event)`
- **Transaction Boundary**: Single transaction.
- **Otorisasi Ketat**: Authenticated user. **Hanya boleh mencabut `actor.sessionId` milik sesi yang sedang aktif**. Super Admin **TIDAK** boleh mencabut sesi orang lain melalui endpoint logout current session. Pencabutan sesi pengguna lain secara administratif wajib melalui use case terpisah (`AdminRevokeUserSessionsUseCase`) dengan izin khusus (`users.manage` / `users.deactivate`), resource scope, dan pencatatan audit log (`ADMIN_REVOCATION`).
- **Error Handling**: `SessionNotFoundException` $\to$ HTTP 404 (atau idempotent success HTTP 200).

#### 2.1.4a `LogoutAllOwnSessionsUseCase` (Self-Logout)
- **Tujuan**: Memungkinkan pengguna staf yang sedang login mencabut seluruh sesi multi-perangkat **miliknya sendiri**.
- **Input Command**:
  ```typescript
  interface LogoutAllOwnSessionsCommand {
    actor: ActorContext; // Target mutlak adalah actor.userId; dilarang menerima target userId dari klien
  }
  ```
- **Output Result**:
  ```typescript
  interface LogoutAllSessionsResult {
    revokedCount: number;
  }
  ```
- **Repository Ports**: `IUserSessionRepository.revokeAllUserSessions(actor.userId, 'USER_LOGOUT_ALL')`, `ISecurityEventLogger.log(event)`.
- **Transaction Boundary**: Single transaction.
- **Otorisasi**: Authenticated user (self-only via trusted `actor.userId`).

#### 2.1.4b `AdminRevokeUserSessionsUseCase` (Administrative Revocation)
- **Tujuan**: Mencabut seluruh sesi aktif milik pengguna staf lain secara administratif (misalnya saat terjadi indikasi kompromi akun atau penonaktifan).
- **Input Command**:
  ```typescript
  interface AdminRevokeUserSessionsCommand {
    actor: ActorContext;
    targetUserId: string; // ID target pengguna yang dipilih administrator
    reason: string;
  }
  ```
- **Output Result**: `LogoutAllSessionsResult` (`revokedCount`).
- **Repository Ports**: `IUserRepository.findById(targetUserId)`, `IUserSessionRepository.revokeAllUserSessions(targetUserId, 'ADMIN_REVOCATION')`, `IBusinessAuditLogger.log(event)`, `ISecurityEventLogger.log(event)`.
- **Transaction Boundary**: Single transaction.
- **Otorisasi**: Memerlukan izin khusus `users.manage` atau `users.deactivate`, verifikasi resource scope (contoh: non-Super Admin dilarang mencabut sesi Super Admin), dan wajib mencatat audit log `ADMIN_REVOCATION`.
- **Error Handling**: `UserNotFoundException` $\to$ HTTP 404, `PermissionDeniedException` $\to$ HTTP 403.

#### 2.1.5 `RequestPasswordResetUseCase`
- **Tujuan**: Menghasilkan token reset password kriptografis (32 bytes, berlaku 15 menit), menyimpan hash SHA-256 di tabel `password_reset_tokens`, dan mengirimkan email instruksi reset via `email_outbox`.
- **Input Command**: `interface RequestPasswordResetCommand { email: string; }`
- **Output Result**: `void` (Selalu mengembalikan HTTP 200/202 terlepas email terdaftar atau tidak untuk mencegah user enumeration).
- **Transaction Boundary**: Single transaction (insert token hash + insert email outbox payload).

#### 2.1.6 `ResetPasswordWithTokenUseCase`
- **Tujuan**: Memvalidasi token reset, mengupdate `password_hash` staf dengan Argon2id baru, mencabut token reset (`used_at = NOW()`), dan secara otomatis mencabut seluruh sesi login lama pengguna (`revoke_reason = 'PASSWORD_CHANGED'`).
- **Input Command**: `interface ResetPasswordWithTokenCommand { token: string; newPasswordPlain: string; }`
- **Output Result**: `void`
- **Validasi**: Panjang password minimal 12 karakter, kombinasi huruf besar, kecil, angka, dan simbol (OWASP ASVS Level 2).
- **Transaction Boundary**: Single interactive transaction (update user password + mark reset token used + revoke all active sessions + audit log).

#### 2.1.7 `ChangePasswordUseCase`
- **Tujuan**: Memungkinkan pengguna staf internal yang sedang login untuk mengganti password dengan memverifikasi password lama terlebih dahulu.
- **Input Command**: `interface ChangePasswordCommand { actor: ActorContext; oldPasswordPlain: string; newPasswordPlain: string; }`
- **Transaction Boundary**: Single interactive transaction (update password hash + revoke other sessions + audit log).

### 2.2 Query Use Cases

#### 2.2.1 `GetCurrentUserUseCase`
- **Tujuan**: Mengambil profil pengguna yang sedang login beserta peran aktif dan izin efektif (*effective permissions*) untuk bootstrap state dashboard frontend.
- **Input Query**: `interface GetCurrentUserQuery { actor: ActorContext; }`
- **Output Result**: User profile, active roles, effective permissions list, and accessible navigation menus.
- **Otorisasi**: Authenticated user.

---

## 3. Modul 2: Access Management (RBAC)

Modul ini bertanggung jawab mengelola peran pengguna (5 system roles + custom roles), 41 canonical permissions, penugasan peran ke pengguna, dan hierarki menu navigasi dinamis.

### 3.1 Command Use Cases

#### 3.1.1 `CreateCustomRoleUseCase`
- **Tujuan**: Membuat custom role baru oleh Super Admin.
- **Input Command**:
  ```typescript
  interface CreateCustomRoleCommand {
    actor: ActorContext;
    name: string;
    slug: string;
    description: string | null;
    permissionKeys: string[];
  }
  ```
- **Domain Objects & Policies**:
  - `Role` Entity: Konstruksi role non-system (`isSystem: false`).
  - `Permission` Entity: Validasi keberadaan 41 canonical permissions.
- **Repository Ports**: `IRoleRepository`, `IPermissionRepository`, `IBusinessAuditLogger`.
- **Otorisasi**: Memerlukan izin `roles.manage` (Super Admin).
- **Error Handling**: `DuplicateRoleSlugException` $\to$ HTTP 409 Conflict.

#### 3.1.2 `UpdateRoleUseCase` & `DeleteCustomRoleUseCase`
- **Tujuan**: Memperbarui detail role atau menghapus custom role yang tidak lagi digunakan.
- **Invariants Ditegakkan**:
  - `Role.isSystem`: System role dilarang keras dihapus (`SystemRoleModificationException`), diganti slug-nya, atau dinonaktifkan.
  - Role yang masih memiliki penugasan user aktif (`user_roles`) dilindungi oleh constraint RESTRICT di PostgreSQL.

#### 3.1.3 `UpdateRolePermissionsUseCase`
- **Tujuan**: Memperbarui matriks permission yang ditetapkan pada sebuah role.
- **Invariants Ditegakkan**:
  - Super Admin berwenang mengelola permission matrix peran staf non-Super-Admin via `roles.manage`.
  - Hak akses Super Admin pada system role `super-admin` dilindungi dari pencabutan izin kritikal (*lock-out protection*).

#### 3.1.4 `AssignUserRolesUseCase`
- **Tujuan**: Menugaskan atau mencabut satu atau beberapa peran pada akun pengguna staf internal.
- **Input Command**:
  ```typescript
  interface AssignUserRolesCommand {
    actor: ActorContext;
    targetUserId: string;
    roleSlugs: string[];
  }
  ```
- **Domain Policy Ditegakkan**:
  - `RoleAssignmentPolicy.assertCanAssignRole(actorRoles, targetRoleSlug)`:
    - **Super Admin**: Berwenang menugaskan atau mencabut semua role, termasuk Super Admin dan HR Manager.
    - **HR Manager**: Berwenang menugaskan Recruiter, Interviewer, Management, dan custom roles, namun **DILARANG KERAS** menugaskan atau mencabut role Super Admin (`CannotAssignSuperAdminException` $\to$ HTTP 403 Forbidden).
    - **Role lain**: Dilarang keras menugaskan peran (`RoleAssignmentUnauthorizedException` $\to$ HTTP 403 Forbidden).
- **Transaction Boundary**: Single transaction (replace mapping pada tabel `user_roles` + pencatatan audit log `USER_ROLES_MODIFIED`).

#### 3.1.5 `ConfigureMenuHierarchyUseCase`
- **Tujuan**: Mengatur susunan label, rute, ikon, urutan (`sort_order`), visibilitas, dan pemetaan permission pada menu navigasi dinamis.
- **Otorisasi**: Memerlukan izin `menus.manage`.

#### 3.1.6 `CreateUserUseCase`, `UpdateUserUseCase`, `SuspendUserUseCase`, `DeactivateUserUseCase`
- **Tujuan**: Mengelola akun staf internal (pembuatan akun baru, pembaruan nama/email, pembekuan status `SUSPENDED`, dan penonaktifan `DEACTIVATED`).
- **Invariants**:
  - Email unik dan ternormalisasi.
  - Penonaktifan atau pembekuan akun secara atomik mencabut seluruh sesi aktif user bersangkutan.

### 3.2 Query Use Cases
- `ListUsersUseCase(query: PaginationFilter)`: Memerlukan `users.read`.
- `GetUserDetailUseCase(userId)`: Memerlukan `users.read`.
- `ListRolesUseCase()`: Memerlukan `roles.read`.
- `GetRoleDetailUseCase(roleId)`: Memerlukan `roles.read`.
- `ListPermissionsUseCase()`: Memerlukan `permissions.read`. Mengembalikan katalog 41 canonical permissions.
- `GetNavigationMenuUseCase(userId)`: Menghasilkan hierarki menu berdasarkan gabungan permissions role aktif pengguna (semantik OR untuk UI).

---

## 4. Modul 3: Candidate Management

Modul ini bertanggung jawab atas data profil kandidat yang mandiri dan terpisah dari akun internal user.

### 4.1 Command Use Cases

#### 4.1.1 `UpdateCandidateEmailUseCase`
- **Tujuan**: Mengoreksi email kandidat yang salah ketik oleh staf HR yang berwenang atas permintaan kandidat.
- **Input Command**:
  ```typescript
  interface UpdateCandidateEmailCommand {
    actor: ActorContext;
    candidateId: string;
    newEmailRaw: string;
    reason: string;
  }
  ```
- **Validasi**:
  - Format email valid.
  - Alasan perbaikan non-empty (wajib untuk audit trail).
- **Domain Objects & Policies**:
  - `EmailAddress` VO: Normalisasi `.trim().toLowerCase()`.
  - Verifikasi keunikan email pada tabel `candidate_profiles`.
- **Repository Ports**:
  - `ICandidateRepository.findById(candidateId)`
  - `ICandidateRepository.findByEmail(normalizedEmail)`
  - `ICandidateRepository.updateEmail(candidateId, normalizedEmail)`
  - `IBusinessAuditLogger.log(event)` (`CANDIDATE_EMAIL_UPDATED`)
- **Transaction Boundary**: Single transaction.
- **Otorisasi**: Memerlukan izin `candidates.update_email`.
- **Error Handling**: `CandidateNotFoundException` (404), `DuplicateCandidateEmailException` (409 Conflict).

#### 4.1.2 `FinalizeDocumentScanUseCase` (Shared Use Case: API & Background Worker)
- **Tujuan**: Memproses dan memfinalisasi status pemindaian antivirus dokumen kandidat (`candidate_documents`) menggunakan mekanisme lease dan fencing token.
- **Input Command**:
  ```typescript
  interface FinalizeDocumentScanCommand {
    documentId: string;
    claimedLeaseToken: string;
    scanOutcome: 'CLEAN' | 'INFECTED' | 'SCANNER_ERROR';
    newStorageKey?: string;
    checksumSha256?: string;
    failureCode?: string;
  }
  ```
- **Aturan Bisnis & Keselamatan Wajib**:
  - **Validasi Fencing Token**: Mutasi status ke basis data wajib mencocokkan `WHERE id = :documentId AND lease_token = :claimedLeaseToken`. Jika token sudah tidak cocok karena lease kedaluwarsa, update ditolak (*split-brain prevention*).
  - **Kebijakan Retry & Exponential Backoff (1 Initial Attempt + Maksimal 5 Retry)**:
    - Apabila antivirus ClamAV tidak tersedia, mengalami timeout, atau gagal (*scanner error*), berkas **TIDAK PERNAH BOLEH** bertransisi menjadi `CLEAN`.
    - Jika `retryCount < 5`: kembalikan ke `scan_status = 'PENDING'`, increment `retryCount + 1`, dan jadwalkan `nextRetryAt` menggunakan **exponential backoff** berpagar batas atas (*ceiling*): $\min(15 \times 2^{\text{retryCount}}, 300)$ detik (15s, 30s, 60s, 120s, 240s, maksimal 300 detik / 5 menit).
    - Jika seluruh 5 retry habis (`retryCount >= 5`): tetapkan status menjadi `'FAILED'` dengan `failureCode` spesifik (misal `'SCANNER_UNAVAILABLE'`).
  - **Pemisahan `INFECTED` vs `FAILED`**: `INFECTED` adalah hasil positif deteksi malware oleh antivirus, sedangkan `FAILED` adalah kegagalan operasional pemindaian setelah retry habis. Keduanya **sama-sama diblokir secara mutlak dari akses unduh** (`GetCandidateDocumentUseCase`).
  - **Mekanisme Manual Requeue**: Dokumen berstatus `FAILED` akibat gangguan daemon sementara dapat di-requeue secara manual oleh staf berwenang (`system_settings.manage` atau `candidates.read_pii` admin ops) via `RequeueFailedDocumentScanUseCase` (mereset `scan_status = 'PENDING'`, `retry_count = 0`, `next_retry_at = NOW()` disertai pencatatan `business_audit_logs`). Dokumen `INFECTED` **dilarang** di-requeue.
  - **Pemisahan Status Scan dari Status Akses**: `GetCandidateDocumentUseCase` hanya mengizinkan unduh jika `scan_status === 'CLEAN'`.
- **Repository Ports**: `ICandidateDocumentRepository.updateScanResult(...)`, `IBusinessAuditLogger`.
- **Transaction Boundary**: Short transaction untuk update status final + clear lease token. Pemindaian file I/O dilakukan di luar transaksi.
- **Otorisasi**: Internal System Worker / System Actor.

### 4.2 Query Use Cases

#### 4.2.1 `ListCandidatesUseCase`
- **Tujuan**: Menampilkan daftar kandidat pelamar kerja untuk staf rekrutmen.
- **Aturan PII Protection**: Hanya menampilkan ringkasan publik (nama, email, jumlah lamaran, tanggal registrasi awal). Data sensitif (nomor telepon lengkap, tanggal lahir, alamat, URL resume) disensor/dikecualikan secara default.
- **Otorisasi**: Memerlukan izin `candidates.read`.

#### 4.2.2 `GetCandidateDetailUseCase`
- **Tujuan**: Membaca profil lengkap kandidat termasuk data pribadi (PII).
- **Otorisasi Ketat**: Memerlukan izin `candidates.read_pii` DAN verifikasi cakupan akses (*resource scope*): staf harus merupakan Recruiter penanggung jawab lamaran kandidat tersebut, Interviewer yang ditugaskan, atau HR Manager.

#### 4.2.3 `GetCandidateDocumentUseCase`
- **Tujuan**: Memberikan streaming download aman terhadap berkas dokumen (CV / Portofolio) pelamar.
- **Aturan Keamanan**:
  - Verifikasi izin `candidates.read_pii` dan resource scope.
  - Dokumen harus berstatus `scan_status = 'CLEAN'`. Dokumen `PENDING`, `SCANNING`, `FAILED`, maupun `INFECTED` diblokir dari pengunduhan (`DocumentNotAccessibleException` $\to$ HTTP 423 Locked / 403 Forbidden).
  - Berkas dibaca dari private storage lokal VPS (`FILE_STORAGE_ROOT/clean/`) dan di-stream melalui response dengan header `Content-Disposition: attachment; filename="..."` dan `X-Content-Type-Options: nosniff`.

#### 4.2.4 `ExportCandidatesUseCase`
- **Tujuan**: Mengekspor data pelamar kerja ke format terstruktur (CSV/Excel).
- **Otorisasi**: Memerlukan izin `candidates.export` (Super Admin & HR Manager).

---

## 5. Modul 4: Vacancy Management

Modul ini mengelola siklus hidup lowongan pekerjaan, kuota, departemen, dan eksposur publik lowongan.

### 5.1 Command Use Cases

#### 5.1.1 `CreateJobVacancyUseCase`
- **Tujuan**: Membuat draft lowongan baru oleh HR Manager atau Recruiter.
- **Input Command**:
  ```typescript
  interface CreateJobVacancyCommand {
    actor: ActorContext;
    departmentId: string;
    title: string;
    description: string;
    requirements: string;
    employmentType: string;
    workLocation: string;
    quota: number | null;
    closingAt: Date | null;
  }
  ```
- **Domain Objects & Policies**:
  - `JobVacancy` Entity (status awal `DRAFT`).
  - `VacancySlug` VO: Menghasilkan slug deterministik yang unik.
  - `DateRange` VO: Memvalidasi deadline $\ge$ waktu saat ini.
- **Otorisasi**: Memerlukan izin `vacancies.create`.

#### 5.1.2 `UpdateJobVacancyUseCase`
- **Tujuan**: Memperbarui informasi deskripsi, syarat, lokasi, kuota, atau deadline lowongan.
- **Invariants**: Hanya lowongan berstatus `DRAFT` atau `PUBLISHED` yang dapat diperbarui. Lowongan `CLOSED` atau `ARCHIVED` ditolak.
- **Otorisasi**: Memerlukan izin `vacancies.update`.

#### 5.1.3 `PublishJobVacancyUseCase`
- **Tujuan**: Memublikasikan draft lowongan ke publik (`DRAFT` $\to$ `PUBLISHED`).
- **Domain Policy**: `VacancyLifecyclePolicy.assertCanTransition('DRAFT', 'PUBLISHED')`.
- **Invariants**: Lowongan langsung aktif tanpa workflow approval terpisah.
- **Otorisasi**: Memerlukan izin `vacancies.publish`.

#### 5.1.4 `UnpublishJobVacancyUseCase`
- **Tujuan**: Menarik lowongan aktif kembali ke draft (`PUBLISHED` $\to$ `DRAFT`) untuk perbaikan internal.
- **Domain Policy**: `VacancyLifecyclePolicy.assertCanTransition('PUBLISHED', 'DRAFT')`.
- **Otorisasi**: Memerlukan izin `vacancies.unpublish`.

#### 5.1.5 `CloseJobVacancyUseCase`
- **Tujuan**: Menutup lowongan pekerjaan secara permanen (`PUBLISHED` $\to$ `CLOSED`).
- **Invariants & Concurrency Rules**:
  - Mengunci baris lowongan dengan exclusive lock `SELECT id, status FROM job_vacancies WHERE id = $1 FOR UPDATE`.
  - Mengubah status menjadi `CLOSED`.
  - **Terminal Mutlak**: Lowongan yang telah `CLOSED` dilarang keras dibuka kembali (`VacancyAlreadyClosedException`).
- **Otorisasi**: Memerlukan izin `vacancies.close`.

#### 5.1.6 `ArchiveJobVacancyUseCase`
- **Tujuan**: Mengarsipkan lowongan yang telah ditutup (`CLOSED` $\to$ `ARCHIVED`).
- **Otorisasi**: Memerlukan izin `vacancies.archive`.

#### 5.1.7 `ManageDepartmentUseCase`
- **Tujuan**: Membuat, mengedit, atau menonaktifkan data master departemen perusahaan.
- **Otorisasi**: Memerlukan izin `departments.manage`.

### 5.2 Query Use Cases

#### 5.2.1 `ListPublicVacanciesUseCase`
- **Tujuan**: Mengambil daftar lowongan kerja aktif untuk Career Page publik.
- **Kriteria Tampil**: Status `PUBLISHED`, `publishedAt <= now`, dan waktu sekarang secara eksklusif sebelum deadline: $\text{now} < \text{applicationDeadlineAt}$.
- **Otorisasi**: Akses publik tanpa autentikasi.

#### 5.2.2 `GetPublicVacancyDetailUseCase`
- **Tujuan**: Mengambil rincian lowongan kerja publik berdasarkan parameter `slug`.
- **Evaluasi Domain**: Menilai apakah lowongan masih terbuka (`isOpenForApplication(now)`).
- **Otorisasi**: Akses publik tanpa autentikasi.

#### 5.2.3 `ListInternalVacanciesUseCase` & `GetInternalVacancyDetailUseCase`
- **Tujuan**: Menampilkan seluruh lowongan kerja internal (termasuk status DRAFT, CLOSED, ARCHIVED) beserta metrik jumlah pelamar per tahapan seleksi.
- **Otorisasi**: Memerlukan izin `vacancies.read`.

---

## 6. Modul 5: Application Management

Modul ini mengelola penerimaan berkas lamaran publik, protokol idempotensi mandiri, penegakan re-aplikasi, dan penugasan recruiter penanggung jawab.

### 6.1 Command Use Cases

#### 6.1.1 `SubmitPublicApplicationUseCase`
- **Tujuan**: Menerima pengajuan lamaran publik secara atomik, aman, dan kebal pengiriman ganda (*idempotent*).
- **Input Command**:
  ```typescript
  interface SubmitPublicApplicationCommand {
    idempotencyKey: string;
    vacancyId: string;
    candidateName: string;
    candidateEmailRaw: string;
    candidatePhone: string | null;
    coverLetter: string | null;
    privacyConsent: boolean;
    privacyPolicyVersion: string;
    fileContent: Uint8Array;
    originalFilename: string;
    mimeType: string;
    sizeBytes: number;
    requestTimestamp: Date;
  }
  ```
- **Output Result**:
  ```typescript
  interface SubmitPublicApplicationResult {
    applicationId: string;
    applicationNumber: string;
    status: string;
    candidateId: string;
    appliedAt: Date;
    isReplayed: boolean;
  }
  ```
- **Validasi Application-Level**:
  - `idempotencyKey`: Non-empty string (header `Idempotency-Key` wajib).
  - `candidateName`: String 2–255 karakter non-empty.
  - `candidateEmailRaw`: Format email standar RFC 5322.
  - `privacyConsent`: Wajib `true` (GDPR/UU PDP compliance).
  - Berkas CV: Ukuran $\le 5\text{MB}$ ($5 \times 1024 \times 1024$ bytes), MIME type `application/pdf` atau `application/vnd.openxmlformats-officedocument.wordprocessingml.document`.
- **Domain Objects & Policies yang Digunakan**:
  - `EmailAddress` VO: Normalisasi email (`trim().toLowerCase()`).
  - `CandidateIdentity` VO: Validasi identitas pelamar.
  - `JobVacancy` Entity: Validasi status `PUBLISHED` dan deadline eksklusif (`now < applicationDeadlineAt`).
  - `ApplicationReapplicationPolicy`: Evaluasi kelayakan pengajuan ulang lamaran.
  - `ApplicationNumber` VO: Validasi nomor lamaran kanonik `APP-YYYYMMDD-XXXXX`.
  - `JobApplication` Entity: Pembuatan entitas lamaran dan histori awal `SUBMITTED`.
- **Protokol Transaksi & Idempotensi Lengkap**:
  1. **Pre-Transaction Phase**:
     - Hitung SHA-256 byte berkas CV.
     - Bentuk canonical payload sesuai RFC 8785 dan hitung `request_hash`.
     - Tulis file CV ke direktori karantina privat: `${FILE_STORAGE_ROOT}/quarantine/{uuid}.pdf`.
  2. **Database Transaction Phase**:
     - Klaim atomik ke `idempotency_records` dengan status `PROCESSING`.
     - Ambil PostgreSQL transaction advisory lock: `pg_advisory_xact_lock(hashtext(normalized_email), hashtext(vacancyId))`.
     - Kunci baris lowongan dengan shared lock: `SELECT id, status, published_at, closing_at FROM job_vacancies WHERE id = $1 FOR SHARE`.
     - Cari atau buat `candidate_profiles` berdasarkan normalized email (`userId = null` untuk Guest Candidate MVP).
     - Evaluasi riwayat lamaran kandidat pada lowongan tersebut:
       - Tidak ada lamaran sebelumnya $\to$ Lolos.
       - Lamaran terakhir `REJECTED` $\to$ Lolos re-aplikasi.
       - Lamaran berstatus aktif (`SUBMITTED`, `SCREENING`, `SHORTLISTED`, `INTERVIEW`, `OFFER`) $\to$ Tolak `ApplicationAlreadyActiveException` (HTTP 409 Conflict).
       - Lamaran terakhir `WITHDRAWN` atau `HIRED` $\to$ Tolak permanen `ApplicationCannotBeReappliedException` (HTTP 422 Unprocessable Entity).
     - Generate nomor lamaran kanonik `APP-YYYYMMDD-XXXXX` menggunakan cryptographically secure random generator 5 karakter uppercase alphanumeric.
     - Simpan record `job_applications`.
     - Simpan record `candidate_documents` (`scan_status = 'PENDING'`, storage key karantina).
     - Simpan record `application_stage_histories` (`to_status = 'SUBMITTED'`).
     - Update `idempotency_records` menjadi `COMPLETED` dengan response body minimal.
     - Tulis outbox event ke `email_outbox` untuk notifikasi email pelamar.
  3. **Post-Transaction Compensation Phase**:
     - Jika transaksi rollback, hapus file karantina secara aman.
- **Otorisasi**: Akses publik tanpa login.
- **Error Handling (Presentation Layer Mapping)**:
  - `IdempotencyPayloadConflictException` $\to$ HTTP 409 Conflict.
  - `VacancyNotOpenForApplicationException` $\to$ HTTP 400 Bad Request.
  - `ApplicationAlreadyActiveException` $\to$ HTTP 409 Conflict.
  - `ApplicationCannotBeReappliedException` (`WITHDRAWN` / `HIRED`) $\to$ HTTP 422 Unprocessable Entity.

#### 6.1.2 `AssignApplicationRecruiterUseCase`
- **Tujuan**: Menugaskan staf Recruiter tertentu sebagai penanggung jawab penanganan berkas lamaran.
- **Otorisasi**: Memerlukan izin `applications.assign_recruiter` (HR Manager atau Lead Recruiter).

### 6.2 Query Use Cases
- `GetApplicationDetailUseCase(applicationId)`: Mengambil berkas lengkap lamaran, profil pelamar, CV metadata, dan riwayat wawancara. Memerlukan `applications.read`.
- `ListApplicationsUseCase(filter: ApplicationFilterDTO)`: Menampilkan daftar lamaran dengan filter status, lowongan, tanggal, dan pagination. Memerlukan `applications.read`.
- `GetApplicationStageHistoryUseCase(applicationId)`: Menampilkan riwayat transisi status seleksi append-only. Memerlukan `applications.read`.

---

## 7. Modul 6: Recruitment Process

Modul ini mengatur alur transisi tahapan seleksi kandidat dari `SUBMITTED` hingga status keputusan akhir (`HIRED` atau `REJECTED`).

### 7.1 Command Use Cases

#### 7.1.1 `TransitionApplicationStageUseCase`
- **Tujuan**: Mengubah tahapan seleksi lamaran pelamar dan mencatat riwayat perubahan status secara permanen ke buku besar histori (*stage history*).
- **Input Command**:
  ```typescript
  interface TransitionApplicationStageCommand {
    /**
     * ActorContext dibentuk oleh trusted backend authentication & authorization layer
     * (JANGAN PERNAH menerima actorId atau actorRoles dari request body klien).
     */
    actor: ActorContext;
    applicationId: string;
    targetStatus: string;
    reason: string | null;
  }
  ```
- **Output Result**:
  ```typescript
  interface TransitionApplicationStageResult {
    applicationId: string;
    previousStatus: string;
    currentStatus: string;
    changedAt: Date;
  }
  ```
- **Validasi Application-Level**: `applicationId` UUID valid, `targetStatus` merupakan status kanonik valid.
- **Domain Objects & Policies yang Digunakan**:
  - `ApplicationStageTransitionPolicy`:
    - Validasi state machine linier non-lompat:
      $$\text{SUBMITTED} \longrightarrow \text{SCREENING} \longrightarrow \text{SHORTLISTED} \longrightarrow \text{INTERVIEW} \longrightarrow \text{OFFER} \longrightarrow \text{HIRED}$$
    - Pembatasan Status Terminal: Lamaran berstatus `REJECTED`, `WITHDRAWN`, atau `HIRED` **dilarang keras dipindahkan kembali** ke tahapan aktif manapun (`ApplicationTerminalStatusException` $\to$ HTTP 400 Bad Request).
    - **Penegakan Wewenang (Strict Separation of Duties — SOX Compliance)**:
      - Transisi ke `OFFER` dan `HIRED` **hanya boleh dieksekusi oleh HR Manager**.
      - **Super Admin DILARANG KERAS secara operasional** melakukan transisi ke `OFFER` atau `HIRED` (`StageTransitionUnauthorizedException` $\to$ HTTP 403 Forbidden).
      - **Recruiter** dibatasi wewenangnya maksimal hingga tahap `INTERVIEW`.
      - **Interviewer** dilarang keras mengubah tahapan seleksi (`StageTransitionUnauthorizedException`).
      - **Custom Roles** tidak dapat melewati batasan `ApplicationStageTransitionPolicy`.
  - `JobApplication` Entity: Metode `.transitionStage(targetStatus, actorId, reason)`.
  - `ApplicationStageHistory` Entity: Membuat snapshot riwayat append-only.
- **Repository Ports**:
  - `IJobApplicationRepository.findByIdForUpdate(applicationId)`
  - `IJobApplicationRepository.updateStatus(applicationId, targetStatus, changedAt)`
  - `IApplicationStageHistoryRepository.append(stageHistory)`
  - `IBusinessAuditLogger.log(event)` (`APPLICATION_STAGE_CHANGED`)
- **Transaction Boundary**: Single interactive transaction (row lock pada `job_applications` + update status + insert immutable record ke `application_stage_histories` + audit log).
- **Otorisasi**: Memerlukan izin `applications.update_stage`.
- **Error Handling**:
  - `StageTransitionUnauthorizedException` $\to$ HTTP 403 Forbidden.
  - `InvalidApplicationStageTransitionException` $\to$ HTTP 400 Bad Request.
  - `ApplicationTerminalStatusException` $\to$ HTTP 400 Bad Request.

#### 7.1.2 `RejectApplicationUseCase`
- **Tujuan**: Menolak lamaran kandidat dari tahapan aktif manapun dan menetapkan alasan penolakan.
- **Invariants**: Status berubah menjadi `REJECTED` (status terminal). Alasan penolakan dicatat pada `job_applications.rejection_reason` dan `application_stage_histories`.
- **Otorisasi**: Memerlukan izin `applications.reject` (HR Manager atau Recruiter).

#### 7.1.3 `WithdrawApplicationUseCase`
- **Tujuan**: Menandai lamaran sebagai dibatalkan/mengundurkan diri atas konfirmasi dari pelamar.
- **Invariants**: Status berubah menjadi `WITHDRAWN` (status terminal). Pelamar yang berstatus `WITHDRAWN` diblokir permanen dari melamar kembali ke lowongan yang sama.

### 7.2 Query Use Cases
- `GetRecruitmentPipelineSummaryUseCase(vacancyId)`: Mengembalikan ringkasan statistik jumlah kandidat pada setiap tahap funnel rekrutmen. Memerlukan `applications.read`.
- `ListPipelineApplicationsUseCase(vacancyId, stage)`: Mengambil daftar kartu kandidat pada tahap Kanban board tertentu. Memerlukan `applications.read`.

---

## 8. Modul 7: Interview & Evaluation

Modul ini mengelola penjadwalan sesi wawancara multi-panelis, pencatatan evaluasi hasil wawancara yang terkunci (*locked feedback*), tiket klarifikasi revisi dari HR Manager, dan buku besar revisi evaluasi append-only.

### 8.1 Command Use Cases

#### 8.1.1 `ScheduleInterviewUseCase`
- **Tujuan**: Menjadwalkan sesi wawancara baru untuk lamaran yang telah berada pada tahap `INTERVIEW` dan menugaskan satu atau beberapa staf internal sebagai panelis interviewer.
- **Input Command**:
  ```typescript
  interface ScheduleInterviewCommand {
    actor: ActorContext;
    applicationId: string;
    title: string;
    round: number;
    startsAt: Date;
    endsAt: Date;
    locationOrUrl: string | null;
    notes: string | null;
    interviewerIds: string[]; // Target panelis yang dipilih untuk ditugaskan
  }
  ```
- **Domain Objects & Policies**:
  - `Interview` Entity (status `SCHEDULED`).
  - `InterviewPanelist` Entity: Validasi minimal satu interviewer ditugaskan (`InterviewPanelistRequiredException`).
  - Verifikasi jadwal bentrok panelis dan pelamar.
- **Transaction Boundary**: Single transaction (insert ke `interviews` + insert ke tabel `interview_assignments` dengan unique constraint `(interview_id, interviewer_id)` + `business_audit_logs` + email outbox ke panelist).
- **Aturan & Locking Perubahan `interview_assignments`**:
  - Seluruh panelis wajib ditugaskan sebelum feedback dikirim.
  - Seluruh operasi perubahan `interview_assignments` (termasuk penambahan/penghapusan panelis via `UpdateInterviewAssignmentsUseCase` atau penjadwalan ulang) **WAJIB mengunci baris induk `interviews` menggunakan `SELECT ... FOR UPDATE`** (lock yang sama dengan `SubmitInterviewFeedbackUseCase` dan `CompleteInterviewUseCase`) di dalam satu transaksi atomik.
  - Apabila sudah terdapat minimal satu feedback masuk pada `interview_feedback` untuk sesi tersebut, **perubahan assignment ditolak secara mutlak**.
  - Setiap perubahan assignment wajib dicatat ke `business_audit_logs`.
- **Otorisasi**: Memerlukan izin `interviews.schedule`.

#### 8.1.2 `RescheduleInterviewUseCase` & `CancelInterviewUseCase`
- **Tujuan**: Mengubah jadwal wawancara atau membatalkan sesi wawancara yang telah terjadwal.
- **Invariants & Metadata Pembatalan**: Pembatalan (`CANCELLED`) mewajibkan alasan pembatalan resmi (`cancellation_reason`) yang non-empty. Kolom `cancelled_at`, `cancelled_by_id`, dan `cancellation_reason` **HANYA** diisi saat status berubah menjadi `CANCELLED`. Sesi yang dibatalkan dilarang diselesaikan (`InterviewAlreadyCancelledException`).
- **Otorisasi**: Memerlukan izin `interviews.reschedule` / `interviews.cancel`.

#### 8.1.3 `CompleteInterviewUseCase`
- **Tujuan**: Menutup sesi wawancara menjadi `COMPLETED`.
- **Domain Policy & Concurrency Lock**:
  - **Consistent Locking**: Mengunci baris induk `interviews` (`SELECT ... FROM interviews WHERE id = $1 FOR UPDATE`) sebelum membaca `interview_assignments` dan `interview_feedback` guna mencegah race condition apabila panelis terakhir mengirim feedback bersamaan dengan proses completion.
  - `InterviewCompletionPolicy`: Menegakkan aturan invariant **`after_feedback`**. Sesi wawancara **HANYA DAPAT DITUTUP** apabila **SELURUH interviewer pada `interview_assignments` telah berhasil mengirimkan evaluasi/feedback**.
  - Jika terdapat panelis yang belum mengirim evaluasi, use case melempar `InterviewCannotBeCompletedException` (HTTP 400 Bad Request).
- **Otorisasi**: Memerlukan izin `interviews.schedule` (HR Manager atau Recruiter).

#### 8.1.4 `SubmitInterviewFeedbackUseCase`
- **Tujuan**: Menerima pengisian lembar evaluasi awal dari interviewer yang ditugaskan.
- **Input Command**:
  ```typescript
  interface SubmitInterviewFeedbackCommand {
    actor: ActorContext;
    interviewId: string;
    score: number;
    recommendation: string;
    strengths: string | null;
    weaknesses: string | null;
    comments: string | null;
  }
  ```
- **Domain Objects & Invariants**:
  - `FeedbackScore` VO: Validasi integer 1–5 (tanpa threshold kelulusan prematur $\ge 3$).
  - `FeedbackRecommendation` VO: Validasi kanonik (`STRONG_YES`, `YES`, `HOLD`, `NO`, `STRONG_NO`).
  - `InterviewFeedback` Entity:
    - **Kunci Submission**: Feedback langsung dikunci saat dikirim (`submitted_at = NOW()`).
    - Mutasi langsung di tempat (*direct update*) diblokir permanen (`FeedbackAlreadySubmittedException`).
    - Lembar awal dicatat sebagai Versi 1.
- **Transaction Boundary & Consistent Locking**: Single transaction dengan penguncian baris induk `interviews` (`SELECT ... FOR UPDATE`) secara konsisten agar serial terhadap `CompleteInterviewUseCase` + verifikasi keanggotaan pada `interview_assignments` + insert ke `interview_feedback` + audit log.
- **Otorisasi**: Memerlukan izin `interviews.submit_feedback`. Panelis (`actor.userId`) wajib terdaftar pada `interview_assignments` untuk sesi wawancara tersebut.

#### 8.1.5 `ReviseInterviewFeedbackUseCase`
- **Tujuan**: Memungkinkan interviewer yang menulis evaluasi untuk mengajukan revisi terhadap skor atau catatan evaluasinya melalui buku besar revisi append-only.
- **Input Command**:
  ```typescript
  interface ReviseInterviewFeedbackCommand {
    actor: ActorContext;
    feedbackId: string;
    score: number;
    recommendation: string;
    strengths: string | null;
    weaknesses: string | null;
    comments: string | null;
    revisionReason: string;
  }
  ```
- **Invariants & Aturan Bisnis**:
  - **Author-Only**: Revisi hanya boleh diajukan oleh interviewer pembuat aslinya (`actor.userId === feedback.interviewerId`). HR Manager maupun Recruiter dilarang mengubah skor atas nama panelis (`FeedbackRevisionNotAllowedException` $\to$ HTTP 403 Forbidden).
  - **Serialisasi Alokasi Versi**:
    1. Kunci baris induk: `SELECT id, interviewer_id FROM interview_feedback WHERE id = $1 FOR UPDATE`.
    2. Hitung versi berikutnya secara serial: `SELECT COALESCE(MAX(version), 1) + 1 AS next_version FROM interview_feedback_revisions WHERE feedback_id = $1`.
    3. Simpan record revisi baru ($v2, v3, \dots$).
    4. Mutasi seluruh open request tiket klarifikasi pada feedback tersebut menjadi `RESPONDED` secara atomik.
  - **Non-Approval Workflow**: Revisi langsung aktif seketika sebagai evaluasi terkini tanpa approval gate.
- **Transaction Boundary**: Single interactive transaction di bawah exclusive lock feedback induk.
- **Otorisasi**: Memerlukan izin `interviews.revise_feedback`.

#### 8.1.6 `RequestFeedbackRevisionUseCase`
- **Tujuan**: Memungkinkan HR Manager menerbitkan tiket permintaan klarifikasi/revisi formal kepada interviewer terkait tanpa mengubah skor secara sepihak.
- **Input Command**:
  ```typescript
  interface RequestFeedbackRevisionCommand {
    actor: ActorContext; // HR Manager dari trusted auth context
    feedbackId: string;
    requestReason: string;
  }
  ```
- **Invariants**:
  - `actor` diverifikasi memiliki wewenang HR Manager melalui trusted backend authorization layer.
  - Tiket diterbitkan dengan status awal `REQUESTED`.
  - Non-approval workflow: murni tiket komunikasi formal.
- **Otorisasi**: Memerlukan izin `interviews.read_feedback` dan role HR Manager.

### 8.2 Query Use Cases
- `ListInterviewsUseCase(filter)`: Menampilkan daftar jadwal wawancara. Memerlukan `interviews.read`.
- `GetInterviewDetailUseCase(interviewId)`: Mengambil detail sesi wawancara beserta daftar panelis dan status kelengkapan evaluasi.
- `GetInterviewFeedbackUseCase(interviewId)`: Mengambil evaluasi wawancara. Interviewer non-HR hanya dapat melihat evaluasinya sendiri, sedangkan HR Manager dapat melihat evaluasi seluruh panelis.
- `ListFeedbackRevisionRequestsUseCase(feedbackId)`: Menampilkan riwayat tiket klarifikasi revisi.

---

## 9. Matriks Penanganan dan Pemetaan Error (Error Mapping Strategy)

Seluruh use case mengimplementasikan strategi penanganan exception yang konsisten: Domain Exceptions dipetakan secara terpusat menjadi Application Error Results yang selanjutnya diterjemahkan oleh Presentation Exception Filters ke kode status HTTP resmi:

| Kategori Exception Domain | Domain Exception Class | Kode Error Domain | HTTP Status Code | Deskripsi Respons Klien |
|---|---|---|:---:|---|
| **Authentication & Session** | `InvalidCredentialsException`<br>`SessionExpiredException`<br>`SessionRevokedException` | `INVALID_CREDENTIALS`<br>`SESSION_EXPIRED`<br>`SESSION_REVOKED` | **401 Unauthorized** | Kredensial tidak valid atau sesi login telah kedaluwarsa/dicabut. |
| **Token Reuse Incident** | `TokenReuseDetectedException` | `TOKEN_REUSE_DETECTED` | **401 Unauthorized** | Refresh token lama terdeteksi digunakan ulang; seluruh sesi keluarga dicabut. |
| **User Eligibility** | `UserSuspendedException`<br>`UserDeactivatedException`<br>`UserPendingVerificationException` | `ACCOUNT_SUSPENDED`<br>`ACCOUNT_DEACTIVATED`<br>`ACCOUNT_PENDING_VERIFICATION` | **403 Forbidden** | Akun pengguna staf tidak memenuhi syarat aktif untuk bertransaksi. |
| **RBAC Authorization** | `PermissionDeniedException`<br>`CannotAssignSuperAdminException`<br>`RoleAssignmentUnauthorizedException` | `PERMISSION_DENIED`<br>`CANNOT_ASSIGN_SUPER_ADMIN`<br>`ROLE_ASSIGNMENT_UNAUTHORIZED` | **403 Forbidden** | Akun staf tidak memiliki izin kanonik atau wewenang hirarkis yang dipersyaratkan. |
| **Strict SoD Pipeline** | `StageTransitionUnauthorizedException` | `STAGE_TRANSITION_UNAUTHORIZED` | **403 Forbidden** | Penolakan wewenang: `OFFER` dan `HIRED` wewenang eksklusif HR Manager. |
| **Validation & Format** | `InvalidEmailException`<br>`InvalidApplicationNumberException`<br>`InvalidFeedbackScoreException` | `INVALID_EMAIL`<br>`INVALID_APP_NUMBER`<br>`INVALID_FEEDBACK_SCORE` | **400 Bad Request** | Format data input melanggar invariant dasar value object. |
| **State Machine Violation** | `InvalidVacancyTransitionException`<br>`InvalidApplicationStageTransitionException`<br>`ApplicationTerminalStatusException` | `INVALID_VACANCY_TRANSITION`<br>`INVALID_STAGE_TRANSITION`<br>`APPLICATION_TERMINAL_STATUS` | **400 Bad Request** | Percobaan transisi status melanggar aturan state machine domain. |
| **Vacancy Deadline** | `VacancyAlreadyClosedException`<br>`VacancyNotOpenForApplicationException` | `VACANCY_ALREADY_CLOSED`<br>`VACANCY_NOT_OPEN` | **400 Bad Request** | Lowongan telah ditutup atau melewati batas waktu pendaftaran eksklusif. |
| **Interview Rule** | `InterviewCannotBeCompletedException`<br>`InterviewPanelistRequiredException` | `INTERVIEW_FEEDBACK_INCOMPLETE`<br>`PANELIST_REQUIRED` | **400 Bad Request** | Sesi wawancara belum melengkapi feedback dari seluruh panelis (`after_feedback`). |
| **Feedback Immutability** | `FeedbackAlreadySubmittedException`<br>`FeedbackRevisionNotAllowedException` | `FEEDBACK_ALREADY_SUBMITTED`<br>`FEEDBACK_REVISION_NOT_ALLOWED` | **403 Forbidden** | Feedback terkunci dilarang di-update langsung; revisi hanya oleh pembuat aslinya. |
| **Re-application Active Block** | `ApplicationAlreadyActiveException` | `APPLICATION_ALREADY_ACTIVE` | **409 Conflict** | Kandidat masih memiliki lamaran aktif pada lowongan yang sama. |
| **Re-application Terminal Block** | `ApplicationCannotBeReappliedException` | `CANNOT_REAPPLY` | **422 Unprocessable Entity** | Lamaran sebelumnya berstatus akhir `WITHDRAWN` atau `HIRED` yang dilarang reapply secara permanen. |
| **Idempotency Conflict** | `IdempotencyPayloadConflictException` | `IDEMPOTENCY_KEY_PAYLOAD_MISMATCH` | **409 Conflict** | Idempotency-Key sama digunakan kembali dengan payload request yang berbeda. |
| **Entity Not Found** | `EntityNotFoundException` (User, Vacancy, Application, etc.) | `RESOURCE_NOT_FOUND` | **404 Not Found** | Sumber daya yang diminta tidak ditemukan di sistem. |
