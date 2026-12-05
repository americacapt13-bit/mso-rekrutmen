# RMS — Stage 4B.6 Final Targeted Correction Report

**Date:** 5 December 2026  
**Project:** Recruitment Management System (RMS)  
**Repository:** `americacapt13-bit/mso-rekrutmen`  
**Branch:** `main`  
**Current Baseline Commit:** `7182d51f01e65dca6d5483538c6c0ba12454cce8`  
**Previous Stage 4B.6 Implementation Baseline:** `726710ac542de421b7c071e7e1cba30b556d1c1b`  
**Previous Approved & Closed Stage 4B.5 Baseline:** `fb1d8309e22319bff2aa8654d14783e85aa97a30`  
**Runtime Environment:** Node.js `v24.22.2`, `pnpm 12.11.2`, PostgreSQL `18.3` (`mso_recruitment`, schema `public`, `localhost:5432`)  
**Status:** **STAGE 4B.6 — FINAL TARGETED CORRECTION COMPLETED — WAITING FOR INDEPENDENT REVIEW**

---

## 1. Executive Summary

This report documents the final targeted correction for **Stage 4B.6 (Application Use Cases Implementation)**, resolving the four remaining independent review findings (**R-06**, **R-07**, **R-08**, and **R-09**) with **zero production-code defects found** and **zero unauthorized scope expansion**.

- **R-06 (`LOW` — Product Owner Decision & Symbol Reconciliation):** Reconciled `PO-4B.6-01` through `PO-4B.6-08` consistently against the canonical registry in `docs/PROJECT.md`, added an explicit superseding correction notice to `docs/STAGE-4B.6-REVIEW-FIX-REPORT.md` (preserving historical evidence intact), corrected the application number format description to `MSO-YYMMDD-XXXXX` (preserving historical `APP-` compatibility), and aligned all cited source symbols (`IPrivacyPolicyProvider`, `EnvPrivacyPolicyProvider`, `CandidateScopedDetailProjection.profile`, `InactivePrivacyPolicyException`, `CorruptedIdempotencyResponseException`, `IdempotencyPayloadConflictException`, `InvalidCandidateQueryException`).
- **R-07 (`MEDIUM` — Privacy Policy Provider Architectural Prerequisite):** Verified that `IPrivacyPolicyProvider.getActivePolicyVersion(): string | null` is synchronous (`apps/api/src/modules/application/application/ports/public-application.ports.ts`), corrected documentation in `docs/ARCHITECTURE.md`, `docs/SECURITY.md`, `docs/STAGE-4B.2-CANDIDATE-PUBLIC-APPLICATION-DESIGN.md`, and `docs/STAGE-4B.6-REVIEW-FIX-REPORT.md`, and formally recorded asynchronous/transaction-aware provider design and concurrent publication semantics as mandatory Stage 4B.6A design prerequisites without modifying the current synchronous contract.
- **R-08 (`LOW` — Dependency Security Audit & Multer Gate Reconciliation):** Verified zero changes in `pnpm-lock.yaml` or any workspace `package.json` since Stage 4B.5 (`fb1d8309e22319bff2aa8654d14783e85aa97a30`), executed both `pnpm audit --json` (`41` advisories) and `pnpm audit --prod --json` (`29` advisories), identified the exact `+3` newly published GHSA advisories on pre-existing packages (`cross-spawn@7.0.6` and `glob@7.2.3`, none affecting Stage 4B.6 runtime), and verified the mandatory Stage 4B.7 Multer security gate (`multer@2.0.2` via `@nestjs/platform-express@10.4.22`, 9 advisories, minimum patched version **`>=2.5.0`** due to `GHSA-q7qp-rjg7-q26m`).
- **R-09 (`LOW` — Acceptance Coverage Reconciliation):** Verified via Prisma query instrumentation that `PrismaCandidateRepository.findScopedDetailById()` executes as a **single** PostgreSQL `SELECT` statement (`SQL_COUNT=1`, single MVCC snapshot) and added **4 dedicated real PostgreSQL integration & concurrency tests** in `apps/api/test/integration/stage-4b6-application-use-cases-postgresql.integration.test.ts` covering concurrent same-key different-fingerprint conflict (§10), first claim rollback while second request waits (§11), 5-attempt application number collision exhaustion + non-retried unrelated unique violation (§12), and single-SQL snapshot coherence + concurrent recruiter reassignment authorization (§13).
- **Full Regression Verification:** **384/384** unique non-overlapping API automated tests passed (`346` non-DB + `38` parallel PostgreSQL across `123` suites, `0` fail, `0` skipped), alongside monorepo `typecheck`, `lint`, `build`, Prisma `validate`/`generate`/`migrate status`, frozen lockfile check, and verified 20-table development database preservation.

---

## 2. Verified Git Baseline

| Item | Verified Value |
| --- | --- |
| Repository | `americacapt13-bit/mso-rekrutmen` |
| Branch | `main` |
| HEAD Commit | `7182d51f01e65dca6d5483538c6c0ba12454cce8` |
| Previous Stage 4B.6 Implementation Baseline | `726710ac542de421b7c071e7e1cba30b556d1c1b` |
| Previous Approved & Closed Stage 4B.5 Baseline | `fb1d8309e22319bff2aa8654d14783e85aa97a30` |
| Manifest & Lockfile Diff (`4B.5..HEAD`) | Empty (0 bytes changed across `pnpm-lock.yaml` and all workspace `package.json` manifests) |
| Node.js / pnpm / PostgreSQL | `v24.22.2` / `12.11.2` / `18.3` |

---

## 3. Initial Working Tree Status

