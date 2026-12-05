# RMS — Stage 4B.6A.4 Persistence Adapters Implementation Report

**Date:** 5 December 2026  
**Project:** Recruitment Management System (RMS)  
**Repository:** `americacapt13-bit/mso-rekrutmen`  
**Branch:** `main`  
**Approved Baseline Commit:** `c681b40c4145b28f56fbdea34cde23980c977fb4` *(Stage 4B.6A.3 — APPROVED & CLOSED)*  
**Runtime Baseline:** Node.js `v24.22.2` (`>=24.22.2 <25`), `pnpm 12.11.2`, Prisma `6.19.3`, PostgreSQL `18.3` (`mso_recruitment`, schema `public`, `localhost:5432`)  
**Status:** **STAGE 4B.6A.4 — PERSISTENCE ADAPTERS IMPLEMENTATION COMPLETED — WAITING FOR INDEPENDENT REVIEW & PRODUCT OWNER APPROVAL**

---

## 1–5. Executive Summary, Product Owner Authorization, Baseline & Runtime

Following the Product Owner's formal closure of **Stage 4B.6A.3 (`APPROVED & CLOSED`)** and authorization of **Stage 4B.6A.4**, we implemented the Privacy Policy persistence adapters, asynchronous database-backed active policy provider (without provider cutover), 64-bit policy-stream advisory lock helpers, error mapping, DI wiring, and comprehensive unit, PostgreSQL integration, and deterministic concurrency tests:

- **Repository Baseline Verified:** `main` @ `c681b40c4145b28f56fbdea34cde23980c977fb4`, clean working tree prior to implementation.
- **Runtime Verified:** Node.js `v24.22.2`, pnpm `12.11.2`, Prisma `6.19.3`, PostgreSQL `18.3`.
- **Implementation Delivered:**
  - `PrismaPrivacyPolicyRepository` implementing all **12** `IPrivacyPolicyRepository` methods with explicit timestamp persistence (`N01`), optimistic revision control, reviewed-content preservation during activation, DB-side numeric highest-version ordering, minimal summary & consent projections (zero candidate PII), and fail-closed transaction-context validation.
  - `privacy-policy.mapper.ts` for explicit domain-to-persistence mapping, lossless rehydration, summary/consent projection mapping, and accurate Privacy Policy PostgreSQL/Prisma error mapping.
  - `PrismaActivePrivacyPolicyProvider` implementing `IActivePrivacyPolicyProvider` (unlocked minimal read + transaction-locked authoritative read using shared 64-bit policy-stream lock; zero env fallback; zero in-memory cache; registered under `ACTIVE_PRIVACY_POLICY_PROVIDER_PORT` while preserving `EnvPrivacyPolicyProvider` under `PRIVACY_POLICY_PROVIDER_PORT` without cutover).
  - 64-bit shared & exclusive policy-stream advisory lock helpers (`advisory-lock.helper.ts` + `PrismaUnitOfWork`) using `PRIVACY_POLICY_STREAM_LOCK_KEY = 4_061_000_001n` (`objsubid = 1`, mathematically disjoint from 2-`int4` candidate/vacancy locks) with `5000ms` transaction-local `lock_timeout` and restoration on success.
  - Enhanced `database-error.mapper.ts` with `P2028` transaction-timeout mapping and commit-time deferred `LIFECYCLE VIOLATION` / `IMMUTABILITY VIOLATION` mapping.
  - `PersistenceModule` & `port.tokens.ts` DI registration verified via NestJS `Test.createTestingModule`.
- **Verification Summary:** **`411/411`** unique non-overlapping API tests passing (`356` non-DB + `55` parallel PostgreSQL across `127` suites; `+10` new unique tests over previous `401` baseline; `0` fail, `0` skipped); `pnpm typecheck`/`lint`/`build`, `prisma:validate`, `prisma:generate`, `prisma migrate status`, and `pnpm install --frozen-lockfile --ignore-scripts` all exited `0`. Primary database `mso_recruitment.public` and Phase A `migration.sql` SHA-256 (`4707402e67e86427153a6e9ae8a04d22a4fda99cd4e85926857ebb5b29e36cf1`) remain 100% unchanged.

---

## 6–11. Scope, Preserved Decisions, Pre-Verification & Migration Integrity

