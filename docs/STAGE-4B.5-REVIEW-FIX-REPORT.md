# RMS — Stage 4B.5 Independent Review Fix & Node.js Runtime Standardization Report

**Status:** **STAGE 4B.5 — REVIEW FIX BLOCKED — PRODUCT OWNER APPROVAL REQUIRED**  
**Date:** 3 December 2026  
**Repository:** `americacapt13-bit/mso-rekrutmen`  
**Branch:** `main`  
**Starting Baseline Commit:** `915ce554b157117be8a2cba4a1e93d61fc68f904` (Stage 4B.5 initial implementation)  
**Previous Approved Baseline:** `732e01e101cc653db035aa00b83a3f0c68c9a258` (Stage 4B.4 — APPROVED & CLOSED)  
**Verified Runtime:** Node.js `v24.22.2` / `pnpm` `12.11.2` / PostgreSQL `18.3`

---

## 1. Executive Summary

Six of the seven independent review findings (`R-02`, `R-03`, `R-04`, `R-05`, `R-06`, and `R-07`) have been **RESOLVED** and verified with automated unit, containment, fault-injection, build, typecheck, lint, native-module, and PostgreSQL regression checks under the Product Owner-approved **Node.js `v24.22.2`** runtime (`PO-4B.5-04`).

One finding — **`R-01` (DOCX Validation — HIGH)** — is classified as **`BLOCKED — APPROVAL REQUIRED`** pursuant to Section 4.5 (Dependency Assessment and Approval Gate). Inspection of `apps/api/package.json` confirmed that no maintained ZIP or XML parser exists among approved direct dependencies. Rather than expanding the custom security-sensitive ZIP/XML parser merely to preserve a zero-dependency claim (explicitly prohibited by Section 4.5), a complete 13-point dependency proposal for `yauzl@3.4.0` (with devDependency `@types/yauzl@3.4.0`) and `fast-xml-parser@5.12.1` is presented in Section 6 for explicit Product Owner approval. Zero unapproved packages were installed and `pnpm-lock.yaml` remains untouched.

| Finding | Severity | Status | Summary |
|---|---|---|---|
| R-01 | HIGH | **BLOCKED — APPROVAL REQUIRED** | Existing direct dependencies lack maintained ZIP and XML parsers; 13-point dependency proposal prepared (`yauzl@3.4.0`, `@types/yauzl@3.4.0`, `fast-xml-parser@5.12.1`). |
| R-02 | HIGH | **RESOLVED** | Replaced recursive `mkdir` before checks with ancestor-first `lstat` + `realpath` validation and sequential non-recursive `mkdir` with post-creation containment checks. |
| R-03 | MEDIUM | **RESOLVED** | Reconciled lexical and canonical (`realpath` via nearest existing ancestor) root validation; rejects public web dir, public web ancestors, symlink/junction aliases, repo/workspace roots, filesystem roots, UNC paths, and Windows drive-relative paths. |
| R-04 | MEDIUM | **RESOLVED** | Removed `Boolean()` coercion on `privacyConsent` (strict `typeof === 'boolean'`); enforced SHA-256 consistency whenever both `resumeContent` and `resumeSha256` are provided. |
| R-05 | MEDIUM | **RESOLVED** | Standardized runtime to approved Node.js `v24.22.2` (`engines.node: ">=24.22.2 <25"`, `.nvmrc: 24.22.2`), verified native `node:zlib.crc32` (`0xcbf43926`), native `argon2`, Prisma, NestJS API, Next.js web, and worker builds. |
| R-06 | LOW | **RESOLVED** | Audited all callers (`0` callers across monorepo) and removed legacy fixed-suffix `ApplicationNumber.generate()`; production numbering uses `CryptoApplicationNumberGenerator` via `IApplicationNumberGenerator`. |
| R-07 | MEDIUM | **RESOLVED** | Implemented ownership-tracked `moveToClean()` compensation: never overwrites or deletes pre-existing destinations, confirms source presence before compensating (never deletes the only remaining valid copy), preserves original errors, and emits sanitized diagnostics. |

---

## 2. Verified Git Baseline

- **Branch:** `main`
- **Starting Commit:** `915ce554b157117be8a2cba4a1e93d61fc68f904`
- **Initial Working Tree Status:** Clean (`git status --short` returned empty output before review-fix edits)
- **Unrelated Changes Overwritten:** None
- **Auto-Commit / Auto-Push:** None performed (waiting for independent review and Product Owner decision)

---

## 3. Source-of-Truth Reconciliation

Reviewed and reconciled against:
- Governance & architecture documents: `README.md`, `docs/PROJECT.md`, `docs/ARCHITECTURE.md`, `docs/DATABASE.md`, `docs/SECURITY.md`, `docs/RBAC.md`, `docs/RMS-PROJECT-STATUS-AND-ROADMAP-AUDIT.md`, `docs/STAGE-4B.1-CANDIDATE-PUBLIC-APPLICATION-AUDIT.md`, `docs/STAGE-4B.2-CANDIDATE-PUBLIC-APPLICATION-DESIGN.md`, `docs/STAGE-4B.3-*`, `docs/STAGE-4B.4-*`, `docs/STAGE-4B.5-IMPLEMENTATION-REPORT.md`.
- Actual source files: `apps/api/src/common/config/storage.config.ts`, `apps/api/src/infrastructure/services/local-private-file-storage.adapter.ts`, `apps/api/src/infrastructure/services/resume-file.validator.ts`, `apps/api/src/infrastructure/services/file-checksum.util.ts`, `apps/api/src/infrastructure/services/rfc8785-canonical-json.util.ts`, `apps/api/src/infrastructure/services/rfc8785-request-fingerprint.service.ts`, `apps/api/src/infrastructure/services/crypto-application-number.generator.ts`, `apps/api/src/modules/application/domain/value-objects/application-number.vo.ts`.
- Workspace manifests: root `package.json`, `apps/api/package.json`, `apps/web/package.json`, `apps/worker/package.json`, `pnpm-workspace.yaml`, `.gitignore`, `storage/.gitignore`.