At start of execution, `git status --short` returned empty (completely clean working tree on `main` @ `7182d51f01e65dca6d5483538c6c0ba12454cce8`). No unrelated user changes existed.

---

## 4. Source-of-Truth Review

Reconciled actual source code, Prisma query execution, and test assertions against:
- `README.md`, `docs/PROJECT.md`, `docs/ARCHITECTURE.md`, `docs/DATABASE.md`, `docs/RBAC.md`, `docs/SECURITY.md`
- `docs/RMS-PROJECT-STATUS-AND-ROADMAP-AUDIT.md`
- `docs/STAGE-4B.2-CANDIDATE-PUBLIC-APPLICATION-DESIGN.md`
- `docs/STAGE-4B.5-FINAL-TARGETED-CORRECTION-REPORT.md`
- `docs/STAGE-4B.6-IMPLEMENTATION-REPORT.md`
- `docs/STAGE-4B.6-REVIEW-FIX-REPORT.md`
- Actual source files: `public-application.ports.ts`, `env-privacy-policy.provider.ts`, `submit-public-application.use-case.ts`, `list-candidates.use-case.ts`, `get-candidate-detail.use-case.ts`, `prisma-candidate.repository.ts`, and `stage-4b4` / `stage-4b6` test suites.

No unresolved conflicts remain.

---

## 5. Canonical Product Owner Decision Registry

| ID | Canonical Decision | Governance Scope |
| --- | --- | --- |
| **PO-4B.6-01** | **Centralized HR:** One centralized HR (`hr-manager`) manages recruitment across all departments; department membership does not restrict centralized HR access or candidate application counts. | Active in Stage 4B.6 |
| **PO-4B.6-02** | **Recruiter Assignment Scope:** `recruiter` is preserved for future expansion and restricted strictly to explicitly assigned applications; both list and detail `applicationCount` follow recruiter assignment scope (department membership does not grant access). | Active in Stage 4B.6 |
| **PO-4B.6-03** | **Internal Interviewers:** Authenticated RMS accounts with interview assignment-specific authorization, minimum necessary candidate information, and restricted operational access. | Planned Stage 4D |
| **PO-4B.6-04** | **External Interviewers:** Preliminary approved business direction: no permanent RMS account, secure invitation link, email OTP verification, temporary revocable assignment-scoped session, minimum necessary candidate info, no general dashboard/browsing/unrestricted CV exports, audit trail. Email delivery coordinated with Stage 4F. *(OTP/watermarking/browser controls cannot completely prevent intentional disclosure by an authorized viewer.)* | Preliminary direction; final design Stage 4D |
| **PO-4B.6-05** | **Dynamic Privacy Policy Management:** Managed via `Settings > Privacy Policy` (create/edit drafts, preview, publish/activate, version history, authorized consent records, publication audit trail, RBAC, immutable published content, single active version). | Backend Stage 4B.6A; Admin UI Stage 5A; Public UI Stage 5B |
| **PO-4B.6-06** | **Stage 4B.6A:** Official roadmap includes **Stage 4B.6A — Privacy Policy Management** (backend design, schema, migration, repositories, use cases, APIs, RBAC, audit trail, provider integration). | Official Roadmap |
| **PO-4B.6-07** | **Initial Privacy Policy Version:** Planned initial version identifier is `1.0`. Not approval of production legal content; no hardcoded production fallback; no automatic activation without company approval. | Pre-production governance & Stage 4B.6A |
| **PO-4B.6-08** | **Idempotency Replay Across Privacy Policy Rotation:** Identical previously committed requests replay cleanly within the 48-hour retention window even after active privacy policy rotation without duplicating records or mutating original consent evidence; new/reclaimed claims must match the active policy; missing/blank active policy configuration remains fail-closed. | Active in Stage 4B.6 |

*Existing technical security rules preserved without reassigning PO identifiers:* interviewer candidate access denied in Stage 4B; `super-admin` has no implicit candidate PII resource-scope bypass; recruiter requests for unassigned or nonexistent candidates return uniform `PermissionDeniedException('candidates.read_pii')`; initial public application has `assignedRecruiterId = null`, initial stage history `changedById = null`, CV `scanStatus = PENDING`, and transactional business audit + email outbox enqueue.

---

## 6. R-06 Documentation Reconciliation

- **Finding ID:** `R-06`
- **Severity:** `LOW`
- **Root Cause:** Section 5 of `docs/STAGE-4B.6-REVIEW-FIX-REPORT.md` assigned non-canonical descriptions to `PO-4B.6-01`..`07` that diverged from `docs/PROJECT.md`, misstated the application number format as `MSO-YYYYMMDD-XXXXXX` instead of `MSO-YYMMDD-XXXXX`, and used imprecise symbol names (`IPrivacyPolicyVersionProvider`, `EnvPrivacyPolicyVersionProvider`, `CandidateScopedDetailProjection.candidate`, `PrivacyPolicyConfigurationException`, `InvalidPrivacyPolicyVersionException`, `IdempotencyStateCorruptedException`, `IdempotencyConflictException`, `InvalidCandidateListQueryException`). A test comment in `stage-4b4-repositories-postgresql.integration.test.ts` also referenced `PO-4B.6-03` instead of `PO-4B.6-02`.
- **Correction:** Added an explicit dated **Superseding Correction Notice** at the top of `docs/STAGE-4B.6-REVIEW-FIX-REPORT.md` (preserving historical evidence intact), reconciled `docs/SECURITY.md` with exact source symbol names and `MSO-YYMMDD-XXXXX`, and updated the Stage 4B.4 test comment to `PO-4B.6-02`.
- **Affected Files:** `docs/STAGE-4B.6-REVIEW-FIX-REPORT.md`, `docs/SECURITY.md`, `apps/api/test/integration/stage-4b4-repositories-postgresql.integration.test.ts`, `docs/STAGE-4B.6-FINAL-TARGETED-CORRECTION-REPORT.md`.
- **Verification Evidence:** Repo-wide `Select-String` scan across `docs/*.md` + direct source inspection of `public-application.ports.ts`, `env-privacy-policy.provider.ts`, `submit-public-application.use-case.ts`, `list-candidates.use-case.ts`, and `prisma-candidate.repository.ts`.
- **Resolution Status:** **RESOLVED**
- **Remaining Limitations:** Historical text inside `docs/STAGE-4B.6-REVIEW-FIX-REPORT.md` is intentionally preserved below the superseding notice so historical review evidence is not silently rewritten.

