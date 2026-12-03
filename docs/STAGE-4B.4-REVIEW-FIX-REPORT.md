# Stage 4B.4 Independent Review Fix Report

**Project:** Recruitment Management System (RMS)  
**Repository:** `americacapt13-bit/mso-rekrutmen`  
**Branch:** `main`  
**Implementation Commit:** `0a3ce970b3f74cd9d9d9fc5fdebc2f7936b952eb`  
**Previous Stage:** Stage 4B.3 — APPROVED & CLOSED  
**Current Stage:** Stage 4B.4 — INDEPENDENT REVIEW FIX  
**Date:** 3 December 2026  
**Final Status:** **REVIEW FIX COMPLETED — WAITING FOR INDEPENDENT REVIEW**

---

## 1. Executive Summary

All five independent review findings (R-01 through R-05) and every gap identified in the Stage 4B.4 acceptance coverage audit have been addressed with minimal, targeted changes and verified against live PostgreSQL 18.3 on an isolated disposable schema.

- **R-01 (MEDIUM):** **RESOLVED** — Switched `PrismaIdempotencyRepository.claimAtomic` from `NOW()` (transaction start timestamp) to `clock_timestamp()` via a single `claim_clock` CTE for consistent `locked_at`/`expires_at`/`created_at`/`updated_at` (`expires_at - locked_at = 48h` exact) and live `WHERE idempotency_records.expires_at < clock_timestamp()` reclamation.
- **R-02 (MEDIUM):** **RESOLVED (EVIDENCE-VERIFIED UNDER IN-TRANSACTION CO-LOCATION)** — Verified and documented that PostgreSQL transaction-scoped row locking + conditional `WHERE id = $id AND status = 'PROCESSING'` enforces finalization ownership without needing a schema migration or claim-token column, and added PostgreSQL regression coverage for stale finalization after expired-record reclamation + completion.
- **R-03 (MEDIUM):** **RESOLVED** — Added dependency-free runtime JSON object validator (`assertValidJsonObject`) used by `PrismaIdempotencyRepository.finalize` and `PrismaEmailOutboxEnqueueRepository.enqueue` while keeping generic repository ports decoupled from Stage 4B.6 business payload schemas.
- **R-04 (LOW):** **RESOLVED** — Saved and restored the caller's pre-existing transaction-local `lock_timeout` (`current_setting('lock_timeout')`) on successful `claimAtomic` completion, never issuing extra SQL in an aborted transaction.
- **R-05 (LOW):** **RESOLVED** — Removed candidate email disclosure from the unexpected `findOrCreateByEmail` conflict-fallback error message in `PrismaCandidateRepository`.

All **242** tests across the three verification runs (`10/10` Stage 4B.4 PostgreSQL integration/concurrency, `6/6` Vacancy PostgreSQL integration/concurrency, `226/226` domain/purity/ports/schema/application/DI) passed with `0` failures and `0` skipped.

---

## 2. Verified Git Baseline

- **Branch:** `main`
- **Verified Implementation Commit:** `0a3ce970b3f74cd9d9d9fc5fdebc2f7936b952eb`
- **Pre-Fix Working Tree:** Clean (`git status --short` empty).

---

## 3. Source-of-Truth Reconciliation

Reconciled `ARCHITECTURE.md`, `DATABASE.md`, `SECURITY.md`, `RBAC.md`, `RMS-PROJECT-STATUS-AND-ROADMAP-AUDIT.md`, `STAGE-4B.1` through `STAGE-4B.4` reports, and actual source code (`prisma-idempotency.repository.ts`, `prisma-email-outbox-enqueue.repository.ts`, `prisma-candidate.repository.ts`, `prisma-unit-of-work.ts`, `cross-cutting.repositories.ts`). No conflicts with approved Stage 4B.2/4B.3 contracts were found.

---

## 4. Finding-by-Finding Assessment