- **Preserved Decisions:** `PO-4B.6-01`..`08`, `PO-4B.6A-01`..`12`, `OD-01`..`06`, `AR-01`..`06`, `TD-01`..`09`, `R01`..`R09`, `N01`..`N04`.
- **Zero Unauthorized Scope:** Zero use cases, zero HTTP controllers, zero RBAC/menu seeds, zero Markdown validator/dependency (`marked` NOT installed), zero Phase B migration, zero provider cutover, zero policy seeding/activation, zero `schema.prisma` or migration SQL edits, zero dependency/lockfile edits.
- **Primary DB Pre-Verification & Post-Verification (Read-Only):** Both pre- and post-implementation inspections confirmed identical untouched state: `mso_recruitment.public`, `21` business tables (`roles = 5`, `privacy_policies = 0`, remaining `19` tables = `0`), `11` applied / `0` pending / `0` failed migrations, `5` triggers (`4` Phase A + `1` historical), `["public"]` only (`0` residual disposable schemas), `0` private storage files.
- **Applied Phase A Migration Checksum (Pre & Post):** `4707402e67e86427153a6e9ae8a04d22a4fda99cd4e85926857ebb5b29e36cf1` (unchanged across all 11 migrations).

---

## 12–35. Architecture, Repository Contract, Provider Adapter & Lock Infrastructure

### Repository Contract Matrix (§68)

| Method | Implemented | Transaction Requirement | Verification | Result |
| --- | :---: | :---: | --- | :---: |
| `findById` | Yes | Optional (`tx?`) | `PA-01`, `PA-02`, `PA-10`, `PA-20` | **PASS** |
| `findByIdForUpdate` | Yes | Mandatory (`tx`) | `PA-15`, `PA-20`, `PA-51`, `CT-01`..`CT-05` | **PASS** |
| `findByVersion` | Yes | Optional (`tx?`) | `PA-03`, `PA-13` | **PASS** |
| `findActive` | Yes | Optional (`tx?`) | `PA-04`, `PA-22`, `PA-23`, `CT-01`..`CT-05` | **PASS** |
| `findPaginated` | Yes | Existing contract (`$transaction` read batch) | `PA-05`, `PA-06`, `PA-09` | **PASS** |
| `findHighestVersion` | Yes | Optional (`tx?`) | `PA-07`, `PA-08` (DB-side numeric `split_part::int4` sort) | **PASS** |
| `createDraft` | Yes | Mandatory (`tx`) | `PA-02`, `PA-11`, `PA-12`, `PA-20`, `PA-21` | **PASS** |
| `updateDraft` | Yes | Mandatory (`tx`) | `PA-13`, `PA-14`, `PA-15`, `PA-18`, `PA-19`, `PA-20`, `CT-04` | **PASS** |
| `deleteDraft` | Yes | Mandatory (`tx`) | `PA-16`, `PA-17`, `PA-18`, `PA-19`, `PA-20`, `CT-05` | **PASS** |
| `archiveActive` | Yes | Mandatory (`tx`) | `PA-20`, `PA-23`, `PA-24`, `PA-25`, `PA-26`, `PA-29`, `PA-52` | **PASS** |
| `activateDraft` | Yes | Mandatory (`tx`) | `PA-22`, `PA-23`, `PA-27`, `PA-28`, `PA-30`, `PA-31`, `CT-01`..`CT-05` | **PASS** |
| `findConsentSummaries` | Yes | Optional (`tx?`) | `PA-09`, `PA-32`..`PA-37` | **PASS** |

- **Explicit Timestamp Persistence (`N01` / `R04`):** `createDraft` writes explicit `createdAt` & `updatedAt = createdAt`; `updateDraft` writes explicit domain `updatedAt`; `activateDraft` writes explicit `publishedAt` & `updatedAt = publishedAt`; `archiveActive` writes explicit `archivedAt` & `updatedAt = archivedAt`. Note: PostgreSQL `timestamptz(6)` stores microsecond precision while JS `Date` has millisecond precision.
- **Paginated Read Consistency Note:** `findPaginated` batches `count` and `findMany` in `this.prisma.$transaction([...])` under default PostgreSQL `READ COMMITTED` isolation (does not claim `REPEATABLE READ` snapshot locking across concurrent writers).
- **Provider Adapter (`PrismaActivePrivacyPolicyProvider`):**
  - `getActivePolicy()`: unlocked minimal projection (`id`, `version`), returns `null` when absent, fails closed on `>1` active rows, zero env fallback, zero process-memory cache.
  - `getActivePolicyForSubmission(tx)`: requires valid `PrismaTransactionContext`, acquires shared 64-bit policy-stream lock (`PRIVACY_POLICY_STREAM_LOCK_KEY = 4_061_000_001n`, `5000ms` transaction-local `lock_timeout` with restoration), then executes a separate SQL statement inside `tx` to read the fresh `ACTIVE` row.
  - **No Provider Cutover:** `EnvPrivacyPolicyProvider` remains bound to `PRIVACY_POLICY_PROVIDER_PORT`; `PrismaActivePrivacyPolicyProvider` is bound to `ACTIVE_PRIVACY_POLICY_PROVIDER_PORT`.
