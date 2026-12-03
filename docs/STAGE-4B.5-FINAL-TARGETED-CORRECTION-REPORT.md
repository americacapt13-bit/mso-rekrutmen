# RMS — Stage 4B.5 Final Targeted Correction Report

**Status:** **STAGE 4B.5 — FINAL TARGETED CORRECTION COMPLETED — WAITING FOR INDEPENDENT REVIEW**  
**Date:** 3 December 2026  
**Repository:** `americacapt13-bit/mso-rekrutmen`  
**Branch:** `main`  
**Starting Baseline Commit:** `47c91f5d983da33fdadab919be34a40fe63f875f`  
**Previous Stage:** Stage 4B.4 — APPROVED & CLOSED  
**Verified Runtime:** Node.js `v24.22.2` / `pnpm` `12.11.2` / PostgreSQL `18.3`

---

## 1. Executive Summary

Both remaining independent review targeted findings (**R-08 PostgreSQL Test Isolation** and **R-09 ZIP Metadata Consistency & Pre-Parse XML Complexity**), the **filesystem changed-ancestor regression check** (§7), and the **pre-existing 26-advisory dependency security remediation backlog** (§6) have been resolved and verified without adding or upgrading any dependencies or creating any database migrations.

- **R-08 (`RESOLVED`):** Migrated `prisma-job-vacancy.repository.test.ts` and `department-vacancy-postgresql.e2e.test.ts` to isolated, uniquely named disposable PostgreSQL schemas (`stage4a5_it_<hex>`, `stage4a8_e2e_<hex>`) via `createDisposablePostgresSchema()` in `postgres-test-harness.ts`. All three PostgreSQL suites (`Stage 4B.4`, `Stage 4A.5`, `Stage 4A.8`) now execute **in parallel** (`25/25` pass, 0 failures) with zero mutation of `mso_recruitment.public` and verified schema teardown.
- **R-09 (`RESOLVED`):** Strengthened `verifyLocalHeaderAndComputeRange()` in `resume-file.validator.ts` to enforce local-header CRC32, compressed size, and uncompressed size parity when bit 3 is unset, validate placeholder/matching values when bit 3 is set, verify both signed (16-byte) and unsigned (12-byte) trailing data descriptors, and reject truncated/mismatched descriptors. Added linear O(N) pre-parse XML nesting (`64`) and element-count (`50,000`) complexity guards protecting `fast-xml-parser` before parsing begins.
- **Filesystem Security (§7 `RESOLVED`):** Extended `LocalPrivateFileStorageAdapter.resolveContainedTargetPath()` to invoke `assertEntireAncestorChainSafe(root)` so `readCleanFile()`, `deleteFile()`, `saveToQuarantine()`, and `moveToClean()` compensation cannot silently follow a changed higher storage-root ancestor; added a targeted regression test proving post-setup higher-ancestor junction swap rejection.
- **Security Debt (§6 `DOCUMENTED`):** Audited all 26 pre-existing `pnpm audit --prod` advisories individually (0 from Stage 4B.5 dependencies `yauzl@3.4.0` / `fast-xml-parser@5.12.1` / `@types/yauzl@3.4.0`) and added a prioritized Security Remediation Backlog (Section 15) to `docs/SECURITY.md` with an explicit Pre-Stage 4B.7 gate for `multer` and Pre-Production gates for `cross-spawn`, `body-parser`, `zod`, `postcss`, and `@nestjs/core`.
- **Unique Non-Overlapping Automated Tests:** **363/363 passed** (`338/338` across 29 non-DB API test files + `25/25` parallel PostgreSQL integration/E2E tests), alongside full monorepo `typecheck`, `lint`, `build`, Prisma validation/generation, frozen-lockfile verification, and complete 20-table development database preservation.

---

## 2. Verified Git Baseline

- **Branch:** `main`
- **Starting Commit:** `47c91f5d983da33fdadab919be34a40fe63f875f`
- **Initial Working Tree Status:** Clean (`git status --short` returned empty output before edits)
- **Previous Reports Preserved:** `docs/STAGE-4B.5-IMPLEMENTATION-REPORT.md`, `docs/STAGE-4B.5-REVIEW-FIX-REPORT.md`, and `docs/STAGE-4B.5-FINAL-REVIEW-FIX-REPORT.md` preserved untouched.
- **Auto-Commit / Auto-Push:** None performed.

