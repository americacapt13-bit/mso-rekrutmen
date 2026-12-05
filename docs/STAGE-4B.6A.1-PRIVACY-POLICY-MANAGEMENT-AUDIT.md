# RMS — Stage 4B.6A.1 Privacy Policy Management Audit & Requirement Analysis

> [!NOTE]
> **Superseding Clarification (5 December 2026 — Independent Review Observation AR-01):**
> The Executive Summary below historically referenced "Strategy A" with row locking, whereas Section 16 and Section 31 recommended **Strategy B**. The Product Owner has explicitly approved **Strategy B (`PO-4B.6A-08`)**, and all authoritative concurrency locking semantics are now governed by [`docs/STAGE-4B.6A.2-PRIVACY-POLICY-MANAGEMENT-TECHNICAL-DESIGN.md`](./STAGE-4B.6A.2-PRIVACY-POLICY-MANAGEMENT-TECHNICAL-DESIGN.md) (§7, §24–§25).

**Date:** 5 December 2026  
**Project:** Recruitment Management System (RMS)  
**Repository:** `americacapt13-bit/mso-rekrutmen`  
**Branch:** `main`  
**Approved Stage 4B.6 Closure Baseline:** `bd8eff3b919b2c09ac8531bb18b1ada8a8027bf7`  
**Previous Stage 4B.6 Review Fix Baseline:** `7182d51f01e65dca6d5483538c6c0ba12454cce8`  
**Previous Stage 4B.5 Approved Baseline:** `fb1d8309e22319bff2aa8654d14783e85aa97a30`  
**Runtime Baseline:** Node.js `v24.22.2` (`>=24.22.2 <25`), `pnpm 12.11.2`, PostgreSQL `18.3` (`mso_recruitment`, schema `public`, `localhost:5432`)  
**Status:** **STAGE 4B.6A.1 — AUDIT COMPLETED — WAITING FOR INDEPENDENT REVIEW & PRODUCT OWNER DECISIONS**

---

## 1. Executive Summary

This document presents the read-only repository audit and requirement analysis for **Stage 4B.6A — Privacy Policy Management** (`PO-4B.6-05`, `PO-4B.6-06`, `PO-4B.6-07`), establishing the verified architectural, database, security, RBAC, and business-decision baseline for **Stage 4B.6A.2 (Technical Design)**.

Key audit findings:

- **Existing Implementation (Verified Facts):** Privacy policy enforcement in Stage 4B.6 relies on a **synchronous** port `IPrivacyPolicyProvider.getActivePolicyVersion(): string | null` (`apps/api/src/modules/application/application/ports/public-application.ports.ts:31-33`) backed by `EnvPrivacyPolicyProvider` reading `process.env.PRIVACY_POLICY_VERSION` (`apps/api/src/infrastructure/services/env-privacy-policy.provider.ts:10-27`). It is fail-closed when unset/blank, enforces active-version equality inside `UnitOfWork` only on new/reclaimed claims (`PO-4B.6-08`), and persists `privacy_consent_at` (`TIMESTAMPTZ(6) NOT NULL`) and `privacy_policy_version` (`VARCHAR(20) NOT NULL`) on `job_applications` without storing or referencing the accepted policy document text.
- **Live Database State (Verified Read-Only):** `mso_recruitment.public` contains `20` business tables, `10` applied migrations (`0` failed), `5` rows in `roles`, and `0` rows in `job_applications` and all other 18 tables. Because `job_applications` is empty in development, introducing a nullable or non-null policy identifier reference (`privacy_policy_id`) has minimal migration friction today, while still preserving backwards compatibility for any future historical rows.
- **Architectural Direction (Recommended for Stage 4B.6A.2):**
  1. Introduce a dedicated `privacy-policy` bounded context (`apps/api/src/modules/privacy-policy`) to keep privacy governance cleanly decoupled from `application` and `access-management` without circular dependencies.
  2. Use a **single versioned `privacy_policies` table** (`DRAFT → ACTIVE → ARCHIVED`) with a PostgreSQL **partial unique index** (`WHERE status = 'ACTIVE'`) for single-active-policy enforcement, a PostgreSQL **immutability trigger** protecting published (`ACTIVE`/`ARCHIVED`) content & version columns (reusing the proven `trg_protect_stage_histories_immutability` pattern), and a **nullable `privacy_policy_id UUID REFERENCES privacy_policies(id) ON DELETE RESTRICT`** column on `job_applications` alongside preserved `privacy_policy_version VARCHAR(20) NOT NULL`.
  3. Evolve `IPrivacyPolicyProvider` to an **asynchronous, transaction-aware contract** returning `{ id: string; version: string } | null` (e.g., `getActivePolicy(tx?: ITransactionContext): Promise<ActivePrivacyPolicy | null>`) and enforce **Strategy A (Active Policy at Transaction Validation Point)** with `FOR SHARE` row locking on the active policy row (or `FOR UPDATE` during publication) evaluated in Stage 4B.6A.2.
  4. Use **Markdown** (or server-sanitized restricted Markdown-to-HTML) for MVP policy content with zero raw HTML execution, server-side validation, and strict allowlist rendering in Next.js.
- **Gaps & Decisions:** Identified **14 prioritized gaps** (`PP-G-01` through `PP-G-14`) and **12 Product Owner decisions** (`PO-4B.6A-01` through `PO-4B.6A-12`) required before finalizing Stage 4B.6A.2 Technical Design.
- **Strict Read-Only Compliance:** Zero production code, Prisma schema, migration, dependency, lockfile, or development database mutations occurred during this audit.

---

## 2. Verified Repository Baseline

| Check | Observed Value |
| --- | --- |
| Repository | `americacapt13-bit/mso-rekrutmen` |
| Branch | `main` |
| HEAD Commit | `bd8eff3b919b2c09ac8531bb18b1ada8a8027bf7` (matches approved Stage 4B.6 closure baseline) |
| Initial Working Tree | Clean (`git status --short` returned empty) |
| Node.js Runtime | `v24.22.2` (matches `>=24.22.2 <25`) |
| Package Manager | `pnpm 12.11.2` |
| PostgreSQL Engine | `18.3` (`mso_recruitment`, schema `public`, `localhost:5432`) |
| Existing Bounded Contexts (`apps/api/src/modules/`) | `access-management`, `application`, `candidate`, `evaluation`, `identity-access`, `interview`, `vacancy` (7 modules) |
| Applied Prisma Migrations | `10` (`20261106083354_init_identity_schema` through `20261203111500_add_idempotency_and_email_outbox`) |

---

## 3. Stage 4B.6 Closure Record

- **Official Status:** **STAGE 4B.6 — APPROVED & CLOSED**
- **Accepted Final Correction Commit:** `bd8eff3b919b2c09ac8531bb18b1ada8a8027bf7`
- **Historical Reported Verification (Not Re-Executed in This Read-Only Audit):**
  - `384` unique automated API tests passed (`346` non-DB + `38` PostgreSQL across `123` suites; `0` failures, `0` skipped).
  - `10` applied Prisma migrations, `0` pending migrations, zero unauthorized dependency/migration changes.
- **Preserved Non-Blocking Test-Strengthening Observations (For Future Stages):**
  1. PostgreSQL blocking evidence (`pg_blocking_pids`) should explicitly assert the specific expected blocking and waiting backend PIDs (`pg_backend_pid()`).
  2. The unrelated unique violation non-retry test currently exercises business-layer `ApplicationAlreadyActiveException` rather than an injected unrelated PostgreSQL unique constraint violation (`P2002`).

---

## 4. Initial Working Tree Status

Clean prior to audit execution. No unrelated user changes were present or modified.

---

## 5. Source-of-Truth Review

Reviewed and reconciled in strict priority order:
1. Approved Product Owner decisions (`PO-4B.6-01`..`PO-4B.6-08` in `docs/PROJECT.md` Section 10 and `docs/STAGE-4B.6-FINAL-TARGETED-CORRECTION-REPORT.md` §5).
2. Approved technical designs (`docs/ARCHITECTURE.md`, `docs/DATABASE.md`, `docs/RBAC.md`, `docs/SECURITY.md`, `docs/UI-UX.md`, `docs/STAGE-4B.2-CANDIDATE-PUBLIC-APPLICATION-DESIGN.md`).
3. Actual repository implementation (`apps/api/src/**`, `apps/api/prisma/schema.prisma`, all 10 `apps/api/prisma/migrations/*/migration.sql`).
4. Latest closure & verification reports (`STAGE-4B.3`..`STAGE-4B.6` reports).
5. Living roadmap (`docs/RMS-PROJECT-STATUS-AND-ROADMAP-AUDIT.md`).