- **Advisory Lock & Timeout Infrastructure:**
  - `acquireTransactionAdvisoryLock64Shared` / `acquireTransactionAdvisoryLock64Exclusive` and `acquirePrivacyPolicyStreamSharedLock` / `acquirePrivacyPolicyStreamExclusiveLock` in `advisory-lock.helper.ts`, exposed on `PrismaUnitOfWork` as `acquireAdvisoryLock64Shared` / `acquireAdvisoryLock64Exclusive`.
  - Uses PostgreSQL 1-`bigint` (`objsubid = 1`) lock space, mathematically disjoint from the 2-`int4` (`objsubid = 2`) candidate/vacancy lock space.
  - Preserves and restores transaction-local `lock_timeout` via `set_config('lock_timeout', ..., true)` on success; avoids recovery SQL in aborted PostgreSQL transactions.

---

## 36–47. Error Mapping, DI, Purity & Mandatory Handoff Matrix (§69)

- **Error Mapping:** Distinguishes `DUPLICATE_PRIVACY_POLICY_VERSION` (`P2002`/`23505` on `version`/`uq_privacy_policies_version`), `StaleActivePrivacyPolicyException` (`P2002`/`23505` on `(1)`/`uq_privacy_policies_single_active`), `PrivacyPolicyRevisionConflictException` (stale `expectedRevision`), `PublishedPolicyImmutableException` (`ACTIVE`/`ARCHIVED` mutations & `IMMUTABILITY VIOLATION`), `InvalidPrivacyPolicyTransitionException` (invalid transitions, reviewed-content mismatch, & commit-time deferred `LIFECYCLE VIOLATION`), `EntityNotFoundException`, `InfrastructureLockNotAvailableException` (`55P03`), `InfrastructureTransientDatabaseException` (`40P01`, `P2034`, `P2028`), while preserving unrelated `P2002` and unexpected errors untouched.
- **Architecture Purity:** Domain AST purity (`domain-purity-ast.test.ts`, `51/51` domain files) and Application AST purity (`identity-access.application.test.ts`, `92/92` application files including `privacy-policy.application-exceptions.ts`) both **PASS** with zero violations.

### Mandatory Handoff Matrix (§69)

| Condition | Actual Disposition |
| --- | --- |
| **N01** | Known `updated_at` PSL default drift documented; explicit timestamp persistence verified in PostgreSQL (`PA-11`, `PA-13`, `PA-22`, `PA-23`, `PA-29`) |
| **N02** | Pre-migration backup restore rehearsal remains deferred before production readiness |
| **N03** | Production least-privilege DB role separation remains deferred |
| **N04** | Historical security backlog (`41` workspace / `29` prod advisories), Stage 4B.7 `multer >= 2.5.0` gate, `marked` exact-version approval (`OD-04`), and legal v`1.0` copy (`PO-4B.6-07`) preserved |
| **TD-07** | Adapter-level 64-bit shared/exclusive advisory locking implemented & verified; direct SQL enforcement remains pending before Phase B cutover in Stage 4B.6A.5 |
| **TD-08** | Adapter-level bounded lock/transaction timeout behavior verified (`PA-47`..`PA-49`); complete public-application lock-chain verification deferred to Stage 4B.6A.5 |
| **TD-09** | Stage 4B.6A.4 individual acceptance evidence (`CT-01`..`CT-05`, `PA-01`..`PA-52`) completed below; later-stage IDs (`DB-14`..`18`, `UC-01`..`16`, `PI-01`..`12`, `CS-01`..`14`, `HT-01`..`14`, `CT-06`..`19`) remain deferred |
| **R03** | Structural digest persistence & rehydration preserved verbatim; cryptographic hashing & pre-publish verification deferred to Stage 4B.6A.5 |
| **R04** | Lifecycle and explicit timestamp consistency verified across all 4 lifecycle operations |
| **R07** | Disposable schema ownership guard (`stage4b6a4_it`) preserved; `0` residual schemas |
| **R08** | Exact controlled error assertions preserved across unit & PostgreSQL tests |
| **R09** | Deterministic `pg_backend_pid()` / `pg_blocking_pids()` concurrency verification preserved |