---

## 4. Approved Product Owner Decisions

| Decision ID | Topic | Status | Enforcement |
|---|---|---|---|
| **PO-4B.5-01** | Private Local Storage | APPROVED | Default `<repository-root>/storage/app/private` (`quarantine/resumes/`, `clean/resumes/`), configurable `FILE_STORAGE_ROOT`, 5 MiB (`5,242,880` bytes) cap, relative UUID keys, `PENDING` initial scan status, Git exclusion via `storage/.gitignore`. No S3/MinIO/public hosting. |
| **PO-4B.5-02** | Application Number | APPROVED | Canonical `MSO-YYMMDD-XXXXX` (16 chars, `Asia/Jakarta` WIB UTC+7, 5 CSPRNG uppercase A–Z/0–9 chars, unbiased `crypto.randomInt`, max 5 retry attempts in Stage 4B.6, historical `APP-YYYYMMDD-XXXXX` rehydration preserved, DB timestamps UTC). |
| **PO-4B.5-03** | Request Fingerprint | APPROVED | Internal SHA-256 + RFC 8785 JCS canonicalization over approved normalized business fields and verified resume SHA-256; excludes volatile transport metadata and `originalFilename`; never exposed in public responses. |
| **PO-4B.5-04** | Node.js Runtime Standardization | APPROVED | Official development and target production runtime is Node.js `v24.22.2` (`engines.node: ">=24.22.2 <25"`, `.nvmrc: 24.22.2`). Supersedes historical Node.js 20 minimum. Native `node:zlib.crc32` permitted. |

---

## 5. Finding-by-Finding Assessment

### R-01 — DOCX Validation (`HIGH`)
- **Root Cause:** `apps/api/src/infrastructure/services/resume-file.validator.ts` uses a custom ZIP parser and string/regex OOXML structural checks (e.g., `contentTypesXml.includes('<Types')`) and only extracts/verifies the 3 mandatory OOXML XML parts rather than validating all archive entries, overlapping ranges, data descriptors, full XML well-formedness, and namespace-scoped OOXML semantics.
- **Affected Files:** `apps/api/src/infrastructure/services/resume-file.validator.ts`, `apps/api/package.json`, `pnpm-lock.yaml`, `apps/api/test/infrastructure/stage-4b5-storage-fingerprint-appnumber.test.ts`.
- **Implemented Resolution:** None installed or expanded. Audited `apps/api/package.json` and confirmed no ZIP or XML parser is currently an approved direct dependency. Prepared the mandatory 13-point dependency proposal in Section 6 for `yauzl@3.4.0` (+ `@types/yauzl@3.4.0`) and `fast-xml-parser@5.12.1` per Section 4.5.
- **Verification Evidence:** Existing baseline DOCX tests in `stage-4b5-storage-fingerprint-appnumber.test.ts` continue to pass (`15/15`), while the full R-01 replacement awaits PO dependency approval.
- **Remaining Limitations:** Custom ZIP/string OOXML checks remain in place until PO approves installing `yauzl` and `fast-xml-parser` and the replacement implementation + Section 4.6 tests are completed.
- **Final Finding Status:** **BLOCKED — APPROVAL REQUIRED**

### R-02 — Unsafe Directory Initialization Order (`HIGH`)
- **Root Cause:** `LocalPrivateFileStorageAdapter.initializeDirectories()` previously called `fs.mkdir(dir, { recursive: true, mode: 0o750 })` before `lstat`/`realpath` safety validation, allowing filesystem mutations through an existing symlink or Windows junction prior to rejection.
- **Affected Files:** `apps/api/src/infrastructure/services/local-private-file-storage.adapter.ts`, `apps/api/test/infrastructure/stage-4b5-storage-fingerprint-appnumber.test.ts`.
- **Implemented Resolution:** Replaced blind recursive `mkdir` with `ensureSafeDirectoryChain()` and `ensureSafeChildDirectory()`: walks upward to the nearest existing ancestor without mutating the filesystem, validates it with `lstat` (rejecting symlinks/junctions/non-directories) + `realpath`, creates missing segments one-by-one with `fs.mkdir(dir, { recursive: false, mode: 0o750 })` (handling concurrent `EEXIST`), and revalidates identity and containment inside `canonicalRoot` after each step.
- **Verification Evidence:** Verified by R-02 tests in `stage-4b5-storage-fingerprint-appnumber.test.ts`: root junction, parent junction, `quarantine` junction, `clean` junction, `clean/resumes` junction, regular-file non-directory component, fault-injected `EACCES`, concurrent & repeated initialization, zero directories created outside authorized root, and untouched sentinel file.
- **Remaining Limitations:** Residual TOCTOU window exists because Node.js `fs/promises` does not expose portable `openat`/`O_NOFOLLOW` directory-descriptor syscalls across Windows and POSIX; OS-level permissions remain required defense-in-depth. On Windows without Developer Mode/Admin privilege, NTFS directory junctions (`fs.symlink(..., 'junction')`) were tested directly; POSIX symlink behavior requires verification on the target Linux VPS.
- **Final Finding Status:** **RESOLVED**