*Note on unavailable evidence:* `apps/api/.env.example` currently contains **no** `PRIVACY_POLICY_VERSION` entry (verified via `Select-String`). Historical machine-readable JSON audit output from 3 December 2026 is not stored in the repository (previously documented in `STAGE-4B.6-FINAL-TARGETED-CORRECTION-REPORT.md` §8).

---

## 6. Approved Product Owner Decisions (Canonical Baseline)

| Decision ID | Summary | Relevance to Stage 4B.6A |
| --- | --- | --- |
| **PO-4B.6-01** | Centralized HR (`hr-manager`) manages recruitment across all departments without department restriction. | Informs privacy policy management RBAC (centralized HR ownership). |
| **PO-4B.6-02** | `recruiter` remains strictly assignment-scoped; no department-based authorization. | Recruiters do not receive global privacy policy management or unrestricted consent browsing. |
| **PO-4B.6-03 / 04** | Internal & external interviewers belong to Stage 4D (email delivery coordinated with Stage 4F). | Privacy notices must eventually disclose reviewer/interviewer sharing (legal governance input); no Stage 4D implementation in 4B.6A. |
| **PO-4B.6-05** | Dynamic Privacy Policy Management via `Settings > Privacy Policy` (drafts, edit, preview, publish/activate, history, authorized consent records, publication audit trail, RBAC, immutable published content, single active version). | Primary functional scope of Stage 4B.6A (backend) and Stages 5A/5B (UI). |
| **PO-4B.6-06** | Dedicated **Stage 4B.6A** before Stage 4B.7; Admin UI in Stage 5A; Public UI in Stage 5B. | Governs roadmap sequencing and backend-only scope of 4B.6A. |
| **PO-4B.6-07** | Planned initial version identifier `1.0` — identifier only, not legal content approval; no hardcoded production fallback; no automatic activation. | Governs empty initial table, fail-closed startup, and no auto-seed of active policy. |
| **PO-4B.6-08** | Identical completed idempotency replays succeed across policy rotations within 48h without mutating consent evidence; new/reclaimed claims require active policy; missing active policy fails closed. | Mandatory invariant for database-backed provider integration. |

---

## 7. Existing Privacy Policy Implementation Audit (Area A)

| Component | Exact Source Path & Lines | Verified Behavior |
| --- | --- | --- |
| Application Port | `apps/api/src/modules/application/application/ports/public-application.ports.ts:31-33` | Synchronous contract: `export interface IPrivacyPolicyProvider { getActivePolicyVersion(): string \| null; }` |
| DI Token & Binding | `apps/api/src/infrastructure/di/port.tokens.ts:45-46`; `apps/api/src/infrastructure/persistence/persistence.module.ts:126-129,173,197` | `PRIVACY_POLICY_PROVIDER_PORT = Symbol.for('IPrivacyPolicyProvider')` bound via `useExisting: EnvPrivacyPolicyProvider`. |
| Env Adapter | `apps/api/src/infrastructure/services/env-privacy-policy.provider.ts:10-27` | Reads `this.env.PRIVACY_POLICY_VERSION`. Trims string; returns `null` if non-string or blank. No format/length validation inside adapter. |
| Env Documentation | `apps/api/.env.example` | `PRIVACY_POLICY_VERSION` is **not** documented in `.env.example` yet. |
| Use Case Upfront Check | `apps/api/src/modules/application/application/use-cases/submit-public-application.use-case.ts:238-271` | Requires strict `typeof privacyConsent === 'boolean' && privacyConsent === true`; validates `privacyPolicyVersion` trimmed `1..20` chars (`MAX_PRIVACY_POLICY_VERSION_LENGTH = 20`); calls `privacyPolicyProvider.getActivePolicyVersion()` upfront and throws `InactivePrivacyPolicyException` (`INACTIVE_PRIVACY_POLICY`) if `null`/blank. Does **not** check equality upfront (enabling PO-4B.6-08 replay). |
| Request Fingerprint | `apps/api/src/infrastructure/services/rfc8785-request-fingerprint.service.ts:16-17,96-110,163-164`; `submit-public-application.use-case.ts:319-339` | Canonical JSON includes `privacyConsent: true` and trimmed `privacyPolicyVersion`. Changing `privacyPolicyVersion` with the same `Idempotency-Key` produces a different SHA-256 hash (`IdempotencyPayloadConflictException`). |
| In-Tx Validation (New/Reclaimed) | `submit-public-application.use-case.ts:373-397` | After `idempotencyRepo.claimAtomic()`, if `!claim.isNewClaim` and `COMPLETED`, returns validated replay immediately without checking active policy equality. If `claim.isNewClaim === true`, re-reads `privacyPolicyProvider.getActivePolicyVersion()` and enforces `privacyPolicyVersion === currentActivePolicy.trim()`, else throws `InactivePrivacyPolicyException`. |
| Consent Timestamp & Domain Entity | `submit-public-application.use-case.ts:419,480-492`; `apps/api/src/modules/application/domain/entities/job-application.entity.ts:114-130,181-194,257-264` | Uses post-lock server clock `now = this.deps.clock.now()` for `privacyConsentAt`. Domain validates non-null valid `Date`, trimmed `1..20` char `privacyPolicyVersion`, and exposes read-only getters. |
| Persistence Immutability | `apps/api/src/infrastructure/repositories/prisma-job-application.repository.ts:218-254` | `save()` writes `privacyConsentAt` and `privacyPolicyVersion` ONLY on `create()`; on `update()` it mutates ONLY `status`, `currentStageChangedAt`, `assignedRecruiterId`, `rejectionReason`, `withdrawnReason`, `updatedAt`. |
| Business Audit Metadata | `submit-public-application.use-case.ts:522-542` | `APPLICATION_SUBMITTED` audit `payloadAfter` records `privacyPolicyVersion` (no PII, no policy body). |
| Existing Tests | `stage-4b6-public-application-and-candidates.application.test.ts` (8 tests); `stage-4b6-application-use-cases-postgresql.integration.test.ts` (13 tests) | Full unit + 9-step PostgreSQL policy rotation replay matrix (`PO-4B.6-08`) passing on baseline `bd8eff3b...`. |

---

## 8. Existing Database and Consent Evidence Audit (Area B)

Inspected `apps/api/prisma/schema.prisma` and all 10 migrations (`apps/api/prisma/migrations/*/migration.sql`):

- **`job_applications` (`schema.prisma:117-149`, migration `20261110110000_init_recruitment_schema:174-202`):**
  - `privacy_consent_at TIMESTAMPTZ(6) NOT NULL` (UTC).
  - `privacy_policy_version VARCHAR(20) NOT NULL` with check constraint `CHECK ("privacy_policy_version" <> '' AND "privacy_policy_version" = trim("privacy_policy_version"))`.
  - No foreign key to any privacy policy table (none exists).
  - No database-level `BEFORE UPDATE` immutability trigger on `job_applications.privacy_consent_at` or `job_applications.privacy_policy_version` (immutability is currently enforced only in `PrismaJobApplicationRepository.save()` update projection).
- **`application_stage_histories` (`migration 20261110110000:278-286`):**
  - Protected by reusable PostgreSQL trigger `trg_protect_stage_histories_immutability` (`BEFORE UPDATE OR DELETE`, raises `IMMUTABILITY VIOLATION`).
- **`business_audit_logs` (`schema.prisma:340-356`):**
  - `actor_id UUID NULL` (`ON DELETE SET NULL`), `action VARCHAR(100)`, `resource_type VARCHAR(50)`, `resource_id UUID`, `payload_before JSONB`, `payload_after JSONB`, `ip_address VARCHAR(45)`, `user_agent VARCHAR(500)`, `created_at TIMESTAMPTZ(6)`.
