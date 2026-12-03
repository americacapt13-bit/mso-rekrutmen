# Stage 4B.3 Implementation Report — Domain/Ports Reconciliation & Database Migration

**Stage:** 4B.3 — Domain/Ports Reconciliation & Database Migration  
**Previous Stage:** 4B.2 — APPROVED & CLOSED  
**Date:** 3 December 2026  
**Final Status:** **IMPLEMENTATION COMPLETED — WAITING FOR REVIEW**

---

## 1. Executive Summary

Stage 4B.3 reconciles the Candidate and Application domain models, repository port contracts, and additive Prisma/PostgreSQL schema artifacts required to support Stage 4B (Public Application Submission & Internal Candidate Read) without introducing any Stage 4B.4+ infrastructure adapters, use cases, HTTP routes, or worker implementations.

Key deliverables completed:

- Reconciled `CandidateIdentity` validation/normalization (`name` 2–255 chars, `email` max 255 chars, `phone` max 30 chars) and extended `CandidateProfile` to preserve all persisted database fields (`summary`, `dateOfBirth`, `address`, `linkedinUrl`, `portfolioUrl`) with deprecated `headline` alias compatibility (`summary` takes precedence).
- Reconciled `JobApplication` with submission snapshot/consent metadata (`candidateNameSnapshot`, `candidatePhoneSnapshot`, `coverLetter`, `privacyConsentAt`, `privacyPolicyVersion`, `currentStageChangedAt`) while preserving existing operational metadata (`assignedRecruiterId`, `rejectionReason`, `withdrawnReason`) and `submittedAt`/`appliedAt` mapping.
- Added `JobApplication.createPublicSubmission(...)` requiring complete submission metadata and recording initial `SUBMITTED` history with `changedById = null`, while `ApplicationStageHistory` and `JobApplication.transitionStage(...)` continue enforcing a non-empty actor ID for all internal stage transitions.
- Reconciled `ApplicationReapplicationPolicy` to enforce deterministic latest-application ordering (`appliedAt DESC`, `createdAt DESC`, `id DESC`).
- Reconciled repository port contracts (`ICandidateRepository`, `ICandidateDocumentSubmissionRepository`/`ICandidateDocumentRepository`, `IJobApplicationRepository`, `IApplicationStageHistoryRepository`, `IIdempotencyRepository`, `IEmailOutboxEnqueuer`/`IEmailOutboxRepository`) with full backward compatibility for existing callers.
- Prepared additive Prisma models (`IdempotencyRecord`, `EmailOutbox`) and forward SQL migration (`20261203111500_add_idempotency_and_email_outbox/migration.sql`) with embedded preflight checks; stopped before applying the migration to the development database per review gate.
- Verified with 304 passing unit/purity/port/contract/regression tests, `prisma validate`, `prisma generate`, `tsc --noEmit`, `eslint`, `nest build`, and `git diff --check`. Live PostgreSQL migration execution was not performed because the local PostgreSQL server at `localhost:5432` was unreachable (`P1001`) and is explicitly reported under Sections 9 and 12.

---

## 2. Baseline and References

- **Git Baseline:** `main` at commit `afa8bc5` (`feat: implement vacancy module application use cases and presentation controllers`), clean working tree prior to Stage 4B.3 edits.
- **Mandatory References Reconciled:**
  - `docs/STAGE-4B.1-CANDIDATE-PUBLIC-APPLICATION-AUDIT.md`
  - `docs/STAGE-4B.2-CANDIDATE-PUBLIC-APPLICATION-DESIGN.md`
  - `docs/ARCHITECTURE.md`
  - `docs/DATABASE.md`
  - `docs/SECURITY.md`
  - `docs/RBAC.md`
  - `docs/reports/PHASE-1.4-B-SCHEMA-RECONCILIATION-REPORT.md`
  - `docs/application-layer/IDEMPOTENCY.md`
  - `docs/application-layer/REPOSITORY-PORTS.md`
  - `apps/api/prisma/schema.prisma` and applied migration history (`20261106083354` through `20261202101500`).

---

## 3. Pre-Implementation Findings

