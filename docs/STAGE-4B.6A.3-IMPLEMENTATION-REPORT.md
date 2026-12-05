# RMS — Stage 4B.6A.3 Implementation Report (Domain, Ports & Phase A Database Migration)

> [!IMPORTANT]
> **Superseding Review-Fix Correction Notice (5 December 2026 — Independent Review Findings R01–R06):**
> This historical implementation report (`bb0be83b390eead5d739cdcfea3a45ad3f2393f5`) is preserved intact below. The following items are formally corrected and superseded by [`docs/STAGE-4B.6A.3-REVIEW-FIX-REPORT.md`](./STAGE-4B.6A.3-REVIEW-FIX-REPORT.md):
> 1. **R01 (Migration Atomicity & Checksum):** Phase A migration `20261205195800_add_privacy_policy_management_phase_a/migration.sql` is now wrapped in explicit `BEGIN; ... COMMIT;` and verified for partial-DDL rollback + clean retry. The previous SHA-256 (`1277b0b9a3a9e9c25f7c2d737a8689d200c46b76de55cbf878979117756860d0`) is superseded by **`4707402e67e86427153a6e9ae8a04d22a4fda99cd4e85926857ebb5b29e36cf1`**.
> 2. **R02 (Trigger `search_path` Safety):** All 4 new trigger functions now enforce `SET search_path = pg_catalog`, and relation lookups use `pg_catalog.format(..., TG_TABLE_SCHEMA, 'privacy_policies')` with `USING` parameter binding, verified against shadow-schema and `pg_temp` spoofing attacks.
> 3. **R03 (Content Digest Trust Boundary):** Clarified that pure domain checks enforce structural SHA-256 format and paired content/digest updates only — NOT cryptographic correspondence (deferred to `IPrivacyPolicyContentValidator` in Stage 4B.6A.5).
> 4. **R04 (Lifecycle & Whitespace Parity):** Enforced initial draft `updated_by_id IS NULL` & `updated_at = created_at`, publish/archive `updated_at` parity, and ASCII/Unicode whitespace-only rejection in `migration.sql`.
> 5. **R05 & R06 (Traceability, File Count, Trigger Count & Test Totals):** Section 42 previously wrote `Created (11 files)` while listing `13` created files (accurate count: `13` created + `12` modified = `25` files in baseline `bb0be83b...`). Section 43 previously wrote "all 5 triggers" without distinguishing the **4 newly introduced Phase A triggers** from **1 pre-existing historical trigger** (`trg_protect_stage_histories_immutability`). Full individual acceptance traceability and updated `398/398` unique test totals are recorded in `STAGE-4B.6A.3-REVIEW-FIX-REPORT.md`.

**Date:** 5 December 2026
**Project:** Recruitment Management System (RMS)
**Repository:** `americacapt13-bit/mso-rekrutmen`
**Branch:** `main`
**Approved Stage 4B.6A.2 Closure Baseline:** `eeea2b30dddbf7f188e32b5a4c430e18beb859bc`
**Runtime Baseline:** Node.js `v24.22.2` (`>=24.22.2 <25`), `pnpm 12.11.2`, PostgreSQL `18.3` (`mso_recruitment`, schema `public`, `localhost:5432`)
**Status:** **STAGE 4B.6A.3 — IMPLEMENTATION COMPLETED — WAITING FOR INDEPENDENT REVIEW & DATABASE MIGRATION EXECUTION APPROVAL**

---

## 1. Executive Summary

This report documents the controlled implementation and verification of **Stage 4B.6A.3 — Privacy Policy Management: Domain, Ports & Database Migration (Phase A)**.

Key deliverables completed strictly within authorized scope:

- **Pure Privacy Policy Domain (`apps/api/src/modules/privacy-policy/domain/`):** Implemented `PrivacyPolicyStatus` (`DRAFT`, `ACTIVE`, `ARCHIVED`), `PrivacyPolicyContentFormat` (`MARKDOWN`), 7 domain exceptions, `PrivacyPolicyVersion` value object (`^(0|[1-9][0-9]{0,8})\.(0|[1-9][0-9]{0,8})$`, excluding `0.0`, numeric tuple comparison, advisory next-version calculation with overflow rollover & exhaustion `null`), and the `PrivacyPolicy` aggregate (`createDraft`, `updateDraft`, `assertDraftDeletable`, `publish`, `archive`, lossless `rehydrate`, defensive `Date` cloning, pure UTF-8 256 KiB validation). Verified 100% AST-pure (`51/51` domain files).
- **Application Contracts & Future-Facing Async Provider Port:** Implemented `privacy-policy/application/` DTOs (including mandatory `PublishPrivacyPolicyCommand` preconditions `expectedRevision` & `expectedActivePolicyId: string | null`, restricted `PrivacyPolicyConsentSummary`, and `PublicActivePrivacyPolicyDto`) and ports (`IPrivacyPolicyRepository`, `IPrivacyPolicyContentValidator`, `PRIVACY_POLICY_STREAM_LOCK_KEY = 4_061_000_001n`), plus future-facing `IActivePrivacyPolicyProvider` in `public-application.ports.ts` while keeping synchronous `IPrivacyPolicyProvider` (`EnvPrivacyPolicyProvider`) completely operational and unchanged.
- **Backward-Compatible `JobApplication.privacyPolicyId`:** Added optional `privacyPolicyId: string | null` to `JobApplication` and `PrismaJobApplicationRepository` (persisted on create, mapped on read, never mutated on update).
- **Prisma Schema & Single Phase A Additive Migration:** Added `model PrivacyPolicy` and nullable `JobApplication.privacyPolicyId` composite FK to `prisma/schema.prisma`, and created `apps/api/prisma/migrations/20261205195800_add_privacy_policy_management_phase_a/migration.sql` (SHA-256: `1277b0b9a3a9e9c25f7c2d737a8689d200c46b76de55cbf878979117756860d0`) with all approved constraints, partial unique index, lifecycle trigger, deferred replacement-only archival trigger, consent immutability trigger, and Phase A draft-rejection insert trigger.
- **Full Automated Verification:** **395/395** unique non-overlapping API automated tests passed (`352` non-DB across 31 files + `43` parallel PostgreSQL across 5 suites, `125` suites total, `0` fail, `0` skipped), alongside monorepo `typecheck`, `lint`, `build`, `prisma:validate`, `prisma:generate`, frozen lockfile check, and verified preservation of `mso_recruitment.public` (`20` tables, `10` applied migrations, `1` expected pending Phase A migration).

---

## 2. Repository and Runtime Verification

- **Branch / HEAD:** `main` @ `eeea2b30dddbf7f188e32b5a4c430e18beb859bc` (clean initial working tree; zero baseline discrepancies).
- **Runtime:** Node.js `v24.22.2`, `pnpm 12.11.2`, PostgreSQL `18.3`, Prisma `6.19.3`.

---

## 3. Approved Stage 4B.6A.2 Closure Record

- **Stage 4B.6A.2:** **APPROVED & CLOSED WITH MANDATORY IMPLEMENTATION CONDITIONS** (`eeea2b30dddbf7f188e32b5a4c430e18beb859bc`).
- **Carried-Forward Conditions:** `TD-07` (direct SQL policy-stream locking), `TD-08` (cumulative lock wait vs `PRISMA_TX_TIMEOUT_MS = 10000`), `TD-09` (individual acceptance test specifications).
- **Progress Metrics (Unchanged Until Closure):** Stage 4B **6/9 (~66.7%)**; Stage 4B.6A **2/7 (~28.6%)**.

---

## 4–6. Preserved Decisions, Source-of-Truth & Inspected Source Files

Preserved `PO-4B.6-01`..`08`, `PO-4B.6A-01`..`12`, `OD-01`..`06`, `AR-01`..`06`, and `TD-01`..`06`. Reconciled all living docs and inspected `schema.prisma`, all 10 existing migrations, `domain.exception.ts`, `job-application.entity.ts`, `prisma-job-application.repository.ts`, `public-application.ports.ts`, `postgres-test-harness.ts`, `domain-purity-ast.test.ts`, and `identity-access.application.test.ts`.

---