- **`idempotency_records` (`schema.prisma:399-415`):**
  - `UNIQUE (scope, idempotency_key)`, `request_hash VARCHAR(64)` (SHA-256), `status VARCHAR(20)`, `response_code INT`, `response_body JSONB`, `locked_at`, `expires_at` (`CHECK expires_at > locked_at`).

**Consent Evidence Capability Assessment:**
- *Can currently prove:* Which version string was accepted (`privacy_policy_version`), exact UTC timestamp (`privacy_consent_at`), and which application/candidate it belongs to (`job_applications.id`, `candidate_id`).
- *Cannot currently prove:* The exact policy text/content that was active when the candidate consented (no stored policy document), nor database-level protection against direct SQL `UPDATE` of `privacy_consent_at`/`privacy_policy_version`.

---

## 9. Proposed Data Model Alternatives (Area C)

### Architectural Options Evaluated
1. **Option 1 — Single Versioned `privacy_policies` Table (RECOMMENDED for MVP):** One row per policy version (`DRAFT`, `ACTIVE`, `ARCHIVED`). Simple queries, native partial unique index `WHERE status = 'ACTIVE'`, clean FK target, minimal joins, directly matches centralized-HR MVP complexity.
2. **Option 2 — Separate `privacy_policy_documents` + `privacy_policy_revisions` Tables:** Useful if RMS manages multiple independent policy types (e.g., Cookie Policy, Employee Privacy Notice, Multi-Region Tenants). Unnecessary indirection for MVP where RMS manages a single recruitment privacy policy stream.
3. **Option 3 — Generic `system_settings` JSON Blob:** Rejected — cannot enforce FK referential integrity, partial unique active-version constraints, or row-level published-content immutability.

### Candidate Field Evaluation (for Option 1 — `privacy_policies`)

| Field | Type (Proposed) | Purpose | MVP Verdict | Notes |
| --- | --- | --- | --- | --- |
| `id` | `UUID PK` | Stable surrogate identifier & FK target | **Required** | Matches all 20 RMS tables (`gen_random_uuid()`). |
| `version` | `VARCHAR(20) UNIQUE NOT NULL` | Human-readable version (e.g., `1.0`, `1.1`) | **Required** | Matches `job_applications.privacy_policy_version VARCHAR(20)`. |
| `title` | `VARCHAR(255) NOT NULL` | Policy document title | **Required** | Displayed in admin list and public careers UI. |
| `content` | `TEXT NOT NULL` | Policy body (Markdown recommended) | **Required** | Immutable once `ACTIVE` / `ARCHIVED`. |
| `content_format` | `VARCHAR(20) NOT NULL DEFAULT 'MARKDOWN'` | Explicit rendering format discriminator | **Required** | Prevents ambiguous rendering if future formats are added. |
| `content_sha256` | `CHAR(64) NOT NULL` | SHA-256 integrity digest computed on publish/save | **Recommended** | Low cost, aids tamper detection & audit diffing (not standalone legal proof). |
| `status` | `VARCHAR(20) NOT NULL DEFAULT 'DRAFT'` | Lifecycle (`DRAFT`, `ACTIVE`, `ARCHIVED`) | **Required** | Enforced via PostgreSQL `CHECK` constraint. |
| `change_notes` | `TEXT NULL` | Summary of changes from prior version | **Required** | Supports HR governance & version history view. |
| `revision` | `INT NOT NULL DEFAULT 1` | Optimistic concurrency token for draft edits | **Recommended** | Prevents lost updates when editing drafts concurrently. |
| `created_by_id` | `UUID NOT NULL FK -> users(id) RESTRICT` | Draft creator | **Required** | Matches `job_vacancies.created_by_id` convention. |
| `updated_by_id` | `UUID NULL FK -> users(id) RESTRICT` | Last draft editor | **Recommended** | Useful operational accountability for drafts. |
| `published_by_id` | `UUID NULL FK -> users(id) RESTRICT` | Publishing actor | **Required** | Non-null when `status IN ('ACTIVE', 'ARCHIVED')` via CHECK constraint. |
| `published_at` | `TIMESTAMPTZ(6) NULL` | UTC publication timestamp | **Required** | Non-null when `status IN ('ACTIVE', 'ARCHIVED')`. |
| `archived_at` | `TIMESTAMPTZ(6) NULL` | UTC archival timestamp | **Recommended** | Non-null when `status = 'ARCHIVED'`; clarifies active window `[published_at, archived_at)`. |
| `created_at` / `updated_at` | `TIMESTAMPTZ(6) NOT NULL` | Standard audit timestamps | **Required** | Matches all RMS tables. |
| `effective_at` | `TIMESTAMPTZ(6) NULL` | Scheduled future effective date | **Defer** | Scheduled publication not requested; `published_at` is effective time in MVP. |
| `locale` / `language` | `VARCHAR(10)` | Multi-language policy variants | **Defer** | Single-language Indonesian/English policy per version in MVP; defer localization until multi-locale careers portal is designed. |

---

## 10. Lifecycle Analysis (Area D)

Proposed lifecycle: **`DRAFT → ACTIVE → ARCHIVED`**

- **Already Approved (`PO-4B.6-05`, `PO-4B.6-07`):** At most one `ACTIVE` version; published content (`ACTIVE`/`ARCHIVED`) immutable through normal operations; revisions create new `DRAFT` versions; historical consent evidence remains retrievable; no active policy blocks public submissions.
- **State Transitions:**
  - `CREATE`: Creates `DRAFT` (multiple drafts allowed concurrently or restricted — **recommend allowing multiple drafts** so HR can prepare future revisions while editing).
  - `EDIT`: Allowed **only** in `DRAFT` (with optimistic `revision` check).
  - `PREVIEW`: Read-only render of `DRAFT` (or `ACTIVE`/`ARCHIVED`) for authorized internal actors.
  - `PUBLISH`: Atomic transition `DRAFT → ACTIVE`, simultaneously transitioning any existing `ACTIVE` row to `ARCHIVED` (`archived_at = now`). Works cleanly for initial publication when no active policy exists.
  - `VERSION REUSE`: **Forbidden** — `version` is globally unique across `DRAFT`, `ACTIVE`, and `ARCHIVED` (even if a draft is deleted, or recommend soft/hard delete policy below).
- **Decisions Requiring Product Owner Approval (§31):**
  - **Draft deletion (`PO-4B.6A-04`):** Allow hard-delete of unpublished `DRAFT` only (never `ACTIVE`/`ARCHIVED`), or forbid deletion?
  - **Archived reactivation (`PO-4B.6A-05`):** Recommend **forbidding** direct `ARCHIVED → ACTIVE` reactivation (to preserve linear `[published_at, archived_at)` provenance); rolling back policy text creates a new `DRAFT` (e.g., `1.2`) copied from `1.0` and publishes it.
  - **Policy retirement without replacement:** Recommend **forbidding** manual deactivation of the active policy without publishing a replacement (unless an explicit emergency-halt workflow is later requested).

---

## 11. Version Identifier Strategy (Area E)

- **Existing Constraint:** `job_applications.privacy_policy_version` is `VARCHAR(20) NOT NULL` with `CHECK (val <> '' AND val = trim(val))`.
- **Planned Initial Version (`PO-4B.6-07`):** `1.0`.
- **Evaluation:**
  - *Manual version entry with strict format regex (e.g. `^[0-9]+\.[0-9]+$` or `^[A-Za-z0-9][A-Za-z0-9._-]{0,19}$`) + UI suggestion (`1.0` if empty, else minor bump `major.(minor+1)`):* Simple, flexible for HR/Legal (`1.0`, `1.1`, `2.0`), fits `VARCHAR(20)`, avoids rigid SemVer patch bloat.
  - *Uniqueness & Case Sensitivity:* Enforce case-insensitive uniqueness (`UNIQUE (LOWER(version))`) or canonical lowercase/numeric-dot storage so `v1.0` and `V1.0` cannot collide.
  - *Sorting:* Sort version history by `published_at DESC NULLS FIRST, created_at DESC, id DESC` (never rely on lexicographical string sort where `'1.10' < '1.2'`).
  - *Durable Evidence:* Human-readable `version` is preserved on `job_applications` and in request fingerprints, while internal `privacy_policy_id` (`UUID`) provides immutable relational provenance.

---

## 12. Single Active Policy Enforcement Analysis (Area F)