| Finding | Severity | Classification | Summary |
| --- | --- | --- | --- |
| **R-01** | MEDIUM | **RESOLVED** | Replaced `NOW()` with `clock_timestamp()` CTE + live `WHERE expires_at < clock_timestamp()` in `PrismaIdempotencyRepository.claimAtomic` |
| **R-02** | MEDIUM | **RESOLVED** | Verified in-transaction co-location row-lock ownership + conditional `status = 'PROCESSING'` finalization; added stale-finalization regression test |
| **R-03** | MEDIUM | **RESOLVED** | Added `assertValidJsonObject` runtime JSON validation on `finalize` and `enqueue`; documented Stage 4B.4 vs Stage 4B.6 boundaries |
| **R-04** | LOW | **RESOLVED** | Captured `current_setting('lock_timeout')` before `claimAtomic` and restored exact previous value on success |
| **R-05** | LOW | **RESOLVED** | Removed normalized candidate email from `PrismaCandidateRepository.findOrCreateByEmail` unexpected fallback error |

---

## 5. Root Cause Analysis

- **R-01:** PostgreSQL `NOW()` returns `transaction_timestamp()`, which stays frozen for the duration of a transaction. A transaction started before an idempotency record's `expires_at` that reached `claimAtomic` after `expires_at` would evaluate `expires_at < NOW()` as `FALSE` and fail to reclaim an expired record.
- **R-02:** Because `ON CONFLICT DO UPDATE` retains the row's UUID `id` on expired-record reclamation, an audit was needed to confirm whether a stale caller could finalize a reclaimed row. Under the approved in-transaction co-location protocol (`claimAtomic` and `finalize` on the same `tx`), PostgreSQL holds an exclusive row lock on the `PROCESSING` tuple until commit/rollback, preventing concurrent reclamation while `tx` is active; once committed (`COMPLETED`), `WHERE id = $id AND status = 'PROCESSING'` rejects any stale finalization with `EntityNotFoundException`.
- **R-03:** TypeScript casts (`as Prisma.InputJsonValue`) do not validate runtime values (`null`, primitives, `NaN`, `Infinity`, `BigInt`, functions, symbols, circular objects) prior to Prisma JSONB serialization.
- **R-04:** Hardcoding `set_config('lock_timeout', '0', true)` after `claimAtomic` overwrote any pre-existing transaction-local `lock_timeout` configured by the caller.
- **R-05:** Interpolating `canonicalEmail` into the unexpected fallback `Error` message in `findOrCreateByEmail` risked disclosing candidate personal data in operational logs or unhandled error traces.

---

## 6. Resolution & Evidence-Based Justification

- **R-01 (`prisma-idempotency.repository.ts`):** Uses `WITH claim_clock AS (SELECT clock_timestamp() AS now_ts)` for `locked_at`, `expires_at = now_ts + make_interval(hours => retentionHours)`, `created_at`, `updated_at` (guaranteeing exact 48h retention to the microsecond) and `WHERE idempotency_records.expires_at < clock_timestamp()` (strictly `<`, preserving exact-boundary non-reclamation and real post-wait/post-delay wall-clock evaluation).
- **R-02 (`prisma-idempotency.repository.ts` + integration test):** No schema migration or claim-token column added. Demonstrated via real PostgreSQL tests that (a) concurrent waiters block while TX1 holds `PROCESSING`, (b) re-finalizing a `COMPLETED` record throws `EntityNotFoundException`, (c) stale finalization after expired-record reclamation + completion throws `EntityNotFoundException`, and (d) rollback discards uncommitted claims and finalizations.
- **R-03 (`json-payload.validator.ts`, `prisma-idempotency.repository.ts`, `prisma-email-outbox-enqueue.repository.ts`):**
  - **Enforced in Stage 4B.4 (Infrastructure):** `assertValidJsonObject` verifies non-null plain JSON object, finite numbers, valid dates, no `BigInt`/`function`/`symbol`/`undefined`, no circular references, max depth 32, and throws safe messages without payload contents.
  - **Enforced in Stage 4B.6 (Application Use Case):** Minimal public application idempotency response (`applicationId`, `applicationNumber`, `candidateId`, `status`, `appliedAt` — excluding name, email, phone, CV content, absolute paths) and template-scoped outbox payload construction.
- **R-04 (`prisma-idempotency.repository.ts`):** Queries `SELECT current_setting('lock_timeout')` before setting `5000ms` locally and restores `${previousLockTimeout}` locally on success only (never executing SQL inside `catch` after an aborted statement).
- **R-05 (`prisma-candidate.repository.ts`):** Replaced error string with `'Candidate profile conflict detected during atomic find-or-create, but the existing record could not be loaded within the active transaction.'`.

---

## 7. Modified and Created Files

### Created Files (2)