## 7–8. Exact Implementation Scope & Module Structure

Implemented strictly within authorized scope:

```text
apps/api/src/modules/privacy-policy/
  domain/
    enums/privacy-policy-status.enum.ts
    enums/privacy-policy-content-format.enum.ts
    exceptions/privacy-policy.exceptions.ts
    value-objects/privacy-policy-version.vo.ts
    entities/privacy-policy.entity.ts
    index.ts
  application/
    dtos/privacy-policy.dtos.ts
    ports/privacy-policy.ports.ts
    index.ts
```

Zero NestJS controllers, zero use cases, zero Prisma repositories/adapters, zero DI registrations for unimplemented ports, zero dependencies added.

---

## 9–12. Domain Implementation (`PrivacyPolicyVersion`, `PrivacyPolicy`, Lifecycle, Exceptions)

- **`PrivacyPolicyVersion` (`privacy-policy-version.vo.ts`):** Canonical `^(0|[1-9][0-9]{0,8})\.(0|[1-9][0-9]{0,8})$` excluding `0.0`, max `19` chars, explicitly rejects `\n`/`\r`/whitespace/leading zeros/Unicode digits; numeric `compare()` (`1.10 > 1.9`); `suggestNext()` & `suggestNextFromList()` (`null -> 1.0`, `1.9 -> 1.10`, `1.999999999 -> 2.0`, `999999999.999999999 -> null`).
- **`PrivacyPolicy` (`privacy-policy.entity.ts`):** Private state, read-only getters with defensive `Date` cloning, pure UTF-8 byte counter (zero Node `Buffer` import), `createDraft` (`status='DRAFT'`, `revision=1`), atomic `updateDraft` (paired `content`/`contentSha256`, revision `+1`, `INT4` cap `2_147_483_647`), `assertDraftDeletable`, `publish` (preserves reviewed draft fields & revision), `archive` (rejects `archivedAt < publishedAt`; terminal `ARCHIVED`), and lossless `rehydrate`.
- **Domain Exceptions (`privacy-policy.exceptions.ts`):** `InvalidPrivacyPolicyVersionException`, `InvalidPrivacyPolicyInputException`, `InvalidPrivacyPolicyContentException`, `InvalidPrivacyPolicyTransitionException`, `PublishedPolicyImmutableException`, `InvalidPrivacyPolicyRevisionException`, `InvalidPrivacyPolicyTimestampException` (all extending `DomainException`).

---

## 13–18. Application DTOs, Ports, Async Provider & `JobApplication` Compatibility

- **Application DTOs (`privacy-policy.dtos.ts`):** `CreatePrivacyPolicyDraftCommand`, `UpdatePrivacyPolicyDraftCommand`, `DeletePrivacyPolicyDraftCommand`, `PublishPrivacyPolicyCommand` (mandatory `expectedRevision` & `expectedActivePolicyId: string | null`), `ListPrivacyPoliciesQuery`, `GetPrivacyPolicyDetailQuery`, `ListPrivacyPolicyConsentsQuery`, `PrivacyPolicySummaryDto`, `PrivacyPolicyDetailDto`, `PrivacyPolicyConsentSummary` (4 restricted fields only), `PublicActivePrivacyPolicyDto` (5 public fields only).
- **Repository & Validator Ports (`privacy-policy.ports.ts`):** `IPrivacyPolicyRepository` (12 methods; mutation & `findByIdForUpdate` require `ITransactionContext`), `IPrivacyPolicyContentValidator`, and `PRIVACY_POLICY_STREAM_LOCK_KEY = 4_061_000_001n`.
- **Async Provider Port (`public-application.ports.ts`):** Added `ActivePrivacyPolicyRef` & `IActivePrivacyPolicyProvider` (`getActivePolicy()` + `getActivePolicyForSubmission(tx)`). Existing synchronous `IPrivacyPolicyProvider` and `EnvPrivacyPolicyProvider` remain untouched and active until Stage 4B.6A.5.
- **`JobApplication` Compatibility:** Added optional `privacyPolicyId?: string | null` (`get privacyPolicyId(): string | null`, defaulting to `null`) in `job-application.entity.ts` and mapped it on `create()` and `toDomain()`/`findByIdForUpdate()` in `prisma-job-application.repository.ts` (never mutated on `update()`).