### R-03 — Storage Root Configuration Security (`MEDIUM`)
- **Root Cause:** `resolveFileStorageRoot()` previously relied primarily on lexical `path.relative(webPublicDir, resolvedRoot)` without canonical `realpath` ancestor checks, and did not reject repository root, workspace roots, public web ancestors, or Windows drive-relative paths.
- **Affected Files:** `apps/api/src/common/config/storage.config.ts`, `apps/api/test/infrastructure/stage-4b5-storage-fingerprint-appnumber.test.ts`.
- **Implemented Resolution:** Added `resolveCanonicalPathThroughNearestExistingAncestor()` and `resolveCanonicalReferenceDir()` with Windows case-insensitive path comparison; rejects empty/blank, control chars, UNC (`\\...`, `//...`), Windows drive-relative (`C:foo`), filesystem roots, repository root, workspace roots (`apps`, `apps/api`, `apps/web`, `apps/worker`, `packages`, `docs`), public web directory, public web ancestors, and symlink/junction aliases pointing into `apps/web/public` or unsafe parents. Performs zero directory creation at resolution/import time.
- **Verification Evidence:** Verified by R-03 tests in `stage-4b5-storage-fingerprint-appnumber.test.ts`, including real NTFS junction alias to `apps/web/public`, `process.chdir()` working-directory independence, and non-creation of missing safe directories at config resolution time.
- **Remaining Limitations:** Target Linux deployment paths must be verified on Linux host configuration during deployment.
- **Final Finding Status:** **RESOLVED**

### R-04 — Fingerprint Input Integrity (`MEDIUM`)
- **Root Cause:** `Rfc8785RequestFingerprintService.computePublicApplicationFingerprint()` coerced `privacyConsent` via `Boolean(input.privacyConsent)` (turning `"false"` into `true`) and ignored `resumeContent` whenever `resumeSha256` was also supplied.
- **Affected Files:** `apps/api/src/infrastructure/services/rfc8785-request-fingerprint.service.ts`, `apps/api/test/infrastructure/stage-4b5-storage-fingerprint-appnumber.test.ts`.
- **Implemented Resolution:** Enforced strict `typeof input.privacyConsent === 'boolean'` (rejecting strings, numbers, null, undefined, objects, arrays) while preserving distinction between boolean `true` and `false`. Enforced strict `Uint8Array` non-empty check on `resumeContent`, strict 64-char lowercase hex check on `resumeSha256`, and mandatory equality verification whenever both are provided.
- **Verification Evidence:** Verified by R-04 tests in `stage-4b5-storage-fingerprint-appnumber.test.ts` covering all invalid consent types, matching vs conflicting `resumeContent` + `resumeSha256`, NIST SHA-256 vectors, RFC 8785 canonicalization vectors, and volatile metadata / `originalFilename` exclusion.
- **Remaining Limitations:** Public submission consent eligibility (`privacyConsent === true`) and single-buffer validation/fingerprinting/storage wiring remain Stage 4B.6 application-layer responsibilities.
- **Final Finding Status:** **RESOLVED**

### R-05 — Node.js Runtime Standardization (`MEDIUM`, Decision PO-4B.5-04)
- **Root Cause:** Root `package.json` declared `"node": ">=20.0.0"` while `resume-file.validator.ts` used `node:zlib.crc32` (introduced in Node.js v22.2.0 / v20.15.0). Product Owner subsequently standardized RMS on Node.js `v24.22.2`.
- **Affected Files:** `package.json`, `apps/api/package.json`, `apps/web/package.json`, `apps/worker/package.json`, `.nvmrc`, `README.md`, `docs/PROJECT.md`, `docs/ARCHITECTURE.md`, `docs/STAGE-4B.2-CANDIDATE-PUBLIC-APPLICATION-DESIGN.md`, `docs/RMS-PROJECT-STATUS-AND-ROADMAP-AUDIT.md`.
- **Implemented Resolution:** Updated `engines.node` to `">=24.22.2 <25"` in root and app manifests (preserving `"pnpm": ">=9.0.0"`), created `.nvmrc` with `24.22.2`, verified native `node:zlib.crc32` (`cbf43926` for `"123456789"`), verified native `argon2` hash/verify, Prisma 6.19.3, NestJS API build, Next.js 15.5.29 web build, and worker build on Node.js `v24.22.2`.
- **Verification Evidence:** Actual commands executed on Node.js `v24.22.2` and `pnpm` `12.11.2` (Section 15). Zero lockfile changes or dependency upgrades required.
- **Remaining Limitations:** Local development runtime (`v24.22.2` on Windows) is verified; target Linux production VPS runtime verification remains a deployment-time requirement.
- **Final Finding Status:** **RESOLVED**