1. **Working Tree:** Clean (`main...origin/main`, no uncommitted changes).
2. **Candidate Domain Gaps (G-03):**
   - `CandidateIdentity.create` enforced non-empty and max 255 for `name`, but did not enforce minimum 2 characters or maximum 30 characters for `phone`.
   - `CandidateProfile` only exposed `headline` and lacked `summary`, `dateOfBirth`, `address`, `linkedinUrl`, and `portfolioUrl`, which already exist in `candidate_profiles`.
3. **Application Domain Gaps (G-01, G-02, G-04):**
   - `JobApplication` lacked `candidateNameSnapshot`, `candidatePhoneSnapshot`, `coverLetter`, `privacyConsentAt`, `privacyPolicyVersion`, `currentStageChangedAt`, `assignedRecruiterId`, `rejectionReason`, and `withdrawnReason`.
   - `ApplicationStageHistory.changedById` and `JobApplication.createInitial.actorId` required `string`, blocking null actor for public `SUBMITTED` events even though `application_stage_histories.changed_by_id` is nullable in PostgreSQL.
   - `ApplicationReapplicationPolicy` sorted only by `createdAt DESC` without `appliedAt DESC` or `id DESC` tie-breakers.
4. **Port Contract Gaps (G-04, G-06, G-08, G-09):**
   - `ICandidateRepository` lacked paginated summary projection with `applicationCount`, per-candidate application count, and recruiter/interviewer resource-scope check methods.
   - `IJobApplicationRepository` lacked `findActiveByCandidateAndVacancy`.
   - `IEmailOutboxRepository` and `ICandidateDocumentRepository` bundled worker consumer/scanner methods with API submission/enqueue methods without narrower super-interfaces.
   - `apps/api/test/application/core-ports.test.ts` enforces an exact file count (`EXPECTED_PORT_FILES = 25`), and `apps/api/test/domain/domain-purity-ast.test.ts` enforces an exact domain file count (45 files). All changes were kept within existing files so architectural completeness guards remain intact.
5. **Database & Migration State:**
   - `idempotency_records` and `email_outbox` were absent from `schema.prisma` and `prisma/migrations/`.
   - Local PostgreSQL at `localhost:5432` was not running during execution (`P1001`).
6. **Affected Callers:**
   - `apps/api/src/modules/identity-access/application/use-cases/request-password-reset.use-case.ts` (uses `IEmailOutboxRepository.enqueue`)
   - `apps/api/test/application/identity-access.application.test.ts`
   - `apps/api/test/domain/candidate.domain.test.ts`
   - `apps/api/test/domain/application.domain.test.ts`
   - `apps/api/test/application/core-ports.test.ts`
   - `apps/api/test/domain/domain-purity-ast.test.ts`
   - Zero blocking architectural discrepancies requiring a new PO decision were found.

---

## 4. Files Created and Modified

### Modified Files (13)

- `apps/api/src/modules/candidate/domain/exceptions/candidate.exceptions.ts`
- `apps/api/src/modules/candidate/domain/value-objects/candidate-identity.vo.ts`
- `apps/api/src/modules/candidate/domain/entities/candidate-profile.entity.ts`
- `apps/api/src/modules/application/domain/exceptions/application.exceptions.ts`
- `apps/api/src/modules/application/domain/entities/application-stage-history.entity.ts`
- `apps/api/src/modules/application/domain/entities/job-application.entity.ts`
- `apps/api/src/modules/application/domain/policies/application-reapplication.policy.ts`
- `apps/api/src/application/ports/repositories/candidate.repositories.ts`
- `apps/api/src/application/ports/repositories/application.repositories.ts`
- `apps/api/src/application/ports/repositories/cross-cutting.repositories.ts`
- `apps/api/prisma/schema.prisma`
- `apps/api/test/domain/candidate.domain.test.ts`
- `apps/api/test/domain/application.domain.test.ts`

### Created Files (3)

- `apps/api/prisma/migrations/20261203111500_add_idempotency_and_email_outbox/migration.sql`
- `apps/api/test/database/idempotency-and-outbox-schema.test.ts`
- `docs/STAGE-4B.3-IMPLEMENTATION-REPORT.md`

---

## 5. Domain Reconciliation Details