---

## 3. R-08 Root Cause and Resolution (PostgreSQL Test Isolation — `MEDIUM`)

- **Root Cause:** `prisma-job-vacancy.repository.test.ts` (Stage 4A.5) and `department-vacancy-postgresql.e2e.test.ts` (Stage 4A.8) booted `AppModule` against the default `DATABASE_URL` pointing to `mso_recruitment.public`. Running them concurrently caused cross-suite row-count interference and violated the requirement that `mso_recruitment.public` remain strictly read-only during verification.
- **Resolution:**
  - Added `createDisposablePostgresSchema(prefix)` to `apps/api/test/integration/postgres-test-harness.ts`:
    - Validates local host (`localhost`/`127.0.0.1`/`::1`) and target database `mso_recruitment`.
    - Creates a uniquely named disposable schema matching `/^(stage4a5_it|stage4a8_e2e|stage4b4_it)_[0-9a-f]{8}$/`.
    - Applies the existing 10-migration Prisma chain ONLY to the disposable schema via `npx prisma migrate deploy` with `DATABASE_URL=<disposableUrl>`.
    - Provides `verifyClientIsolation(prisma)` asserting `current_schema() === schemaName` and `current_schema() !== 'public'` (preventing silent fallback to `public`).
    - Provides `drop()` guarded by strict regex + `schemaName !== 'public'`, executing `DROP SCHEMA IF EXISTS "<schemaName>" CASCADE` and asserting `information_schema.schemata` no longer lists the schema.
  - Updated `prisma-job-vacancy.repository.test.ts` and `department-vacancy-postgresql.e2e.test.ts` to provision a disposable schema before `Test.createTestingModule({ imports: [AppModule] })`, inject `process.env.DATABASE_URL = disposableSchema.databaseUrl`, verify `disposableSchema.verifyClientIsolation(prisma)` on the NestJS/HTTP `PrismaService`, and drop the schema + restore `DATABASE_URL` in `after()` `finally` blocks.

---

## 4. R-09 Root Cause and Resolution (ZIP Metadata Consistency & Pre-Parse XML Complexity — `MEDIUM`)

- **Root Cause:**
  1. `verifyLocalHeaderAndComputeRange()` previously checked local-header signature, flags, method, filename, and bounds, but did not explicitly verify local-header CRC32/compressed/uncompressed sizes against the central directory or verify signed/unsigned trailing data-descriptor CRC32/sizes.
  2. XML nesting depth (`MAX_DOCX_XML_NESTING_DEPTH = 64`) was previously enforced only during the post-parse tree walk, leaving `fast-xml-parser` itself unprotected against deeply nested or element-flooded XML inputs prior to parsing.
- **Resolution (`apps/api/src/infrastructure/services/resume-file.validator.ts`):**
  1. **Local Header & Data Descriptor Parity:**
     - When bit 3 (`0x0008`) is **not** set: explicitly verifies `localCrc === entry.crc32`, `localCompSize === entry.compressedSize`, and `localUncompSize === entry.uncompressedSize`.
     - When bit 3 (`0x0008`) **is** set: permits only `0` placeholders or matching central-directory values in the local header, and parses + verifies the trailing data descriptor in either **signed 16-byte** (`0x08074b50` + crc32 + compSize + uncompSize) or **unsigned 12-byte** (crc32 + compSize + uncompSize) form, rejecting truncated or mismatched descriptors.
  2. **Pre-Parse XML Structural Complexity Guard:**
     - Added `assertXmlStructuralComplexityWithinLimits(xmlText, partLabel)` executing in linear O(N) time **before** `XMLValidator.validate()` and `SAFE_XML_PARSER.parse()`, skipping comments/CDATA/PIs and rejecting nesting depth `> 64` or element count `> 50,000` with `DOCX_SECURITY_LIMIT_EXCEEDED`.

---

## 5. ZIP Metadata and XML Complexity Verification

