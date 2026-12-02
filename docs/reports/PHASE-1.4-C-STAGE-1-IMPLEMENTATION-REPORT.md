# Phase 1.4-C Stage 1 Implementation Report — Core Ports & Infrastructure Foundation

**Project:** Recruitment Management System (RMS)  
**Repository:** `mso-rektrutmen`  
**Phase:** 1.4-C / Stage 1 — Core Ports & Infrastructure Foundation  
**Tanggal:** 17 November 2026  
**Implementer:** Senior Software Architect, Clean Architecture Specialist  
**Status:** **COMPLETED — WAITING FOR PROJECT OWNER REVIEW**  

---

## 1. Executive Summary

Tahap 1 dari Phase 1.4-C (**Core Ports & Infrastructure Foundation**) telah selesai diimplementasikan sesuai dengan spesifikasi final Phase 1.4-B. Pekerjaan berfokus secara eksklusif pada pendefinisian abstraksi dan kontrak antarmuka (ports) murni pada Application Layer (`apps/api/src/application/ports/`) tanpa menyertakan implementasi konkret Prisma, NestJS, maupun use case interactor.

Seluruh kontrak port telah diverifikasi menggunakan TypeScript Compiler API (AST) untuk memastikan nol ketergantungan pada `@prisma/client`, `@nestjs/*`, `Infrastructure`, `Presentation`, Node.js built-ins, tipe `Buffer`, maupun *circular dependencies*.

---

## 2. Files Created

Sebanyak **24 file** baru dibuat di dalam direktori `apps/api/src/application/ports/` dan `apps/api/test/application/`:

### A. Common Ports (`apps/api/src/application/ports/common/`)
1. `apps/api/src/application/ports/common/unit-of-work.port.ts` — `ITransactionContext`, `IUnitOfWork`
2. `apps/api/src/application/ports/common/actor-context.port.ts` — `ActorContext`
3. `apps/api/src/application/ports/common/pagination.types.ts` — `PaginationParams`, `PaginatedResult<T>`
4. `apps/api/src/application/ports/common/application.exception.ts` — `ApplicationException` beserta subclass (`EntityNotFoundException`, `InvalidCredentialsException`, `TokenReuseDetectedException`, `IdempotencyPayloadConflictException`, `IdempotencyLockTimeoutException`, `DocumentNotAccessibleException`, `DuplicateResourceException`)
5. `apps/api/src/application/ports/common/index.ts` — Barrel export

### B. Repository Ports (`apps/api/src/application/ports/repositories/`)
6. `apps/api/src/application/ports/repositories/identity-access.repositories.ts` — `IUserRepository`, `IUserSessionRepository`, `IPasswordResetTokenRepository`
7. `apps/api/src/application/ports/repositories/access-management.repositories.ts` — `IRoleRepository`, `IPermissionRepository`, `IMenuRepository`
8. `apps/api/src/application/ports/repositories/candidate.repositories.ts` — `ICandidateRepository`, `ICandidateDocumentRepository`
9. `apps/api/src/application/ports/repositories/vacancy.repositories.ts` — `IJobVacancyRepository`, `IDepartmentRepository`
10. `apps/api/src/application/ports/repositories/application.repositories.ts` — `IJobApplicationRepository`, `IApplicationStageHistoryRepository`
11. `apps/api/src/application/ports/repositories/interview-evaluation.repositories.ts` — `IInterviewRepository`, `IInterviewFeedbackRepository`, `IInterviewFeedbackRevisionRepository`, `IFeedbackRevisionRequestRepository`
12. `apps/api/src/application/ports/repositories/cross-cutting.repositories.ts` — `IIdempotencyRepository`, `IBusinessAuditLogRepository`, `ISecurityEventLogRepository`, `IEmailOutboxRepository`
13. `apps/api/src/application/ports/repositories/index.ts` — Barrel export

