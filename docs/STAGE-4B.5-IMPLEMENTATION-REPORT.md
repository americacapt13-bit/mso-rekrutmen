# Stage 4B.5 Implementation Report — Private Local Storage, Request Fingerprint & Application Number

**Project:** Recruitment Management System (RMS)  
**Repository:** `americacapt13-bit/mso-rekrutmen`  
**Branch:** `main`  
**Baseline Commit:** `732e01e101cc653db035aa00b83a3f0c68c9a258`  
**Previous Stage:** Stage 4B.4 — APPROVED & CLOSED  
**Current Stage:** Stage 4B.5 — Private Local Storage, Request Fingerprint & Application Number  
**Date:** 3 December 2026  
**Final Status:** **STAGE 4B.5 — IMPLEMENTATION COMPLETED — WAITING FOR INDEPENDENT REVIEW**

---

## 1. Executive Summary

Stage 4B.5 delivers the private local filesystem storage adapter, resume file validator (PDF signature + bounded ZIP/OOXML DOCX validation), SHA-256 file checksum utility, RFC 8785 (JCS) canonical request fingerprint service, cryptographic `MSO-YYMMDD-XXXXX` (WIB, UTC+7) application number generator, reconciled `ApplicationNumber` domain value object, Git exclusion rules, DI wiring, documentation amendments, and comprehensive automated tests.

Zero new external npm dependencies were added, zero database migrations were required, the development database `mso_recruitment.public` remained read-only and untouched, and all **254** automated tests across the three verification runs (`238` unit/domain/purity/port/application/DI/Stage-4B.5 + `10` Stage 4B.4 PostgreSQL + `6` Vacancy PostgreSQL) passed with `0` failures and `0` skipped.

---

## 2. Verified Git Baseline

- **Branch:** `main`
- **Verified HEAD:** `732e01e101cc653db035aa00b83a3f0c68c9a258`
- **Pre-Implementation Working Tree:** Clean (`git status --short` empty).

---

## 3. Source-of-Truth Reconciliation

Reconciled `ARCHITECTURE.md`, `DATABASE.md`, `SECURITY.md`, `RBAC.md`, `RMS-PROJECT-STATUS-AND-ROADMAP-AUDIT.md`, `STAGE-4B.1` through `STAGE-4B.4` reports, existing service ports (`file-storage.port.ts`, `request-fingerprint.port.ts`, `application-number-generator.port.ts`), `ApplicationNumber` VO, `PersistenceModule`, `.gitignore`, and `.env.example`.

Explicit Product Owner decisions (`PO-4B.5-01`, `PO-4B.5-02`, `PO-4B.5-03`) superseded the prior `APP-YYYYMMDD-XXXXX` UTC proposal and external-path default while preserving historical `APP-YYYYMMDD-XXXXX` rehydration compatibility and all Stage 4B.3/4B.4 contracts.

---

## 4. Product Owner Decisions Implemented

- **Decision PO-4B.5-01 (Local Private Storage):** Laravel-inspired private local filesystem storage inside the monorepo (`<repository-root>/storage/app/private`, `quarantine/resumes/`, `clean/resumes/`, configurable via `FILE_STORAGE_ROOT`, excluded via `.gitignore` and `storage/.gitignore`). External bucket storage (AWS S3/MinIO) remains deferred.
- **Decision PO-4B.5-02 (Application Number):** Canonical `MSO-YYMMDD-XXXXX` (16 chars, `Asia/Jakarta` WIB UTC+7 date, 5 CSPRNG uppercase `A–Z0–9` chars, no modulo bias, no `Math.random()`, immutable, max 5 collision attempts in Stage 4B.6). Historical `APP-YYYYMMDD-XXXXX` rehydration preserved; DB timestamps remain UTC.
- **Decision PO-4B.5-03 (Request Fingerprint):** Internal RFC 8785 JCS + SHA-256 fingerprint retained for idempotency verification; never exposed to applicants or public responses.

---

## 5. Existing Contract and Dependency Assessment

