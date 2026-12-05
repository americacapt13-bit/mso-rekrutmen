# RMS — Stage 4B.6A.2 Technical Design Review Fix Report

**Date:** 5 December 2026  
**Project:** Recruitment Management System (RMS)  
**Repository:** `americacapt13-bit/mso-rekrutmen`  
**Branch:** `main`  
**Technical Design Baseline Commit:** `15f449f5be5359608a1a10708ab89f17f54c2ac1`  
**Approved Stage 4B.6A.1 Baseline:** `76a413e749cd08a9d651cf762116eecd5ee95ea1`  
**Approved Stage 4B.6 Closure Baseline:** `bd8eff3b919b2c09ac8531bb18b1ada8a8027bf7`  
**Approved Stage 4B.5 Closure Baseline:** `fb1d8309e22319bff2aa8654d14783e85aa97a30`  
**Runtime Baseline:** Node.js `v24.22.2` (`>=24.22.2 <25`), `pnpm 12.11.2`, PostgreSQL `18.3`  
**Status:** **STAGE 4B.6A.2 — TECHNICAL DESIGN REVIEW FIX COMPLETED — WAITING FOR INDEPENDENT REVIEW & PRODUCT OWNER APPROVAL**

---

## 1. Executive Summary

This report documents the targeted, documentation-only technical design review fix for **Stage 4B.6A.2 (Privacy Policy Management Technical Design)**. All six independent review findings (**TD-01** through **TD-06**) have been resolved at the technical design level (**Design Resolved**), and all six newly approved Product Owner decisions (**OD-01** through **OD-06**) have been formally incorporated into `docs/STAGE-4B.6A.2-PRIVACY-POLICY-MANAGEMENT-TECHNICAL-DESIGN.md` and reconciled across affected living documentation.

Zero production code, Prisma schema, migration, test, dependency manifest, lockfile, or development database mutations were performed.

---

## 2. Repository and Baseline Verification

- **Branch:** `main`
- **HEAD:** `15f449f5be5359608a1a10708ab89f17f54c2ac1` (exact match to expected Stage 4B.6A.2 technical design baseline)
- **Initial Working Tree:** Clean (`git status --short` empty)
- **Runtime:** Node.js `v24.22.2`, `pnpm 12.11.2`, PostgreSQL `18.3`
- **Baseline Discrepancies:** None

---

## 3. Stage Status Before Correction

- Stage 4B: `6 of 9` substages approved & closed (`~66.7%`).
- Stage 4B.6A: `1 of 7` substages approved & closed (`~14.3%`; Stage 4B.6A.1 **APPROVED & CLOSED** @ `76a413e749cd08a9d651cf762116eecd5ee95ea1`).
- Stage 4B.6A.2: Completed initial technical design (`15f449f5...`), requiring targeted correction for `TD-01`..`TD-06` and incorporation of `OD-01`..`OD-06`.

---

## 4. Source-of-Truth Documents Reviewed

`README.md`, `docs/PROJECT.md`, `docs/ARCHITECTURE.md`, `docs/DATABASE.md`, `docs/RBAC.md`, `docs/SECURITY.md`, `docs/UI-UX.md`, `docs/RMS-PROJECT-STATUS-AND-ROADMAP-AUDIT.md`, `docs/STAGE-4B.6A.1-PRIVACY-POLICY-MANAGEMENT-AUDIT.md`, `docs/STAGE-4B.6A.2-PRIVACY-POLICY-MANAGEMENT-TECHNICAL-DESIGN.md`, and `STAGE-4B.6` implementation/review-fix/final-correction reports.

---

## 5. Existing Source Files Inspected