### Candidate Domain

- `CandidateIdentity`:
  - Trims `name` and enforces length 2–255 (`InvalidCandidateNameException`).
  - Delegates `email` normalization/validation to `EmailAddress.create` (trim, lowercase, preserve `.` and `+`, max 255 chars).
  - Trims optional `phone`, normalizes blank whitespace to `null`, and enforces max 30 chars (`InvalidCandidatePhoneException`).
- `CandidateProfile`:
  - Preserves all database columns: `summary`, `dateOfBirth`, `address`, `linkedinUrl`, `portfolioUrl` (in addition to `id`, `userId`, `name`, `email`, `phone`, `createdAt`, `updatedAt`).
  - Retains deprecated `headline` prop and getter as an alias to `summary`; when both `summary` and `headline` are provided (`props.summary !== undefined`), `summary` takes precedence.
  - `updateDetails(name, phone?, summaryOrHeadline?, at?)` validates name/phone bounds, updates `summary`, and preserves `dateOfBirth`, `address`, `linkedinUrl`, and `portfolioUrl`.

### Application Domain

- `JobApplication`:
  - Adds `candidateNameSnapshot`, `candidatePhoneSnapshot`, `coverLetter`, `privacyConsentAt`, `privacyPolicyVersion`, `currentStageChangedAt`, `assignedRecruiterId`, `rejectionReason`, and `withdrawnReason`.
  - Maps `submittedAt` and `appliedAt` to the same underlying timestamp (`app.submittedAt === app.appliedAt`).
  - Adds `JobApplication.createPublicSubmission(...)` requiring complete, validated submission metadata (`candidateNameSnapshot` 2–255, optional `candidatePhoneSnapshot` ≤ 30, optional `coverLetter` ≤ 10,000, valid `privacyConsentAt` Date, `privacyPolicyVersion` 1–20) and emitting an initial `SUBMITTED` history with `changedById = null`.
  - Adds `hasCompleteSubmissionMetadata()` for adapter-level insert guards in Stage 4B.4.
  - Preserves legacy `new JobApplication(...)` and `JobApplication.createInitial(...)` (updating `actorId?: string | null` to allow `null` for public `SUBMITTED` events).
  - Updates `transitionStage(...)` to require a non-empty `actor.id`, update `currentStageChangedAt`, record `rejectionReason`/`withdrawnReason` when provided on `REJECTED`/`WITHDRAWN`, and preserve all existing snapshot/consent/assignment metadata.
- `ApplicationStageHistory`:
  - Reconciled `changedById` to `string | null`.
  - Allows `changedById === null` **strictly** when `fromStatus === null && toStatus === 'SUBMITTED'`. Any other history entry with `null` or blank `changedById` throws `InvalidStageHistoryActorException`.
- `ApplicationReapplicationPolicy`:
  - Preserves existing active/terminal semantics (`REJECTED` allowed; active blocked with `ApplicationAlreadyActiveException`; latest `WITHDRAWN`/`HIRED` blocked with `ApplicationCannotBeReappliedException`).
  - Uses deterministic ordering: `appliedAt DESC` (falling back to `createdAt`), `createdAt DESC`, `id DESC`.

---

## 6. Port Contract Changes

- `ICandidateRepository` (`candidate.repositories.ts`):
  - Documented non-overwriting atomic `findOrCreateByEmail(profile, tx)` contract.
  - Added `CandidateSummaryProjection` (`id`, `name`, `email`, `applicationCount`, `createdAt`) and `findPaginatedSummaries(params)`.
  - Added `countApplicationsByCandidateId(candidateId, tx?)`.
  - Added resource-scope query methods `isAssignedToRecruiter(candidateId, recruiterUserId, tx?)` and `isAssignedToInterviewer(candidateId, interviewerUserId, tx?)`.
  - Extended `CandidateFilterParams` with optional `assignedRecruiterId?: string`.
- `ICandidateDocumentSubmissionRepository` / `ICandidateDocumentRepository` (`candidate.repositories.ts`):
  - Extracted narrowly scoped `ICandidateDocumentSubmissionRepository` (`create`, `findById`, `findByApplicationId`, `existsByStorageKey`).
  - `ICandidateDocumentRepository extends ICandidateDocumentSubmissionRepository`, preserving full compatibility for Stage 4F scanner operations.