---

## 48–52. Individual Acceptance Evidence Matrix (`CT-01`..`CT-05` & `PA-01`..`PA-52`)

*(All PG tests reside in `apps/api/test/integration/stage-4b6a4-privacy-policy-persistence-postgresql.integration.test.ts`; all Unit/DI tests reside in `apps/api/test/infrastructure/stage-4b6a4-privacy-policy-persistence.unit.test.ts`.)*

| Acceptance ID | Requirement | Test File | Exact Test Name | Evidence Type | Result |
| --- | --- | --- | --- | --- | :---: |
| `CT-01` | Concurrent first publication (`expectedActive === null`) serialized by exclusive 64-bit lock (`pg_blocking_pids`) | `stage-4b6a4-...integration.test.ts` | `CT-01..CT-05: verifies concurrent first publication, two-draft replacement, same-draft publish, publish vs edit, and publish vs delete with exact pg_blocking_pids` | PG Concurrency | **PASS** |
| `CT-02` | Concurrent replacement publication of two drafts serialized; loser gets `StaleActivePrivacyPolicyException` | `stage-4b6a4-...integration.test.ts` | `CT-01..CT-05: ...` | PG Concurrency | **PASS** |
| `CT-03` | Concurrent publication of same draft serialized; loser gets `InvalidPrivacyPolicyTransitionException` | `stage-4b6a4-...integration.test.ts` | `CT-01..CT-05: ...` | PG Concurrency | **PASS** |
| `CT-04` | Publication vs draft edit (`pg_blocking_pids`); edit fails `PublishedPolicyImmutableException` | `stage-4b6a4-...integration.test.ts` | `CT-01..CT-05: ...` | PG Concurrency | **PASS** |
| `CT-05` | Publication vs draft delete (`pg_blocking_pids`); delete fails `PublishedPolicyImmutableException` | `stage-4b6a4-...integration.test.ts` | `CT-01..CT-05: ...` | PG Concurrency | **PASS** |
| `PA-01`..`PA-04` | Missing ID (`null`), complete round-trip, version lookup, active lookup | `stage-4b6a4-...integration.test.ts` | `PA-01..PA-08 & PA-10..PA-14 & PA-16..PA-18 & PA-21: ...` | PG Integration | **PASS** |
| `PA-05`..`PA-06` | Exact 13-field summary projection (no content/digest/notes) & pagination/filtering | `stage-4b6a4-...unit.test.ts` & `...integration.test.ts` | `Mapper: ...` & `PA-01..PA-08 ...` | Unit + PG | **PASS** |
| `PA-07`..`PA-08` | Numeric highest version (`1.9`, `1.10`, `10.0`) & deleted draft exclusion/reuse | `stage-4b6a4-...integration.test.ts` | `PA-01..PA-08 ...` | PG Integration | **PASS** |
| `PA-09` | Pagination safety bounds (`skip < 0`, `take < 1`, `take > 100`, `> INT32_MAX`, `NaN`) | `stage-4b6a4-...unit.test.ts` | `PA-09 & PA-20: rejects invalid pagination bounds, foreign/invalid transaction contexts, and invalid 64-bit lock inputs fail-closed` | Unit | **PASS** |
| `PA-10` | Transaction-aware read sees uncommitted tx writes while independent client does not | `stage-4b6a4-...integration.test.ts` | `PA-01..PA-08 ...` | PG Integration | **PASS** |
| `PA-11`..`PA-14` | Draft creation (equal timestamps), duplicate version mapping, draft update (explicit `updatedAt`), stale revision | `stage-4b6a4-...integration.test.ts` | `PA-01..PA-08 ...` | PG Integration | **PASS** |
| `PA-15`, `PA-19`, `PA-51` | Concurrent draft update, concurrent update vs delete, `findByIdForUpdate()` row lock (`pg_blocking_pids`) | `stage-4b6a4-...integration.test.ts` | `PA-15 & PA-19 & PA-51: verifies concurrent draft update, concurrent update vs delete, and findByIdForUpdate row locking with exact pg_blocking_pids` | PG Concurrency | **PASS** |
| `PA-16`..`PA-18` | Draft deletion, stale draft deletion, published policy protection | `stage-4b6a4-...integration.test.ts` | `PA-01..PA-08 ...` & `PA-18 & PA-22..PA-31 ...` | PG Integration | **PASS** |
| `PA-20` | Invalid/foreign transaction context fail-closed across repository, provider, & lock helpers | `stage-4b6a4-...unit.test.ts` | `PA-09 & PA-20: ...` | Unit | **PASS** |
| `PA-21` | Transaction rollback discards draft persistence on UoW failure | `stage-4b6a4-...integration.test.ts` | `PA-01..PA-08 ...` | PG Integration | **PASS** |
| `PA-22`..`PA-31`, `PA-52` | First activation, atomic replacement, standalone archival commit rejection (`PA-24`/`PA-52`), rollback after archival/activation, stale rev, reviewed-content mismatch, archival metadata preservation, terminal archived state, single-active conflict | `stage-4b6a4-...integration.test.ts` | `PA-18 & PA-22..PA-31 & PA-39..PA-40 & PA-52: verifies publication composition, explicit timestamps, reviewed-content mismatch, deferred archival rollback, and single-active conflict` | PG Integration | **PASS** |
| `PA-32`..`PA-37` | Consent projection (empty, exact policy scope, legacy `NULL` excluded even on matching version, exact 4 fields / zero PII, deterministic pagination, immutability) | `stage-4b6a4-...integration.test.ts` | `PA-32..PA-37: verifies consent summary projection, exact policy scope, NULL exclusion, deterministic pagination, and zero PII` | PG Integration | **PASS** |
| `PA-38`..`PA-41` | Provider `null` when empty, minimal active ref, draft/archived excluded, zero env fallback | `stage-4b6a4-...integration.test.ts` | `PA-01..PA-08 ...` & `PA-18 & PA-22..PA-31 ...` | PG Integration | **PASS** |
| `PA-42`..`PA-43` | Transaction-aware shared lock & fresh provider read after waiting behind exclusive replacement (`pg_blocking_pids`) | `stage-4b6a4-...integration.test.ts` | `PA-42..PA-43 & PA-45..PA-50 & TD-08: ...` | PG Concurrency | **PASS** |
| `PA-44` | Existing `EnvPrivacyPolicyProvider` preserved in `PersistenceModule` without cutover | `stage-4b6a4-...unit.test.ts` | `PA-44 & DI: registers PrivacyPolicy repository & async provider in PersistenceModule while preserving EnvPrivacyPolicyProvider without cutover` | Unit / DI | **PASS** |
| `PA-45`..`PA-50` | Lock release on commit/rollback, bounded `lock_timeout` -> `InfrastructureLockNotAvailableException`, timeout restoration (`0`), bounded `TD-08` wait, 64-bit vs 2-`int4` namespace separation | `stage-4b6a4-...integration.test.ts` | `PA-42..PA-43 & PA-45..PA-50 & TD-08: ...` | PG Concurrency | **PASS** |