### R-06 — Legacy Application Number Generation (`LOW`)
- **Root Cause:** `ApplicationNumber.generate(date = new Date(), suffix = 'A1B2C')` exposed a deterministic fixed-suffix helper unsuitable for production use.
- **Affected Files:** `apps/api/src/modules/application/domain/value-objects/application-number.vo.ts`, `apps/api/test/infrastructure/stage-4b5-storage-fingerprint-appnumber.test.ts`.
- **Implemented Resolution:** Audited all monorepo callers (`0` callers across `apps/` and `packages/`) and removed `ApplicationNumber.generate()`. Retained `ApplicationNumber.fromParts(date, randomSuffix)` (explicit suffix required), `ApplicationNumber.create()` (canonical `MSO-YYMMDD-XXXXX` + historical `APP-YYYYMMDD-XXXXX`), and `CryptoApplicationNumberGenerator` (`crypto.randomInt`, WIB UTC+7).
- **Verification Evidence:** Verified `'generate' in ApplicationNumber === false`, WIB date boundaries (`261203`, `261204`, `270101`, `280229`), CSPRNG non-fixed suffixes, invalid date rejection, and historical `APP-20260115-X9Y8Z` rehydration.
- **Remaining Limitations:** Transactional collision retry (max 5 attempts) remains Stage 4B.6 scope.
- **Final Finding Status:** **RESOLVED**

### R-07 — Partial File Promotion Failure (`MEDIUM`)
- **Root Cause:** `LocalPrivateFileStorageAdapter.moveToClean()` executed `fs.link(sourcePath, destPath)` followed by `fs.unlink(sourcePath)` with no ownership-tracked compensation if `unlink(sourcePath)` failed.
- **Affected Files:** `apps/api/src/infrastructure/services/local-private-file-storage.adapter.ts`, `apps/api/test/infrastructure/stage-4b5-storage-fingerprint-appnumber.test.ts`.
- **Implemented Resolution:** Added pre-check rejecting unsafe destination (symlink/directory) and existing destination (`EEXIST`), tracked `destCreatedByThisCall`, added ownership-tracked compensation on `unlink(sourcePath)` failure that first confirms `sourcePath` still exists via `lstat` (so the only remaining valid file is NEVER deleted), unlinks only the newly created `destPath` when source is confirmed present, preserves the original `StorageOperationException` if compensation fails or state is ambiguous, and logs sanitized diagnostics using relative keys only (zero absolute paths or PII). Added optional `fsOpsOverrides` on `withCustomRoot()` for fault-injection testing without altering `IFileStoragePort`.
- **Verification Evidence:** Verified by 8 fault-injection and promotion scenarios in `stage-4b5-storage-fingerprint-appnumber.test.ts` (missing source, destination collision, unsafe destination, link failure, unlink failure + successful compensation, failed compensation preserving original exception, ambiguous outcome preserving sole valid copy, repeated promotion, and untouched sentinel files).
- **Remaining Limitations:** Antivirus scanning and automated quarantine-to-clean workflow remain Stage 4F scope.
- **Final Finding Status:** **RESOLVED**

---

## 6. Dependency Assessment & Formal Proposal (R-01 Blocker)

### 6.1 Existing Direct Dependencies (`apps/api/package.json`)
- `@nestjs/common`, `@nestjs/core`, `@nestjs/platform-express`, `@prisma/client`, `@repo/api-contracts`, `@repo/shared-types`, `argon2`, `cookie-parser`, `jose`, `reflect-metadata`, `rxjs`, `zod`.
- **Assessment:** None provides ZIP archive parsing or W3C XML 1.0 / namespace-aware XML parsing. No undeclared transitive dependencies were used.

### 6.2 Actual Dependency Changes Made in This Turn
- **None.** Zero packages were installed, upgraded, or removed. `pnpm-lock.yaml` was not modified.

### 6.3 Formal Dependency Proposal for Product Owner Approval (R-01)

#### Proposed Package A: `yauzl` (plus devDependency `@types/yauzl`)
1. **Package name:** `yauzl` (runtime dependency in `apps/api/package.json`) and `@types/yauzl` (devDependency in `apps/api/package.json`).
2. **Exact proposed version:** `yauzl@3.4.0` and `@types/yauzl@3.4.0`.
3. **Purpose:** Spec-compliant, lazy, streaming ZIP archive reader for DOCX container validation (EOCD/central directory validation, local header consistency, data descriptor handling, encryption/multi-disk/ZIP64 detection, bounded streaming decompression of **every** archive entry with CRC32 verification).
4. **Why existing dependencies are insufficient:** Node.js built-in `node:zlib` only provides raw deflate/inflate and CRC32—not ZIP container parsing—and no approved direct dependency parses ZIP structures.
5. **Node.js v24.22.2 compatibility:** Compatible (`engines.node: ">=12"`, pure JS using standard Node.js `Buffer`/`fs`/`zlib` APIs).
6. **Maintenance status:** Actively maintained (npm `3.4.0`, `time.modified: 2026-06-07T12:57:28.479Z`).
7. **Known security considerations:** Designed specifically for security-conscious ZIP reading (`lazyEntries: true`, strict validation of central directory and filenames by default, rejects malformed/traversal paths when configured). Must still wrap every entry's `openReadStream` with explicit byte-count, total-bytes, expansion-ratio, entry-count, and overlapping-range guards.
8. **License:** MIT (`yauzl` and `@types/yauzl`).
9. **Expected direct and transitive dependencies:** `yauzl@3.4.0` has 1 tiny transitive dependency: `pend@~1.2.0` (MIT, zero sub-dependencies). `@types/yauzl@3.4.0` is dev-only types (`@types/node`).
10. **Resource-limit enforcement strategy:** Open in-memory buffer with `yauzl.fromBuffer(buffer, { lazyEntries: true, decodeStrings: true, validateEntrySizes: true })`; enforce max `200` entries, overlapping local-entry byte range detection, bounded stream reader aborting immediately at `10 MiB` per entry / `25 MiB` total / `100x` expansion ratio / `5 MiB` XML inspection cap, and verify `node:zlib.crc32` on actual decompressed bytes for **all** entries.
11. **Unsafe XML handling strategy:** N/A (handled by `fast-xml-parser` below).
12. **Expected `package.json` and lockfile changes:** Add `"yauzl": "3.4.0"` to `apps/api/package.json` `dependencies`, `"@types/yauzl": "3.4.0"` to `devDependencies`, and update `pnpm-lock.yaml`.
13. **Expected test impact:** Enables full Section 4.6 DOCX ZIP test coverage (data descriptors, corrupted non-mandatory entries, overlapping entries, local/CD mismatch, CRC32 tampering, bounded streaming decompression).