Added dedicated test `should enforce local-header and signed/unsigned data-descriptor CRC32 and size consistency against central directory (R-09)` in `apps/api/test/infrastructure/stage-4b5-storage-fingerprint-appnumber.test.ts` covering:
- Valid signed 16-byte data descriptor (`PASS`)
- Valid unsigned 12-byte data descriptor (`PASS`)
- Incorrect local-header CRC32 (`REJECTED`)
- Incorrect local-header compressed size (`REJECTED`)
- Incorrect local-header uncompressed size (`REJECTED`)
- Incorrect signed data-descriptor CRC32 (`REJECTED`)
- Incorrect signed data-descriptor compressed size (`REJECTED`)
- Incorrect unsigned data-descriptor uncompressed size (`REJECTED`)
- Truncated data descriptor (`REJECTED`)
- Excessive XML nesting depth > 64 rejected pre-parse (`REJECTED` with `DOCX_SECURITY_LIMIT_EXCEEDED`)
- All existing valid DOCX (prefixed/default NS, UTF-8/UTF-16LE BOM), PDF, ZIP bomb, symlink entry, and XXE tests preserved (`22/22` pass).

---

## 6. Database Test Isolation Evidence

- `stage-4b4-repositories-postgresql.integration.test.ts`: uses disposable schema `stage4b4_it_<hex>`.
- `prisma-job-vacancy.repository.test.ts`: uses disposable schema `stage4a5_it_<hex>` via `createDisposablePostgresSchema('stage4a5_it')` and `verifyClientIsolation(prisma)`.
- `department-vacancy-postgresql.e2e.test.ts`: uses disposable schema `stage4a8_e2e_<hex>` via `createDisposablePostgresSchema('stage4a8_e2e')` and `verifyClientIsolation(prisma)` for both NestJS HTTP server and test Prisma connections.
- `mso_recruitment.public` was never mutated by any test suite.

---

## 7. Parallel Regression Evidence

Command:
```bash
pnpm --filter @repo/api exec tsx --test test/integration/stage-4b4-repositories-postgresql.integration.test.ts test/infrastructure/prisma-job-vacancy.repository.test.ts test/e2e/department-vacancy-postgresql.e2e.test.ts
```
- **Exit Code:** `0`
- **Duration:** `14612.80ms`
- **Result:** **25/25 passed, 0 failed, 0 skipped** across 8 suites (`Stage 4A.8` 9/9 + `Stage 4A.5` 6/6 + `Stage 4B.4` 10/10) executing simultaneously with zero cross-suite interference.

---

## 8. Complete Development Database Preservation Evidence

Verified via live PostgreSQL `18.3` catalog query against `mso_recruitment.public` after all tests:
- **Schemas Present:** `["public"]` (zero leftover disposable schemas).
- **Migrations:** `10` applied, `0` pending, `0` failed (`npx prisma migrate status`: `Database schema is up to date!`).
- **Complete 20-Table Business Inventory (Row Counts):**

| Table | Row Count | Table | Row Count |
|---|---:|---|---:|
| `application_stage_histories` | `0` | `job_vacancies` | `0` |
| `business_audit_logs` | `0` | `menu_permissions` | `0` |
| `candidate_documents` | `0` | `menus` | `0` |
| `candidate_profiles` | `0` | `permissions` | `0` |
| `departments` | `0` | `role_permissions` | `0` |
| `email_outbox` | `0` | `roles` | `5` |
| `idempotency_records` | `0` | `security_event_logs` | `0` |
| `interview_feedback` | `0` | `user_roles` | `0` |
| `interviews` | `0` | `user_sessions` | `0` |
| `job_applications` | `0` | `users` | `0` |

- **Critical Constraints & Triggers Verified:** `uq_active_application_per_candidate_vacancy` (`true`), `application_stage_histories` immutability trigger (`true`), `candidate_profiles_email_key` unique index (`true`), `candidate_documents_application_id_candidate_id_fkey` composite ownership FK (`true`).

---

## 9. Dependency Security Debt Inventory and Remediation Backlog

Full audit (`pnpm audit --prod --json`, 3 December 2026) confirmed **26 pre-existing findings** (`1 critical`, `11 high`, `12 moderate`, `2 low`) and **0 findings** in Stage 4B.5 dependencies (`yauzl@3.4.0`, `fast-xml-parser@5.12.1`, `@types/yauzl@3.4.0`). No unapproved upgrades or `audit --fix` commands were run.

