# Stage 4B.3 Controlled Migration Execution Report

**Stage:** 4B.3 — Domain/Ports Reconciliation & Database Migration (Controlled Migration Execution)  
**Mode:** CONTROLLED MIGRATION EXECUTION  
**Review Baseline Commit:** `2ec48fa3274b46cdf6f7ace2f48e587398183acd`  
**Authorization:** Product Owner approved execution on local development database only  
**Date:** 3 December 2026  
**Final Status:** **MIGRATION EXECUTION COMPLETED — WAITING FOR FINAL STAGE CLOSURE**

---

## 1. Verified Git Baseline

- **Command:** `git rev-parse HEAD; git status --short`
- **Verified HEAD:** `2ec48fa3274b46cdf6f7ace2f48e587398183acd`
- **Working Tree Before Execution:** Clean (no modified or untracked files).
- **Working Tree After Execution:** Clean except for this report (`docs/STAGE-4B.3-MIGRATION-EXECUTION-REPORT.md`). No migration files, source files, dependencies, or environment files were modified.

---

## 2. Database Target Verification

- **Database:** `mso_recruitment`
- **Schema:** `public`
- **Host / Port:** `localhost:5432` (resolved server address `::1/128`, port `5432`)
- **Engine:** `PostgreSQL 18.3 on x86_64-windows, compiled by msvc-19.44.35225, 64-bit`
- **Authorized Migration:** `20261203111500_add_idempotency_and_email_outbox`
- **Credentials:** Not printed, logged, or committed.

---

## 3. Backup Verification

- **Tooling:** `C:\Program Files\PostgreSQL\18\bin\pg_dump.exe` (`--format=custom --no-owner --no-acl`) and `pg_restore.exe --list`
- **Backup Location (Outside Repository):** `C:\Users\asus\.gemini\antigravity\brain\7de23599-2726-409b-a3e8-ca729552b763\scratch\backups\mso_recruitment_pre_stage4b3_20261203.dump`
- **Backup Size:** `65,980` bytes
- **SHA-256 Checksum:** `904fcae13fc89b7c589e12d5f4ce191346f1575edb36b85a511c3f19102b6c16`
- **Recoverability Verification (`pg_restore --list`):**
  - Exit Code: `0`
  - Verified TOC Entries: `139`
  - Confirmed presence of `candidate_profiles`, `job_applications`, `application_stage_histories`, and `_prisma_migrations`.

---

## 4. Pre-Execution Preflight Results

- **Pre-execution `npx prisma migrate status`:** Exit `1` (expected pending state) — 10 migrations found in `prisma/migrations`, 9 applied, 1 pending (`20261203111500_add_idempotency_and_email_outbox`).
- **Read-Only Preflight Snapshot (`dev-migration-check.ts pre`, exit `0`):**
  - `_prisma_migrations`: `9` applied, `0` failed or incomplete.
  - `idempotency_records` absent (`false`), `email_outbox` absent (`false`).
  - Critical baseline constraints/indexes/triggers present:
    - `uq_active_application_per_candidate_vacancy`: `true`
    - `trg_protect_stage_histories_immutability`: `true`
    - `candidate_profiles_email_key`: `true`
    - `candidate_documents_application_candidate_fkey`: `true`
  - Incompatible data counts: `invalid_candidate_rows = 0`, `invalid_application_rows = 0`, `duplicate_active_apps = 0`.
  - Baseline row counts captured across all 18 existing tables: `roles = 5`; all other 17 tables (`users`, `permissions`, `user_roles`, `role_permissions`, `menus`, `menu_permissions`, `departments`, `job_vacancies`, `candidate_profiles`, `job_applications`, `candidate_documents`, `application_stage_histories`, `interviews`, `interview_feedback`, `business_audit_logs`, `security_event_logs`, `user_sessions`) = `0`.

---

## 5. Migration Execution Commands and Exit Codes

| Step | Command | Exit Code | Actual Result |
| --- | --- | :-: | --- |
| Apply Pending Migration | `cd apps/api; npx prisma migrate deploy` | `0` | Applied `20261203111500_add_idempotency_and_email_outbox`; `All migrations have been successfully applied.` |
| Verify Migration Status | `cd apps/api; npx prisma migrate status` | `0` | `10 migrations found in prisma/migrations`; `Database schema is up to date!` |

---

## 6. Post-Migration Schema Verification

Read-only catalog inspection (`dev-migration-check.ts post`, exit `0`, zero test records inserted):

### 6.1 `public.idempotency_records`

- **Row Count:** `0`
- **Columns (11/11):**
  - `id` (`uuid`, `NOT NULL`, default `gen_random_uuid()`)
  - `scope` (`character varying`, `NOT NULL`)
  - `idempotency_key` (`character varying`, `NOT NULL`)
  - `request_hash` (`character varying`, `NOT NULL`)
  - `status` (`character varying`, `NOT NULL`, default `'PROCESSING'::character varying`)
  - `response_code` (`integer`, `NULL`)
  - `response_body` (`jsonb`, `NULL`)
  - `locked_at` (`timestamp with time zone`, `NOT NULL`, default `CURRENT_TIMESTAMP`)
  - `expires_at` (`timestamp with time zone`, `NOT NULL`)
  - `created_at` (`timestamp with time zone`, `NOT NULL`, default `CURRENT_TIMESTAMP`)
  - `updated_at` (`timestamp with time zone`, `NOT NULL`, default `CURRENT_TIMESTAMP`)