#### Proposed Package B: `fast-xml-parser`
1. **Package name:** `fast-xml-parser` (runtime dependency in `apps/api/package.json`; bundles its own TypeScript declarations).
2. **Exact proposed version:** `fast-xml-parser@5.12.1`.
3. **Purpose:** Strict XML well-formedness validation (`XMLValidator.validate`) and safe DOM/object parsing (`XMLParser`) for OOXML parts (`[Content_Types].xml`, `_rels/.rels`, `word/document.xml`) with namespace-aware element and attribute semantic verification.
4. **Why existing dependencies are insufficient:** No approved direct dependency parses XML; regex/substring matching cannot verify XML well-formedness, namespace URI bindings, attribute ownership on the same element, or encoding/CDATA/comment edge cases.
5. **Node.js v24.22.2 compatibility:** Compatible (pure JavaScript/TypeScript, no native addons).
6. **Maintenance status:** Actively maintained (npm `5.12.1`, `time.modified: 2026-11-13T09:55:51.414Z`).
7. **Known security considerations:** Must explicitly disable entity/DTD processing (`processEntities: false`, `allowBooleanAttributes: false`, `ignoreAttributes: false`) and reject any `<!DOCTYPE` or `<!ENTITY` declarations prior to parsing; performs zero external network or filesystem fetches.
8. **License:** MIT.
9. **Expected direct and transitive dependencies:** 6 small runtime dependencies (`strnum@^2.5.1`, `is-unsafe@^2.0.3`, `xml-naming@^0.3.0`, `fast-xml-builder@^1.3.2`, `@nodable/entities@^3.1.0`, `path-expression-matcher@^1.6.2`).
10. **Resource-limit enforcement strategy:** Enforce `MAX_DOCX_XML_INSPECTION_BYTES` (5 MiB) before passing UTF-8/UTF-16 decoded XML text to `XMLValidator.validate()` and `XMLParser`.
11. **Unsafe XML handling strategy:** Reject `<!DOCTYPE` / `<!ENTITY`, disable `processEntities`, reject `TargetMode="External"`, and verify exact XML namespace URIs (`http://schemas.openxmlformats.org/package/2006/content-types`, `http://schemas.openxmlformats.org/package/2006/relationships`, `http://schemas.openxmlformats.org/wordprocessingml/2006/main`) and root/child element relationships.
12. **Expected `package.json` and lockfile changes:** Add `"fast-xml-parser": "5.12.1"` to `apps/api/package.json` `dependencies` and update `pnpm-lock.yaml`.
13. **Expected test impact:** Enables full Section 4.6 OOXML XML test coverage (malformed XML containing marker strings, wrong namespaces, mismatched `<Override>` / `<Relationship>` elements, external entities, UTF-8/BOM handling).

---

## 7. Node.js Runtime Standardization (PO-4B.5-04)

- **Actual Observed Runtime:** Node.js `v24.22.2`, `pnpm` `12.11.2`.
- **Approved Runtime Baseline:** Node.js `v24.22.2` (Node.js 24 LTS), engine constraint `>=24.22.2 <25`.
- **Package Engine Changes:** Updated `engines.node` to `">=24.22.2 <25"` in `package.json` (preserving `"pnpm": ">=9.0.0"`), `apps/api/package.json`, `apps/web/package.json`, and `apps/worker/package.json`.
- **Version Pinning:** Created `.nvmrc` with `24.22.2`.
- **Native CRC32 Verification:** `typeof require('node:zlib').crc32 === 'function'`; `crc32(Buffer.from('123456789')) === 0xcbf43926`.
- **Dependency Compatibility on Node.js `v24.22.2`:**
  - `argon2@0.45.2` (native addon): Verified runtime `argon2.hash` + `argon2.verify` -> `ARGON2_OK: true`.
  - `@prisma/client@6.19.3` / `prisma@6.19.3`: Verified `prisma validate`, `prisma generate`, and PostgreSQL integration tests.
  - `@nestjs/*@10.4.15`, `jose@6.2.18`, `zod@4.6.7`, `typescript@~5.7.3`, `eslint@8.57.1`, `tsx@4.23.15`: All verified via typecheck, lint, build, and test execution.
  - `next@15.5.29` / `react@19.0.0`: Verified via `apps/web` `next build` (compiled and statically generated 4/4 pages) and `tsc --noEmit`.
  - `@repo/worker`: Verified via `tsc`, `tsc --noEmit`, and `eslint`.
- **Remaining Deployment Verification Requirement:** Production Linux VPS Node.js `v24.22.2` runtime and native `argon2` binary loading must still be verified on the target Linux host prior to production release.