| Mechanism | Strengths | Limitations | Recommendation |
| --- | --- | --- | --- |
| **PostgreSQL Partial Unique Index** (`CREATE UNIQUE INDEX uq_privacy_policies_single_active ON privacy_policies ((1)) WHERE status = 'ACTIVE'`) | Database-enforced invariant immune to app bugs, multi-instance races, or direct SQL; zero extra tables. | Requires transactional ordering: archive old `ACTIVE` row **before** updating target `DRAFT` to `ACTIVE` inside the same transaction. | **Mandatory DB invariant.** |
| **Transactional Advisory Lock (`pg_advisory_xact_lock`) + `FOR UPDATE` Row Locks** | Serializes concurrent first publications (where no `ACTIVE` row exists to lock!) and concurrent publications of different drafts cleanly without `23505` errors or deadlocks. | Requires deterministic lock key constant. | **Mandatory alongside partial unique index.** |
| **Dedicated Active-Policy Pointer Table** | Single row to lock. | Extra table/join and sync complexity for minimal gain over advisory lock + partial unique index. | Not recommended for MVP. |

**Concurrent Scenarios Covered:**
1. *Concurrent first publication (two admins publish Draft A and Draft B when 0 active rows exist):* Advisory lock serializes transactions; first succeeds (`ACTIVE`), second archives first (or fails optimistic precondition if `expectedActivePolicyId` is checked) — guaranteed at most 1 `ACTIVE` row.
2. *Failed publication rollback:* PostgreSQL rolls back both archival of previous `ACTIVE` and activation of new `DRAFT` atomically; previous `ACTIVE` remains active.

---

## 13. Published Content Immutability Analysis (Area G)

Application-layer guards alone cannot prevent accidental repository regressions or direct SQL updates. Reusing RMS's proven PostgreSQL trigger pattern (`trg_protect_stage_histories_immutability` in `migration 20261110110000:278-286`), the recommended defense-in-depth stack is:
1. **Domain Entity Rules:** `PrivacyPolicy` aggregate allows edits (`title`, `content`, `changeNotes`, `version`) **only** when `status === 'DRAFT'`.
2. **Repository Restrictions:** `updateDraft()` uses `WHERE id = $1 AND status = 'DRAFT' AND revision = $2`; `deleteDraft()` uses `WHERE id = $1 AND status = 'DRAFT'`.
3. **PostgreSQL Trigger (`trg_protect_published_privacy_policy`):**
   - `BEFORE DELETE`: Rejects deletion whenever `OLD.status IN ('ACTIVE', 'ARCHIVED')`.
   - `BEFORE UPDATE`: When `OLD.status = 'ACTIVE'`, permits **only** transition to `NEW.status = 'ARCHIVED'` (with `archived_at` and `updated_at` updated) while rejecting any mutation to `id`, `version`, `title`, `content`, `content_format`, `content_sha256`, `published_by_id`, `published_at`, `created_by_id`, `created_at`. When `OLD.status = 'ARCHIVED'`, rejects **all** updates.
4. **Content SHA-256 Digest + Business Audit Trail:** Computed on publish for integrity verification (explicitly noting that a DB-stored hash aids tamper detection but does **not** by itself constitute cryptographic legal non-repudiation).
5. **Foreign Key `ON DELETE RESTRICT`:** `job_applications.privacy_policy_id` prevents deleting any policy referenced by an application.

---

## 14. Consent Referential Integrity Analysis (Area H)

| Option | Historical Compatibility | Referential Integrity | Impact on Fingerprint / Replay | Recommendation |
| --- | --- | --- | --- | --- |
| **Option A — Version String Only** | 100% compatible | Weak (string-only join unless FK on `version`; cannot cleanly survive legacy env-only versions if any exist) | Zero impact | Not recommended alone. |
| **Option B — Nullable `privacy_policy_id UUID FK` + Preserved `privacy_policy_version VARCHAR(20)`** | 100% compatible (legacy/env rows can have `privacy_policy_id = NULL` without fabricating policy content; all new DB-backed submissions populate `privacy_policy_id NOT NULL` at app layer) | Strong (`REFERENCES privacy_policies(id) ON DELETE RESTRICT`); exact policy document always retrievable via PK join | Zero change to RFC 8785 fingerprint (still hashes `privacyPolicyVersion`) or `PublicApplicationResponseDto` | **RECOMMENDED for Stage 4B.6A.2.** |
| **Option C — Immutable Revision Table FK** | Same as B | Strong | Higher schema complexity (2 tables) | Deferred unless multi-policy-type model is adopted. |

**Live DB Finding:** `job_applications` currently has **`0` rows** in `mso_recruitment.public`, so adding nullable `privacy_policy_id UUID NULL` with `ON DELETE RESTRICT` is a zero-risk additive migration requiring zero backfills and zero fabricated policy records.

---

## 15. Privacy Policy Provider Contract Analysis (Area I)

**Verified Current Contract (`apps/api/src/modules/application/application/ports/public-application.ports.ts:31-33`):**
```typescript
export interface IPrivacyPolicyProvider {
  getActivePolicyVersion(): string | null;
}
```
**Why It Must Evolve in Stage 4B.6A:**
- Synchronous return cannot execute async Prisma/PostgreSQL queries.
- Returning only `string | null` cannot supply `privacyPolicyId` for Option B referential integrity without a second lookup.
- Accepting `tx?: ITransactionContext` allows transactional consistency (and optional `FOR SHARE` locking) inside `SubmitPublicApplicationUseCase`'s `UnitOfWork` without leaking Prisma types into the Application layer.

**Recommended Contract Direction for Stage 4B.6A.2 Evaluation (Illustrative — Not Yet Approved):**
```typescript
export interface ActivePrivacyPolicyRef {
  readonly id: string;
  readonly version: string;
}

export interface IActivePrivacyPolicyProvider {
  getActivePolicy(tx?: ITransactionContext): Promise<ActivePrivacyPolicyRef | null>;
}
```
**Impact Analysis:**
- Updates `SubmitPublicApplicationUseCase` (2 call sites: upfront fail-closed check without `tx`, and in-tx check on new/reclaimed claim with `tx`) and existing unit/integration test mocks.
- Cross-context dependency direction stays clean: `application` depends on an application port (`IActivePrivacyPolicyProvider`), while Infrastructure binds `PrismaActivePrivacyPolicyProvider` (backed by `privacy_policies`) via `PersistenceModule`.
- `EnvPrivacyPolicyProvider` can be retired or retained strictly as a deprecated non-production test/transitional adapter (never as an automatic production fallback per `PO-4B.6-07`).

---

## 16. Concurrent Publication and Application Submission Analysis (Area J)

**Scenario:** Policy `1.0` is active -> Candidate reads `1.0` and submits -> HR concurrently publishes `1.1` while the submission transaction is in flight.

| Strategy | Behavior & Semantics | Lock Order / Deadlock Risk | Candidate UX & Throughput |
| --- | --- | --- | --- |
| **Strategy A — Active Policy at Transaction Validation Point (`READ COMMITTED` lookup inside `UnitOfWork`)** | If HR commits `1.1` *before* submission reads active policy inside `UnitOfWork` (step 6.1b), submission rejects with `InactivePrivacyPolicyException` (candidate reviews `1.1`). If submission reads `1.0` *before* HR commits `1.1`, submission commits referencing `1.0` (which becomes `ARCHIVED`, still intact & immutable). | Zero extra locks during submission; preserves exact Stage 4B.6 lock order (`idempotency -> advisory lock -> vacancy FOR SHARE`); zero deadlock risk; highest throughput. | Smooth UX; legally accurate (candidate actually consented to `1.0` which was active when validated); tiny race window between read and commit where `1.0` is archived milliseconds before commit. |
| **Strategy B — Publication & Submission Serialization (`FOR SHARE` on active policy row during submission; `FOR UPDATE` on active policy row during publication)** | Publication acquires `FOR UPDATE` on the `ACTIVE` policy row (and advisory lock); submission acquires `FOR SHARE` on the `ACTIVE` policy row inside `UnitOfWork` (before or after vacancy `FOR SHARE`). Strictly serializes publication vs in-flight submission so a committed application can *never* commit after its policy was already archived. | **Lock order must be strictly enforced:** publication touches *only* `privacy_policies` (never `idempotency_records` or `job_vacancies`), so acquiring `privacy_policies FOR SHARE` during submission cannot deadlock with publication! Multiple concurrent submissions share `FOR SHARE` with zero contention between applicants; brief blocking occurs only during rare policy publications. | Strongest serializable-equivalent invariant with negligible throughput cost (policy publication is rare; `FOR SHARE` is non-blocking among concurrent submissions). |
| **Strategy C — `SERIALIZABLE` Isolation** | Uses PostgreSQL SSI. | High retry complexity across all submission transactions; unnecessary overhead. | Not recommended. |

