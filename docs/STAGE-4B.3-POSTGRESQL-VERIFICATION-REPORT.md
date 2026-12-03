# Stage 4B.3 PostgreSQL Verification Report

**Stage:** 4B.3 — Domain/Ports Reconciliation & Database Migration (PostgreSQL Verification)  
**Mode:** CONTROLLED VERIFICATION  
**Baseline Commit:** `c44e122784cbf73bdc9452579b94f9e228f36dba`  
**Date:** 3 December 2026  
**Final Status:** **POSTGRESQL VERIFICATION COMPLETED — WAITING FOR INDEPENDENT REVIEW**

---

## 1. Database Connectivity & Prisma Migration Status

- **Command:** `git rev-parse HEAD; git status --short; cd apps/api; npx prisma migrate status`
- **Git Baseline Verified:** `c44e122784cbf73bdc9452579b94f9e228f36dba` (clean working tree)
- **PostgreSQL Connectivity:** **CONNECTED**
  - Host / Port: `localhost:5432` (resolved server address `::1/128`, port `5432`)
  - Engine: `PostgreSQL 18.3 on x86_64-windows, compiled by msvc-19.44.35225, 64-bit`
  - Credentials: Not logged or exposed.
- **Prisma Migration Status (`mso_recruitment`, schema `public`):**
  - Exit code: `1` (expected when pending migrations exist)
  - 10 migrations found in `apps/api/prisma/migrations`
  - 9 migrations applied; 1 migration pending: `20261203111500_add_idempotency_and_email_outbox`
  - No migration was applied to the development database (`public` schema).

---

## 2. Verified Database and Schema Targets

| Target Role | Database | Schema | Purpose | Modification Policy |
| --- | --- | --- | --- | --- |
| Development Baseline | `mso_recruitment` | `public` | Read-only preflight & post-verification integrity check | **READ-ONLY (UNTOUCHED)** |
| Disposable Verify Target | `mso_recruitment` | `stage4b3_verify_83e1475d` | Full 10-migration deployment, constraint/index & preservation verification | Created, verified, and dropped (`CASCADE`) |
| Disposable Rollback Target | `mso_recruitment` | `stage4b3_rollback_58b47f6a` | Pre-4B.3 baseline + incompatible data injection + Stage 4B.3 preflight rollback test | Created, verified, and dropped (`CASCADE`) |

Every disposable schema target was guarded with strict regex validation (`/^stage4b3_(verify|rollback)_[0-9a-f]{8}$/`), `schema !== 'public'`, and local-host enforcement (`localhost` / `127.0.0.1` / `::1`).

---

## 3. Read-Only Preflight Results (Development Database)

- **Command:** `cd apps/api; npx tsx "<scratch>/dev-preflight.ts"`
- **Exit Code:** `0`
- **Verified Identity:** `db = mso_recruitment`, `schema = public`, `addr = ::1/128`, `port = 5432`
- **Results:**

| Preflight Check | Observed Value | Status |
| --- | --- | --- |
| `idempotency_records` absent in `public` | `false` (absent) | PASS |
| `email_outbox` absent in `public` | `false` (absent) | PASS |
| `uq_active_application_per_candidate_vacancy` present | `true` | PASS |
| `trg_protect_stage_histories_immutability` present | `true` | PASS |
| `candidate_profiles_email_key` present | `true` | PASS |
| `candidate_documents_application_candidate_fkey` present | `true` | PASS |
| `candidate_profiles` total / incompatible rows | `0` / `0` | PASS |
| `job_applications` total / incompatible rows | `0` / `0` | PASS |
| Duplicate active `(candidate_id, vacancy_id)` pairs | `0` | PASS |
| Applied `_prisma_migrations` count | `9` | PASS |

---

## 4. Actual Migration Execution Results (Disposable Targets)

### 4.1 Forward Deployment (`stage4b3_verify_83e1475d`)

- **Command (inside isolated schema env):** `npx prisma migrate deploy` followed by `npx prisma migrate status`
- **Exit Code:** `0` (both commands)
- **Applied Migration Chain (10/10):**
  1. `20261106083354_init_identity_schema`
  2. `20261106085200_cleanup_identity_schema`
  3. `20261106090300_update_email_check_constraint`
  4. `20261106095900_init_rbac_schema`
  5. `20261110110000_init_recruitment_schema`
  6. `20261110113000_drop_redundant_document_fk`
  7. `20261119144500_add_audit_and_security_event_logs`
  8. `20261120085800_add_user_sessions`
  9. `20261202101500_align_vacancies_and_departments_constraints`
  10. `20261203111500_add_idempotency_and_email_outbox`
- **Post-deploy `prisma migrate status` output:** `Database schema is up to date!`

### 4.2 Preflight Rollback Verification (`stage4b3_rollback_58b47f6a`)