---

## 8. Created and Modified Files

| File | Action | Purpose |
|---|---|---|
| `.nvmrc` | Created | Pin official Node.js runtime `24.22.2` (PO-4B.5-04 / R-05). |
| `package.json` | Modified | Update `engines.node` to `>=24.22.2 <25` (preserving `pnpm >=9.0.0`). |
| `apps/api/package.json` | Modified | Add `engines.node: ">=24.22.2 <25"`. |
| `apps/web/package.json` | Modified | Add `engines.node: ">=24.22.2 <25"`. |
| `apps/worker/package.json` | Modified | Add `engines.node: ">=24.22.2 <25"`. |
| `apps/api/src/common/config/storage.config.ts` | Modified | Canonical `realpath` ancestor validation, workspace/repo/public-ancestor/drive-relative rejections (R-03). |
| `apps/api/src/infrastructure/services/local-private-file-storage.adapter.ts` | Modified | Ancestor-first non-recursive directory initialization (R-02) + ownership-tracked `moveToClean()` compensation with injectable `fsOps` (R-07). |
| `apps/api/src/infrastructure/services/rfc8785-request-fingerprint.service.ts` | Modified | Strict boolean `privacyConsent` + `resumeContent`/`resumeSha256` consistency enforcement (R-04). |
| `apps/api/src/modules/application/domain/value-objects/application-number.vo.ts` | Modified | Remove legacy fixed-suffix `ApplicationNumber.generate()` helper (R-06). |
| `apps/api/test/infrastructure/stage-4b5-storage-fingerprint-appnumber.test.ts` | Modified | Expanded tests for R-02, R-03, R-04, R-05, R-06, R-07 (including junctions, fault injection, sentinels, CRC32 vector, strict consent, digest mismatch). |
| `README.md`, `docs/PROJECT.md`, `docs/ARCHITECTURE.md`, `docs/SECURITY.md`, `docs/STAGE-4B.2-CANDIDATE-PUBLIC-APPLICATION-DESIGN.md`, `docs/RMS-PROJECT-STATUS-AND-ROADMAP-AUDIT.md` | Modified | Reconciled Node.js `v24.22.2` runtime baseline, Stage 4B.5 hardening amendments, and R-01 dependency approval blocker. |
| `docs/STAGE-4B.5-REVIEW-FIX-REPORT.md` | Created | This review-fix report. |

---

## 9. DOCX Security Validation (R-01 Status)

- Existing bounded thresholds remain unchanged (`200` entries, `10 MiB`/entry, `25 MiB` total, `100x` ratio above `1 KiB`, `5 MiB` XML inspection).
- Format validation is explicitly **not** antivirus scanning; all uploaded files remain `PENDING` in `quarantine/resumes/` until Stage 4F scanning.
- Full upgrade to maintained ZIP (`yauzl@3.4.0`) and XML (`fast-xml-parser@5.12.1`) parsers with complete archive entry verification, overlapping-entry rejection, data-descriptor support, strict XML well-formedness, and namespace-aware OOXML validation is **BLOCKED — APPROVAL REQUIRED** awaiting Product Owner sign-off on Section 6.3.

---

## 10. Filesystem Security (R-02 & R-03)

- **Canonical Root Validation:** `resolveFileStorageRoot()` validates both lexical and canonical (`realpath` via nearest existing ancestor) paths without creating directories. Rejects empty/blank, control chars, UNC, Windows drive-relative (`C:foo`), filesystem root, repo root, workspace roots, public web dir, public web ancestors, and symlink/junction aliases.
- **Safe Initialization:** `initializeDirectories()` re-validates root config, inspects existing ancestors via `lstat` + `realpath` before creating any missing segment one-by-one (`recursive: false`), handles concurrent `EEXIST`, and revalidates containment after creation.
- **Residual TOCTOU Limitation:** Node.js `fs/promises` does not provide portable `openat`/`O_NOFOLLOW` directory-fd syscalls across Windows and POSIX; OS-level permissions remain required defense-in-depth.

---

## 11. Fingerprint Integrity (R-04)

- Strict runtime `typeof input.privacyConsent === 'boolean'` check (zero `Boolean()` coercion).
- Enforces `Uint8Array` non-empty `resumeContent`, 64-char lowercase hex `resumeSha256`, and strict digest equality when both are supplied.
- Preserves RFC 8785 JCS canonicalization (UTF-16 key sort, `-0 -> 0`, rejects `NaN`, `Infinity`, `undefined`, `BigInt`, lone surrogates, non-plain objects, circular refs) and excludes volatile metadata and `originalFilename`.
- Verified against NIST SHA-256 test vectors (`""`, `"abc"`) and RFC 8785 Section 3.2.3 vectors.

---

## 12. Application Number Compatibility (R-06)

- Removed deterministic fixed-suffix `ApplicationNumber.generate()` (0 callers across monorepo).
- Production generation exclusively uses `CryptoApplicationNumberGenerator` (`crypto.randomInt`, `MSO-YYMMDD-XXXXX`, 16 chars, `Asia/Jakarta` WIB UTC+7).
- Verified WIB midnight (`261203` -> `261204`), year-end (`270101`), leap day (`280229`), controlled random provider, invalid date rejection, and historical `APP-YYYYMMDD-XXXXX` rehydration.

---

## 13. File Promotion Failure Handling (R-07)