**Recommendation for PO Decision (`PO-4B.6A-08`):** **Strategy B (`FOR SHARE` on `ACTIVE` policy row inside `UnitOfWork` vs `FOR UPDATE` + advisory lock during publication)** — mirrors the exact proven Stage 4B.6 `job_vacancies FOR SHARE` vs `CloseVacancy FOR UPDATE` concurrency architecture, adds zero contention between concurrent applicants, introduces zero deadlock risk (disjoint lock sets for publication), and guarantees an application referencing policy `1.0` can never commit after `1.1` has already been committed.

---

## 17. Idempotency Compatibility Analysis (Area K)

All `PO-4B.6-08` invariants are preserved unchanged with a database-backed provider:
- **Upfront fail-closed check:** Calls `await activePolicyProvider.getActivePolicy()`. If `null` (no `ACTIVE` row in `privacy_policies`), rejects immediately with `InactivePrivacyPolicyException` before touching storage. If DB lookup fails transiently, propagates transient infrastructure error (fail-closed, HTTP 503).
- **Identical completed replay after `1.0 → 1.1` rotation:** `idempotencyRepo.claimAtomic()` returns `isNewClaim = false, status = 'COMPLETED'` -> returns validated stored `201` response immediately without checking active policy equality and without touching `job_applications` consent evidence.
- **Same key + changed `privacyPolicyVersion`:** Produces different RFC 8785 + SHA-256 fingerprint -> `IdempotencyPayloadConflictException` (409).
- **New key or expired/reclaimed key with outdated `1.0`:** `claim.isNewClaim === true` -> in-tx `getActivePolicy(tx)` returns `1.1` != `1.0` -> `InactivePrivacyPolicyException` (400/409).
- **Retention & Fingerprint:** 48-hour retention and canonical fingerprint format remain 100% unchanged.

---

## 18. Bounded Context Placement (Area L)

Evaluated existing modules (`access-management`, `application`, `candidate`, `evaluation`, `identity-access`, `interview`, `vacancy`):
- Placing Privacy Policy inside `application` couples administrative legal governance to public application submission.
- Placing it inside `access-management` blurs RBAC/IAM with legal compliance content.
- **Recommendation (`PO-4B.6A-01`):** Create a focused **`privacy-policy`** bounded context (`apps/api/src/modules/privacy-policy` with `domain/`, `application/`, `presentation/`) owning `PrivacyPolicy` aggregate, draft/publish use cases, and admin/public HTTP controllers. Dependency direction is strictly acyclic: `application` depends only on the abstract `IActivePrivacyPolicyProvider` port; `infrastructure` wires `PrismaActivePrivacyPolicyProvider` against `privacy_policies`.

---

## 19. RBAC and Menu Integration (Area M)

- **Existing Conventions (`docs/RBAC.md:41-42`):** Canonical `resource.action` lowercase keys enforced by DB check constraint `chk_permissions_key_canonical` (`key = resource || '.' || action`). Note: `apps/api/prisma/seed.ts` currently seeds only the 5 system roles (`permissions` and `menus` tables are empty in dev DB pending Stage 3C.5).
- **Proposed Canonical Permissions (Reconciled with RMS Naming):**
  - `privacy_policies.read` — View policy list, active policy, draft detail, preview, and version history.
  - `privacy_policies.manage` — Create/edit (and if approved, delete) unpublished drafts.
  - `privacy_policies.publish` — Publish/activate a draft (separate high-privilege permission so draft authors can be separated from publishers if desired).
  - `privacy_policies.read_consents` — View authorized consent-related summary records (does **not** bypass `candidates.read_pii` — candidate PII remains gated by `candidates.read_pii` + resource scope!).
- **Recommended Default Role Matrix (Centralized HR Organization):**

| Permission | `super-admin` | `hr-manager` | `recruiter` | `interviewer` | `management` |
| --- | :-: | :-: | :-: | :-: | :-: |
| `privacy_policies.read` | ✅ | ✅ | ❌ | ❌ | ✅ (read-only governance) |
| `privacy_policies.manage` | ❌ (or ✅ per PO) | ✅ | ❌ | ❌ | ❌ |
| `privacy_policies.publish` | ❌ (or ✅ per PO) | ✅ | ❌ | ❌ | ❌ |
| `privacy_policies.read_consents` | ❌ | ✅ | ❌ | ❌ | ❌ |

*(Recommend centralized `hr-manager` as primary policy owner/publisher without mandatory dual-approval for MVP, and explicitly NO implicit candidate PII bypass for `super-admin` or any role — requires PO confirmation in `PO-4B.6A-06` and `PO-4B.6A-12`.)*
- **Planned Menu Integration (`docs/UI-UX.md:131-136`):** `Settings > Privacy Policy` (`/settings/privacy-policy`), gated by `privacy_policies.read`.

---

## 20. Administrative API Requirements (Area N)

Consistent with existing `/api/v1/...` NestJS conventions (`AccessTokenAuthGuard`, `CsrfOriginGuard`, `PermissionsGuard`, `ZodValidationPipe`, `no-store` headers):

| Capability | Illustrative Route | Permission | Audit Event | Notes |
| --- | --- | --- | --- | --- |
| List policy versions | `GET /api/v1/privacy-policies` | `privacy_policies.read` | None | Paginated, filter by `status`, ordered `publishedAt DESC NULLS FIRST, createdAt DESC`. |
| Get policy detail / preview | `GET /api/v1/privacy-policies/:id` | `privacy_policies.read` | None | Returns full content, format, `contentSha256`, `revision`, lifecycle timestamps. |
| Create draft | `POST /api/v1/privacy-policies` | `privacy_policies.manage` | `PRIVACY_POLICY_DRAFT_CREATED` | Validates unique `version` (`1..20`), `title`, `content`, `changeNotes`. |
| Update draft | `PATCH /api/v1/privacy-policies/:id` | `privacy_policies.manage` | `PRIVACY_POLICY_DRAFT_UPDATED` | Requires `status === 'DRAFT'` & matching `revision` (409 on stale revision). |
| Delete draft *(if PO-approved)* | `DELETE /api/v1/privacy-policies/:id` | `privacy_policies.manage` | `PRIVACY_POLICY_DRAFT_DELETED` | Strictly `DRAFT` only; 409/422 on `ACTIVE`/`ARCHIVED`. |
| Publish draft | `POST /api/v1/privacy-policies/:id/publish` | `privacy_policies.publish` | `PRIVACY_POLICY_PUBLISHED` (+ `PRIVACY_POLICY_ARCHIVED` if prior active existed) | Atomic tx with advisory lock + partial unique index; optionally accepts `expectedRevision`. |
| Authorized consent records | `GET /api/v1/privacy-policies/:id/consents` | `privacy_policies.read_consents` | Optional read audit | Paginated list of consenting applications (`applicationId`, `applicationNumber`, `privacyConsentAt`, `privacyPolicyVersion`; zero raw PII unless explicitly scoped/authorized). |

---

## 21. Public API Requirements (Area O)

- **Illustrative Route:** `GET /api/v1/public/privacy-policy` (`@Public()`).
- **Recommended Public Response Fields:** `version`, `title`, `content`, `contentFormat`, `publishedAt` (and optionally opaque `id` if needed — **exclude** `createdById`, `publishedById`, `changeNotes`, `revision`, `status`, and unpublished drafts).
- **No Active Policy Behavior:** Return explicit `404 Not Found` (`PRIVACY_POLICY_NOT_AVAILABLE` / fail-closed) so the public careers UI clearly disables application submission rather than showing fabricated text.
- **Caching & ETag:** Short `Cache-Control: public, max-age=60, must-revalidate` with strong `ETag` derived from `version` + `contentSha256` (`If-None-Match` -> `304 Not Modified`), avoiding stale policy display after HR publishes a new version.
- **Historical/Archived Policy Visibility (`PO-4B.6A-09`):** Recommend **not** exposing archived versions publicly in MVP (internal-only history via admin API) unless legal counsel requires a public archive URL.
- **Rate Limiting:** Apply public read throttling consistent with `GET /api/v1/public/vacancies`.