---

## 7. R-07 Privacy Policy Provider Architectural Prerequisite

- **Finding ID:** `R-07`
- **Severity:** `MEDIUM`
- **Root Cause:** `apps/api/src/modules/application/application/ports/public-application.ports.ts` defines a **synchronous** port:
  ```typescript
  export interface IPrivacyPolicyProvider {
    getActivePolicyVersion(): string | null;
  }
  ```
  `EnvPrivacyPolicyProvider` satisfies this synchronously, but a future Prisma-backed provider querying PostgreSQL cannot satisfy a synchronous return type without an explicit contract redesign or separate snapshot/caching mechanism. Section 31 of `docs/STAGE-4B.6-REVIEW-FIX-REPORT.md` erroneously claimed zero contract changes would be needed.
- **Correction:** Preserved the current synchronous `IPrivacyPolicyProvider` contract untouched (per §7 scope restriction), added an explicit superseding correction in `docs/STAGE-4B.6-REVIEW-FIX-REPORT.md`, and recorded the Stage 4B.6A architectural design prerequisite in `docs/ARCHITECTURE.md` (Section 14), `docs/SECURITY.md` (Section 16), and `docs/STAGE-4B.2-CANDIDATE-PUBLIC-APPLICATION-DESIGN.md`.
- **Illustrative Future Proposal (Not Yet Approved):**
  ```typescript
  interface IPrivacyPolicyProvider {
    getActivePolicyVersion(tx?: ITransactionContext): Promise<string | null>;
  }
  ```
- **Stage 4B.6A Concurrent Publication Design Requirements:** Stage 4B.6A must explicitly define what happens when a public submission starts under active policy `1.0`, HR publishes `1.1`, and the submission transaction is still in flight — specifying authoritative validation point, transaction/locking strategy, whether an in-flight submission remains valid, preservation of policy version references, single-active-version enforcement, unaffected historical replay, and migration sequencing from `EnvPrivacyPolicyProvider`.
- **Affected Files:** `docs/ARCHITECTURE.md`, `docs/SECURITY.md`, `docs/STAGE-4B.2-CANDIDATE-PUBLIC-APPLICATION-DESIGN.md`, `docs/STAGE-4B.6-REVIEW-FIX-REPORT.md`.
- **Resolution Status:** **RESOLVED (Documentation & Prerequisite Reconciled; Implementation Deferred to Stage 4B.6A)**
- **Remaining Limitations:** Live database-backed privacy policy resolution does not exist until Stage 4B.6A is designed and implemented.

---

## 8. R-08 Dependency Audit Reconciliation

- **Finding ID:** `R-08`
- **Severity:** `LOW`
- **Root Cause:** `docs/STAGE-4B.6-REVIEW-FIX-REPORT.md` described `29` production advisories as unchanged from the Stage 4B.5 baseline (`26`) and cited `multer >= 2.3.0` instead of the highest verified patched threshold `>= 2.5.0`.
- **Audit Execution Metadata:**
  - **Timestamp (UTC):** `2026-12-05T04:41:10.6401687Z`
  - **`pnpm audit --json` (Full Workspace):** Exit code `1`, `41` unique advisories (`1 critical`, `18 high`, `17 moderate`, `5 low`; `775` total dependencies).
  - **`pnpm audit --prod --json` (Production Scope):** Exit code `1`, `29` unique advisories (`1 critical`, `13 high`, `13 moderate`, `2 low`; `318` production/optional dependencies).
- **Root Cause of `26 -> 29` Delta:** `git diff --stat fb1d8309e22319bff2aa8654d14783e85aa97a30..HEAD -- pnpm-lock.yaml package.json apps/*/package.json packages/*/package.json` confirmed **zero** manifest or lockfile changes since Stage 4B.5. Comparing all 29 production advisories against the 26 GHSAs recorded in `docs/SECURITY.md` Section 15 (3 December 2026) proves the exact `+3` delta consists of newly published GHSA advisories on pre-existing packages:
  1. `GHSA-m6qr-m48x-3xhh` (**HIGH**, `cross-spawn@7.0.6`, `>=7.0.4 <7.1.0`, patched `>=7.1.0`) — path: `apps/api > argon2 > cross-env > cross-spawn` (build/CLI helper, not invoked by RMS runtime) & `packages/eslint-config > ... > eslint > cross-spawn` (dev tooling).
  2. `GHSA-w3gc-668g-rf8f` (**HIGH**, `cross-spawn@7.0.6`, `>=7.0.0 <7.1.1`, patched `>=7.1.1`) — same paths (raises patched threshold for `cross-spawn` from `>=7.1.0` to `>=7.1.1`).
  3. `GHSA-c6wh-w8c3-cv3g` (**MODERATE**, `glob@7.2.3`, `<=14.0.5`, patched `>=14.0.6`) — path: `packages/eslint-config > ... > eslint > file-entry-cache > flat-cache > rimraf > glob` (dev tooling only).