- `moveToClean()` rejects missing/non-regular/symlink sources and unsafe/existing destinations without overwriting.
- Tracks `destCreatedByThisCall` so pre-existing destinations are never deleted.
- On `unlink(sourcePath)` failure: verifies `sourcePath` still exists via `lstat` before unlinking `destPath` (so the only remaining valid file is **never** deleted).
- On compensation failure or ambiguous source state: preserves the original `StorageOperationException` and logs a sanitized NestJS warning containing only relative storage keys (`quarantine/resumes/<uuid>.<ext>`, `clean/resumes/<uuid>.<ext>`) with zero absolute paths or candidate PII for manual/reaper reconciliation.

---

## 14. Acceptance Coverage Matrix

| Area | Criterion | Status | Evidence |
|---|---|---|---|
| Storage Config (R-03) | Default root, cwd independence, canonical public exclusion, unsafe ancestor/alias/workspace/drive-relative/UNC rejection, no dir creation on import/resolve | **PASS** | `storage.config.ts`; `stage-4b5-storage-fingerprint-appnumber.test.ts` (Suite A, 4 tests) |
| Directory Init (R-02) | Ancestor-first validation, junction/symlink/non-dir/EACCES rejection with zero outside side effects, idempotent & concurrent init | **PASS** | `local-private-file-storage.adapter.ts`; `stage-4b5-storage-fingerprint-appnumber.test.ts` (Suite A) |
| File Validation — PDF & Limits | Valid PDF, exact 5 MiB, 5 MiB + 1, empty, extension/MIME mismatch, invalid PDF signature, filename sanitization | **PASS** | `resume-file.validator.ts`; `stage-4b5-storage-fingerprint-appnumber.test.ts` (Suite B) |
| File Validation — DOCX (R-01) | Maintained ZIP + namespace-aware XML parser, full-archive decompression/CRC/overlap/data-descriptor validation | **BLOCKED** | Blocked pending PO approval of `yauzl@3.4.0` + `fast-xml-parser@5.12.1` (Section 6.3) |
| Filesystem Ops & Promotion (R-07) | Exclusive `wx` write, UUID key, traversal/junction containment, idempotent delete, moveToClean collision/compensation/failed-compensation/ambiguous preservation, sentinels | **PASS** | `local-private-file-storage.adapter.ts`; `stage-4b5-storage-fingerprint-appnumber.test.ts` (Suite C, 3 tests) |
| Request Fingerprint (R-04) | Strict boolean consent, bytes/digest consistency, RFC 8785 & NIST SHA-256 vectors, volatile & filename exclusion | **PASS** | `rfc8785-request-fingerprint.service.ts`; `stage-4b5-storage-fingerprint-appnumber.test.ts` (Suite D, 3 tests) |
| Application Number (R-06) | `MSO-YYMMDD-XXXXX` WIB boundaries, CSPRNG, legacy `generate()` removed, historical `APP-YYYYMMDD-XXXXX` rehydration | **PASS** | `application-number.vo.ts`, `crypto-application-number.generator.ts`; Suite E + `application.domain.test.ts` |
| Node.js Runtime (R-05) | Node `v24.22.2` verified, native `zlib.crc32` vector, `argon2`, Prisma, API/web/worker builds, engine constraints + `.nvmrc` | **PASS** | Section 7 & Section 15 verification commands |
| Stage 4B.4 / Prior Regression | Domain purity (45 files), core ports (25 files), DI wiring, Stage 4B.4 PostgreSQL (10/10), Vacancy PostgreSQL (12/12) | **PASS** | Section 15 test results |

---

## 15. Automated Test & Verification Results

All commands executed on **Node.js `v24.22.2`**, **`pnpm` `12.11.2`**, **PostgreSQL `18.3`** (Windows):

| # | Command | Exit | Suites | Tests | Pass | Fail | Skip | Duration / Notes |
|---|---|---|---|---|---|---|---|---|
| 1 | `node --version; pnpm --version; node -e "...zlib.crc32..."` | `0` | — | — | — | — | — | `v24.22.2`, `pnpm 12.11.2`, `CRC32_TYPE: function`, `CRC32_VEC: cbf43926` |
| 2 | `pnpm --filter @repo/api exec node -e "...argon2..."` | `0` | — | — | — | — | — | `ARGON2_OK: true NODE: v24.22.2` |
| 3 | `pnpm --filter @repo/api exec tsx --test test/infrastructure/stage-4b5-storage-fingerprint-appnumber.test.ts` | `0` | 6 | 15 | 15 | 0 | 0 | `1834.19ms` (includes R-02, R-03, R-04, R-05, R-06, R-07 tests) |
| 4 | `pnpm --filter @repo/api exec tsx --test test/infrastructure/stage-4b5-... test/domain/domain-purity-ast.test.ts test/application/core-ports.test.ts test/domain/application.domain.test.ts test/domain/candidate.domain.test.ts test/domain/vacancy.domain.test.ts test/application/vacancy.use-cases.test.ts test/infrastructure/persistence-module-di.test.ts` | `0` | 25 | 79 | 79 | 0 | 0 | `1693.83ms` |
| 5 | `pnpm --filter @repo/api exec tsx --test test/integration/stage-4b4-repositories-postgresql.integration.test.ts` | `0` | 6 | 10 | 10 | 0 | 0 | `12706.88ms` (disposable schema created & dropped) |
| 6 | `pnpm --filter @repo/api exec tsx --test test/application/vacancy.application.test.ts test/infrastructure/prisma-job-vacancy.repository.test.ts` | `0` | 1 | 12 | 12 | 0 | 0 | `4347.97ms` |
| 7 | `pnpm --filter @repo/api prisma:validate; prisma:generate; exec prisma migrate status` | `0` | — | — | — | — | — | Schema valid; Prisma Client 6.19.3 generated; 10/10 migrations up to date |
| 8 | `pnpm typecheck` | `0` | — | — | — | — | — | 7/7 workspace projects passed `tsc --noEmit` |
| 9 | `pnpm --filter @repo/api lint` | `0` | — | — | — | — | — | 0 errors, 0 warnings |
| 10 | `pnpm build` | `0` | — | — | — | — | — | Packages + NestJS API + Next.js 15.5.29 web (4/4 pages) + Worker all built |
| 11 | `git check-ignore -v storage/app/private/...` (4 paths) | `0` | — | — | — | — | — | All 4 ignored by `storage/.gitignore:2:*` |
| 12 | `git diff --check` | `0` | — | — | — | — | — | 0 whitespace issues |