- **Existing Ports Reused Without Breaking Changes:** `IFileStoragePort`, `IRequestFingerprintService`, `IApplicationNumberGenerator`.
- **Dependencies:** Zero new third-party dependencies required. Built-in Node.js 22 `node:crypto` (`randomInt`, `randomUUID`, `createHash`), `node:zlib` (`inflateRawSync` with `maxOutputLength`, `crc32`), and `node:fs/promises` provided full CSPRNG, SHA-256, and bounded ZIP/OOXML validation without undeclared transitive dependencies.
- **Database Schema Compatibility:** `job_applications.application_number` is `VARCHAR(50) NOT NULL UNIQUE` with no conflicting format CHECK constraint; fully compatible with 16-char `MSO-YYMMDD-XXXXX` without a migration.

---

## 6. Architecture and Implementation Decisions

- Domain (`ApplicationNumber`) remains 100% pure (zero Node/Prisma/NestJS imports; `domain-purity-ast.test.ts` verified 45 files, 0 violations).
- Storage root resolution walks upward from `__dirname` to locate `pnpm-workspace.yaml` + `package.json`, making default resolution independent of `process.cwd()` across API and worker processes.
- Directory creation occurs via NestJS `OnModuleInit` or explicit `initializeDirectories()`, never on module import.

---

## 7. Created and Modified Files

### Created Files (9)

- `storage/.gitignore`
- `apps/api/src/common/config/storage.config.ts`
- `apps/api/src/infrastructure/services/file-checksum.util.ts`
- `apps/api/src/infrastructure/services/rfc8785-canonical-json.util.ts`
- `apps/api/src/infrastructure/services/rfc8785-request-fingerprint.service.ts`
- `apps/api/src/infrastructure/services/crypto-application-number.generator.ts`
- `apps/api/src/infrastructure/services/resume-file.validator.ts`
- `apps/api/src/infrastructure/services/local-private-file-storage.adapter.ts`
- `apps/api/test/infrastructure/stage-4b5-storage-fingerprint-appnumber.test.ts`

### Modified Files (13)

- `.gitignore`
- `apps/api/.env.example`
- `apps/api/src/modules/application/domain/value-objects/application-number.vo.ts`
- `apps/api/src/application/ports/services/application-number-generator.port.ts`
- `apps/api/src/infrastructure/services/index.ts`
- `apps/api/src/infrastructure/di/port.tokens.ts`
- `apps/api/src/infrastructure/persistence/persistence.module.ts`
- `apps/api/test/domain/application.domain.test.ts`
- `docs/ARCHITECTURE.md`
- `docs/DATABASE.md`
- `docs/SECURITY.md`
- `docs/STAGE-4B.2-CANDIDATE-PUBLIC-APPLICATION-DESIGN.md`
- `docs/RMS-PROJECT-STATUS-AND-ROADMAP-AUDIT.md`

---

## 8. Storage Root and Directory Structure

- Default root: `<repository-root>/storage/app/private` (overrideable via `FILE_STORAGE_ROOT`).
- Subdirectories initialized idempotently: `quarantine/resumes/` and `clean/resumes/`.
- Relative keys persisted in PostgreSQL: `quarantine/resumes/<uuid>.(pdf|docx)` and `clean/resumes/<uuid>.(pdf|docx)`.
- Rejects blank, control-char, UNC, public frontend web directory (`apps/web/public`), and filesystem-root configurations.

---

## 9. Storage Adapter Behavior (`LocalPrivateFileStorageAdapter`)

- Implements `IFileStoragePort` (`saveToQuarantine`, `moveToClean`, `deleteFile`, `readCleanFile`) plus `initializeDirectories()` and `safeCleanupOwnedFile()`.
- Uses create-exclusive file open (`fs.open(targetPath, 'wx', 0o640)`), writes verified byte counts, syncs, closes handles in `finally`, and computes SHA-256 over written bytes.
- Never overwrites or deletes pre-existing files on `EEXIST`; removes only partial files created by a failed write attempt.

---

## 10. Filesystem Security and Platform Limitations