- **Stage 4B.6 Blocker Assessment:** None of the 3 newly surfaced advisories affect Stage 4B.6 runtime execution. Zero dependencies were added, upgraded, or overridden. Historical machine-readable JSON output from 3 December 2026 is not stored in the repository; the delta reconstruction relies on the itemized 26-GHSA inventory in `docs/SECURITY.md` Section 15.
- **Complete Production Advisory Summary (`pnpm audit --prod --json`, 29 advisories):**

| Package (Installed) | Advisories | Severity Breakdown | Verified Patched | Classification & Reachability |
| --- | ---: | --- | --- | --- |
| `multer` (`2.0.2`) | 9 | 7 high, 1 mod, 1 low | `>=2.5.0` | Runtime API (Deferred — **P0 Pre-Stage 4B.7 Gate**) |
| `cross-spawn` (`7.0.6`) | 3 | 1 crit, 2 high | `>=7.1.1` | Build/Dev tooling (`argon2 > cross-env`, `eslint`) — P1 Pre-Prod |
| `postcss` (`8.4.31`) | 4 | 2 high, 2 mod | `>=8.5.23` | Build-time CSS (`apps/web > next > postcss`) — P2 Pre-Prod |
| `qs` (`6.14.3`) | 4 | 4 mod | `>=6.16.1` | Runtime API (`@nestjs/platform-express > express/body-parser`) — P2 Pre-Prod |
| `body-parser` (`1.20.4`) | 2 | 1 high, 1 low | `>=1.20.9` | Runtime API (`@nestjs/platform-express > express`) — P1 Pre-Prod |
| `file-type` (`20.4.1`) | 2 | 2 mod | `>=21.3.2` | Unused by Stage 4B.5 `ResumeFileValidator` — P2 Pre-Prod |
| `minimatch` (`10.2.6`) | 2 | 2 mod | `>=11.0.8` | Dev tooling (`packages/eslint-config`) — P3 Dev |
| `@nestjs/core` (`10.4.22`) | 1 | 1 mod | `>=11.1.18` | Runtime API — P2 Pre-Prod |
| `zod` (`3.25.76`) | 1 | 1 high | `>=4.6.6` | Shared contracts (`packages/api-contracts > zod`) — P1 Pre-Prod |
| `glob` (`7.2.3`) | 1 | 1 mod | `>=14.0.6` | Dev tooling (`packages/eslint-config`) — P3 Dev |

- **Resolution Status:** **RESOLVED (Reconciled & Gate Preserved)**
- **Remaining Limitations:** The project is **not production-ready** while unresolved P0/P1/P2 production security gates remain.

---

## 9. Verified Multer Remediation Gate

- **Installed Version:** `multer@2.0.2`
- **Dependency Path:** `apps/api > @nestjs/platform-express@10.4.22 > multer@2.0.2` (also peer-resolved via `@nestjs/core@10.4.22` and `@nestjs/testing@10.4.22`).
- **All 9 Applicable Advisories:**
  - `GHSA-xf7r-hgr6-v32p` (high, `<2.1.0`, patched `>=2.1.0`)
  - `GHSA-v52c-386h-88mc` (high, `<2.1.0`, patched `>=2.1.0`)
  - `GHSA-5528-5vmv-3xc2` (high, `<2.1.1`, patched `>=2.1.1`)
  - `GHSA-72gw-mp4g-v24j` (high, `>=1.0.0 <2.2.0`, patched `>=2.2.0`)
  - `GHSA-3p4h-7m6x-2hcm` (moderate, `>=2.0.0-alpha.1 <2.2.0`, patched `>=2.2.0`)
  - `GHSA-wc9g-mqfw-jrwm` (high, `<2.3.0`, patched `>=2.3.0`)
  - `GHSA-qvfw-j98x-7q72` (low, `<2.3.0`, patched `>=2.3.0`)
  - `GHSA-535w-7cp7-47q4` (high, `<2.3.0`, patched `>=2.3.0`)
  - `GHSA-q7qp-rjg7-q26m` (high, `>=2.0.0 <2.5.0`, patched `>=2.5.0`)
- **Verified Minimum Patched Requirement:** **`multer >= 2.5.0`** (or an approved alternative multipart parser / NestJS upgrade verified against all advisories).
- **Mandatory Security Gate:** **Public multipart upload endpoints MUST NOT be implemented or enabled until the applicable Multer security remediation has been verified and approved.**

---

## 10. R-09 Acceptance Coverage Reconciliation

- **Finding ID:** `R-09`
- **Severity:** `LOW`
- **Root Cause:** Four specific PostgreSQL acceptance scenarios lacked explicit end-to-end use-case integration evidence: concurrent same-key different-fingerprint conflict with `pg_blocking_pids`, first claim rollback while second request waits, 5-attempt application number collision exhaustion on real PostgreSQL, and SQL-instrumented single-statement + concurrent recruiter reassignment verification.
- **Correction:** Added 4 dedicated real PostgreSQL tests (`R-09 §10` through `R-09 §13`) to `apps/api/test/integration/stage-4b6-application-use-cases-postgresql.integration.test.ts` (bringing Stage 4B.6 PG suite from `9` to `13` tests).
- **Resolution Status:** **RESOLVED**

---

## 11. Concurrent Same-Key Different-Fingerprint Evidence (§10)