---

## 16. Database Preservation

- **Authorized Database / Schema:** `mso_recruitment` / `public` on `localhost:5432` (PostgreSQL `18.3`).
- **Migrations Applied:** `10` (0 failed, 0 pending, 0 new migrations created or applied).
- **Before & After Row Counts:** Identical (`roles: 5`, all other 17 tables: `0`, `invalid_candidate_rows: 0`, `invalid_application_rows: 0`, `duplicate_active_apps: 0`).
- **Disposable Schema Cleanup:** Verified only `public` remains in `information_schema.schemata` (zero leftover test schemas).

---

## 17. Filesystem Cleanup

- All filesystem tests executed under uniquely prefixed `os.tmpdir()` directories (`rms-stage4b5-test-<hex>-*`).
- Verified teardown in `after()` hook: directory removed and `fs.stat(tempTestRoot)` rejected (`ENOENT`).
- Sentinel files outside test roots and inside quarantine/clean directories remained byte-for-byte unchanged.
- No files written to repository `storage/app/private`.

---

## 18. Git and Configuration Safety

- All 4 representative storage paths confirmed ignored via `git check-ignore -v` (`storage/.gitignore:2:*`).
- Zero CV files, test fixtures, credentials, or `.env` modifications committed or staged.
- `pnpm-lock.yaml` untouched; zero unapproved dependencies installed.

---

## 19. Documentation Reconciliation

Explicit dated amendments added (preserving all historical decisions) in:
- `README.md` (Node.js `v24.22.2` runtime baseline + `.nvmrc` + native `zlib.crc32`)
- `docs/PROJECT.md` (Node.js `v24.22.2` stack entry superseding Node.js 20)
- `docs/ARCHITECTURE.md` (Section 12: PO-4B.5-04 + R-02/R-03/R-04/R-06/R-07 hardening + R-01 dependency gate)
- `docs/SECURITY.md` (Section 14: canonical root validation, ancestor-first init, TOCTOU note, moveToClean contract, R-01 gate)
- `docs/STAGE-4B.2-CANDIDATE-PUBLIC-APPLICATION-DESIGN.md` (PO-4B.5-03 tightening, PO-4B.5-04, R-01 gate)
- `docs/RMS-PROJECT-STATUS-AND-ROADMAP-AUDIT.md` (Section 16 status updated to `REVIEW FIX BLOCKED — PRODUCT OWNER APPROVAL REQUIRED`)

---

## 20. Remaining Risks and Limitations

1. **R-01 Blocker (HIGH):** Custom ZIP/string OOXML validation remains active until Product Owner approves installing `yauzl@3.4.0` (+ `@types/yauzl@3.4.0`) and `fast-xml-parser@5.12.1`.
2. **Platform Limitation (Windows vs Linux):** NTFS directory junctions were verified on Windows; POSIX symbolic-link behavior and target Linux production runtime (`v24.22.2` + `argon2` + `0750`/`0640` modes) require verification on the target Linux VPS.
3. **Residual TOCTOU Window:** Node.js `fs/promises` lacks portable `openat`/`O_NOFOLLOW` directory-fd syscalls; OS-level permissions remain required defense-in-depth.
4. **Deferred Stage 4B.6 Responsibilities:** `SubmitPublicApplication`, `ListCandidates`, `GetCandidateDetail`, same-transaction idempotency claim/finalization, eligibility clock after `FOR SHARE` lock, 5-attempt application number collision retry, and single-buffer validate-fingerprint-store orchestration.
5. **Deferred Stage 4F Responsibilities:** ClamAV antivirus scanning, quarantine-to-clean promotion worker, protected CV download endpoints, scheduled orphan-file reaper, and email outbox consumer.

---

## 21. Readiness for Independent Review & Completion Gate

- **R-01:** **BLOCKED — APPROVAL REQUIRED** (awaiting Product Owner approval for `yauzl@3.4.0`, `@types/yauzl@3.4.0`, and `fast-xml-parser@5.12.1`)
- **R-02:** **RESOLVED**
- **R-03:** **RESOLVED**
- **R-04:** **RESOLVED**
- **R-05:** **RESOLVED**
- **R-06:** **RESOLVED**
- **R-07:** **RESOLVED**

**Final Completion Gate Status:**

**STAGE 4B.5 — REVIEW FIX BLOCKED — PRODUCT OWNER APPROVAL REQUIRED**