- `IJobApplicationRepository` & `IApplicationStageHistoryRepository` (`application.repositories.ts`):
  - Added `findActiveByCandidateAndVacancy(candidateId, vacancyId, tx)`.
  - Documented deterministic ordering (`appliedAt DESC, createdAt DESC, id DESC`) on `findLatestByCandidateAndVacancy`.
  - Added optional `tx?: ITransactionContext` to `IApplicationStageHistoryRepository.findByApplicationId`.
- `IIdempotencyRepository` & `IEmailOutboxEnqueuer` / `IEmailOutboxRepository` (`cross-cutting.repositories.ts`):
  - Exported `DEFAULT_IDEMPOTENCY_RETENTION_HOURS = 48`.
  - Added optional timestamp metadata (`lockedAt?`, `createdAt?`, `updatedAt?`) to `IIdempotencyRecord`.
  - Extracted narrowly scoped `EnqueueEmailOutboxInput` and `IEmailOutboxEnqueuer`, with `IEmailOutboxRepository extends IEmailOutboxEnqueuer`.

---

## 7. Schema and Migration Changes

### Prisma Schema (`apps/api/prisma/schema.prisma`)

- Added `model IdempotencyRecord` mapped to `idempotency_records`:
  - Columns: `id` (UUID PK `gen_random_uuid()`), `scope` (`VARCHAR(100)`), `idempotency_key` (`VARCHAR(128)`), `request_hash` (`VARCHAR(64)`), `status` (`VARCHAR(20)` default `'PROCESSING'`), `response_code` (`INT` nullable), `response_body` (`JSONB` nullable), `locked_at` (`TIMESTAMPTZ(6)` default `now()`), `expires_at` (`TIMESTAMPTZ(6)`), `created_at` (`TIMESTAMPTZ(6)` default `now()`), `updated_at` (`TIMESTAMPTZ(6)` default `now()` `@updatedAt`).
  - Indexes: `@@unique([scope, idempotencyKey], map: "uq_idempotency_scope_key")`, `@@index([expiresAt], map: "idempotency_records_expires_at_idx")`.
- Added `model EmailOutbox` mapped to `email_outbox`:
  - Columns aligned 1-to-1 with `EmailOutboxRecord`: `id`, `recipient`, `subject`, `template`, `payload` (`JSONB`), `status` (default `'PENDING'`), `retry_count` (default `0`), `next_retry_at`, `lease_token`, `lease_expires_at`, `sent_at`, `error_message`, `created_at`.
  - Indexes: `@@index([status, nextRetryAt, leaseExpiresAt, createdAt], map: "email_outbox_claim_idx")`, `@@index([leaseToken], map: "email_outbox_lease_token_idx")`.

### Additive Forward Migration (`apps/api/prisma/migrations/20261203111500_add_idempotency_and_email_outbox/migration.sql`)

- Wrapped in explicit `BEGIN; ... COMMIT;`.
- Purely additive (no `DROP`, `TRUNCATE`, or modifications to existing tables/constraints/indexes/triggers; previously applied migrations untouched).
- Enforces 6 PostgreSQL CHECK constraints on `idempotency_records`:
  - `chk_idempotency_records_scope_not_empty`
  - `chk_idempotency_records_key_format` (`char_length BETWEEN 1 AND 128` and no control chars)
  - `chk_idempotency_records_request_hash_sha256` (`^[0-9a-f]{64}$`)
  - `chk_idempotency_records_status` (`PROCESSING` | `COMPLETED`)
  - `chk_idempotency_records_status_response_consistency`
  - `chk_idempotency_records_expiry_after_lock` (`expires_at > locked_at`)
- Enforces 7 PostgreSQL CHECK constraints on `email_outbox`:
  - `chk_email_outbox_recipient_not_empty` (lowercase trimmed)
  - `chk_email_outbox_subject_not_empty`
  - `chk_email_outbox_template_not_empty`
  - `chk_email_outbox_status` (`PENDING` | `PROCESSING` | `SENT` | `FAILED`)
  - `chk_email_outbox_retry_count` (`>= 0`)
  - `chk_email_outbox_lease_pair` (`lease_token` and `lease_expires_at` paired)
  - `chk_email_outbox_sent_consistency` (`SENT` iff `sent_at IS NOT NULL`)