---

## 19–27. Prisma Schema, Phase A Migration & Database Security Boundaries

- **Prisma Schema (`apps/api/prisma/schema.prisma`):** Added `model PrivacyPolicy`, inverse `User` relations (`ON DELETE RESTRICT`), and nullable `JobApplication.privacyPolicyId` with composite relation `job_applications_privacy_policy_fkey` (`ON DELETE RESTRICT ON UPDATE RESTRICT`) + index `job_applications_privacy_policy_id_consent_idx`.
- **Migration Directory & File Path:** `apps/api/prisma/migrations/20261205195800_add_privacy_policy_management_phase_a/migration.sql`
- **Migration SQL SHA-256:** `1277b0b9a3a9e9c25f7c2d737a8689d200c46b76de55cbf878979117756860d0`
- **Constraints, Indexes & Triggers Implemented:**
  - `chk_privacy_policies_version_format`, `chk_privacy_policies_title_non_empty`, `chk_privacy_policies_content_non_empty`, `chk_privacy_policies_content_format`, `chk_privacy_policies_sha256_hex`, `chk_privacy_policies_status`, `chk_privacy_policies_revision_positive`, `chk_privacy_policies_lifecycle_timestamps`.
  - `uq_privacy_policies_version`, `uq_privacy_policies_id_version`, `uq_privacy_policies_single_active` (`WHERE status = 'ACTIVE'`), `privacy_policies_status_order_idx`, `job_applications_privacy_policy_id_consent_idx`.
  - `trg_protect_privacy_policy_lifecycle` (`BEFORE INSERT OR UPDATE OR DELETE`), `trg_enforce_replacement_on_policy_archive` (`CONSTRAINT TRIGGER ... DEFERRABLE INITIALLY DEFERRED`), `trg_protect_job_application_consent_immutability` (`BEFORE UPDATE`), and Phase A `trg_enforce_application_policy_published` (`BEFORE INSERT`, allows `NULL` legacy rows, rejects `DRAFT` or missing policy when non-null).
- **Database Privilege & Trigger Boundary Note:** Triggers enforce invariants for ordinary application DB roles, but cannot prevent a privileged PostgreSQL superuser/table owner from disabling triggers or issuing `TRUNCATE`; least-privilege DB roles remain mandatory in production. Development credentials currently hold owner privileges (deployment limitation noted; not altered).

---

## 28–30. Mandatory Conditions Handoff (`TD-07`, `TD-08`, `TD-09`)

| Condition | Current Status | Details & Handoff |
| --- | --- | --- |
| **TD-07** (Direct SQL policy-stream locking) | **Partially Addressed / Deferred to 4B.6A.5** | Phase A integrity triggers and `PRIVACY_POLICY_STREAM_LOCK_KEY = 4_061_000_001n` are in place; direct SQL post-cutover concurrency locking (evaluating trigger-level lock vs restricted write boundary) remains mandatory before Phase B migration execution in Stage 4B.6A.5. |
| **TD-08** (Cumulative lock wait vs `PRISMA_TX_TIMEOUT_MS = 10000`) | **Deferred to 4B.6A.4 / 4B.6A.5** | Existing `PRISMA_TX_TIMEOUT_MS = 10000` and candidate/vacancy lock derivation preserved untouched; cumulative lock timeout verification across idempotency + policy + vacancy locks belongs to Stages 4B.6A.4/5. |
| **TD-09** (Individual acceptance specifications) | **Implemented & Verified for Stage 4B.6A.3** | All Stage 4B.6A.3 identifiers (`DM-01`..`DM-12`, `DB-01`..`DB-13`, Scenarios A/B/C, Phase A Concurrency) implemented and verified; Stages 4B.6A.4–4B.6A.7 identifiers (`DB-14`..`DB-18`, `UC-*`, `PI-*`, `CS-*`, `HT-*`, `CT-01`..`CT-19`) remain explicitly pending. |

---

## 31–37. Verification Results & Intermediate Failure Disclosure