---

## 22. Content Format and Rich-Text Security Analysis (Area P)

| Format | Ease of Editing | XSS / Injection Risk | Diffing & Immutability | Recommendation |
| --- | --- | --- | --- | --- |
| **Plain Text** | High | Lowest | Excellent | Too limited for legal headings/lists/links. |
| **Markdown (Restricted Subset)** | High (easy toolbar preview in Next.js) | Very Low when rendered with raw HTML disabled (`allowDangerousHtml: false`) and strict URL scheme allowlist (`https:`, `mailto:`) | Excellent (clean text diff, stable SHA-256) | **RECOMMENDED for MVP (`PO-4B.6A-03`).** |
| **Sanitized HTML** | Medium | Higher (requires server-side DOM/HTML sanitizer library + strict allowlist on write AND render) | Noisy diffs | Avoid unless legal team mandates direct HTML paste. |
| **Structured Rich-Text JSON (e.g., ProseMirror/TipTap)** | High | Low if schema-validated | Harder to diff / couples backend to editor schema | Over-engineered for MVP. |

**Mandatory Security Boundaries:**
- Allowlist only: headings (`h2`–`h4`), paragraphs, ordered/unordered lists, bold/italic, and safe links (`https://`, `mailto:` with `rel="noopener noreferrer"`).
- Reject/strip: `<script>`, inline event handlers (`on*`), `<iframe>`, `<object>`, `<embed>`, `<style>`, `javascript:` / `data:` / `vbscript:` URLs, remote tracking images (`<img>`), and raw HTML tags.
- **Never rely on frontend sanitization alone:** Backend MUST validate content length, reject disallowed raw HTML/script constructs, and enforce format integrity before persistence.

---

## 23. Audit Trail Requirements (Area Q)

Using existing `IBusinessAuditLogRepository` (`business_audit_logs` table, `schema.prisma:340-356`):
- **Events:** `PRIVACY_POLICY_DRAFT_CREATED`, `PRIVACY_POLICY_DRAFT_UPDATED`, `PRIVACY_POLICY_DRAFT_DELETED` (if approved), `PRIVACY_POLICY_PUBLISHED`, `PRIVACY_POLICY_ARCHIVED`.
- **Transactional Atomicity:** `PRIVACY_POLICY_PUBLISHED` and (when replacing an active policy) `PRIVACY_POLICY_ARCHIVED` MUST be persisted inside the **exact same `UnitOfWork` transaction** as the database state transition.
- **Payload Minimization:** Record `policyId`, `version`, `previousStatus`, `newStatus`, `contentSha256`, `revision`, `supersededPolicyId`/`supersededVersion`, `actorId`, `ipAddress`, `userAgent`. **Never** dump full policy body text, candidate PII, raw credentials, raw idempotency keys, or private storage paths into `business_audit_logs`.

---

## 24. Legal and Privacy Governance Prerequisites (Area R)

In alignment with **Indonesian Law No. 27 of 2022 on Personal Data Protection (UU PDP)** (technical enablement only — not legal advice):
- **Technical Capabilities Enabled by Stage 4B.6A:** Immutable versioned policy texts, exact UTC consent timestamps, relational linkage between applications and accepted policy versions, RBAC-controlled audit trails, and fail-closed gating preventing unapproved public collection.
- **Important Legal Distinctions:**
  - Recording a consent checkbox is **not** by itself full UU PDP compliance, and consent may not be the sole legal basis for all recruitment processing (e.g., pre-contractual necessity, legal obligation).
  - Legal interpretation and policy text drafting belong to company Legal/HR counsel, not engineering.
- **Mandatory Information Company Must Supply Before Publishing Version `1.0`:**
  1. Official legal entity name, address, and registration details (Data Controller).
  2. Data Protection Officer (DPO) / privacy contact email and channel for data subject rights requests (access, rectification, erasure, withdrawal of consent).
  3. Categories of personal data collected (identity, contact, CV, interview evaluations) and explicit lawful bases & purposes of processing.
  4. Concrete data retention periods (for hired vs rejected vs withdrawn candidates) and deletion/anonymization rules.
  5. Third-party / recipient disclosure statements (including internal reviewers and planned Stage 4D external interviewers, plus any cross-border transfer disclosures if applicable).
  6. Formal company sign-off approving publication of version `1.0`.

---

## 25. Future Dashboard & Frontend Requirements (Area S — No Implementation)

- **Stage 5A — Administrative Dashboard (`Settings > Privacy Policy`, `/settings/privacy-policy`):**
  - Active policy summary banner (or explicit empty-state warning that public applications are blocked until version `1.0` is published).
  - Policy version list with status badges (`DRAFT`, `ACTIVE`, `ARCHIVED`), permission-gated action buttons, Markdown editor with live safe preview, optimistic `revision` conflict handling, explicit publication confirmation modal warning that published content becomes immutable and archives the current active version, read-only historical viewer, and authorized consent summary tab.
- **Stage 5B — Public Careers (`/vacancies/:slug/apply`):**
  - Fetches active policy from `GET /api/v1/public/privacy-policy`; displays safe rendered notice and unchecked-by-default mandatory consent checkbox carrying the fetched `version`.
  - If HR rotates policy (`1.0 → 1.1`) while a candidate's form is open and submission fails with `INACTIVE_PRIVACY_POLICY`, the UI MUST prompt the candidate to review the updated policy and explicitly re-check consent — **never** silently swap the version string while reusing an earlier checkbox tick.

---

## 26. Migration and Provider Transition Strategy (Area T)

1. **Additive Migration (`Stage 4B.6A.3`):** Create `privacy_policies` table, partial unique active index, published-immutability trigger, and add nullable `privacy_policy_id UUID NULL REFERENCES privacy_policies(id) ON DELETE RESTRICT` + index to `job_applications`.
2. **Initial Table State:** `privacy_policies` starts **empty** (`0` rows). Do **not** auto-seed or auto-activate version `1.0` with placeholder legal text (`PO-4B.6-07`).
3. **Provider Cutover (`Stage 4B.6A.5`):** Bind `PrismaActivePrivacyPolicyProvider` to `PRIVACY_POLICY_PROVIDER_PORT`. Remove `PRIVACY_POLICY_VERSION` env fallback from production resolution so public submissions fail closed until an authorized HR actor publishes an approved policy via the dashboard/API.
4. **Rollback Safety:** Because `privacy_policy_id` is nullable and `privacy_policy_version` is preserved, historical rows and rollback paths remain non-destructive.

---

## 27. Future Testing and Acceptance Matrix (Area U)

- **Domain Unit Tests:** Draft creation/editing, version validation (`1..20`, trimmed, uniqueness rules), invalid lifecycle transitions (`ARCHIVED → ACTIVE`, editing `ACTIVE`/`ARCHIVED`), published immutability invariants.
- **Repository & PostgreSQL Tests:** Unique `version` constraint, partial unique `ACTIVE` index, trigger rejection of `UPDATE`/`DELETE` on `ACTIVE`/`ARCHIVED`, concurrent first publication, concurrent publication of two different drafts, publication rollback preserving prior `ACTIVE`, `ON DELETE RESTRICT` on referenced policy.
- **Application Use Case Tests:** RBAC enforcement (`privacy_policies.*`), optimistic `revision` conflict on draft edit, missing active policy fail-closed, `SubmitPublicApplicationUseCase` integration with async DB provider (new submission, outdated version rejection, `PO-4B.6-08` replay across rotation, original consent preservation).
- **PostgreSQL Concurrency Tests (with specific expected blocking/waiting `pg_backend_pid()` assertions):** Publication vs publication, publication vs new submission (Strategy B `FOR SHARE` vs `FOR UPDATE`), publication vs completed replay, rollback/timeout/deadlock verification, plus injected unrelated DB `P2002` non-retry test (closing Stage 4B.6 non-blocking observations).
- **HTTP E2E Tests:** Admin RBAC + CSRF + `no-store`, public active policy retrieval + `404` when empty + ETag, draft non-exposure publicly, Markdown/XSS payload rejection, transactional audit trail, zero unauthorized PII exposure on consents endpoint.
- **Regression Baseline:** Preserve all `384` existing automated API tests.