---

## 53–62. Full Verification Results & Intermediate Failures Disclosed

### Intermediate Failures Disclosed Transparently
1. **Unit test import paths:** Initial run of `stage-4b6a4-privacy-policy-persistence.unit.test.ts` used `../../src/infrastructure/di` and `../../src/infrastructure/persistence` (directories without barrel `index.ts`). Fixed to `../../src/infrastructure/di/port.tokens` and `../../src/infrastructure/persistence/persistence.module`; passed `4/4`.
2. **Deferred commit-time `LIFECYCLE VIOLATION` error mapping:** Initial PG run of `PA-24`/`PA-52` surfaced raw `PrismaClientUnknownRequestError` from `PrismaUnitOfWork.execute()` when the deferred archival trigger rejected `COMMIT`. Updated `database-error.mapper.ts` to map commit-time `LIFECYCLE VIOLATION` -> `InvalidPrivacyPolicyTransitionException` and `IMMUTABILITY VIOLATION` -> `PublishedPolicyImmutableException`; rerun passed `6/6`.
3. **Application Layer purity file count:** First run of the 32-file non-DB suite failed `identity-access.application.test.ts` (`Expected 91 Application Layer files, found 92`) due to the new `privacy-policy.application-exceptions.ts`. Registered the file in `expectedApplicationFiles` (`92/92` scanned, `0` violations); rerun passed `356/356`.