### C. Service Ports (`apps/api/src/application/ports/services/`)
14. `apps/api/src/application/ports/services/token.service.port.ts` — `ITokenService`, `AccessTokenClaims`, `AccessTokenResult`, `GeneratedOpaqueToken`
15. `apps/api/src/application/ports/services/password-hasher.port.ts` — `IPasswordHasher`
16. `apps/api/src/application/ports/services/file-storage.port.ts` — `IFileStoragePort` (berbasis `Uint8Array`)
17. `apps/api/src/application/ports/services/mailer.service.port.ts` — `IMailerService`, `SendEmailInput`
18. `apps/api/src/application/ports/services/antivirus-scanner.port.ts` — `IAntivirusScannerPort`, `AntivirusScanOutcome`
19. `apps/api/src/application/ports/services/clock.port.ts` — `IClockPort`
20. `apps/api/src/application/ports/services/application-number-generator.port.ts` — `IApplicationNumberGenerator`
21. `apps/api/src/application/ports/services/request-fingerprint.port.ts` — `IRequestFingerprintService`, `FileDigestInput`
22. `apps/api/src/application/ports/services/index.ts` — Barrel export

### D. Top-Level Port Barrel & Tests
23. `apps/api/src/application/ports/index.ts` — Top-level barrel export
24. `apps/api/test/application/core-ports.test.ts` — Automated AST dependency audit, circular dependency check, `Buffer` absence verification, `ApplicationException` tests, dan `FakeUnitOfWork` abstraction tests

> **Penyesuaian Struktur Konvensi**: Struktur `apps/api/src/application/ports/{common,repositories,services}` mengikuti persis rancangan pada `docs/PHASE-1.4-B-DESIGN.md` Bagian 7 Tahap 1 tanpa mengubah struktur modul domain yang sudah ada (`apps/api/src/modules/*/domain/`).

---

## 3. Files Modified (Revision Directive)