- Applied the 9 pre-4B.3 migrations to `stage4b3_rollback_58b47f6a`.
- Temporarily dropped `chk_candidate_profiles_email_normalized` in the disposable schema only and inserted an incompatible row (`email = 'UPPER.INVALID@EXAMPLE.COM'`).
- Executed `apps/api/prisma/migrations/20261203111500_add_idempotency_and_email_outbox/migration.sql` via `npx prisma db execute --stdin`.
- **Observed Result:**
  - Migration aborted cleanly with: `Error: ERROR: PREFLIGHT FAILED: Found 1 incompatible candidate_profiles rows violating email/name normalization invariants.`
  - `information_schema.tables` confirmed `0` tables created (`idempotency_records` and `email_outbox` absent), verifying atomic transaction rollback.

---

## 5. PostgreSQL Constraint, Index & Preservation Verification

- **Command:** `cd apps/api; npx tsx "<scratch>/verify-stage-4b3-pg.ts"`
- **Exit Code:** `0`
- **Live PostgreSQL Verification Script Blocks Passed:** `12 / 12` (`11` schema/constraint/index/preservation blocks in `stage4b3_verify_83e1475d` + `1` separate preflight rollback block in `stage4b3_rollback_58b47f6a`)
- **Documented Positive/Negative Matrix Scenarios Passed:** `13 / 13` (`12` constraint/index/preservation scenarios + `1` separate rollback scenario)

### 5.1 Catalog Inspection (`stage4b3_verify_83e1475d`)

- **`idempotency_records`:**
  - **11 Columns Verified:** `id`, `scope`, `idempotency_key`, `request_hash`, `status`, `response_code`, `response_body`, `locked_at`, `expires_at`, `created_at`, `updated_at`.
  - **3 Indexes Verified:** `idempotency_records_pkey`, `uq_idempotency_scope_key` (composite UNIQUE on `(scope, idempotency_key)`), `idempotency_records_expires_at_idx`.
  - **6 CHECK Constraints Verified:**
    - `chk_idempotency_records_scope_not_empty`
    - `chk_idempotency_records_key_format`
    - `chk_idempotency_records_request_hash_sha256`
    - `chk_idempotency_records_status`
    - `chk_idempotency_records_status_response_consistency`
    - `chk_idempotency_records_expiry_after_lock`
- **`email_outbox`:**
  - **13 Columns Verified:** `id`, `recipient`, `subject`, `template`, `payload`, `status`, `retry_count`, `next_retry_at`, `lease_token`, `lease_expires_at`, `sent_at`, `error_message`, `created_at`.
  - **3 Indexes Verified:** `email_outbox_pkey`, `email_outbox_claim_idx`, `email_outbox_lease_token_idx`.
  - **7 CHECK Constraints Verified:**
    - `chk_email_outbox_recipient_not_empty`
    - `chk_email_outbox_subject_not_empty`
    - `chk_email_outbox_template_not_empty`
    - `chk_email_outbox_status`
    - `chk_email_outbox_retry_count`
    - `chk_email_outbox_lease_pair`
    - `chk_email_outbox_sent_consistency`

### 5.2 Positive and Negative Scenario Matrix (12 Constraint/Preservation Scenarios + 1 Rollback Scenario)

| # | Area | Case | Expected PostgreSQL Outcome | Observed Result |
| :-: | --- | --- | --- | --- |
| 1 | `idempotency_records` | Positive: `PROCESSING` with SQL `NULL` response fields (`Prisma.DbNull`), 48h expiry | Insert succeeds | **PASS** |
| 2 | `idempotency_records` | Positive: `COMPLETED` with `response_code = 201` and JSONB `response_body` | Insert succeeds | **PASS** |
| 3 | `idempotency_records` | Positive: Case-sensitive keys (`Key-Case-1` vs `key-case-1`), cross-scope same key, boundary key lengths 1 and 128 | Inserts succeed | **PASS** |
| 4 | `idempotency_records` | Negative: Duplicate `(scope, idempotency_key)` | Rejected (`P2002` / `23505`) | **PASS** |
| 5 | `idempotency_records` | Negative: Empty key `""`, control char key `"bad\nkey"`, uppercase scope `"UPPER_SCOPE"` | Rejected (`23514`, `chk_idempotency_records_key_format` / `chk_idempotency_records_scope_not_empty`) | **PASS** |
| 6 | `idempotency_records` | Negative: Non-SHA256 hash `"not-a-sha256"`, uppercase 64-hex hash | Rejected (`23514`, `chk_idempotency_records_request_hash_sha256`) | **PASS** |
| 7 | `idempotency_records` | Negative: Status `"FAILED"`, `PROCESSING` with non-null response, `COMPLETED` with SQL `NULL` body, `COMPLETED` with `response_code = 999`, `expires_at <= locked_at` | Rejected (`23514`, `chk_idempotency_records_status` / `_status_response_consistency` / `_expiry_after_lock`) | **PASS** |
| 8 | `email_outbox` | Positive: `PENDING` (default `retry_count = 0`), `PROCESSING` (paired `lease_token` + `lease_expires_at`), `SENT` (with `sent_at`), `FAILED` (`retry_count = 5`) | Inserts succeed | **PASS** |
| 9 | `email_outbox` | Negative: Invalid status `"UNKNOWN"`, negative `retry_count = -1`, unpaired `lease_token`, `SENT` with `sent_at = NULL`, `PENDING` with non-null `sent_at`, uppercase recipient | Rejected (`23514`, all respective `chk_email_outbox_*` constraints) | **PASS** |
| 10 | Preservation | Positive: Public initial `application_stage_histories` with `changed_by_id = NULL` | Insert succeeds | **PASS** |
| 11 | Preservation | Negative: Second active `job_applications` for same `(candidate_id, vacancy_id)` | Rejected (`P2002` via `uq_active_application_per_candidate_vacancy`) | **PASS** |
| 12 | Preservation | Negative: `UPDATE` and `DELETE` on `application_stage_histories` | Rejected (`IMMUTABILITY VIOLATION` via `trg_protect_stage_histories_immutability`) | **PASS** |
| 13 | Rollback | Negative: Preflight failure on incompatible `candidate_profiles` row | Transaction rolled back; 0 new tables created | **PASS** |