- **Test File:** `apps/api/test/integration/stage-4b6-application-use-cases-postgresql.integration.test.ts`
- **Test Name:** `should enforce concurrent same-key different-fingerprint conflict with pg_blocking_pids and losing quarantine file cleanup (R-09 §10)`
- **Evidence & Assertions:** Request A acquires the idempotency claim and pauses at a deterministic gate inside the PostgreSQL transaction (`auditRepo.append`). Request B executes concurrently on `prismaB` with the same `idempotencyKey` and a different canonical fingerprint. `waitForBlockingPids()` confirms `blocking.length > 0` (`pg_blocking_pids`). Upon releasing Request A: Request A commits (`replayed === false`), Request B rejects with `IdempotencyPayloadConflictException`, database counts equal exactly `1` application, `1` candidate, `1` document, `1` history, `1` audit (`resourceId`), `1` email outbox (`recipient`), and `1` `COMPLETED` idempotency record, Request A's quarantine file exists (`fs.stat` succeeds), and Request B's quarantine file is deleted (`fs.stat` rejects).
- **Result:** **PASS** (`142.41ms`).

---

## 12. First Claim Rollback and Waiting Request Evidence (§11)

- **Test File:** `apps/api/test/integration/stage-4b6-application-use-cases-postgresql.integration.test.ts`
- **Test Name:** `should allow waiting same-key request to acquire new claim and succeed after first claim rolls back with full compensation (R-09 §11)`
- **Evidence & Assertions:** Request A acquires the idempotency claim and pauses before throwing `CONTROLLED_FIRST_CLAIM_FAILURE`. Request B executes concurrently on `prismaB` with the same key and identical fingerprint; `waitForBlockingPids()` confirms active PostgreSQL lock blocking. Upon triggering Request A rollback: Request A rejects, rolls back all DB writes, and compensates its quarantine file (`fs.stat` rejects); Request B acquires a fresh claim and commits `201` (`replayed === false`); DB contains exactly `1` application, `1` document (linked to Request B's `storageKey`), `1` history, `1` audit, `1` email outbox, `1` `COMPLETED` idempotency record, and `0` `PROCESSING` records; Request B's file remains intact.
- **Result:** **PASS** (`162.25ms`).

---

## 13. Five-Attempt Application Number Collision Exhaustion Evidence (§12)

- **Test File:** `apps/api/test/integration/stage-4b6-application-use-cases-postgresql.integration.test.ts`
- **Test Name:** `should exhaust MAX_APPLICATION_NUMBER_ATTEMPTS=5 across fresh transactions on real PostgreSQL without retrying unrelated unique violations (R-09 §12)`
- **Evidence & Assertions:** Seeds a committed application and forces `applicationNumberGenerator.generate()` to return that colliding number on every attempt. Verifies `SubmitPublicApplicationUseCase` throws `ApplicationNumberGenerationExhaustedException` after **exact** `generateCalls === 5` and `txCalls === 5` (5 fresh PostgreSQL transactions, no 6th attempt, no aborted transaction reuse), zero new applications/candidates/idempotency records committed, losing quarantine file removed (`fs.stat` rejects), and pre-existing colliding application and its file remain intact. Also submits a duplicate active application for the same `(candidate, vacancy)` and verifies `ApplicationAlreadyActiveException` is thrown with `unrelatedTxCalls === 1` (not retried as an application number collision).
- **Result:** **PASS** (`252.73ms`).

---

## 14. Concurrent Recruiter Assignment Authorization Evidence (§13)

- **Test File:** `apps/api/test/integration/stage-4b6-application-use-cases-postgresql.integration.test.ts`
- **Test Name:** `should verify single-SQL snapshot coherence and concurrent recruiter reassignment authorization in GetCandidateDetailUseCase (R-09 §13)`
- **Prisma SQL Verification:** Dedicated `PrismaClient` with `log: [{ emit: 'event', level: 'query' }]` confirmed `findScopedDetailById()` emits **exactly 1 SQL statement** (`observedSql.length === 1`) — a single `SELECT ... LEFT JOIN (SELECT candidate_id, COUNT(*) ... WHERE assigned_recruiter_id = $1 GROUP BY candidate_id) ... WHERE id = $2 AND EXISTS(SELECT ... WHERE assigned_recruiter_id = $3 ...)` evaluated against a single PostgreSQL MVCC snapshot.
- **Concurrent Reassignment Assertions:** Seeds 1 candidate with 2 applications initially assigned to Recruiter A (0 to Recruiter B). Opens an uncommitted reassignment transaction on `prismaB` updating both applications to Recruiter B. While uncommitted: Recruiter A reads coherent pre-reassignment state (`applicationCount === 2`, `SQL_COUNT === 1`), Recruiter B is denied with `PermissionDeniedException` (identical to a nonexistent candidate UUID). After commit: Recruiter A is denied with `PermissionDeniedException`, Recruiter B reads coherent post-reassignment state (`applicationCount === 2`, `SQL_COUNT === 1`), and HR Manager continues to see `applicationCount === 2`.
- **Result:** **PASS** (`245.82ms`).

---

## 15. Additional Regression Coverage Matrix (§14)

| Requirement | Status | Test File | Test Name |
| --- | --- | --- | --- |
| Idempotency 5s lock timeout (`pg_blocking_pids`, no leak) | Covered | `stage-4b4-repositories-postgresql.integration.test.ts` | `should enforce 5-second lock timeout on concurrent idempotency claim with pg_blocking_pids evidence and not leak timeout` |
| Expired record reclaim & old policy rejection after expiry | Covered | `stage-4b6-application-use-cases-postgresql.integration.test.ts` | `should enforce PO-4B.6-08 privacy policy rotation replay matrix on real PostgreSQL without mutating original consent` |
| Corrupted completed response rejection (12 cases + `APP-` compat) | Covered | `stage-4b6-public-application-and-candidates.application.test.ts` | `should handle lock-key derivation failure, checksum/size mismatch, throwing logger during cleanup/replay/ambiguous commit, and strict R-03 replay validation` |
| Same-key changed CV & changed policy version conflict | Covered | `stage-4b6-application-use-cases-postgresql.integration.test.ts` | `should support idempotency replay...` & `should enforce PO-4B.6-08 privacy policy rotation replay matrix...` |
| Replay after vacancy closure & policy rotation + original consent preservation | Covered | `stage-4b6-application-use-cases-postgresql.integration.test.ts` | `should support idempotency replay...` & `should enforce PO-4B.6-08 privacy policy rotation replay matrix...` |
| Exact deadline rejection, post-lock deadline expiry, both submit-vs-close lock orders (`pg_blocking_pids`) | Covered | `stage-4b6-application-use-cases-postgresql.integration.test.ts` | `should enforce exact exclusive deadline, submit-vs-close concurrency...` & `should verify submit-before-close lock order (pg_blocking_pids), post-lock deadline expiry...` |
| Concurrent active application prevention, cross-vacancy dedup, profile preservation | Covered | `stage-4b6-application-use-cases-postgresql.integration.test.ts` | `should deduplicate concurrent cross-vacancy same-email submissions...` & `should verify submit-before-close lock order...` |
| Audit, outbox, and idempotency finalization rollback | Covered | `stage-4b6-application-use-cases-postgresql.integration.test.ts` | `should enforce exact exclusive deadline...` (outbox) & `should verify submit-before-close lock order...` (audit & finalize) |
| Checksum/size mismatch, throwing logger during compensation, ambiguous commit retention | Covered | `stage-4b6-public-application-and-candidates.application.test.ts` | `should preserve quarantine file on ambiguous commit outcome...` & `should handle lock-key derivation failure, checksum/size mismatch, throwing logger...` |
| Recruiter multi-role scope, pagination bounds (`INT4`), pre-allocation 5 MiB rejection | Covered | `stage-4b6-public-application-and-candidates.application.test.ts` | `should reject invalid name, email, phone...` & `should enforce candidates.read permission, role/resource scopes, pagination bounds...` |

---

## 16. Minimal Production-Code Corrections & Justification

**None (`0` production source files modified).** SQL instrumentation confirmed `PrismaCandidateRepository.findScopedDetailById()` already executes as a single snapshot-coherent SQL query, and all 4 new PostgreSQL acceptance tests passed against the existing Stage 4B.6 implementation without requiring any production-code changes.

---

## 17. PostgreSQL Before-and-After Database Inventory

Verified read-only against `mso_recruitment` (`public` schema, `localhost:5432`) before and after all tests:

| # | Table Name | Before | After | Delta |
| --- | --- | ---: | ---: | ---: |
| 1 | `application_stage_histories` | 0 | 0 | 0 |
| 2 | `business_audit_logs` | 0 | 0 | 0 |
| 3 | `candidate_documents` | 0 | 0 | 0 |
| 4 | `candidate_profiles` | 0 | 0 | 0 |
| 5 | `departments` | 0 | 0 | 0 |
| 6 | `email_outbox` | 0 | 0 | 0 |
| 7 | `idempotency_records` | 0 | 0 | 0 |
| 8 | `interview_feedback` | 0 | 0 | 0 |
| 9 | `interviews` | 0 | 0 | 0 |
| 10 | `job_applications` | 0 | 0 | 0 |
| 11 | `job_vacancies` | 0 | 0 | 0 |
| 12 | `menu_permissions` | 0 | 0 | 0 |
| 13 | `menus` | 0 | 0 | 0 |
| 14 | `permissions` | 0 | 0 | 0 |
| 15 | `role_permissions` | 0 | 0 | 0 |
| 16 | `roles` | 5 | 5 | 0 |
| 17 | `security_event_logs` | 0 | 0 | 0 |
| 18 | `user_roles` | 0 | 0 | 0 |
| 19 | `user_sessions` | 0 | 0 | 0 |
| 20 | `users` | 0 | 0 | 0 |

- **Migrations:** `10` applied, `0` failed, `0` pending (`Database schema is up to date!`).

---

## 18. Disposable Schema Ownership & Cleanup Evidence

- **Ownership Guard Test:** `should enforce disposable schema creation ownership guard without dropping pre-existing colliding schema (§29)` — **PASS** (`6939.79ms`).
- **Post-Test Schema Inventory:** `["public"]` only — zero leftover disposable schemas.

---

## 19. Temporary Storage Cleanup Evidence

- Each PostgreSQL test run isolates files inside a unique `os.tmpdir()` directory (`rms-stage4b6-it-*`) with sentinel preservation and verified teardown (`fs.stat` rejects after `after()`).
- Repository `storage/app/private` contains only the 4 empty directory stubs (`clean`, `quarantine`, `clean/resumes`, `quarantine/resumes`) and **0** files.
- `git check-ignore -v` confirmed all 4 private PDF/DOCX paths are ignored by `storage/.gitignore:2:*`.

---

## 20. Exact Verification Commands & Results

1. **Full 30-File Non-DB API Regression Suite:**
   ```powershell
   pnpm --filter @repo/api exec tsx --test test/domain/access-management.domain.test.ts test/domain/application.domain.test.ts test/domain/candidate.domain.test.ts test/domain/department.domain.test.ts test/domain/domain-purity-ast.test.ts test/domain/evaluation.domain.test.ts test/domain/identity-access.domain.test.ts test/domain/interview.domain.test.ts test/domain/vacancy.domain.test.ts test/application/access-management.application.test.ts test/application/auth-use-cases.application.test.ts test/application/core-ports.test.ts test/application/department.application.test.ts test/application/identity-access.application.test.ts test/application/stage-4b6-public-application-and-candidates.application.test.ts test/application/user-management.application.test.ts test/application/vacancy.application.test.ts test/presentation/access-management-http.unit.test.ts test/presentation/auth-cookie.helper.unit.test.ts test/presentation/auth-me.unit.test.ts test/presentation/department-vacancy-http.unit.test.ts test/presentation/http-foundation.unit.test.ts test/presentation/http-pipe-and-filter.unit.test.ts test/presentation/http-security-guards.unit.test.ts test/presentation/user-management-http.unit.test.ts test/infrastructure/argon2-password.hasher.test.ts test/infrastructure/jwt-key-config.test.ts test/infrastructure/nestjs-di-wiring.test.ts test/infrastructure/rs256-token.service.test.ts test/infrastructure/stage-4b5-storage-fingerprint-appnumber.test.ts
   ```
   - **Result:** Exit `0` — `346/346` passed (`114` suites, `0` fail, `0` skipped, `12293.75ms`).

2. **All 4 PostgreSQL Integration & E2E Suites in Parallel:**
   ```powershell
   pnpm --filter @repo/api exec tsx --test test/integration/stage-4b6-application-use-cases-postgresql.integration.test.ts test/integration/stage-4b4-repositories-postgresql.integration.test.ts test/infrastructure/prisma-job-vacancy.repository.test.ts test/e2e/department-vacancy-postgresql.e2e.test.ts
   ```
   - **Result:** Exit `0` — `38/38` passed (`9` suites, `0` fail, `0` skipped, `19500.44ms`).

3. **Workspace Typecheck, Lint, and Build:**
   ```powershell
   pnpm typecheck; pnpm lint; pnpm build; git checkout -- apps/web/tsconfig.tsbuildinfo
   ```
   - **Result:** Exit `0` across all `7/7` workspace projects (`0` errors, `0` ESLint warnings).

4. **Prisma & Lockfile Checks:**
   ```powershell
   pnpm --filter @repo/api prisma:validate
   pnpm --filter @repo/api prisma:generate
   pnpm --filter @repo/api exec prisma migrate status
   pnpm install --frozen-lockfile --ignore-scripts
   ```
   - **Result:** All Exit `0` (`schema.prisma` valid, Prisma Client `v6.19.3` generated in `124ms`, `10` migrations up to date, lockfile valid in `122ms`).

5. **Dependency Security Audits:**
   ```powershell
   pnpm audit --json
   pnpm audit --prod --json
   ```
   - **Result:** Exit `1` (`41` total workspace advisories; `29` production advisories — see §8 & §9).

6. **Git Hygiene & Private Storage Exclusion:**
   ```powershell
   git check-ignore -v storage/app/private/quarantine/resumes/example.pdf storage/app/private/quarantine/resumes/example.docx storage/app/private/clean/resumes/example.pdf storage/app/private/clean/resumes/example.docx
   git diff --check
   ```
   - **Result:** All Exit `0`.

---

## 21. Unique Non-Overlapping Test Totals

| Category | Unique Files | Suites | Passing | Failing / Skipped |
| --- | ---: | ---: | ---: | ---: |
| Non-DB API Regression (Domain, Application, Presentation, Infrastructure) | 30 | 114 | 346 | 0 / 0 |
| Stage 4A.5 `PrismaJobVacancyRepository` (PG) | 1 | 1 | 6 | 0 / 0 |
| Stage 4A.8 Department & Vacancy HTTP E2E (PG) | 1 | 1 | 9 | 0 / 0 |
| Stage 4B.4 Prisma Repository Adapters (PG) | 1 | 6 | 10 | 0 / 0 |
| Stage 4B.6 Application Use Cases & Concurrency (PG) | 1 | 1 | 13 | 0 / 0 |
| **Grand Total (Unique Non-Overlapping)** | **34** | **123** | **384** | **0 / 0** |

---

## 22. Initial Failures & Subsequent Corrections

During development of the 4 newly added R-09 PostgreSQL test fixtures in `stage-4b6-application-use-cases-postgresql.integration.test.ts`, three intermediate test-fixture issues occurred (zero production bugs):
1. Initial run (`9/13`): used `entityId` instead of `resourceId` on `businessAuditLog`, `.exists()` instead of `fs.stat()` on storage, and `roles` instead of `activeRoles` on `ActorContext`.
2. Second run (`9/13`): used `dedupeKey` instead of `recipient` on `emailOutbox`, omitted `acquireAdvisoryLock` on the test `unitOfWork` spy, and used `roleSlugs` instead of `activeRoles`.
3. Third run (`10/13`): test storage spy delegated `deleteIfExists` instead of `deleteFile` (the actual `IFileStoragePort` method name).
After correcting these test-fixture wrappers, the focused rerun passed `13/13` and the full 4-suite parallel PostgreSQL regression passed `38/38`.

---

## 23. Architecture & Security Verification

- Domain purity (`domain-purity-ast.test.ts`), core ports (`core-ports.test.ts`), and application layer purity (`identity-access.application.test.ts`) all passed with zero violations.
- Single-SQL MVCC snapshot coherence verified for `findScopedDetailById()`.
- All previously approved business logic, RBAC scopes, fail-closed defaults, private local storage protections, and `MSO-YYMMDD-XXXXX` generation rules preserved intact.

---

## 24. Dependency & Migration Change Verification

- **Dependencies added / upgraded / overridden:** `0` (`pnpm-lock.yaml` and all `package.json` manifests untouched).
- **Migrations added / modified:** `0` (`10` applied migrations, `0` pending).

---

## 25. Created & Modified Files

| File | Action | Purpose |
| --- | --- | --- |
| `apps/api/test/integration/stage-4b6-application-use-cases-postgresql.integration.test.ts` | Modified | Added 4 R-09 PostgreSQL tests (§10, §11, §12, §13) |
| `apps/api/test/integration/stage-4b4-repositories-postgresql.integration.test.ts` | Modified | Reconciled comment `PO-4B.6-03` -> `PO-4B.6-02` (R-06) |
| `docs/ARCHITECTURE.md` | Modified | Recorded R-07 synchronous `IPrivacyPolicyProvider` limitation & Stage 4B.6A prerequisite |
| `docs/SECURITY.md` | Modified | Reconciled R-08 audit delta (`26 -> 29`), `cross-spawn >= 7.1.1`, verified `multer >= 2.5.0` gate, and R-07 note |
| `docs/STAGE-4B.2-CANDIDATE-PUBLIC-APPLICATION-DESIGN.md` | Modified | Added R-07 Stage 4B.6A provider design prerequisite |
| `docs/RMS-PROJECT-STATUS-AND-ROADMAP-AUDIT.md` | Modified | Updated Stage 4B.6 status & verified `multer >= 2.5.0` gate reference |
| `docs/STAGE-4B.6-REVIEW-FIX-REPORT.md` | Modified | Added explicit dated superseding correction notice for R-06, R-07, R-08 |
| `docs/STAGE-4B.6-FINAL-TARGETED-CORRECTION-REPORT.md` | Created | This final targeted correction report |

---

## 26. Updated Official Roadmap

| Stage | Scope | Status |
| --- | --- | --- |
| 4B.1 | Candidate and Public Application Audit | APPROVED & CLOSED |
| 4B.2 | Technical Design | APPROVED & CLOSED |
| 4B.3 | Domain, Ports and Migration | APPROVED & CLOSED |
| 4B.4 | Persistence Adapters | APPROVED & CLOSED |
| 4B.5 | Private Storage, Fingerprint and Application Number | APPROVED & CLOSED |
| **4B.6** | **Application Use Cases and Final Targeted Correction** | **CURRENT (FINAL TARGETED CORRECTION COMPLETED — WAITING FOR INDEPENDENT REVIEW)** |
| 4B.6A | Privacy Policy Management | PENDING |
| 4B.7 | Public Application HTTP and Multipart | PENDING |
| 4B.8 | PostgreSQL HTTP E2E | PENDING |

Progress: **5 of 9 substages (~55.6%)** approved & closed. Preserved subsequent stages: 4C (Application Pipeline), 4D (Interview & Evaluation), 4E (Offer & Hiring), 4F (File Security, Scanner, Email Outbox & Delivery), 5A (Administrative Dashboard), 5B (Public Careers & Privacy Consent UI), 5C (Internal Operational UI), 6 (Production Readiness).

---

## 27. Remaining Risks & Limitations

1. **Unresolved Production Dependency Advisories:** 29 production advisories remain in the lockfile baseline (including `multer@2.0.2` P0 gate, `cross-spawn@7.0.6` P1, `body-parser@1.20.4` P1, `zod@3.25.76` P1). The project is not production-ready until these gates are remediated.
2. **Synchronous Environment-Backed Privacy Policy Provider:** Dynamic policy lifecycle awaits Stage 4B.6A.
3. **Pending Legal Policy Content (`PO-4B.6-07`):** Initial version `1.0` is a planned identifier only; production legal copy and activation require company sign-off.
4. **External Interviewer Disclosure Boundary (`PO-4B.6-04`):** OTP, invitation links, watermarking, and browser controls reduce accidental exposure but cannot completely prevent intentional disclosure by an authorized viewer.

---

## 28. Stage 4B.6A Design Prerequisites

Stage 4B.6A MUST start with a dedicated audit and technical design covering: bounded-context placement, domain entities & proposed `DRAFT → ACTIVE → ARCHIVED` lifecycle, `privacy_policies` schema & migration strategy, draft management, publication authorization & RBAC, transactional single-active-policy enforcement, published content immutability, version history, consent evidence integrity, asynchronous/transaction-aware replacement of `IPrivacyPolicyProvider`, concurrent publication vs in-flight submission semantics, public active-policy retrieval, admin APIs, audit trail, rich-text sanitization, initial version `1.0` without automatic activation, and migration/integration tests.

---

## 29. Stage 4B.7 Security Prerequisites

1. Closure of Stage 4B.6 and Stage 4B.6A (or explicit PO sequencing approval).
2. **Mandatory Multer Remediation (`multer >= 2.5.0` or approved alternative)** verified and approved before implementing or enabling any public multipart upload endpoint.
3. Multipart size/field limits (`5 MiB`), rate limiting, `no-store` headers on PII routes, and cookie/CSRF/RBAC guard enforcement on internal candidate endpoints.

---

## 30. Final Independent Review Recommendation

All four remaining independent review findings (**R-06**, **R-07**, **R-08**, **R-09**) are resolved and independently verified with **384/384** passing unique automated API tests, clean monorepo builds/checks, verified single-SQL snapshot coherence, and preserved 20-table development database state.

**Current Status:** **STAGE 4B.6 — FINAL TARGETED CORRECTION COMPLETED — WAITING FOR INDEPENDENT REVIEW**

No commits or pushes were performed; awaiting independent review and explicit Product Owner approval to close Stage 4B.6.