---

## 28. Security Debt and Prerequisites

Preserving `docs/SECURITY.md` Sections 15–16 (previously reported baseline from `2026-12-05T04:41:10Z` — **not** re-audited in this read-only stage):
- Previously reported: `41` total workspace advisories; `29` production-scope advisories (`1 critical`, `13 high`, `13 moderate`, `2 low`).
- **Impact on Stage 4B.6A APIs:**
  - `multer@2.0.2` (`>=2.5.0` gate) is **not** invoked by Stage 4B.6A (no multipart endpoints in 4B.6A); however, the **mandatory Stage 4B.7 Multer security gate remains strictly unresolved and must not be weakened**.
  - `body-parser@1.20.4` (`>=1.20.9`), `qs@6.14.3` (`>=6.16.1`), and `@nestjs/core@10.4.22` (`>=11.1.18`) are pre-existing HTTP runtime advisories tracked as P1/P2 pre-production gates in `docs/SECURITY.md`. They do not block Stage 4B.6A internal development, but **must be remediated before production deployment**.
- The project is **not production-ready** while unresolved production security gates remain.

---

## 29. Live Database Verification (Read-Only)

Executed read-only inspection against `mso_recruitment` (`public` schema, `localhost:5432`) on 5 December 2026:
- **Schemas present:** `["public"]` only.
- **Business tables:** `20` (`roles = 5`; `job_applications = 0`, `idempotency_records = 0`, `email_outbox = 0`, and all other 16 tables = `0`).
- **Applied migrations:** `10` applied, `0` failed, `0` pending.
- **Verified key constraints:** Active application partial unique index present; `trg_protect_stage_histories_immutability` trigger present.
- **Zero mutations performed.**

---

## 30. Prioritized Gap Analysis

| Gap ID | Area | Existing State | Required State | Severity | Evidence | Recommended Stage |
| --- | --- | --- | --- | --- | --- | --- |
| `PP-G-01` | Persistence | No `privacy_policies` table or schema model | Versioned `privacy_policies` table with partial unique `ACTIVE` index and immutability trigger | **Architectural Prerequisite** | `apps/api/prisma/schema.prisma` (20 tables) | Stage 4B.6A.3 |
| `PP-G-02` | Provider Contract | Synchronous `IPrivacyPolicyProvider.getActivePolicyVersion(): string \| null` | Async, transaction-aware provider returning `{ id, version } \| null` | **Architectural Prerequisite** | `public-application.ports.ts:31-33` | Stage 4B.6A.2 / 4B.6A.5 |
| `PP-G-03` | Consent Provenance | `job_applications` stores only `privacy_policy_version VARCHAR(20)` string without policy document FK | Add nullable `privacy_policy_id UUID FK (ON DELETE RESTRICT)` while keeping `privacy_policy_version` | **High** (Missing future capability) | `schema.prisma:131-132`, `migration 20261110110000:174-202` | Stage 4B.6A.3 |
| `PP-G-04` | Concurrency Semantics | Undefined behavior for concurrent publication vs in-flight submission | Explicit Strategy A vs B (recommended `FOR SHARE`/`FOR UPDATE`) approved by PO | **Product Owner Decision Required** | `submit-public-application.use-case.ts:388-409` | Stage 4B.6A.2 |
| `PP-G-05` | Single Active Policy | Env var holds single string; no DB enforcement | PostgreSQL partial unique index + transactional advisory lock | **High** (Missing future capability) | `env-privacy-policy.provider.ts:19-26` | Stage 4B.6A.3 / 4B.6A.4 |
| `PP-G-06` | Published Immutability | No stored policy text; `job_applications` consent immutability enforced only in repo update | DB trigger protecting `ACTIVE`/`ARCHIVED` policies + repo/domain guards | **High** (Missing future capability) | `prisma-job-application.repository.ts:242-254` | Stage 4B.6A.3 |
| `PP-G-07` | Lifecycle & Bounded Context | No `privacy-policy` module or domain aggregate | Dedicated `privacy-policy` module with `DRAFT → ACTIVE → ARCHIVED` lifecycle | **Architectural Prerequisite** | `apps/api/src/modules/` (7 modules) | Stage 4B.6A.3 / 4B.6A.5 |
| `PP-G-08` | RBAC & Menu | 41 canonical permissions in `docs/RBAC.md` have no `privacy_policies.*` entries; `permissions`/`menus` unseeded | Canonical `privacy_policies.*` permissions & `Settings > Privacy Policy` menu spec | **Medium** (Missing future capability) | `docs/RBAC.md:48-90`, `docs/UI-UX.md:131-136` | Stage 4B.6A.6 / 3C.5 |
| `PP-G-09` | Admin & Public APIs | No endpoints to manage or publicly read active privacy policy | Admin CRUD/publish/consents endpoints + public `GET /api/v1/public/privacy-policy` | **Medium** (Missing future capability) | `apps/api/src/modules/` | Stage 4B.6A.6 |
| `PP-G-10` | Rich-Text Security | No content format standard or server-side sanitizer boundary | Approved Markdown subset + server-side validation rejecting unsafe HTML/schemes | **Medium** (Product Owner Decision Required) | Audit Area P | Stage 4B.6A.2 / 4B.6A.6 |
| `PP-G-11` | Env Transition | `PRIVACY_POLICY_VERSION` env provider active; not listed in `.env.example` | Clean cutover to DB-backed provider with fail-closed empty table & no env fallback | **Medium** | `env-privacy-policy.provider.ts`, `apps/api/.env.example` | Stage 4B.6A.5 |
| `PP-G-12` | Audit Trail | No privacy policy management audit events | Transactional `PRIVACY_POLICY_*` events in `business_audit_logs` | **Medium** (Missing future capability) | `schema.prisma:340-356` | Stage 4B.6A.5 |
| `PP-G-13` | Legal Governance | No approved legal privacy policy text or retention schedule (`PO-4B.6-07`) | Company legal sign-off on version `1.0` text & UU PDP disclosures before public launch | **Product Owner Decision Required** | `docs/PROJECT.md` §10 | Pre-Production Gate |
| `PP-G-14` | Pre-Existing Security Debt | `multer@2.0.2` (`>=2.5.0` gate) + P1/P2 HTTP runtime advisories remain open | Remediate Multer before 4B.7; remediate P1/P2 advisories before production | **High** (Pre-existing security gate) | `docs/SECURITY.md` §15–16 | Pre-Stage 4B.7 / Stage 6 |

---

## 31. Product Owner Decision Register