Documented in **`docs/SECURITY.md` Section 15** with full advisory IDs, dependency paths, exposure/reachability analysis, patched versions, and prioritized release gates:
- **P0 (Pre-Stage 4B.7 Gate):** `multer <2.5.0` (7 HIGH, 1 MODERATE, 1 LOW under `apps/api > @nestjs/platform-express > multer`) — not reachable in Stage 4B.5 (no HTTP multipart routes yet), must be remediated before Stage 4B.7 public multipart upload goes live.
- **P1 (Pre-Production Gate):** `cross-spawn <7.1.0` (1 CRITICAL, `GHSA-ghv9-86vm-4v8m`, build/dev tooling via `argon2 > cross-env` and `eslint`), `body-parser <1.20.9` (1 HIGH + 1 LOW, runtime API), `zod <4.6.6` (1 HIGH, `GHSA-mrhx-c7xc-m3w5` in `packages/api-contracts > zod`).
- **P2 (Pre-Production Gate):** `postcss <=8.5.22` (2 HIGH + 2 MODERATE, Next.js build-time CSS), `@nestjs/core <=11.1.17` (1 MODERATE), `file-type <=21.3.1` (2 MODERATE, unused by `ResumeFileValidator`), `qs <=6.16.0` (4 MODERATE).
- **P3 (Dev Tooling):** `minimatch <=11.0.7` (2 MODERATE, `packages/eslint-config`).

---

## 10. Filesystem Security Regression Evidence

- Updated `LocalPrivateFileStorageAdapter.resolveContainedTargetPath()` to call `assertEntireAncestorChainSafe(root)` before resolving any target path (covering `readCleanFile`, `deleteFile`, `saveToQuarantine`, and `moveToClean` including its pre-compensation revalidation).
- Added regression test `should reject readCleanFile and deleteFile if a higher storage-root ancestor is replaced with a junction after setup` in `stage-4b5-storage-fingerprint-appnumber.test.ts`: verified that swapping a higher ancestor with a junction after file creation causes both `readCleanFile()` and `deleteFile()` to throw `StorageContainmentException`.
- Residual portable Node.js TOCTOU limitations remain documented in `docs/ARCHITECTURE.md` and `docs/SECURITY.md`.

---

## 11. Modified Files

| File | Action | Purpose |
|---|---|---|
| `apps/api/test/integration/postgres-test-harness.ts` | Modified | Added guarded `createDisposablePostgresSchema()` helper (R-08). |
| `apps/api/test/infrastructure/prisma-job-vacancy.repository.test.ts` | Modified | Migrated to isolated disposable schema `stage4a5_it_<hex>` (R-08). |
| `apps/api/test/e2e/department-vacancy-postgresql.e2e.test.ts` | Modified | Migrated HTTP app & Prisma to isolated disposable schema `stage4a8_e2e_<hex>` (R-08). |
| `apps/api/src/infrastructure/services/resume-file.validator.ts` | Modified | Added local-header & signed/unsigned data-descriptor CRC32/size consistency checks and linear O(N) pre-parse XML depth/element complexity guard (R-09). |
| `apps/api/src/infrastructure/services/local-private-file-storage.adapter.ts` | Modified | Enforced `assertEntireAncestorChainSafe(root)` inside `resolveContainedTargetPath()` for read/delete/compensation (§7). |
| `apps/api/test/infrastructure/stage-4b5-storage-fingerprint-appnumber.test.ts` | Modified | Added R-09 local/data-descriptor consistency test and §7 post-setup higher-ancestor swap regression test (`22` total tests). |
| `docs/SECURITY.md` | Modified | Updated DOCX validation note (R-09) and added Section 15 Security Remediation Backlog (§6). |
| `docs/STAGE-4B.5-FINAL-TARGETED-CORRECTION-REPORT.md` | Created | This report (all prior reports preserved unchanged). |

---

## 12. Acceptance Coverage Matrix