- `apps/api/prisma/schema.prisma` & `apps/api/prisma/migrations/*`
- `apps/api/src/infrastructure/database/prisma-unit-of-work.ts` (`PRISMA_TX_TIMEOUT_MS = 10000`, `pg_advisory_xact_lock(int4, int4)`)
- `apps/api/src/infrastructure/database/advisory-lock.helper.ts` (`derivePublicApplicationAdvisoryLockKeys`)
- `apps/api/src/infrastructure/database/database-error.mapper.ts` (`40P01`/`P2034` -> `InfrastructureTransientDatabaseException`, `55P03` -> `InfrastructureLockNotAvailableException`)
- `apps/api/src/modules/application/application/ports/public-application.ports.ts` (`IPrivacyPolicyProvider`)
- `apps/api/src/infrastructure/services/env-privacy-policy.provider.ts`
- `apps/api/src/modules/application/application/use-cases/submit-public-application.use-case.ts`
- `apps/api/src/infrastructure/repositories/prisma-job-application.repository.ts`
- `apps/api/test/integration/postgres-test-harness.ts` (`stage4a5_it|stage4a8_e2e|stage4b4_it|stage4b6_it`)
- `apps/api/package.json`

---

## 6. Previously Approved Product Owner Decisions Preserved

- `PO-4B.6-01` through `PO-4B.6-08` (centralized HR, recruiter assignment scope, Stage 4D interviewers, Settings > Privacy Policy, Stage 4B.6A, planned initial version `1.0`, 48h idempotency replay across rotations).
- `PO-4B.6A-01` through `PO-4B.6A-12` (dedicated module, manual version + suggestion, restricted Markdown, audited draft deletion, no archived reactivation, centralized HR publish without dual-approval, FK + version string, Strategy B locking, internal-only history, DB-backed provider without env fallback, deferred retention, restricted consent metadata permission).

---

## 7. Newly Approved `OD-01` through `OD-06` Decision Register

| ID | Status | Approved Specification |
| --- | --- | --- |
| **OD-01** | **APPROVED** | Never-published deleted draft versions may be reused (`UNIQUE (version)`); published versions can never be reused; draft deletion audited with distinct `policyId` UUID; no version-reservation table in MVP. |
| **OD-02** | **APPROVED** | Both `expectedRevision` and `expectedActivePolicyId` (`string \| null`, explicit `null` for first publication; omitted/undefined/empty rejected `400`) are mandatory on publication. |
| **OD-03** | **APPROVED** | Public endpoint returns `Cache-Control: no-cache` + strong `ETag` over exact serialized response (no positive freshness window; `no-store` on `404`/`500`/`503`). |
| **OD-04** | **APPROVED IN PRINCIPLE** | `marked` lexer-only Markdown validation concept approved; exact package version installation remains separately gated before Stage 4B.6A.5. |
| **OD-05** | **APPROVED** | Every successful authorized consent metadata list query emits mandatory fail-closed `PRIVACY_POLICY_CONSENTS_VIEWED` audit event (minimal metadata only; zero PII/body). |
| **OD-06** | **APPROVED** | No standalone manual deactivate/archive operations in MVP; archival occurs only inside atomic replacement publication; legal copy & retention remain pre-production prerequisites. |

---

## 8. Independent Review Finding Summary (`TD-01`..`TD-06`)