Pada putaran revisi berdasarkan tinjauan Project Owner, dilakukan pembaruan terarah pada:
1. [`apps/api/test/application/core-ports.test.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/test/application/core-ports.test.ts):
   - **Perbaikan `FakeUnitOfWork`**: Menggunakan `stagingStore` terisolasi selama transaksi berlangsung. Saat commit, seluruh isi `stagingStore` diterapkan secara atomik ke `committedStore`; saat rollback, `stagingStore` dibuang dan `committedStore` tetap utuh seperti sebelum transaksi. Ditambahkan assertion yang membuktikan perubahan data tersimpan setelah commit dan tidak tersimpan saat rollback.
   - **Perluasan AST Dependency Audit**: Memeriksa secara eksplisit konstruksi `ImportDeclaration`, `ExportDeclaration`, `ImportTypeNode`, `ImportEqualsDeclaration`, dynamic `import()` melalui `CallExpression`, `require()` melalui `CallExpression`, serta tipe `Buffer` Node.js terhadap Prisma, NestJS, database drivers (`pg`, `typeorm`, `knex`, `mysql`, `mysql2`, `sqlite3`, `mongodb`, `mongoose`), Node.js built-ins, Infrastructure, dan Presentation.
   - **File Completeness Audit**: Mengganti pengecekan jumlah minimum dengan daftar eksplisit seluruh 23 file port wajib (`EXPECTED_PORT_FILES`) sehingga file yang hilang langsung menggagalkan test.
2. [`docs/reports/PHASE-1.4-C-STAGE-1-IMPLEMENTATION-REPORT.md`](file:///d:/laragon/www/mso-rektrutmen/docs/reports/PHASE-1.4-C-STAGE-1-IMPLEMENTATION-REPORT.md): Pembaruan hasil audit AST, penjelasan revisi `FakeUnitOfWork`, dan bukti eksekusi pengujian terbaru.

*(Catatan: Tidak ada perubahan pada kontrak repository ports, service ports, Domain Layer, Prisma schema, atau database.)*

---

## 4. Repository Ports Mapping

Seluruh 20 Repository & Cross-Cutting Ports dari `docs/application-layer/REPOSITORY-PORTS.md` telah diimplementasikan sesuai kontrak:

| No | Interface Port | File Lokasi | Metode Utama & Parameter Transaksi |
|:--:|---|---|---|
| 1 | `IUserRepository` | `identity-access.repositories.ts` | `findById`, `findByEmail`, `findByUsername`, `save`, `updateLastLogin`, `findPaginated` |
| 2 | `IUserSessionRepository` | `identity-access.repositories.ts` | `create`, `findById`, `findByTokenHash`, `findByTokenHashForUpdate(tx)`, `update`, `revokeSession`, `revokeTokenFamily`, `revokeAllUserSessions`, `deleteExpiredSessions` |
| 3 | `IPasswordResetTokenRepository` | `identity-access.repositories.ts` | `create`, `findByTokenHash`, `markAsUsed`, `deleteExpiredTokens` |
| 4 | `IRoleRepository` | `access-management.repositories.ts` | `findById`, `findBySlug`, `findAll`, `findActiveRolesByUserId`, `save`, `delete`, `assignUserRoles` |
| 5 | `IPermissionRepository` | `access-management.repositories.ts` | `findById`, `findByKey`, `findAll`, `findByRoleIds` |
| 6 | `IMenuRepository` | `access-management.repositories.ts` | `findAllActive`, `findAccessibleMenus`, `saveHierarchy` |
| 7 | `ICandidateRepository` | `candidate.repositories.ts` | `findById`, `findByEmail`, `findOrCreateByEmail(tx)`, `updateEmail`, `save`, `findPaginated` |
| 8 | `ICandidateDocumentRepository` | `candidate.repositories.ts` | `create`, `findById`, `findByApplicationId`, `claimPendingScanJobs(tx)`, `updateScanResult`, `requeueFailedScan` |
| 9 | `IJobVacancyRepository` | `vacancy.repositories.ts` | `findById`, `findBySlug`, `findByIdForUpdate(tx)`, `findByIdForShare(tx)`, `save`, `updateStatus`, `findPublicOpenVacancies`, `findInternalVacancies` |
| 10 | `IDepartmentRepository` | `vacancy.repositories.ts` | `findById`, `findByCode`, `findAll`, `save` |
| 11 | `IJobApplicationRepository` | `application.repositories.ts` | `findById`, `findByApplicationNumber`, `findByIdForUpdate(tx)`, `findLatestByCandidateAndVacancy(tx)`, `save`, `updateStatus`, `assignRecruiter`, `findPaginated` |
| 12 | `IApplicationStageHistoryRepository` | `application.repositories.ts` | `append(tx)`, `findByApplicationId` |
| 13 | `IInterviewRepository` | `interview-evaluation.repositories.ts` | `findById`, `findByIdForUpdate(tx)`, `save`, `updateStatus`, `findByApplicationId`, `findAssignedInterviews`, `addPanelists(tx)`, `removePanelist(tx)`, `getPanelistIds`, `hasAnyFeedback(tx)` |
| 14 | `IInterviewFeedbackRepository` | `interview-evaluation.repositories.ts` | `findById`, `findByInterviewAndInterviewer`, `findByInterviewId`, `findByIdForUpdate(tx)`, `create(tx)` |
| 15 | `IInterviewFeedbackRevisionRepository` | `interview-evaluation.repositories.ts` | `append(tx)`, `findByFeedbackId`, `getLatestVersionNumber(tx)` |
| 16 | `IFeedbackRevisionRequestRepository` | `interview-evaluation.repositories.ts` | `create`, `findById`, `findByFeedbackId`, `markOpenRequestsAsResponded(tx)` |
| 17 | `IIdempotencyRepository` | `cross-cutting.repositories.ts` | `claimAtomic(tx)`, `findByScopeAndKey`, `finalize(tx)`, `deleteExpiredRecords` |
| 18 | `IBusinessAuditLogRepository` | `cross-cutting.repositories.ts` | `append` |
| 19 | `ISecurityEventLogRepository` | `cross-cutting.repositories.ts` | `append` |
| 20 | `IEmailOutboxRepository` | `cross-cutting.repositories.ts` | `enqueue(tx)`, `claimPendingBatch(tx)`, `markAsSent`, `markAsFailed` |

---

## 5. Service Ports Mapping

Seluruh 8 Service Ports yang dibutuhkan oleh spesifikasi Phase 1.4-B telah dibuat:

| No | Interface Port | File Lokasi | Tanggung Jawab Abstraksi |
|:--:|---|---|---|
| 1 | `ITokenService` | `token.service.port.ts` | Pembuatan & verifikasi JWT RS256 (`sub`, `sid`, `token_use` saja), token acak CSPRNG, serta SHA-256 hashing. |
| 2 | `IPasswordHasher` | `password-hasher.port.ts` | Hashing dan verifikasi password staf (Argon2id di Infrastructure). |
| 3 | `IFileStoragePort` | `file-storage.port.ts` | Penyimpanan karantina, pemindahan ke `/clean/`, pembacaan, dan penghapusan berkas dengan `Uint8Array`. |
| 4 | `IMailerService` | `mailer.service.port.ts` | Abstraksi pengiriman email transaksional. |
| 5 | `IAntivirusScannerPort` | `antivirus-scanner.port.ts` | Pemindaian virus via ClamAV `clamd` (`CLEAN`, `INFECTED`, `SCANNER_ERROR`). |
| 6 | `IClockPort` | `clock.port.ts` | Abstraksi waktu deterministik untuk testabilitas domain dan use case. |
| 7 | `IApplicationNumberGenerator` | `application-number-generator.port.ts` | Generator cryptographically secure untuk `APP-YYYYMMDD-XXXXX`. |
| 8 | `IRequestFingerprintService` | `request-fingerprint.port.ts` | Penghitungan sidik jari request idempotensi via RFC 8785 JCS + SHA-256 (`Uint8Array`). |

---

## 6. Unit of Work Design

Abstraksi Unit of Work pada `apps/api/src/application/ports/common/unit-of-work.port.ts`:
- **`ITransactionContext`**: Antarmuka opaque (`readonly transactionId: string`) yang diteruskan ke metode penulisan repositori tanpa memaparkan tipe Prisma Client (`Prisma.TransactionClient`) ke Application Layer.
- **`IUnitOfWork`**:
  - `execute<T>(work: (tx: ITransactionContext) => Promise<T>): Promise<T>` — Membungkus serangkaian operasi repositori ke dalam satu batas transaksi atomik dengan rollback otomatis jika terjadi error.
  - `acquireAdvisoryLock(key1: number, key2: number, tx: ITransactionContext): Promise<void>` — Mendukung transaction-scoped advisory locking di PostgreSQL tanpa membocorkan SQL driver ke use cases.

---

## 7. Dependency & Completeness Audit (AST)

Pemeriksaan AST berbasis TypeScript Compiler API dijalankan oleh `apps/api/test/application/core-ports.test.ts` terhadap seluruh **23 file port wajib** di `apps/api/src/application/ports/`:
- **Cakupan Node AST**: `ImportDeclaration`, `ExportDeclaration`, `ImportTypeNode`, `ImportEqualsDeclaration`, dynamic `import()` (`CallExpression`), CommonJS `require()` (`CallExpression`), dan referensi tipe `Buffer`.
- **File Completeness**: 23 dari 23 file wajib terverifikasi ada (0 file hilang).
- **Prisma (`@prisma/client`, `@prisma/*`, `prisma`)**: **0 imports**
- **NestJS (`@nestjs/*`)**: **0 imports**
- **Database Drivers (`pg`, `typeorm`, `knex`, `mysql`, `sqlite3`, `mongodb`, `mongoose`)**: **0 imports**
- **Infrastructure / Presentation Layers**: **0 imports**
- **Node.js Built-ins (`fs`, `crypto`, `http`, `path`, dll.)**: **0 imports**
- **Tipe `Buffer` Node.js**: **0 usages** (100% menggunakan `Uint8Array`)
- **Circular Dependencies**: **0 cycles** (verified via DFS graph traversal)

---

## 8. Test Results

### A. Core Ports Foundation Tests (`core-ports.test.ts`)
```powershell
pnpm --filter @repo/api exec tsx --test test/application/core-ports.test.ts
```
**Hasil Aktual:**
```
▶ Application Layer Core Ports — Stage 1 Foundation Audit & Tests
  ✔ should contain every explicitly required Application Port file (File Completeness Audit) (1.01ms)
  ✔ should have ZERO forbidden imports across all AST dependency forms (including dynamic import, require, ImportTypeNode, ImportEquals) and ZERO Buffer usage (35.42ms)
  ✔ should have ZERO circular dependencies among Application Port files (10.76ms)
  ▶ ApplicationException Hierarchy (1 test passed)
  ▶ Unit of Work Abstraction (Fake Implementation with Staging & Commit/Rollback State)
    ✔ should commit staging state changes to committedStore and pass opaque ITransactionContext (1.75ms)
    ✔ should discard staging state on rollback and leave committedStore completely unchanged (0.65ms)
    ✔ should enforce ActorContext contract structure cleanly (0.10ms)
  ✔ Unit of Work Abstraction (Fake Implementation with Staging & Commit/Rollback State) (2.72ms)
ℹ tests 7
ℹ suites 3
ℹ pass 7
ℹ fail 0
ℹ duration_ms 1073.07ms
```

### B. Domain Layer & AST Purity Tests (`test/domain/*.test.ts`)
```powershell
pnpm --filter @repo/api exec tsx --test test/domain/*.test.ts
```
**Hasil Aktual:** **88 PASS / 0 FAIL across 33 suites** (durasi: 936.92 ms).

### C. Database Baseline Phase 1.2-C Tests
```powershell
pnpm --filter @repo/api test:db
```
**Hasil Aktual:** **28 PASS / 0 FAIL across 9 suites** (durasi: 5545.77 ms).

---

## 9. Typecheck, Lint, and Build Results

| Pemeriksaan | Perintah Eksekusi | Hasil Aktual | Status |
|---|---|---|:---:|
| **Monorepo Static Typecheck** | `pnpm typecheck` | `Scope: 7 of 8 workspace projects` (**CODE 0**, 5 proyek TS lolos `tsc --noEmit`) | ✅ Lolos |
| **Monorepo Lint** | `pnpm lint` | **CODE 0** (0 errors, 0 warnings di seluruh monorepo) | ✅ Lolos |
| **API Build** | `pnpm --filter @repo/api build` | `nest build` selesai tanpa error (**CODE 0**) | ✅ Lolos |

---

## 10. Database/Schema/Migration Integrity Confirmation

- `apps/api/prisma/schema.prisma`: **TIDAK DIUBAH**.
- File migrasi SQL dan `seed.ts`: **TIDAK DIUBAH**.
- Database PostgreSQL aktif: **TIDAK DI-RESET dan TIDAK DIMODIFIKASI** (terbukti 28/28 tests baseline Phase 1.2-C tetap lolos 100%).

---

## 11. Domain Layer Integrity Confirmation

- Seluruh 44 file Domain Layer Phase 1.4-A (`apps/api/src/common/domain/` dan `apps/api/src/modules/*/domain/`): **TIDAK DIUBAH**.
- Seluruh 88 pengujian Domain Layer & AST Purity: **TIDAK DIUBAH** dan tetap lolos 100%.

---

## 12. Dependencies Change Confirmation

- Tidak ada penambahan maupun pembaruan dependencies pada `package.json` di root maupun sub-project workspace manapun.

---

## 13. Git Status Confirmation

- Tidak ada perintah `git commit` maupun `git push` yang dijalankan.

---

## 14. Known Issues and Deferred Items

- **Known Issues**: Tidak ada.
- **Deferred Items (Sesuai Scope Tahap Berikutnya)**:
  - Implementasi konkret Use Cases (Stage 2–5).
  - Implementasi Prisma Unit of Work Adapter & Prisma Repositories (Infrastructure Layer).
  - Implementasi JWT RS256, Argon2id Hasher, Local Filesystem Storage, ClamAV `clamd` Adapter, dan Mailer Adapter.
  - Catatan: Karena TypeScript interfaces dihapus saat kompilasi, pengujian di atas memverifikasi integritas tipe kompilasi, aturan ketergantungan AST, serta perilaku runtime dari `ApplicationException` dan `FakeUnitOfWork`.

---

## 15. Acceptance Criteria Checklist

- [x] Seluruh port sesuai dokumen Phase 1.4-B.
- [x] Tidak ada kontrak yang menyimpang dari desain.
- [x] Tidak ada dependency violation (0 Prisma, 0 NestJS, 0 Node built-ins, 0 `Buffer`, 0 circular deps).
- [x] Unit of Work dan Transaction Context memiliki abstraksi yang konsisten.
- [x] Seluruh pengujian relevan berhasil (7/7 Core Ports tests, 88/88 Domain tests, 28/28 DB tests).
- [x] TypeScript typecheck berhasil (`CODE 0`).
- [x] ESLint berhasil (`CODE 0`).
- [x] Build API berhasil (`CODE 0`).
- [x] Tidak ada perubahan database/schema/migration/seed.
- [x] Tidak ada perubahan Domain Layer.
- [x] Tidak ada Git commit/push.

---

```
STAGE 1 COMPLETED — WAITING FOR PROJECT OWNER REVIEW
```