| Criterion | Implementation | Test / Verification Evidence | Status |
|---|---|---|---|
| R-08 Isolated disposable PostgreSQL schemas & parallel execution | `postgres-test-harness.ts`, `prisma-job-vacancy.repository.test.ts`, `department-vacancy-postgresql.e2e.test.ts` | Parallel run of all 3 PG suites: `25/25` PASS, `public` untouched, only `public` remains | **PASS** |
| R-08 Complete 20-table dev DB preservation | Live PostgreSQL catalog check | All 20 business tables (`email_outbox`, `idempotency_records` included) + 10 migrations intact | **PASS** |
| R-09 Local-header & signed/unsigned data-descriptor consistency | `resume-file.validator.ts` (`verifyLocalHeaderAndComputeRange`) | `should enforce local-header and signed/unsigned data-descriptor CRC32 and size consistency against central directory (R-09)` | **PASS** |
| R-09 Pre-parse XML nesting & element-count protection | `resume-file.validator.ts` (`assertXmlStructuralComplexityWithinLimits`) | `should reject malformed XML ... and deep nesting (R-01)` | **PASS** |
| §6 Pre-existing dependency security backlog | `docs/SECURITY.md` Section 15 | Full 26-advisory `pnpm audit --prod --json` analysis; 0 Stage 4B.5 advisories | **PASS** |
| §7 Changed higher-ancestor rejection on read/delete/compensation | `local-private-file-storage.adapter.ts` (`resolveContainedTargetPath`) | `should reject readCleanFile and deleteFile if a higher storage-root ancestor is replaced with a junction after setup` | **PASS** |
| Prior Stage 4B.5 (R-01..R-07) & API regression | All Stage 4B.5 & prior modules | `338/338` non-DB API tests + `25/25` parallel PG tests = `363/363` unique tests PASS | **PASS** |

---

## 13. Exact Test Commands and Results (Unique Non-Overlapping Totals)

| # | Command | Exit | Suites | Tests | Pass | Fail | Skip | Duration / Notes |
|---|---|---|---|---|---|---|---|---|
| 1 | `pnpm --filter @repo/api exec tsx --test <29 unique non-DB API test files including stage-4b5 (22 tests)>` | `0` | 110 | 338 | 338 | 0 | 0 | `10711.57ms` |
| 2 | `pnpm --filter @repo/api exec tsx --test test/integration/stage-4b4-repositories-postgresql.integration.test.ts test/infrastructure/prisma-job-vacancy.repository.test.ts test/e2e/department-vacancy-postgresql.e2e.test.ts` (PARALLEL) | `0` | 8 | 25 | 25 | 0 | 0 | `14612.80ms` (zero interference) |
| — | **Unique Non-Overlapping Automated Test Total** | **`0`** | **118** | **363** | **363** | **0** | **0** | Zero double-counting |
| 3 | `pnpm typecheck; pnpm lint; pnpm build` | `0` | — | — | — | — | — | 7/7 typecheck, 7/7 lint (0 errors), full packages + API + Next.js web + worker build |
| 4 | `pnpm --filter @repo/api prisma:validate; prisma:generate; exec prisma migrate status` | `0` | — | — | — | — | — | Valid, generated 6.19.3, 10/10 up to date |
| 5 | `pnpm install --frozen-lockfile --ignore-scripts` | `0` | — | — | — | — | — | Lockfile consistent (`184ms`) |
| 6 | `git check-ignore -v storage/app/private/...` (4 paths) & `git diff --check` | `0` | — | — | — | — | — | All 4 ignored (`storage/.gitignore:2:*`); 0 whitespace issues |

---

## 14. Cleanup Evidence

- **PostgreSQL:** `information_schema.schemata` verified `["public"]` only; all `stage4b4_it_*`, `stage4a5_it_*`, and `stage4a8_e2e_*` disposable schemas dropped cleanly.
- **Filesystem:** All `os.tmpdir()` test roots (`rms-stage4b5-test-<hex>-*`) removed in `after()` with verified `ENOENT` post-check; sentinel files untouched; `storage/app/private` untouched.

---

## 15. Remaining Limitations

- Windows NTFS junctions were verified locally; POSIX symlink behavior, `0750`/`0640` modes, and Linux Node.js `v24.22.2` + native `argon2` require verification on the target Linux VPS.
- Portable Node.js `fs/promises` lacks `openat`/`O_NOFOLLOW` directory-fd syscalls; OS-level directory permissions remain mandatory defense-in-depth.
- Pre-existing dependency security debt (26 findings, notably `multer <2.5.0` before Stage 4B.7) is tracked in `docs/SECURITY.md` Section 15 for approved remediation prior to Stage 4B.7 / production.

---

## 16. Final Readiness Assessment

All Stage 4B.5 findings (`R-01` through `R-09`), filesystem security checks, parallel PostgreSQL test isolation, 20-table development database preservation, and security backlog documentation are complete and verified.

**STAGE 4B.5 — FINAL TARGETED CORRECTION COMPLETED — WAITING FOR INDEPENDENT REVIEW**