- **Enforced Controls:** Strict relative UUID key regex (`SAFE_STORAGE_KEY_REGEX`), canonical `realpath` + `lstat` verification on every directory segment (`root`, `area`, `resumes`), rejection of symlinks/junctions, traversal (`../`, `..\`), absolute paths, Windows drive paths, UNC paths, and null/control chars.
- **Honest Platform Limitations:**
  - POSIX file/directory modes (`0o750`, `0o640`) are enforced on Linux/macOS; on Windows, Node.js does not synthesize NTFS ACLs from POSIX mode bits, so Windows production deployments require explicit NTFS ACL hardening.
  - Because Node.js does not expose POSIX `openat(..., O_NOFOLLOW)` across all platforms, a theoretical sub-millisecond TOCTOU window exists between `lstat`/`realpath` and `open('wx')`/`unlink` if an attacker already has local write access to the private storage directory.
  - Local filesystem storage does not provide shared storage across multiple production servers; multi-instance deployments require a shared persistent volume or external object storage behind `IFileStoragePort`.

---

## 11. PDF and DOCX Validation Strategy (`ResumeFileValidator`)

- Enforces actual byte size `1..5,242,880` bytes (5 MiB), extension allowlist (`.pdf`, `.docx`), exact extension-to-MIME match, and sanitized original filename (`1..255` chars, path-stripped, NFC normalized, no control chars).
- **PDF:** Verifies `%PDF-1.x` / `%PDF-2.x` header signature (format validation only — NOT antivirus scanning or full PDF parser).
- **DOCX:** Full in-memory ZIP Central Directory + Local File Header parity check, CRC-32 verification, bounded `inflateRawSync`, rejection of encrypted/ZIP64/traversal/duplicate/macro (`vbaProject.bin`, `macroEnabled`) entries, and bounded XML inspection of `[Content_Types].xml`, `_rels/.rels`, and `word/document.xml` rejecting `<!DOCTYPE`, `<!ENTITY`, and `TargetMode="External"`.
- Always returns `initialScanStatus: 'PENDING'` (never `CLEAN`).

---

## 12. Archive Safety Thresholds

| Threshold | Value | Rationale |
| --- | --- | --- |
| `MAX_RESUME_SIZE_BYTES` | `5,242,880` (5 MiB) | Approved resume upload cap |
| `MAX_DOCX_ENTRY_COUNT` | `200` | Prevents entry-flood ZIP DoS |
| `MAX_DOCX_ENTRY_UNCOMPRESSED_BYTES` | `10 MiB` | Bounds per-entry expansion |
| `MAX_DOCX_TOTAL_UNCOMPRESSED_BYTES` | `25 MiB` | Bounds aggregate archive expansion |
| `MAX_DOCX_EXPANSION_RATIO` | `100x` (entries > `1 KiB`) | Mitigates high-ratio ZIP bombs |
| `MAX_DOCX_XML_INSPECTION_BYTES` | `5 MiB` | Bounds in-memory XML part decompression via `inflateRawSync({ maxOutputLength })` |

---

## 13. File Checksum Contract

- `computeSha256Hex(content: Uint8Array)` returns lowercase 64-char hex SHA-256 over raw file bytes, independent of filename/path/timestamps.
- Verified against standard NIST SHA-256 test vectors (`""` and `"abc"`).

---

## 14. Canonical Fingerprint Contract and Test Vectors

- `canonicalizeRfc8785` implements RFC 8785 JCS (UTF-16 code-unit key sorting, zero insignificant whitespace, ES6 finite number formatting with `-0 -> 0`, strict rejection of `NaN`/`Infinity`/`undefined`/`BigInt`/circular/lone surrogates).
- `Rfc8785RequestFingerprintService.computePublicApplicationFingerprint` hashes `{ payload: { vacancyId, candidateName, candidateEmail, candidatePhone, coverLetter, privacyConsent, privacyPolicyVersion }, files: [{ fieldName: 'resume', sha256 }] }`.
- Excludes `Idempotency-Key`, request timestamps, `appliedAt`, `consentAt`, IP, User-Agent, storage paths/keys, application number, and `originalFilename`.
- Verified against RFC 8785 Section 3.2.3 vector (`{"\r":"CR","a":1,"b":0,"€":"Euro"}`).

---

## 15. Application Number Format and WIB Verification

- `CryptoApplicationNumberGenerator` uses `crypto.randomInt(0, 36)` (unbiased CSPRNG) over `A-Z0-9` (5 chars) + explicit `Asia/Jakarta` (UTC+7) date conversion (`MSO-YYMMDD-XXXXX`, length 16).
- Verified exact WIB boundary cases: `2026-12-03T16:59:59Z -> MSO-261203-*`, `2026-12-03T17:00:00Z -> MSO-261204-*`, `2026-12-31T17:00:00Z -> MSO-270101-*`, leap day `2028-02-28T17:00:00Z -> MSO-280229-*`.

---

## 16. Historical Application Number Compatibility

- `ApplicationNumber.create(...)` accepts canonical `MSO-YYMMDD-XXXXX` (with calendar date validation) AND preserves safe rehydration of historical `APP-YYYYMMDD-XXXXX` records without modifying persisted data.

---

## 17. Collision Handling Boundary

- `CryptoApplicationNumberGenerator` is pure (no DB queries) and supports deterministic random injection (`withRandomProvider`) for collision testing.
- Stage 4B.6 owns the max-5-attempt collision retry orchestration using savepoint or full transaction retry after confirmed rollback (never continuing an aborted PostgreSQL transaction).

---

## 18. File Cleanup and Compensation Behavior

- `deleteFile` enforces key/containment validation and treats `ENOENT` as idempotent success.
- `safeCleanupOwnedFile` logs a sanitized operational warning on failure without masking caller exceptions or leaking PII/file contents.
- Stage 4B.6 compensation rules documented in `docs/ARCHITECTURE.md` §11 (replay removes retry file; confirmed rollback removes attempt file; commit retains file; ambiguous commit retains file until reconciliation; manual orphan recovery procedure documented pre-4F).

---

## 19. Configuration and Git Exclusion Verification

- `.gitignore` and `storage/.gitignore` exclude all runtime files under `storage/app/private/`.
- `apps/api/.env.example` documents optional `FILE_STORAGE_ROOT` (non-secret).
- Verified via `git check-ignore -v storage/app/private/quarantine/resumes/test.pdf storage/app/private/clean/resumes/test.docx` (exit `0`, matched `storage/.gitignore:2:*`).

---

## 20. Acceptance Criteria Coverage Matrix

| Acceptance Criterion | Status |
| --- | --- |
| Approved local private storage implemented (`LocalPrivateFileStorageAdapter`) | **PASS** |
| File validation enforces PDF/DOCX type, 5 MiB limit, and bounded OOXML limits | **PASS** |
| Relative UUID-based storage keys | **PASS** |
| Path containment + realpath + symlink/junction escape rejection | **PASS** |
| Partial-write cleanup and create-exclusive non-overwrite verified | **PASS** |
| SHA-256 file checksum verified against known vectors | **PASS** |
| RFC 8785 canonical request fingerprint implemented and verified | **PASS** |
| `MSO-YYMMDD-XXXXX` WIB application number generator implemented | **PASS** |
| WIB midnight/year/leap-day boundary tests pass | **PASS** |
| Historical `APP-YYYYMMDD-XXXXX` domain compatibility preserved | **PASS** |
| Existing Stage 4B.4 guarantees preserved (`10/10` PG tests) | **PASS** |
| Development database unchanged (`10/10` migrations, read-only) | **PASS** |
| Runtime storage files excluded from Git (`git check-ignore` exit `0`) | **PASS** |
| Documentation reconciled (`ARCHITECTURE`, `DATABASE`, `SECURITY`, `4B.2`, `ROADMAP`) | **PASS** |

---

## 21. Automated Test Commands and Results

| Check | Command | Exit Code | Result |
| --- | --- | :-: | --- |
| Stage 4B.5, Domain, Purity, Core Ports, Schema Contract, Application & DI Wiring | `cd apps/api; npx tsx --test test/infrastructure/stage-4b5-storage-fingerprint-appnumber.test.ts test/domain/candidate.domain.test.ts test/domain/application.domain.test.ts test/domain/domain-purity-ast.test.ts test/domain/access-management.domain.test.ts test/domain/department.domain.test.ts test/domain/evaluation.domain.test.ts test/domain/identity-access.domain.test.ts test/domain/interview.domain.test.ts test/domain/vacancy.domain.test.ts test/application/core-ports.test.ts test/application/identity-access.application.test.ts test/application/access-management.application.test.ts test/application/auth-use-cases.application.test.ts test/application/department.application.test.ts test/application/user-management.application.test.ts test/application/vacancy.application.test.ts test/database/idempotency-and-outbox-schema.test.ts test/infrastructure/nestjs-di-wiring.test.ts` | `0` | **PASS** — `238/238` passed (`86` suites, `0` failed, `0` skipped, `5.55s`) |
| Stage 4B.5 & Application Domain Re-run (post-lint/typecheck cleanup) | `cd apps/api; npx tsx --test test/infrastructure/stage-4b5-storage-fingerprint-appnumber.test.ts test/domain/application.domain.test.ts` | `0` | **PASS** — `36/36` passed (`11` suites, `0` failed, `0` skipped, `1.07s`) |
| Stage 4B.4 PostgreSQL Repository Integration & Concurrency | `cd apps/api; npx tsx --test test/integration/stage-4b4-repositories-postgresql.integration.test.ts` | `0` | **PASS** — `10/10` passed (`6` suites, `0` failed, `0` skipped, `19.89s`) |
| Existing Vacancy PostgreSQL Integration & Concurrency | `cd apps/api; npx tsx --test test/infrastructure/prisma-job-vacancy.repository.test.ts` | `0` | **PASS** — `6/6` passed (`1` suite, `0` failed, `0` skipped, `2.54s`) |
| Prisma Schema Validation | `pnpm --filter @repo/api prisma:validate` | `0` | **PASS** |
| Prisma Client Generation | `pnpm --filter @repo/api prisma:generate` | `0` | **PASS** |
| TypeScript Typecheck | `pnpm --filter @repo/api typecheck` | `0` | **PASS** |
| ESLint | `pnpm --filter @repo/api lint` | `0` | **PASS** |
| NestJS Build | `pnpm --filter @repo/api build` | `0` | **PASS** |
| Git Diff Whitespace Check | `git diff --check` | `0` | **PASS** |
| Git Ignore Verification | `git check-ignore -v storage/app/private/quarantine/resumes/test.pdf storage/app/private/clean/resumes/test.docx` | `0` | **PASS** |
| Dev DB Migration Status (Read-Only) | `cd apps/api; npx prisma migrate status` | `0` | **PASS** (`10/10` applied, `Database schema is up to date!`) |

---

## 22. PostgreSQL Regression and Database Preservation

- Stage 4B.4 (`10/10`) and Vacancy (`6/6`) PostgreSQL tests ran on guarded disposable schemas and passed with `0` failures.
- `mso_recruitment.public` remained untouched (`10/10` migrations applied, no schema or data mutations).

---

## 23. Filesystem Test Cleanup Evidence

- All Stage 4B.5 filesystem tests ran inside an isolated temp root under `os.tmpdir()` (`rms-stage4b5-test-<hex>-*`).
- `after()` verified prefix ownership, removed the temp root recursively, and asserted `fs.stat(tempTestRoot)` rejects (`ENOENT`). Zero files were written to the development storage root.

---

## 24. Documentation Reconciliation

Reconciled with explicit dated Product Owner amendments in `docs/ARCHITECTURE.md`, `docs/DATABASE.md`, `docs/SECURITY.md`, `docs/STAGE-4B.2-CANDIDATE-PUBLIC-APPLICATION-DESIGN.md`, and `docs/RMS-PROJECT-STATUS-AND-ROADMAP-AUDIT.md`.

---

## 25. Dependency, Schema, and Contract Compatibility

- Zero new dependencies installed; `package.json` and `pnpm-lock.yaml` untouched.
- Zero database migrations added or modified.
- All existing domain, repository, and service port contracts preserved with full backward compatibility.

---

## 26. Remaining Risks and Deferred Responsibilities

- **Stage 4B.6:** `SubmitPublicApplication`, `ListCandidates`, `GetCandidateDetail`, same-UnitOfWork idempotency claim/finalize (only newly acquired claims finalized, never replays), eligibility clock read after `FOR SHARE` lock, approved lock order, minimal non-PII idempotency response, template-scoped outbox payload, max-5-attempt collision retry, and filesystem compensation orchestration.
- **Stage 4B.7–4B.8:** Multipart HTTP routes, streaming/size limits, rate limiting, exception mapping, and PostgreSQL HTTP E2E tests.
- **Stage 4F:** Antivirus scanning (ClamAV), quarantine-to-clean promotion, protected CV download, scheduled orphan-file reaper, and email outbox consumer/SMTP dispatch.

---

## 27. Readiness for Independent Review

All mandatory Stage 4B.5 deliverables, security controls, automated tests, and documentation reconciliations are complete and verified. Ready for independent review and Product Owner approval before proceeding to Stage 4B.6.

---

**STAGE 4B.5 — IMPLEMENTATION COMPLETED — WAITING FOR INDEPENDENT REVIEW**