### Final Clean Verification Summary
- **32-File Non-DB API Regression Suite:** **`356/356 PASS`** (`116` suites, `0` fail, `0` skip, `13110.60ms`, exit `0`).
- **All 6 Disposable-Schema PostgreSQL Suites (Parallel):** **`55/55 PASS`** (`11` suites, `0` fail, `0` skip, `73505.95ms`, exit `0`) — Stage 4B.6A.4 (`6`), Stage 4B.6A.3 (`11`), Stage 4B.6 (`13`), Stage 4B.4 (`10`), Stage 4A.5 (`6`), Stage 4A.8 (`9`).
- **Grand Total Unique Non-Overlapping API Tests:** **`411/411 PASS`** (`+10` new unique tests over previous `401`; `127` suites, `0` fail, `0` skipped).
- **Sequential Monorepo & Prisma Checks:** `pnpm typecheck` (`0`), `pnpm lint` (`0`), `pnpm build` (`0`), `prisma:validate` (`0`), `prisma:generate` (`0`, `138ms`), `prisma migrate status` (`0`, `11` applied / up to date), `pnpm install --frozen-lockfile --ignore-scripts` (`0`, `239ms`), `git diff --check` (`0`).

---

## 63–70. Changed Files, Stage 4B.6A.5 Handoff, Roadmap Progress & Stop Condition

### Exact Changed-File Inventory (`18` Files: `7` Created, `11` Modified)
- **Created (`7`):**
  - `apps/api/src/modules/privacy-policy/application/exceptions/privacy-policy.application-exceptions.ts`
  - `apps/api/src/infrastructure/repositories/privacy-policy.mapper.ts`
  - `apps/api/src/infrastructure/repositories/prisma-privacy-policy.repository.ts`
  - `apps/api/src/infrastructure/services/prisma-active-privacy-policy.provider.ts`
  - `apps/api/test/infrastructure/stage-4b6a4-privacy-policy-persistence.unit.test.ts`
  - `apps/api/test/integration/stage-4b6a4-privacy-policy-persistence-postgresql.integration.test.ts`
  - `docs/STAGE-4B.6A.4-IMPLEMENTATION-REPORT.md`
- **Modified (`11`):**
  - `apps/api/src/modules/privacy-policy/application/index.ts`
  - `apps/api/src/infrastructure/database/advisory-lock.helper.ts`
  - `apps/api/src/infrastructure/database/database-error.mapper.ts`
  - `apps/api/src/infrastructure/database/prisma-unit-of-work.ts`
  - `apps/api/src/infrastructure/di/port.tokens.ts`
  - `apps/api/src/infrastructure/persistence/persistence.module.ts`
  - `apps/api/src/infrastructure/repositories/index.ts`
  - `apps/api/src/infrastructure/services/index.ts`
  - `apps/api/test/application/identity-access.application.test.ts`
  - `apps/api/test/integration/postgres-test-harness.ts`
  - `docs/RMS-PROJECT-STATUS-AND-ROADMAP-AUDIT.md`
  *(Total: `18` files = `7` created + `11` modified; zero edits to `schema.prisma`, any of the 11 migrations, `package.json`, `pnpm-lock.yaml`, or existing business use cases/providers.)*

### Mandatory Stage 4B.6A.5 Handoff
Subject to separate Product Owner authorization (including separate exact-version approval of `marked` per `OD-04`), Stage 4B.6A.5 must implement: the 8 Privacy Policy application use cases, mandatory publication preconditions (`OD-02`), Restricted Markdown validator + trusted SHA-256 hashing/verification (`R03`), transactional audit orchestration (`OD-01`, `OD-05`), database-backed provider cutover on `SubmitPublicApplicationUseCase`, Phase B database migration + direct SQL policy-stream locking resolution (`TD-07`), full cumulative transaction timeout verification (`TD-08`), and `DB-14`..`18`, `UC-01`..`16`, `PI-01`..`12`, `CS-01`..`14`, `CT-06`..`19`.

### Progress & Stop Condition
- **Progress (Unchanged Until Stage 4B.6A.4 Closure):** Stage 4B `6/9 — 66.7%`; Stage 4B.6A `3/7 — 42.9%`.
- **Stop Condition Respected:** Zero commits, zero pushes, zero primary DB mutations, Stage 4B.6A.4 not closed, Stage 4B.6A.5 not started.

**Final Stage Status:** **STAGE 4B.6A.4 — PERSISTENCE ADAPTERS IMPLEMENTATION COMPLETED — WAITING FOR INDEPENDENT REVIEW & PRODUCT OWNER APPROVAL**