### Intermediate Test-Fixture Failures Resolved During Execution (Zero Production/SQL Bugs)
During initial execution of `stage-4b6a3-privacy-policy-migration-postgresql.integration.test.ts` (`2/5` PG tests passed):
1. `uq_privacy_policies_single_active` fired properly, but Prisma formatted the `P2002` error as ``Unique constraint failed on the fields: (`(1)`)`` instead of including the index name; updated the assertion regex to match both.
2. Scenario B/C attempted to replay multi-statement migration SQL via `prisma.$executeRawUnsafe()` (rejected by PostgreSQL prepared statements `42601`); switched to `prisma db execute --file` against the disposable schema. Rerun passed `5/5`.

### Final Clean Verification Runs

| Test Group / Command | Test IDs | File / Scope | Result | Assertions & Duration |
| --- | --- | --- | --- | --- |
| Full 31-File Non-DB API Regression Suite | `DM-01`..`DM-12` + all 346 prior non-DB tests + AST purity (`51` domain, `91` app files) | `apps/api/test/{domain,application,presentation,infrastructure}/*.test.ts` (incl. `privacy-policy.domain.test.ts`) | **PASS** (`352/352`, `115` suites, `0` fail/skip) | All canonical versions, overflow, UTF-8 256 KiB, lifecycle, rehydration, `JobApplication.privacyPolicyId`, and 100% AST purity (`10772.98ms`) |
| 5 Parallel PostgreSQL Suites | `DB-01`..`DB-13`, Scenarios A/B/C, Phase A Concurrency (`pg_backend_pid`/`pg_blocking_pids`) + all 38 prior PG tests | `stage-4b6a3`, `stage-4b6`, `stage-4b4`, `prisma-job-vacancy`, `department-vacancy-postgresql.e2e` | **PASS** (`43/43`, `10` suites, `0` fail/skip) | Fresh 11-migration chain, 10-to-11 historical upgrade, preflight rollback, all 4 new triggers, composite FK, deleted-draft reuse, exact `pidA` blocking `pidB` (`36596.47ms`) |
| `pnpm typecheck; pnpm lint; pnpm build` | Monorepo build gate | All `7/7` workspace projects | **PASS** (exit `0`) | `0` TS errors, `0` ESLint warnings, clean `api`/`worker`/`web` builds |
| `pnpm --filter @repo/api prisma:validate` & `prisma:generate` | Schema & Client | `apps/api/prisma/schema.prisma` | **PASS** (exit `0`) | Schema valid; Prisma Client `v6.19.3` generated (`142ms`) |
| `pnpm --filter @repo/api exec prisma migrate status` | Primary DB status | `mso_recruitment.public` | **Expected Pending (exit `1`)** | `11` migrations found; `1` expected pending (`20261205195800_add_privacy_policy_management_phase_a`) |
| `pnpm install --frozen-lockfile --ignore-scripts` | Lockfile integrity | Workspace root | **PASS** (exit `0`, `209ms`) | Zero manifest/lockfile changes |

**Grand Total Unique Non-Overlapping API Tests:** **395/395 PASS** (`352` non-DB + `43` parallel PostgreSQL across `125` suites, `0` fail, `0` skipped).

---

## 38–41. Primary DB, Disposable Schema, Filesystem & Lockfile Preservation

- **Primary Dev DB (`mso_recruitment.public`):** Verified read-only before and after all tests — `["public"]` schema only, `20` business tables (`roles = 5`, remaining 19 tables = `0`), `10` applied migrations, `0` failed. `privacy_policies` does **not** exist in `public` yet.
- **Disposable Schemas:** `0` leftover test schemas (`["public"]` only).
- **Private Storage (`storage/app/private`):** Only the 4 empty directory stubs (`clean`, `quarantine`, `clean/resumes`, `quarantine/resumes`), `0` files.
- **Dependencies / Lockfile:** `0` added, `0` upgraded, `package.json` & `pnpm-lock.yaml` untouched.

---

## 42. Exact Changed File List