| Finding ID | Severity | Root Cause | Correction | Affected Documents | Acceptance Criteria (Future Tests) | Status | Limitations |
| --- | :---: | --- | --- | --- | --- | --- | --- |
| **TD-01** | Medium | Nullable `privacy_policy_id` allowed direct SQL inserts without policy reference even post-cutover. | Two-phase DB enforcement: Phase A (4B.6A.3) compatibility + Phase B (4B.6A.5) `BEFORE INSERT` trigger requiring `NEW.privacy_policy_id IS NOT NULL` & `status = 'ACTIVE'` (preserving legacy rows & updates). | `STAGE-4B.6A.2` (§17, §37, §42), `DATABASE.md`, `SECURITY.md` | `DB-14`..`DB-18`, `PI-01`..`PI-12` | **Design Resolved** | Not yet implemented or executed; Phase B migration requires separate dev DB approval. |
| **TD-02** | Medium | Publication pseudocode conditionally skipped `expectedActivePolicyId` when `undefined`. | Mandatory `PublishPrivacyPolicyCommand` (`expectedRevision` + `expectedActivePolicyId: string \| null`) + unconditional post-lock equality check + `.strict()` Zod rejection of omitted/empty values (`400`). | `STAGE-4B.6A.2` (§26, §32, §42), `ARCHITECTURE.md` | `UC-06`..`UC-08`, `HT-02`, `CT-01`..`CT-02` | **Design Resolved** | Implementation & HTTP validation deferred to 4B.6A.5/6. |
| **TD-03** | Medium | Proposed trigger did not block direct `INSERT` as `ACTIVE`/`ARCHIVED`, `DRAFT → ARCHIVED`, draft mutation during activation, or standalone archival leaving 0 active policies. | Complete `BEFORE INSERT OR UPDATE OR DELETE` trigger `trg_protect_privacy_policy_lifecycle` + `DEFERRABLE INITIALLY DEFERRED` constraint trigger `trg_enforce_replacement_on_policy_archive`. | `STAGE-4B.6A.2` (§11, §16, §42), `DATABASE.md`, `SECURITY.md` | `DB-04`..`DB-07` | **Design Resolved** | Privileged DB owner/superuser can still disable triggers or `TRUNCATE`; least-privilege roles required. |
| **TD-04** | Low | Hash-derived 2-`int4` lock keys overstated as "completely disjoint"; inconsistent HTTP mapping for lock timeout/deadlock. | Adopted PostgreSQL's mathematically disjoint 1-`bigint` (`objsubid = 1`) advisory lock key space (`PRIVACY_POLICY_STREAM_LOCK_KEY = 4_061_000_001n`) and reconciled SQLSTATE `55P03`/`40P01`/`P2034` -> HTTP `503` via `database-error.mapper.ts`. | `STAGE-4B.6A.2` (§24, §25, §36), `ARCHITECTURE.md` | `CT-06`..`CT-15` | **Design Resolved** | Residual low-probability deadlocks still possible from future cross-table locks; bounded by 5s `lock_timeout`. |
| **TD-05** | Low | Ambiguity on whitespace trimming, draft inclusion in version suggestions, minor overflow, and publication order. | Canonical regex (`max 19 chars`), UI-only trim, API/domain/DB canonical-only, all-status advisory suggestion with minor rollover (`1.999999999 → 2.0`) & exhaustion `null`, non-monotonic publication note, 21 version cases. | `STAGE-4B.6A.2` (§10, §12, §42) | `DM-02`, `DM-03`, `DB-13` | **Design Resolved** | Implementation deferred to 4B.6A.3. |
| **TD-06** | Low | Acceptance matrix grouped tests without full preconditions, DB/audit assertions, PID concurrency barriers, or evidence classification. | Expanded §42–§43 into implementation-ready specifications (`DM-01`..`10`, `DB-01`..`18`, `UC-01`..`16`, `PI-01`..`12`, `CS-01`..`14`, `HT-01`..`14`, `CT-01`..`19`) with `pg_backend_pid()`/`pg_blocking_pids()` barriers and explicit "not yet implemented/executed" classification. | `STAGE-4B.6A.2` (§42, §43) | All `DM`/`DB`/`UC`/`PI`/`CS`/`HT`/`CT` IDs | **Design Resolved** | Tests are designed only — not yet implemented or executed. |

---

## 9–14. Root Cause & Corrected Design Highlights (`TD-01`..`TD-06`)