- `apps/api/src/infrastructure/database/json-payload.validator.ts`
- `docs/STAGE-4B.4-REVIEW-FIX-REPORT.md`

### Modified Files (5)

- `apps/api/src/infrastructure/database/index.ts`
- `apps/api/src/infrastructure/repositories/prisma-candidate.repository.ts`
- `apps/api/src/infrastructure/repositories/prisma-email-outbox-enqueue.repository.ts`
- `apps/api/src/infrastructure/repositories/prisma-idempotency.repository.ts`
- `apps/api/test/integration/stage-4b4-repositories-postgresql.integration.test.ts`

No migrations, Prisma schema, ports, dependencies, or environment files were modified.

---

## 8. Repository Contract Compatibility

All six repository port interfaces (`ICandidateRepository`, `ICandidateDocumentSubmissionRepository`, `IJobApplicationRepository`, `IApplicationStageHistoryRepository`, `IIdempotencyRepository`, `IEmailOutboxEnqueuer`) remain 100% unchanged and backward compatible.

---

## 9. Acceptance Coverage Audit

Direct source inspection of `stage-4b4-repositories-postgresql.integration.test.ts` identified and closed the following coverage gaps against Section 4:

- Added `PrismaCandidateRepository.findPaginated` (pagination + search + recruiter scope).
- Added `PrismaJobApplicationRepository.findByApplicationNumber`, `findByIdForUpdate`, `updateStatus`, `assignRecruiter`, and `findPaginated`.
- Added `PrismaIdempotencyRepository.deleteExpiredRecords(olderThan)`.
- Added concurrent same-key / same-hash replay test with `pg_blocking_pids`.
- Added concurrent same-key / different-hash conflict test with `pg_blocking_pids`.
- Added claim-owner rollback followed by waiting claimant takeover test with `pg_blocking_pids`.
- Added R-01 transaction-started-before-expiry reclamation & exact 48h retention test.
- Added R-02 stale finalization after reclamation + completion test.
- Added R-03 invalid JSON payload rejection tests on `finalize` and `enqueue`.
- Added R-04 pre-existing `SET LOCAL lock_timeout = '2500ms'` preservation/restoration test.
- Added R-05 candidate email non-disclosure test.
- Added advisory lock release on rollback test with `pg_blocking_pids`.

Every published method of every in-scope repository port is now directly exercised in live PostgreSQL integration tests.

---

## 10. Added Regression Tests

All new regression cases were added directly to `apps/api/test/integration/stage-4b4-repositories-postgresql.integration.test.ts`, expanding the suite from `9` to `10` test blocks across `6` suites with full positive, negative, boundary, and concurrent coverage.

---

## 11. PostgreSQL Integration Results

- **Command:** `cd apps/api; npx tsx --test test/integration/stage-4b4-repositories-postgresql.integration.test.ts`
- **Exit Code:** `0`
- **Result:** `10/10` passed (`6` suites, `0` failed, `0` skipped, `13.80s`).

---

## 12. Actual Concurrency and Timeout Evidence

- **5-Second Lock Timeout:** TX2 blocked on TX1's uncommitted `PROCESSING` claim, verified via `pg_blocking_pids(pid)` > 0, threw `IdempotencyLockTimeoutException` after `~5041ms`, and `SHOW lock_timeout` on session B remained `'0'`.
- **Pre-Existing Lock Timeout Restoration (R-04):** With `SET LOCAL lock_timeout = '2500ms'` set before `claimAtomic`, `SHOW lock_timeout` inside the transaction returned `'2500ms'` after `claimAtomic` succeeded, and `'0'` after commit.
- **Concurrent Same-Hash Replay, Different-Hash Conflict, and Rollback Waiter:** All three verified with `pg_blocking_pids(pid)` > 0 before releasing TX1; TX2 observed `COMPLETED` replay, original `hash1` for conflict detection, and clean `isNewClaim = true` after TX1 rollback respectively.
- **Advisory Lock Commit & Rollback Release + Vacancy `FOR SHARE` vs `FOR UPDATE` (Both Orders):** All four blocking interactions verified with `pg_blocking_pids(pid)` > 0.

---

## 13. Regression and Build Results