---

## 8. Backward Compatibility Assessment

- **CandidateProfile:** Existing callers passing `headline` continue to work identically via the deprecated alias; `summary` takes precedence when both are supplied. `updateDetails` retains its 4-parameter signature while preserving extended profile fields.
- **JobApplication & ApplicationStageHistory:** Existing callers using `new JobApplication(...)`, `JobApplication.createInitial(...)` (with string `actorId`), and `submittedAt` remain 100% source- and behavior-compatible.
- **Repository Ports:** `IEmailOutboxRepository extends IEmailOutboxEnqueuer` and `ICandidateDocumentRepository extends ICandidateDocumentSubmissionRepository`, so `RequestPasswordResetUseCase` and all existing unit/integration tests compile and pass without modification.
- **Database:** Migration is strictly additive; existing tables, records, partial unique index `uq_active_application_per_candidate_vacancy`, composite FK `candidate_documents_application_candidate_fkey`, and immutability trigger `trg_protect_stage_histories_immutability` are preserved.

---

## 9. Migration Preflight Results

- **Embedded SQL Preflight Gate:** Added inside `20261203111500_add_idempotency_and_email_outbox/migration.sql` to verify:
  1. Neither `idempotency_records` nor `email_outbox` already exists in `current_schema()`.
  2. `uq_active_application_per_candidate_vacancy` and `trg_protect_stage_histories_immutability` are present.
  3. Existing `candidate_profiles` and `job_applications` rows satisfy email/name/snapshot/policy-version/active-uniqueness invariants before DDL executes.
- **Live Database Preflight Execution Status:** **NOT EXECUTED (ENVIRONMENT UNAVAILABLE)**.
  - Command run: `cd apps/api; npx prisma migrate status`
  - Actual result: `Error: P1001: Can't reach database server at localhost:5432`
  - No migration was applied to the development database (per Stage 4B.3 review gate), and no live PostgreSQL execution claim is made.

---

## 10. Test Execution Commands and Actual Results

| Check | Command | Result |
| --- | --- | --- |
| Domain, Purity, Core Ports & Schema Contract Tests | `cd apps/api; npx tsx --test test/domain/candidate.domain.test.ts test/domain/application.domain.test.ts test/domain/domain-purity-ast.test.ts test/domain/access-management.domain.test.ts test/domain/department.domain.test.ts test/domain/evaluation.domain.test.ts test/domain/identity-access.domain.test.ts test/domain/interview.domain.test.ts test/domain/vacancy.domain.test.ts test/application/core-ports.test.ts test/application/identity-access.application.test.ts test/database/idempotency-and-outbox-schema.test.ts` | **PASS** — 138/138 tests passed (52 suites, 0 failures) |
| Application & Presentation Regression Tests | `cd apps/api; npx tsx --test test/application/access-management.application.test.ts test/application/auth-use-cases.application.test.ts test/application/department.application.test.ts test/application/user-management.application.test.ts test/application/vacancy.application.test.ts test/presentation/access-management-http.unit.test.ts test/presentation/auth-cookie.helper.unit.test.ts test/presentation/auth-me.unit.test.ts test/presentation/department-vacancy-http.unit.test.ts test/presentation/http-foundation.unit.test.ts test/presentation/http-pipe-and-filter.unit.test.ts test/presentation/http-security-guards.unit.test.ts test/presentation/user-management-http.unit.test.ts` | **PASS** — 166/166 tests passed (51 suites, 0 failures) |
| Prisma Schema Validation | `pnpm --filter @repo/api prisma:validate` | **PASS** — `The schema at prisma\schema.prisma is valid` (exit 0) |
| Prisma Client Generation | `pnpm --filter @repo/api prisma:generate` | **PASS** — Generated Prisma Client v6.19.3 (exit 0) |
| TypeScript Typecheck | `pnpm --filter @repo/api typecheck` | **PASS** — `tsc --noEmit` (exit 0) |
| ESLint | `pnpm --filter @repo/api lint` | **PASS** — `eslint "src/**/*.ts"` (exit 0) |
| NestJS Build | `pnpm --filter @repo/api build` | **PASS** — `nest build` (exit 0) |
| Git Diff Whitespace Check | `git diff --check` | **PASS** — 0 whitespace errors (exit 0) |
| Live PostgreSQL Migration Verification | `cd apps/api; npx prisma migrate status` | **UNAVAILABLE** — `P1001: Can't reach database server at localhost:5432` |