- **§9 (TD-01):** Two-phase `BEFORE INSERT` trigger strategy chosen over `CHECK (...) NOT VALID` because PostgreSQL re-validates `CHECK NOT VALID` on every subsequent `UPDATE`, which would break ordinary pipeline updates on legacy rows with `privacy_policy_id IS NULL`.
- **§10 (TD-02):** Unconditional `if ((currentActive?.id ?? null) !== command.expectedActivePolicyId) throw new StaleActivePrivacyPolicyException();` inside exclusive lock; explicit `null` for first publish, `400` if omitted/undefined/empty, `409` on mismatch.
- **§11 (TD-03):** `trg_protect_privacy_policy_lifecycle` enforces `INSERT → DRAFT` (revision `1`), `DRAFT → DRAFT` (`revision = OLD.revision + 1`), `DRAFT → ACTIVE` (exact reviewed draft preserved), `ACTIVE → ARCHIVED` (only `status`, `archived_at`, `updated_at`), and terminal `ARCHIVED`; deferred `trg_enforce_replacement_on_policy_archive` prevents standalone archival at `COMMIT`.
- **§12 (TD-04):** PostgreSQL `pg_locks.objsubid = 1` (1-`bigint`) is mathematically disjoint from existing `objsubid = 2` (2-`int4`) candidate/vacancy locks; preserves Stage 4B.6 `advisory-lock.helper.ts` untouched; aligns SQLSTATE `55P03`/`40P01`/`P2034` to HTTP `503`.
- **§13 (TD-05):** Canonical `^(0|[1-9][0-9]{0,8})\.(0|[1-9][0-9]{0,8})$` excluding `0.0` (max `19` chars); all-status advisory suggestion; rollover `999999999` minor -> `major+1.0`, full exhaustion -> `null`; non-monotonic publication documented.
- **§14 (TD-06):** Complete structured acceptance specifications and 19 `pg_backend_pid()`/`pg_blocking_pids()` PostgreSQL concurrency scenarios (`CT-01`..`CT-19`).

---

## 15–25. Corrected Contracts Summary

- **§15–§17 (Migration, Legacy Compatibility & Post-Cutover Enforcement):** Phase A (`4B.6A.3`) preserves legacy `NULL` policy IDs and env-provider compatibility; Phase B (`4B.6A.5`) enforces non-null `ACTIVE` policy on every new insert while keeping legacy/archived rows updatable on operational fields.
- **§18 (Lifecycle Matrix):** `INSERT → DRAFT → ACTIVE → ARCHIVED`, zero standalone deactivate/archive (`OD-06`), zero archived reactivation (`PO-4B.6A-05`).
- **§19 (Publication Command & Pseudocode):** `PublishPrivacyPolicyCommand` requires `policyId`, `expectedRevision`, `expectedActivePolicyId: string | null`.
- **§20 (Advisory Lock & Residual Risks):** Disjoint 64-bit stream lock (`4_061_000_001n`), `SET LOCAL lock_timeout = '5000ms'`, residual `40P01` deadlock mapped to `503` (never claiming zero deadlock risk).
- **§21 (Versioning):** `19`-char canonical numeric major/minor, UI-only trim, all-status suggestion with overflow handling.
- **§22 (Public Cache & Strong ETag — `OD-03`):** `Cache-Control: no-cache` + strong ETag over exact deterministic serialized public response; `Cache-Control: no-store` on `404`/`500`/`503`.
- **§23 (Consent Access Audit — `OD-05`):** Fail-closed `PRIVACY_POLICY_CONSENTS_VIEWED` on every successful `ListPrivacyPolicyConsentsUseCase` call (minimal metadata only; zero PII/body).
- **§24 (Markdown Dependency — `OD-04`):** `marked` lexer-only approved in principle; separate exact-version registry/advisory approval required before Stage 4B.6A.5; pre-parse size/line/line-length guards + AST bounds (`256 KiB`, `5,000` tokens, depth `4`).
- **§25 (Acceptance Test References):** `STAGE-4B.6A.2-PRIVACY-POLICY-MANAGEMENT-TECHNICAL-DESIGN.md` §42–§43.

---

## 26. `AR-01` through `AR-06` Preservation Matrix

All six audit review resolutions (`AR-01` Strategy B, `AR-02`/`OD-01` deleted draft reuse, `AR-03` composite FK, `AR-04` honest deadlock analysis, `AR-05` restricted consent metadata, `AR-06` consent immutability trigger) remain fully preserved.

---

## 27. Updated Implementation Roadmap