- **Indexes (3/3):** `idempotency_records_pkey`, `uq_idempotency_scope_key`, `idempotency_records_expires_at_idx`.
- **CHECK Constraints (6/6):**
  - `chk_idempotency_records_expiry_after_lock`
  - `chk_idempotency_records_key_format`
  - `chk_idempotency_records_request_hash_sha256`
  - `chk_idempotency_records_scope_not_empty`
  - `chk_idempotency_records_status`
  - `chk_idempotency_records_status_response_consistency`

### 6.2 `public.email_outbox`

- **Row Count:** `0`
- **Columns (13/13):**
  - `id` (`uuid`, `NOT NULL`, default `gen_random_uuid()`)
  - `recipient` (`character varying`, `NOT NULL`)
  - `subject` (`character varying`, `NOT NULL`)
  - `template` (`character varying`, `NOT NULL`)
  - `payload` (`jsonb`, `NOT NULL`)
  - `status` (`character varying`, `NOT NULL`, default `'PENDING'::character varying`)
  - `retry_count` (`integer`, `NOT NULL`, default `0`)
  - `next_retry_at` (`timestamp with time zone`, `NULL`)
  - `lease_token` (`uuid`, `NULL`)
  - `lease_expires_at` (`timestamp with time zone`, `NULL`)
  - `sent_at` (`timestamp with time zone`, `NULL`)
  - `error_message` (`text`, `NULL`)
  - `created_at` (`timestamp with time zone`, `NOT NULL`, default `CURRENT_TIMESTAMP`)
- **Indexes (3/3):** `email_outbox_pkey`, `email_outbox_claim_idx`, `email_outbox_lease_token_idx`.
- **CHECK Constraints (7/7):**
  - `chk_email_outbox_lease_pair`
  - `chk_email_outbox_recipient_not_empty`
  - `chk_email_outbox_retry_count`
  - `chk_email_outbox_sent_consistency`
  - `chk_email_outbox_status`
  - `chk_email_outbox_subject_not_empty`
  - `chk_email_outbox_template_not_empty`

---

## 7. Existing Data and Constraint Preservation

- **Migration History (`_prisma_migrations`):** `10` completed migrations, `0` failed or rolled-back migrations.
- **Existing Table Row Counts (Pre vs Post):** Identical across all 18 baseline tables (`roles: 5 -> 5`; all other 17 baseline tables: `0 -> 0`).
- **Preserved Critical Constraints, Indexes & Triggers:**
  - `uq_active_application_per_candidate_vacancy` on `job_applications`: **PRESENT**
  - `candidate_profiles_email_key` on `candidate_profiles`: **PRESENT**
  - `candidate_documents_application_candidate_fkey` on `candidate_documents`: **PRESENT**
  - `trg_protect_stage_histories_immutability` on `application_stage_histories`: **PRESENT**

---

## 8. Regression Test & Build Results

| Check | Command | Exit Code | Result |
| --- | --- | :-: | --- |
| Domain, Purity, Core Ports, Schema Contract & Application Regression Tests | `cd apps/api; npx tsx --test test/domain/candidate.domain.test.ts test/domain/application.domain.test.ts test/domain/domain-purity-ast.test.ts test/domain/access-management.domain.test.ts test/domain/department.domain.test.ts test/domain/evaluation.domain.test.ts test/domain/identity-access.domain.test.ts test/domain/interview.domain.test.ts test/domain/vacancy.domain.test.ts test/application/core-ports.test.ts test/application/identity-access.application.test.ts test/application/access-management.application.test.ts test/application/auth-use-cases.application.test.ts test/application/department.application.test.ts test/application/user-management.application.test.ts test/application/vacancy.application.test.ts test/database/idempotency-and-outbox-schema.test.ts` | `0` | **PASS** — `225/225` tests passed (`79` suites, `0` failures) |
| Prisma Schema Validation | `pnpm --filter @repo/api prisma:validate` | `0` | **PASS** — `The schema at prisma\schema.prisma is valid` |
| Prisma Client Generation | `pnpm --filter @repo/api prisma:generate` | `0` | **PASS** — Generated Prisma Client v6.19.3 |
| TypeScript Typecheck | `pnpm --filter @repo/api typecheck` | `0` | **PASS** — `tsc --noEmit` |
| ESLint | `pnpm --filter @repo/api lint` | `0` | **PASS** — `eslint "src/**/*.ts"` |
| NestJS Build | `pnpm --filter @repo/api build` | `0` | **PASS** — `nest build` |
| Git Diff Whitespace Check | `git diff --check` | `0` | **PASS** — `0` whitespace errors |

---

## 9. Remaining Findings and Risks

- **Migration / Runtime Defects:** **None.**
- **Backup Hygiene:** Pre-migration dump is stored outside the repository under the conversation scratch directory and is not tracked by Git.
- **Deferred Product Config (Stage 4B.7):** Active `privacyPolicyVersion` value remains a product configuration input needed prior to finalizing Stage 4B.7 public HTTP validation (tracked since Stage 4B.1/4B.2).

---

## 10. Stage Closure Readiness

- The local development database `mso_recruitment` (`public`) is synchronized with all 10 migrations, verified post-migration with zero data loss and all baseline invariants preserved.
- All domain, purity, port, schema contract, application regression, Prisma, TypeScript, ESLint, and NestJS build checks pass.
- Stage 4B.3 is ready for final Product Owner / reviewer sign-off and closure before initiating Stage 4B.4.

---

**Final Status:** **MIGRATION EXECUTION COMPLETED — WAITING FOR FINAL STAGE CLOSURE**