- **Created (`11` files):**
  - `apps/api/src/modules/privacy-policy/domain/enums/privacy-policy-status.enum.ts`
  - `apps/api/src/modules/privacy-policy/domain/enums/privacy-policy-content-format.enum.ts`
  - `apps/api/src/modules/privacy-policy/domain/exceptions/privacy-policy.exceptions.ts`
  - `apps/api/src/modules/privacy-policy/domain/value-objects/privacy-policy-version.vo.ts`
  - `apps/api/src/modules/privacy-policy/domain/entities/privacy-policy.entity.ts`
  - `apps/api/src/modules/privacy-policy/domain/index.ts`
  - `apps/api/src/modules/privacy-policy/application/dtos/privacy-policy.dtos.ts`
  - `apps/api/src/modules/privacy-policy/application/ports/privacy-policy.ports.ts`
  - `apps/api/src/modules/privacy-policy/application/index.ts`
  - `apps/api/prisma/migrations/20261205195800_add_privacy_policy_management_phase_a/migration.sql`
  - `apps/api/test/domain/privacy-policy.domain.test.ts`
  - `apps/api/test/integration/stage-4b6a3-privacy-policy-migration-postgresql.integration.test.ts`
  - `docs/STAGE-4B.6A.3-IMPLEMENTATION-REPORT.md` *(13 created total)*
- **Modified (`12` files):**
  - `apps/api/src/modules/application/application/ports/public-application.ports.ts`
  - `apps/api/src/modules/application/domain/entities/job-application.entity.ts`
  - `apps/api/src/infrastructure/repositories/prisma-job-application.repository.ts`
  - `apps/api/prisma/schema.prisma`
  - `apps/api/test/integration/postgres-test-harness.ts`
  - `apps/api/test/domain/domain-purity-ast.test.ts`
  - `apps/api/test/application/identity-access.application.test.ts`
  - `docs/ARCHITECTURE.md`
  - `docs/DATABASE.md`
  - `docs/SECURITY.md`
  - `docs/RMS-PROJECT-STATUS-AND-ROADMAP-AUDIT.md`
  - `docs/STAGE-4B.6A.2-PRIVACY-POLICY-MANAGEMENT-TECHNICAL-DESIGN.md`

---

## 43. Migration Execution Readiness Package (Pending Separate Product Owner Approval)

- **Migration Directory:** `apps/api/prisma/migrations/20261205195800_add_privacy_policy_management_phase_a`
- **SQL File:** `apps/api/prisma/migrations/20261205195800_add_privacy_policy_management_phase_a/migration.sql`
- **SHA-256:** `1277b0b9a3a9e9c25f7c2d737a8689d200c46b76de55cbf878979117756860d0`
- **State Transition:** `10` -> `11` applied migrations; `20` -> `21` business tables (`privacy_policies` starts empty with `0` rows; `job_applications.privacy_policy_id` added nullable).
- **Backup Recommendation (Not Yet Executed):** Take a verified `pg_dump --format=custom --schema=public` snapshot of `mso_recruitment` before execution and verify archive readability via `pg_restore --list`.
- **Authorized Deployment Command (Only After Explicit PO Approval):** `pnpm --filter @repo/api exec prisma migrate deploy`
- **Post-Deployment Checks:** Verify `prisma migrate status` reports `11` applied / `0` pending, `privacy_policies` has `0` rows, all 5 triggers exist, and existing `roles` (`5` rows) & `job_applications` remain intact.

---

## 44–48. Security Backlog, Roadmap, Scope Compliance & Final Recommendation

- **Security Backlog Preserved:** Historical audit baseline (`41` workspace / `29` production advisories), unresolved Stage 4B.7 `multer >= 2.5.0` gate, pending exact-version approval of `marked` (`OD-04`), and pending legal copy approval for version `1.0` (`PO-4B.6-07`). Project is **not production-ready**.
- **Scope Compliance:** Verified 100% adherence — zero adapters/use cases/controllers, zero Phase B migration, zero dev DB mutations, zero dependency changes, no commits or pushes.

**Final Stage Status:** **STAGE 4B.6A.3 — IMPLEMENTATION COMPLETED — WAITING FOR INDEPENDENT REVIEW & DATABASE MIGRATION EXECUTION APPROVAL**