---

## 11. Regression Verification

- All 9 domain test suites (including `domain-purity-ast.test.ts` verifying 45 domain files with 0 forbidden imports) passed.
- `core-ports.test.ts` verified all 25 Application Port files, 0 forbidden imports/Buffer usages, and 0 circular dependencies.
- All 6 Application Use Case suites (including `identity-access.application.test.ts` covering `RequestPasswordResetUseCase` and `IEmailOutboxRepository.enqueue`) passed.
- All 8 Presentation HTTP unit test suites passed.
- Zero regressions detected across TypeScript, ESLint, and NestJS compilation.

---

## 12. Remaining Risks and Blockers

1. **Live PostgreSQL Disposable Migration Execution Pending:** Because PostgreSQL at `localhost:5432` was offline (`P1001`) during this run, the new SQL migration (`20261203111500_add_idempotency_and_email_outbox/migration.sql`) and its PostgreSQL CHECK constraints (`chk_idempotency_records_*`, `chk_email_outbox_*`) have not yet been executed against a live disposable PostgreSQL database/schema. Before applying to the development database, run the migration against an explicitly verified disposable PostgreSQL target and run read-only preflight on the development database once PostgreSQL is started.
2. **Product Policy Configuration (Deferred to 4B.7):** Active `privacyPolicyVersion` value remains a product configuration input needed before finalizing Stage 4B.7 HTTP validation (already tracked in Stage 4B.1/4B.2).

---

## 13. Git Diff Summary

```text
 apps/api/prisma/schema.prisma                      |  38 +++
 .../ports/repositories/application.repositories.ts |  13 +
 .../ports/repositories/candidate.repositories.ts   |  66 ++++-
 .../repositories/cross-cutting.repositories.ts     |  27 +-
 .../entities/application-stage-history.entity.ts   |  35 ++-
 .../domain/entities/job-application.entity.ts      | 313 ++++++++++++++++++++-
 .../domain/exceptions/application.exceptions.ts    |  18 ++
 .../policies/application-reapplication.policy.ts   |  30 +-
 .../domain/entities/candidate-profile.entity.ts    | 102 ++++++-
 .../domain/exceptions/candidate.exceptions.ts      |   6 +
 .../domain/value-objects/candidate-identity.vo.ts  |  40 ++-
 apps/api/test/domain/application.domain.test.ts    | 259 +++++++++++++++++
 apps/api/test/domain/candidate.domain.test.ts      | 161 ++++++++++-
 13 files changed, 1061 insertions(+), 47 deletions(-)

Untracked files:
  apps/api/prisma/migrations/20261203111500_add_idempotency_and_email_outbox/migration.sql
  apps/api/test/database/idempotency-and-outbox-schema.test.ts
  docs/STAGE-4B.3-IMPLEMENTATION-REPORT.md
```

---

## 14. Readiness Assessment for Stage 4B.4

- **Domain & Ports Foundation:** Ready for Stage 4B.4 Prisma repository adapters (`PrismaCandidateRepository`, `PrismaCandidateDocumentRepository`, `PrismaJobApplicationRepository`, `PrismaApplicationStageHistoryRepository`, `PrismaIdempotencyRepository`, and `PrismaEmailOutboxEnqueuer`).
- **Pre-Condition Before Starting Stage 4B.4:**
  1. Owner review and approval of Stage 4B.3 deliverables and migration SQL.
  2. Execution of the additive migration against a verified disposable PostgreSQL test target and read-only preflight + approved deployment on the development database once PostgreSQL is running.

---

**Final Status:** **IMPLEMENTATION COMPLETED — WAITING FOR REVIEW**