| Check | Command | Exit Code | Result |
| --- | --- | :-: | --- |
| Updated Stage 4B.4 PostgreSQL Integration | `cd apps/api; npx tsx --test test/integration/stage-4b4-repositories-postgresql.integration.test.ts` | `0` | **PASS** — `10/10` (`6` suites, `0` failed, `0` skipped) |
| Existing Vacancy PostgreSQL Integration | `cd apps/api; npx tsx --test test/infrastructure/prisma-job-vacancy.repository.test.ts` | `0` | **PASS** — `6/6` (`1` suite, `0` failed, `0` skipped) |
| Domain, Purity, Core Ports, Schema Contract, Application & DI Wiring | `cd apps/api; npx tsx --test test/domain/candidate.domain.test.ts test/domain/application.domain.test.ts test/domain/domain-purity-ast.test.ts test/domain/access-management.domain.test.ts test/domain/department.domain.test.ts test/domain/evaluation.domain.test.ts test/domain/identity-access.domain.test.ts test/domain/interview.domain.test.ts test/domain/vacancy.domain.test.ts test/application/core-ports.test.ts test/application/identity-access.application.test.ts test/application/access-management.application.test.ts test/application/auth-use-cases.application.test.ts test/application/department.application.test.ts test/application/user-management.application.test.ts test/application/vacancy.application.test.ts test/database/idempotency-and-outbox-schema.test.ts test/infrastructure/nestjs-di-wiring.test.ts` | `0` | **PASS** — `226/226` (`80` suites, `0` failed, `0` skipped) |
| Prisma Schema Validation | `pnpm --filter @repo/api prisma:validate` | `0` | **PASS** |
| Prisma Client Generation | `pnpm --filter @repo/api prisma:generate` | `0` | **PASS** |
| TypeScript Typecheck | `pnpm --filter @repo/api typecheck` | `0` | **PASS** |
| ESLint | `pnpm --filter @repo/api lint` | `0` | **PASS** |
| NestJS Build | `pnpm --filter @repo/api build` | `0` | **PASS** |
| Git Diff Whitespace Check | `git diff --check` | `0` | **PASS** |

---

## 14. Database Safety and Cleanup

- Integration tests ran strictly inside uniquely stamped disposable schema (`stage4b4_it_<hex>`, guarded by `/^stage4b4_it_[0-9a-f]{8}$/` and `schema !== 'public'`).
- Verified `DROP SCHEMA IF EXISTS` in `after()` and confirmed `0` remaining disposable schemas in `information_schema.schemata`.

---

## 15. Development Database Preservation

Verified post-test against `mso_recruitment` (`public`, `localhost:5432`, PostgreSQL 18.3):

- `npx prisma migrate status`: `10 migrations found`, `Database schema is up to date!` (exit `0`).
- Read-only check (`dev-migration-check.ts post`, exit `0`): `10` completed migrations, `0` failed migrations, `roles = 5`, all other `19` tables = `0`, and all critical constraints/indexes/triggers preserved.

---

## 16. Product Owner Storage Decision Preservation

Preserved unchanged: CV upload remains mandatory (PDF/DOCX, max 5 MiB) using Laravel-inspired private local filesystem storage (`<repository-root>/storage/app/private`, configurable `FILE_STORAGE_ROOT`, relative storage keys in PostgreSQL, quarantine/clean separation, Git exclusion). External bucket storage (AWS S3, MinIO) remains deferred. No physical filesystem implementation was added during this review fix (Stage 4B.5 boundary respected).

---

## 17. Remaining Risks and Deferred Responsibilities

- **Stage 4B.5:** Local private filesystem storage adapter, directory initialization, PDF/DOCX signature validation, RFC 8785 request fingerprinting, and CSPRNG application number generation.
- **Stage 4B.6:** Public application use case enforcing minimal non-PII idempotency response schema (`applicationId`, `applicationNumber`, `candidateId`, `status`, `appliedAt`) and template-scoped outbox payload construction, plus `ListCandidates` and `GetCandidateDetail`.
- **Stage 4D:** `interview_assignments` schema and interviewer resource-scope query implementation.
- **Stage 4F:** Antivirus scanning, protected CV download, orphan file reaper, and email outbox consumer/SMTP dispatch.

---

## 18. Readiness for Independent Review

All five independent review findings (R-01 through R-05) and all acceptance coverage gaps are resolved and verified against live PostgreSQL 18.3 with zero regressions and zero modifications to migrations or the development database.

---

**Final Status:** **REVIEW FIX COMPLETED — WAITING FOR INDEPENDENT REVIEW**