| ID | Decision Title | Options | Recommendation & Rationale | Security / Complexity Impact | Blocks 4B.6A.2? |
| --- | --- | --- | --- | --- | :-: |
| **PO-4B.6A-01** | Bounded Context Placement | (A) Dedicated `privacy-policy` module; (B) Inside `application`; (C) Inside `access-management` | **(A) Dedicated `privacy-policy` module.** Clean cohesion, acyclic deps, no bloat in `application` or IAM. | Low complexity; clean separation of duties. | **Yes** |
| **PO-4B.6A-02** | Policy Version Generation | (A) Manual entry (`1..20` chars, strict regex, case-insensitive unique) + UI suggested next version (`1.0`, `1.1`); (B) Strict auto-generated SemVer | **(A) Manual entry with UI suggestion.** Fits legal/HR versioning (`1.0`, `1.1`, `2.0`) without forcing rigid patch bumps. | Low complexity; prevents duplicate version confusion. | **Yes** |
| **PO-4B.6A-03** | Content Representation | (A) Restricted Markdown; (B) Sanitized HTML; (C) Plain text; (D) Rich-text JSON | **(A) Restricted Markdown** (raw HTML disabled, strict `https:`/`mailto:` link allowlist, server-validated). | Lowest XSS risk with rich formatting & clean diffs. | **Yes** |
| **PO-4B.6A-04** | Draft Deletion | (A) Allow hard-delete of `DRAFT` only (audited); (B) Forbid deletion (archive drafts) | **(A) Allow hard-delete of unpublished `DRAFT` only** (never `ACTIVE`/`ARCHIVED`). Keeps draft list tidy without affecting published history. | Low complexity; DB trigger blocks deleting published rows. | **Yes** |
| **PO-4B.6A-05** | Archived Policy Reactivation | (A) Forbid `ARCHIVED → ACTIVE` (must clone into new `DRAFT` version, e.g., `1.2`); (B) Allow direct reactivation | **(A) Forbid direct reactivation.** Preserves linear `[published_at, archived_at)` provenance and unambiguous consent timelines. | Strong auditability; simpler DB trigger. | **Yes** |
| **PO-4B.6A-06** | Publication Permission | (A) `hr-manager` can draft & publish (`privacy_policies.publish` separate from `.manage`, no dual-approval in MVP); (B) Mandatory dual-approval; (C) `super-admin` only | **(A) Centralized `hr-manager` with separate `.publish` permission, no mandatory dual-approval in MVP.** Matches single centralized HR (`PO-4B.6-01`) while allowing future separation via custom roles. | Medium security governance; avoids overengineering. | **Yes** |
| **PO-4B.6A-07** | Consent Reference Strategy | (A) Version string only; (B) Nullable `privacy_policy_id UUID FK` + preserved `privacy_policy_version`; (C) Separate revision table | **(B) Nullable `privacy_policy_id` FK (`ON DELETE RESTRICT`) + preserved `privacy_policy_version`.** Exact document provenance + zero fingerprint/replay breakage. | Strong relational integrity; low migration cost (`0` rows). | **Yes** |
| **PO-4B.6A-08** | Concurrent Publication & Submission Semantics | (A) Active policy at tx validation point (no policy lock); (B) `FOR SHARE` on `ACTIVE` policy row during submission vs `FOR UPDATE` + advisory lock during publication | **(B) `FOR SHARE` vs `FOR UPDATE` serialization.** Mirrors proven vacancy lock architecture, zero deadlock risk, zero applicant-vs-applicant contention, strict consistency. | High integrity; low complexity. | **Yes** |
| **PO-4B.6A-09** | Historical Policy Visibility | (A) Internal admin-only (`privacy_policies.read`); (B) Public archive endpoint | **(A) Internal admin-only in MVP.** Minimizes public surface; public endpoint serves active policy only. | Lower attack surface. | **Yes** |
| **PO-4B.6A-10** | Initial Publication & Provider Transition | (A) Cut over directly to DB-backed provider with empty table (fail-closed until HR publishes `1.0`); (B) Env fallback | **(A) Direct DB-backed cutover, fail-closed, zero env fallback** (enforces `PO-4B.6-07`). | Prevents accidental unapproved production activation. | **Yes** |
| **PO-4B.6A-11** | Retention & Legally Required Deletion | (A) Defer automated retention/erasure engine to Stage 4F/6 while enforcing `ON DELETE RESTRICT` on policies in 4B.6A; (B) Build retention engine in 4B.6A | **(A) Defer automated retention engine until legal retention schedule is approved**; keep `ON DELETE RESTRICT` on policies. | Avoids inventing unapproved legal retention rules. | No (blocks Stage 6) |
| **PO-4B.6A-12** | Consent Record Access Scope | (A) `privacy_policies.read_consents` grants non-PII application consent metadata (`hr-manager` default) without bypassing `candidates.read_pii`; (B) Include full candidate PII | **(A) Non-PII consent metadata only (`applicationId`, `applicationNumber`, `privacyConsentAt`, `privacyPolicyVersion`), no PII bypass.** Preserves strict PII separation of duties. | Prevents accidental PII privilege escalation. | **Yes** |

---

## 32. Recommended Stage 4B.6A Substage Breakdown

The proposed 7-substage breakdown is **well-structured and recommended with one minor dependency note**:

| Substage | Scope | Assessment / Adjustment |
| --- | --- | --- |
| **4B.6A.1** | Audit & Requirement Analysis | **Completed (current report).** |
| **4B.6A.2** | Technical Design | Finalizes schema, triggers, async provider contract, lock ordering, RBAC keys, Markdown sanitization rules, and API DTOs after PO signs off `PO-4B.6A-01..12`. |
| **4B.6A.3** | Domain, Ports & Database Migration | `PrivacyPolicy` domain aggregate, repository & async provider ports, Prisma schema & additive migration (`privacy_policies` + `job_applications.privacy_policy_id`). |
| **4B.6A.4** | Persistence Adapters | `PrismaPrivacyPolicyRepository`, `PrismaActivePrivacyPolicyProvider`, and PostgreSQL adapter/concurrency tests (single active policy, trigger immutability). |
| **4B.6A.5** | Application Use Cases & Provider Integration | Draft/update/delete/publish/list/detail/consents use cases + `SubmitPublicApplicationUseCase` integration with async DB provider & `PO-4B.6-08` verification. |
| **4B.6A.6** | HTTP API, RBAC & Audit Trail | Admin & public controllers, Zod DTOs, Markdown safety validation, `ETag`/caching, `no-store` on admin routes, transactional audit trail. *(Note: permission/menu DB seeding remains coordinated with Stage 3C.5.)* |
| **4B.6A.7** | PostgreSQL Integration & HTTP E2E | Full PostgreSQL HTTP E2E + concurrency tests (with explicit blocking/waiting `pg_backend_pid()` & injected unrelated `P2002` checks) + 384+ regression baseline. |

---

## 33. Technical Design Prerequisites (For Stage 4B.6A.2)

Stage 4B.6A.2 MUST NOT begin until:
1. Independent review accepts this Stage 4B.6A.1 audit.
2. Product Owner approves `PO-4B.6A-01` through `PO-4B.6A-10` and `PO-4B.6A-12`.
3. Exact lock ordering between `idempotency_records`, advisory lock, `job_vacancies FOR SHARE`, and `privacy_policies FOR SHARE` is formally specified and deadlock-analyzed in Stage 4B.6A.2.

---

## 34. Risks and Limitations

1. **Pending Legal Policy Text (`PO-4B.6-07`):** Engineering can deliver full Stage 4B.6A backend capability, but public applications will remain fail-closed until company Legal/HR approves and publishes version `1.0`.
2. **Unseeded `permissions` / `menus` Tables:** Dev DB currently has `0` rows in `permissions` and `menus` (Stage 3C.5 pending); Stage 4B.6A.6/7 HTTP E2E tests will seed permissions in disposable test schemas just like Stage 4A.8.
3. **Pre-Existing Security Debt:** 29 previously reported production audit advisories (including Stage 4B.7 Multer gate `>=2.5.0`) remain unresolved.
4. **Read-Only Audit Scope:** Automated tests and `pnpm audit` were intentionally not re-executed during this read-only audit; Stage 4B.6 test counts (`384/384`) and audit counts (`29` prod / `41` all) are cited as historical baselines.

---

## 35. Created and Modified Files

| File | Action | Purpose |
| --- | --- | --- |
| `docs/RMS-PROJECT-STATUS-AND-ROADMAP-AUDIT.md` | Modified | Recorded `STAGE 4B.6 — APPROVED & CLOSED` (`bd8eff3b919b2c09ac8531bb18b1ada8a8027bf7`), Stage 4B.6A.1 current status, and 6/9 (~66.7%) metric |
| `docs/STAGE-4B.6A.1-PRIVACY-POLICY-MANAGEMENT-AUDIT.md` | Created | This comprehensive 36-section audit and requirement analysis report |

*Zero production source files, zero Prisma schema/migration files, zero test files, zero dependency manifests/lockfiles, and zero database rows were modified.*

---

## 36. Final Audit Recommendation

This audit has verified the actual Stage 4B.6 implementation, Prisma schema, live read-only PostgreSQL database state, RBAC/UI conventions, concurrency constraints, and governance requirements without introducing any unauthorized implementation or mutation.

**Current Stage Status:** **STAGE 4B.6A.1 — AUDIT COMPLETED — WAITING FOR INDEPENDENT REVIEW & PRODUCT OWNER DECISIONS**

Recommended next step: Conduct independent review of this audit and obtain Product Owner sign-off on **PO-4B.6A-01 through PO-4B.6A-12** before authorizing **Stage 4B.6A.2 (Privacy Policy Management Technical Design)**.