---

## 6. Regression Test & Build Verification Results

| Check | Command | Exit Code | Result |
| --- | --- | :-: | --- |
| Domain, Purity, Core Ports & Schema Contract Tests | `cd apps/api; npx tsx --test test/domain/candidate.domain.test.ts test/domain/application.domain.test.ts test/domain/domain-purity-ast.test.ts test/domain/access-management.domain.test.ts test/domain/department.domain.test.ts test/domain/evaluation.domain.test.ts test/domain/identity-access.domain.test.ts test/domain/interview.domain.test.ts test/domain/vacancy.domain.test.ts test/application/core-ports.test.ts test/application/identity-access.application.test.ts test/database/idempotency-and-outbox-schema.test.ts` | `0` | **PASS** — `138/138` tests passed (`52` suites, `0` failures) |
| Prisma Schema Validation | `pnpm --filter @repo/api prisma:validate` | `0` | **PASS** — `The schema at prisma\schema.prisma is valid` |
| TypeScript Typecheck | `pnpm --filter @repo/api typecheck` | `0` | **PASS** — `tsc --noEmit` |
| ESLint | `pnpm --filter @repo/api lint` | `0` | **PASS** — `eslint "src/**/*.ts"` |
| NestJS Build | `pnpm --filter @repo/api build` | `0` | **PASS** — `nest build` |

---

## 7. Cleanup Verification

- Both disposable schemas (`stage4b3_verify_83e1475d` and `stage4b3_rollback_58b47f6a`) were dropped in the `finally` block using `DROP SCHEMA IF EXISTS "<schema>" CASCADE` after regex + non-`public` guards.
- Post-cleanup catalog query confirmed:
  - `disposableSchemasRemaining`: `0`
  - `public.idempotency_records` exists: `false`
  - `public.email_outbox` exists: `false`
  - `public._prisma_migrations` applied count: `9` (unchanged from baseline)
- Temporary verification scripts were kept strictly outside the repository in the conversation scratch directory; zero repository source, migration, dependency, or `.env` files were modified.

---

## 8. Remaining Findings and Blockers

- **Defects Found:** **None** (0 schema, migration, constraint, or regression defects).
- **Implementation Note for Stage 4B.4 (`PrismaIdempotencyRepository`):**
  - On PostgreSQL `JSONB` columns (`response_body`), `chk_idempotency_records_status_response_consistency` requires SQL `NULL` (`response_body IS NULL`) when `status = 'PROCESSING'`. When using Prisma Client typed APIs on `Json?` fields, `Prisma.DbNull` (or omitting `responseBody`) must be used rather than JSONB `'null'::jsonb` (`Prisma.JsonNull`). Raw SQL `INSERT ... ON CONFLICT DO UPDATE` setting `response_body = NULL` naturally produces SQL `NULL`.
- **Remaining Operational Gate:**
  - Applying `20261203111500_add_idempotency_and_email_outbox` to the existing development database (`mso_recruitment`, schema `public`) remains intentionally deferred pending explicit review approval.

---

## 9. Readiness Assessment

- All Stage 4B.3 PostgreSQL migration, preflight, constraint, index, preservation, rollback, and regression verification criteria have passed against live PostgreSQL 18.3 on isolated disposable schemas with verified cleanup.
- Stage 4B.3 is ready for independent review and approval to apply the additive migration to the development database and proceed to Stage 4B.4.

---

**Final Status:** **POSTGRESQL VERIFICATION COMPLETED — WAITING FOR INDEPENDENT REVIEW**