Preserves the exact 7-substage Stage 4B.6A structure (`4B.6A.1` CLOSED, `4B.6A.2` REVIEW FIX COMPLETED, `4B.6A.3`..`4B.6A.7` PENDING) with two-phase consent enforcement aligned cleanly to `4B.6A.3` (Phase A) and `4B.6A.5` (Phase B cutover). Stage 4B progress remains **6 of 9 (~66.7%)**; Stage 4B.6A progress remains **1 of 7 (~14.3%)**.

---

## 28. Documentation Consistency Verification

Cross-checked `STAGE-4B.6A.2-PRIVACY-POLICY-MANAGEMENT-TECHNICAL-DESIGN.md`, `PROJECT.md`, `ARCHITECTURE.md`, `DATABASE.md`, `SECURITY.md`, and `RMS-PROJECT-STATUS-AND-ROADMAP-AUDIT.md` — all `OD-01`..`06` decisions recorded as approved, all `TD-01`..`06` marked Design Resolved, zero contradictory cross-references.

---

## 29. Exact Changed File List

- Modified:
  - `docs/STAGE-4B.6A.2-PRIVACY-POLICY-MANAGEMENT-TECHNICAL-DESIGN.md`
  - `docs/PROJECT.md`
  - `docs/ARCHITECTURE.md`
  - `docs/DATABASE.md`
  - `docs/SECURITY.md`
  - `docs/RMS-PROJECT-STATUS-AND-ROADMAP-AUDIT.md`
- Created:
  - `docs/STAGE-4B.6A.2-TECHNICAL-DESIGN-REVIEW-FIX-REPORT.md`

*Zero production code, Prisma schema, migration, test, dependency manifest, or lockfile files were changed.*

---

## 30. Validation Commands & Actual Results

- `git branch --show-current; git rev-parse HEAD` -> `main` / `15f449f5be5359608a1a10708ab89f17f54c2ac1` (exit `0`).
- Read-only DB check (`check-schemas.cjs`) -> `["public"]`, `20` tables (`roles = 5`, remaining 19 = `0`), `10` applied migrations (`0` failed) (exit `0`).
- `git diff --check; git status --short` -> executed after writing this report (exit `0`, only 7 docs files changed).
- *Validation NOT performed (documentation-only stage):* Full automated test suite, `pnpm build`, and `pnpm audit` were intentionally not re-executed; historical Stage 4B.6 test counts (`384/384`) and audit counts (`29` prod / `41` all) are cited strictly as historical baselines.

---

## 31. Database Preservation Evidence

Live read-only inspection confirmed `mso_recruitment.public` matches baseline (`20` tables, `roles = 5`, 19 tables `0`, `10` applied migrations, `0` failed). Zero migrations or SQL mutations executed.

---

## 32. Remaining Risks & Separately Gated Prerequisites

1. Exact `marked` package version & security approval prior to Stage 4B.6A.5 (`OD-04`).
2. Separate approval for executing Phase A / Phase B migrations against `mso_recruitment.public`.
3. Legal approval of production version `1.0` privacy notice copy and retention schedule (`PO-4B.6-07`, `OD-06`).
4. Stage 4B.7 Multer remediation gate (`multer >= 2.5.0`) and pre-production P1/P2 dependency remediation (`docs/SECURITY.md`).

---

## 33. Scope Compliance Verification

Verified 100% documentation-only compliance: zero source files, zero Prisma schema/migration files, zero test files, zero dependency manifests/lockfiles, zero DB mutations, no commits, no pushes, and Stage 4B.6A.3 not started.

---

## 34. Final Recommendation & Stop Condition

All six independent technical design review findings (`TD-01` through `TD-06`) are **Design Resolved** and all six approved decisions (`OD-01` through `OD-06`) are reconciled across the design and living documentation.

**Final Stage Status:** **STAGE 4B.6A.2 — TECHNICAL DESIGN REVIEW FIX COMPLETED — WAITING FOR INDEPENDENT REVIEW & PRODUCT OWNER APPROVAL**

Stopping here pending Product Owner review, commit/push, independent review, and explicit authorization to close Stage 4B.6A.2 and begin Stage 4B.6A.3.
