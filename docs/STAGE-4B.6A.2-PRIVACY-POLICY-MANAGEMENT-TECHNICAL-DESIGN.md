# RMS — Stage 4B.6A.2 Privacy Policy Management Technical Design

**Date:** 5 December 2026  
**Project:** Recruitment Management System (RMS)  
**Repository:** `americacapt13-bit/mso-rekrutmen`  
**Branch:** `main`  
**Approved Stage 4B.6A.1 Audit Baseline:** `76a413e749cd08a9d651cf762116eecd5ee95ea1`  
**Approved Stage 4B.6 Closure Baseline:** `bd8eff3b919b2c09ac8531bb18b1ada8a8027bf7`  
**Approved Stage 4B.5 Closure Baseline:** `fb1d8309e22319bff2aa8654d14783e85aa97a30`  
**Runtime Baseline:** Node.js `v24.22.2` (`>=24.22.2 <25`), `pnpm 12.11.2`, PostgreSQL `18.3` (`mso_recruitment`, schema `public`, `localhost:5432`)  
**Status:** **STAGE 4B.6A.2 — TECHNICAL DESIGN COMPLETED — WAITING FOR INDEPENDENT REVIEW & PRODUCT OWNER APPROVAL**

---

## 1. Executive Summary

This document defines the complete, implementation-ready technical design for **Stage 4B.6A — Privacy Policy Management** within the Recruitment Management System (RMS) modular monolith. It reconciles all twelve explicitly approved Product Owner decisions (`PO-4B.6A-01` through `PO-4B.6A-12`), all eight previously approved Stage 4B.6 decisions (`PO-4B.6-01` through `PO-4B.6-08`), and all six independent review observations (`AR-01` through `AR-06`).

Core architectural decisions specified in this design:

1. **Dedicated Bounded Context (`PO-4B.6A-01`):** `apps/api/src/modules/privacy-policy` (`domain/`, `application/`, `presentation/`) with zero circular dependencies. `application` depends only on the abstract `IActivePrivacyPolicyProvider` port.
2. **Single Versioned `privacy_policies` Table & Defense-in-Depth Immutability (`AR-03`, `AR-06`):**
   - Lifecycle `DRAFT → ACTIVE → ARCHIVED` enforced by domain rules, conditional repository updates, PostgreSQL `CHECK` constraints, a partial unique index `uq_privacy_policies_single_active`, and trigger `trg_protect_published_privacy_policy`.
   - Composite `UNIQUE (id, version)` on `privacy_policies` referenced by `job_applications` via composite `FOREIGN KEY (privacy_policy_id, privacy_policy_version) REFERENCES privacy_policies(id, version) ON DELETE RESTRICT ON UPDATE RESTRICT`, guaranteeing database-level ID/version consistency (`AR-03`).
   - Database trigger `trg_protect_job_application_consent_immutability` on `job_applications` blocking updates to `privacy_policy_id`, `privacy_policy_version`, and `privacy_consent_at` while keeping ordinary pipeline updates unaffected (`AR-06`), plus a check trigger preventing new submissions from referencing `DRAFT` policies.
3. **Strategy B Authoritative Locking via Shared/Exclusive Transaction Advisory Locks (`PO-4B.6A-08`, `AR-01`, `AR-04`):**
   - Publication acquires an exclusive transaction-scoped advisory lock (`pg_advisory_xact_lock`) on a dedicated privacy-policy stream namespace (`rms:privacy-policy:stream:active`), plus `FOR UPDATE` on the target draft row.
   - New/reclaimed public application submissions acquire a shared transaction-scoped advisory lock (`pg_advisory_xact_lock_shared`) on the same namespace before reading the active policy row inside `UnitOfWork`, eliminating the PostgreSQL `READ COMMITTED` empty-row race while allowing unlimited concurrent submissions without contention.
   - Deterministic global lock order and bounded `SET LOCAL lock_timeout = '5000ms'` mitigate deadlock risk without claiming absolute zero deadlock risk (`AR-04`).
4. **Restricted Markdown Security & Dependency Proposal (`PO-4B.6A-03`):** Canonical restricted Markdown subset with raw HTML forbidden, server-side AST validation (proposing an explicit, PO-gated Markdown lexer dependency pending registry/advisory verification), and strict allowlist rendering.
5. **Restricted Consent Metadata Classification (`PO-4B.6A-12`, `AR-05`):** Dedicated `privacy_policies.read_consents` permission returning minimal, restricted, potentially linkable application metadata (`applicationId`, `applicationNumber`, `privacyConsentAt`, `privacyPolicyVersion`) with `Cache-Control: no-store`, bounded pagination, and zero implicit candidate PII access.

*Strict Read-Only Notice:* No production code, Prisma schema, migration, dependency manifest, lockfile, or development database records were modified during this technical design stage.

---

## 2. Verified Repository Baseline

| Check | Verified Value |
| --- | --- |
| Repository / Branch | `americacapt13-bit/mso-rekrutmen` / `main` |
| HEAD Commit | `76a413e749cd08a9d651cf762116eecd5ee95ea1` (exact Stage 4B.6A.1 approved baseline) |
| Initial Working Tree | Clean |
| Runtime | Node.js `v24.22.2`, `pnpm 12.11.2`, PostgreSQL `18.3` |
| Live DB (`mso_recruitment.public`) | `20` business tables (`roles = 5`, remaining 19 tables = `0`, `job_applications = 0`), `10` applied migrations (`0` failed), `["public"]` schema only |

---

## 3. Stage 4B.6A.1 Closure Record

- **Stage 4B.6A.1 (Audit & Requirement Analysis):** **APPROVED & CLOSED** (`76a413e749cd08a9d651cf762116eecd5ee95ea1`).
- **Stage 4B.6 (Application Use Cases):** **APPROVED & CLOSED** (`bd8eff3b919b2c09ac8531bb18b1ada8a8027bf7`; historical reported verification: `384` unique tests = `346` non-DB + `38` PostgreSQL across `123` suites, `10` applied migrations).
- **Current Stage:** **STAGE 4B.6A.2 — TECHNICAL DESIGN COMPLETED — WAITING FOR INDEPENDENT REVIEW & PRODUCT OWNER APPROVAL**.
- **Progress Metrics:** Stage 4B: **6 of 9 (~66.7%)** approved & closed; Stage 4B.6A: **1 of 7 (~14.3%)** approved & closed.

---

## 4. Source-of-Truth Review

Reconciled against `docs/PROJECT.md`, `docs/ARCHITECTURE.md`, `docs/DATABASE.md`, `docs/RBAC.md`, `docs/SECURITY.md`, `docs/UI-UX.md`, `docs/RMS-PROJECT-STATUS-AND-ROADMAP-AUDIT.md`, `docs/STAGE-4B.6A.1-PRIVACY-POLICY-MANAGEMENT-AUDIT.md`, and verified source files (`prisma/schema.prisma`, `prisma-unit-of-work.ts`, `advisory-lock.helper.ts`, `public-application.ports.ts`, `env-privacy-policy.provider.ts`, `submit-public-application.use-case.ts`, `prisma-job-application.repository.ts`, `postgres-test-harness.ts`, `apps/api/package.json`).

---

## 5. Previously Approved Product Owner Decisions (`PO-4B.6-01`..`08`)

Preserved in full:
- `PO-4B.6-01`: Centralized `hr-manager` across all departments.
- `PO-4B.6-02`: Assignment-scoped `recruiter` (no department-based recruiter authorization).
- `PO-4B.6-03 / 04`: Internal & external interviewers deferred to Stage 4D (email delivery coordinated with Stage 4F).
- `PO-4B.6-05 / 06`: Dynamic Privacy Policy Management in `Settings > Privacy Policy` (Backend 4B.6A; Admin UI 5A; Public UI 5B).
- `PO-4B.6-07`: Planned initial version `1.0` (identifier only; no invented legal text; no hardcoded active fallback; no auto-activation).
- `PO-4B.6-08`: Identical completed idempotency replays succeed across policy rotations within 48h without mutating consent evidence; missing active policy remains fail-closed.

---

## 6. Twelve Newly Approved Decisions (`PO-4B.6A-01`..`12`)

| ID | Approved Decision | Governing Constraint in This Design |
| --- | --- | --- |
| `PO-4B.6A-01` | Dedicated `apps/api/src/modules/privacy-policy` module | §8–§9 |
| `PO-4B.6A-02` | Manual version entry (`1.0`, `1.1`, `2.0`) with advisory UI suggestion | §12 |
| `PO-4B.6A-03` | Restricted Markdown (raw HTML execution prohibited) | §18–§19 |
| `PO-4B.6A-04` | Audited hard-deletion of unpublished drafts only; published/archived non-deletable | §11, §13, §15 |
| `PO-4B.6A-05` | Direct `ARCHIVED → ACTIVE` prohibited; clone to new draft version instead | §11, §15 |
| `PO-4B.6A-06` | Centralized `hr-manager` manages & publishes via separate permissions; no dual-approval in MVP; no implicit `super-admin` business authority | §29 |
| `PO-4B.6A-07` | Preserve `privacy_policy_version` + `privacy_consent_at` and add relational `privacy_policy_id` FK | §16–§17 |
| `PO-4B.6A-08` | Strategy B transactional locking coordinating publication and new submissions | §23–§27 |
| `PO-4B.6A-09` | Public API exposes active policy only; history is internal-only in MVP | §32–§33 |
| `PO-4B.6A-10` | Database-backed provider replaces env provider; zero env fallback; empty table fails closed | §22, §37 |
| `PO-4B.6A-11` | Automated retention/erasure deferred; preserve consent/policy integrity | §38 |
| `PO-4B.6A-12` | Dedicated `privacy_policies.read_consents` permission; no implicit candidate PII access | §29, §33 |

---

## 7. `AR-01` through `AR-06` Reconciliation Matrix

| Review ID | Original Issue | Design Resolution | Affected Components | Impl. Stage | Required Acceptance Tests | Remaining Limitations |
| --- | --- | --- | --- | --- | --- | --- |
| **AR-01** | Audit executive summary cited Strategy A while detailed analysis & decision register recommended Strategy B. | Standardized exclusively on **Strategy B** throughout this technical design; added explicit superseding clarification to `STAGE-4B.6A.1`. | Design doc, `STAGE-4B.6A.1` addendum, Locking adapter, `SubmitPublicApplicationUseCase` | 4B.6A.2 / 4B.6A.4 / 4B.6A.5 | `CT-06`..`CT-10` (§42) | Historical audit body preserved beneath superseding notice. |
| **AR-02** | Hard-deleting unpublished drafts conflicts with permanent version uniqueness. | **Recommended Rule:** Allow version reuse for *never-published* deleted drafts (standard `UNIQUE (version)`), while **permanently forbidding** reuse of any published (`ACTIVE`/`ARCHIVED`) version (enforced by immutability trigger + `UNIQUE`). Evaluated tombstone/reservation alternatives in §13; flagged as minor PO confirmation (`OD-01`). | `privacy_policies` schema, `DeletePrivacyPolicyDraftUseCase` | 4B.6A.3 / 4B.6A.5 | `DB-13`, `UC-05` | If PO requires permanent reservation even for deleted drafts, switch to soft-deleted `DELETED_DRAFT` status or version-reservation table in 4B.6A.3. |
| **AR-03** | FK on `privacy_policy_id` alone does not guarantee `privacy_policy_version` matches the referenced row. | Added `UNIQUE (id, version)` on `privacy_policies` and composite `FOREIGN KEY (privacy_policy_id, privacy_policy_version) REFERENCES privacy_policies(id, version) ON DELETE RESTRICT ON UPDATE RESTRICT` on `job_applications`, plus `BEFORE INSERT` trigger verifying referenced policy has `status IN ('ACTIVE', 'ARCHIVED')` (rejecting `DRAFT`). | `privacy_policies`, `job_applications`, Prisma migration | 4B.6A.3 / 4B.6A.4 | `DB-08`..`DB-10` | In PostgreSQL `MATCH SIMPLE` FK, if `privacy_policy_id IS NULL` (legacy row), FK is skipped while `privacy_policy_version` remains checked by existing `CHECK` constraint. |
| **AR-04** | Audit overstated locking as having "zero deadlock risk". | Removed absolute claim; performed full lock-graph analysis (§24) across explicit, advisory, and implicit FK locks; defined deterministic global lock order + `SET LOCAL lock_timeout = '5000ms'` + SQLSTATE `40P01` deadlock mapping/handling. | `PrismaUnitOfWork`, `PrismaPrivacyPolicyLockAdapter`, `SubmitPublicApplicationUseCase`, `PublishPrivacyPolicyUseCase` | 4B.6A.4 / 4B.6A.5 | `CT-13`..`CT-17` | Residual low-probability deadlocks from unexpected future cross-table locks remain handled safely via PostgreSQL `40P01` rollback & typed error mapping. |
| **AR-05** | Application IDs and application numbers are linkable to applicants, not anonymous data. | Reclassified `PrivacyPolicyConsentSummary` as **restricted, potentially linkable metadata** (never "anonymous"); enforced `privacy_policies.read_consents`, `Cache-Control: no-store`, bounded pagination (`limit <= 100`, `INT4` offset cap), strict 4-field allowlist, no bulk export, and no PII logging. | `ListPrivacyPolicyConsentsUseCase`, Admin Controller, Audit/Logging | 4B.6A.5 / 4B.6A.6 | `UC-13`, `UC-14`, `HT-12` | Internal users with *separate* `applications.read`/`candidates.read_pii` can still correlate by `applicationId` within their authorized scope (by design). |
| **AR-06** | `job_applications` consent fields lacked DB-level immutability against direct SQL `UPDATE`. | Designed PostgreSQL `BEFORE UPDATE` trigger `trg_protect_job_application_consent_immutability` forbidding any change to `privacy_policy_id`, `privacy_policy_version`, or `privacy_consent_at` (`IS DISTINCT FROM`) while allowing all operational pipeline updates. | `job_applications` migration trigger | 4B.6A.3 / 4B.6A.4 | `DB-11`, `DB-12` | Privileged DB superuser/owner can still disable triggers during an authorized legal/maintenance migration; not a substitute for DB access controls. |

---

## 8. Architecture and Dependency Direction

```mermaid
flowchart LR
  P_Pres["privacy-policy/presentation<br/>(Admin & Public Controllers, Zod DTOs)"] --> P_App["privacy-policy/application<br/>(Use Cases, Repository & Validator Ports)"]
  P_App --> P_Dom["privacy-policy/domain<br/>(PrivacyPolicy Aggregate, PolicyVersion VO)"]
  A_App["application/application<br/>(SubmitPublicApplicationUseCase)"] --> A_Port["application/ports<br/>(IActivePrivacyPolicyProvider)"]
  Infra["infrastructure/<br/>(PrismaPrivacyPolicyRepository,<br/>PrismaActivePrivacyPolicyProvider,<br/>MarkdownPolicyValidator, PrismaUnitOfWork)"] --> P_App
  Infra --> A_Port
  Infra --> P_Dom
```

- **Zero Circular Dependencies:** `application` never imports `privacy-policy` domain/infra; `privacy-policy` never imports `application` use cases; `infrastructure` implements both `IPrivacyPolicyRepository` and `IActivePrivacyPolicyProvider` and binds them in `PersistenceModule`.

---

## 9. Proposed Module Structure

```text
apps/api/src/modules/privacy-policy/
  domain/
    entities/privacy-policy.entity.ts
    value-objects/privacy-policy-version.vo.ts
    enums/privacy-policy-status.enum.ts
    enums/privacy-policy-content-format.enum.ts
    exceptions/privacy-policy.exceptions.ts
    index.ts
  application/
    dtos/privacy-policy.dtos.ts
    ports/privacy-policy.ports.ts
    use-cases/create-privacy-policy-draft.use-case.ts
    use-cases/update-privacy-policy-draft.use-case.ts
    use-cases/delete-privacy-policy-draft.use-case.ts
    use-cases/publish-privacy-policy.use-case.ts
    use-cases/list-privacy-policies.use-case.ts
    use-cases/get-privacy-policy-detail.use-case.ts
    use-cases/list-privacy-policy-consents.use-case.ts
    use-cases/get-active-privacy-policy.use-case.ts
    index.ts
  presentation/
    controllers/privacy-policies.controller.ts
    controllers/public-privacy-policy.controller.ts
    dtos/privacy-policy-http.schemas.ts
    index.ts
  privacy-policy.module.ts
```

**Infrastructure Placement (`apps/api/src/infrastructure/`):**
- `repositories/prisma-privacy-policy.repository.ts`
- `services/prisma-active-privacy-policy.provider.ts`
- `services/markdown-privacy-policy-content.validator.ts`
- `database/advisory-lock.helper.ts` (extended with `PRIVACY_POLICY_STREAM_LOCK_KEYS` + shared/exclusive helpers on `PrismaUnitOfWork`)
- `di/port.tokens.ts` (`PRIVACY_POLICY_REPOSITORY_PORT`, `PRIVACY_POLICY_CONTENT_VALIDATOR_PORT`, updated `ACTIVE_PRIVACY_POLICY_PROVIDER_PORT`)

---

## 10. Domain Aggregate Design (`PrivacyPolicy`)

- **Value Object `PrivacyPolicyVersion`:** Validates canonical numeric major/minor string `^(0|[1-9][0-9]{0,8})\.(0|[1-9][0-9]{0,8})$` (max `20` chars, ASCII digits only, no leading zeros except `0`, no whitespace; rejects `0.0` so minimum valid version is `0.1` or `1.0`). Exposes `major: number`, `minor: number`, `getValue(): string`, and `compare(other)` (numeric tuple comparison, never lexicographical).
- **Enums:**
  - `PrivacyPolicyStatus`: `'DRAFT' | 'ACTIVE' | 'ARCHIVED'`
  - `PrivacyPolicyContentFormat`: `'MARKDOWN'`
- **Aggregate `PrivacyPolicy` (read-only getters, zero public setters):**
  - Properties: `id`, `version: PrivacyPolicyVersion`, `title`, `content`, `contentFormat`, `contentSha256`, `status`, `changeNotes`, `revision`, `createdById`, `updatedById`, `publishedById`, `createdAt`, `updatedAt`, `publishedAt`, `archivedAt`.
  - Factory `PrivacyPolicy.createDraft(params)`: sets `status = 'DRAFT'`, `revision = 1`, `publishedById = null`, `publishedAt = null`, `archivedAt = null`, `updatedById = null`, validates `title` (`1..255` trimmed), `content` (non-empty validated canonical Markdown), `changeNotes` (`null` or trimmed `<= 2000`).
  - Rehydration `PrivacyPolicy.rehydrate(props)`: lossless reconstruction from persistence without mutating persisted fields.
  - Methods:
    - `updateDraft({ version?, title?, content?, contentSha256?, changeNotes?, updatedById, updatedAt })`: throws `PublishedPolicyImmutableException` if `status !== 'DRAFT'`; increments `revision += 1`.
    - `assertDraftDeletable()`: throws `PublishedPolicyImmutableException` if `status !== 'DRAFT'`.
    - `publish({ publishedById, publishedAt })`: throws `InvalidPrivacyPolicyTransitionException` if `status !== 'DRAFT'`; sets `status = 'ACTIVE'`, `publishedById`, `publishedAt`, `updatedAt = publishedAt`.
    - `archive({ archivedAt })`: throws `InvalidPrivacyPolicyTransitionException` if `status !== 'ACTIVE'`; sets `status = 'ARCHIVED'`, `archivedAt`, `updatedAt = archivedAt`.

---

## 11. Lifecycle Transition Matrix

| Current State | Action | Next State | Allowed? | Rules / Exceptions |
| --- | --- | --- | :-: | --- |
| *(none)* | `createDraft` | `DRAFT` | Yes | Multiple simultaneous drafts permitted (avoids blocking HR drafting `2.0` while polishing `1.1`). |
| `DRAFT` | `updateDraft` | `DRAFT` | Yes | Requires matching `expectedRevision`; increments `revision`. |
| `DRAFT` | `deleteDraft` | *(deleted)* | Yes | Audited (`PRIVACY_POLICY_DRAFT_DELETED`). |
| `DRAFT` | `publish` | `ACTIVE` | Yes | Atomically archives prior `ACTIVE` (if any); requires `expectedRevision` & `expectedActivePolicyId`. |
| `ACTIVE` | `archive` *(internal via publish)* | `ARCHIVED` | Yes | Only triggered automatically when publishing a replacement draft. |
| `ACTIVE` | `updateDraft` / `deleteDraft` / manual deactivate | — | **No** | `PublishedPolicyImmutableException` / `InvalidPrivacyPolicyTransitionException`. *(Manual emergency deactivation without replacement is prohibited; see `OD-06`.)* |
| `ARCHIVED` | `updateDraft` / `deleteDraft` / `publish` (reactivate) | — | **No** | `PublishedPolicyImmutableException` / `ArchivedPolicyReactivationForbiddenException` (`PO-4B.6A-05`). |

---

## 12. Version Identifier Contract (`PO-4B.6A-02`)

- **Canonical Format:** `^(0|[1-9][0-9]{0,8})\.(0|[1-9][0-9]{0,8})$`, excluding `0.0`, max length `20` chars (fits `job_applications.privacy_policy_version VARCHAR(20)`). Examples: `1.0`, `1.1`, `1.10`, `2.0`.
- **Normalization & Validation:** Trim input before regex validation (reject leading/trailing whitespace at domain boundary); ASCII digits `0-9` only (rejects Unicode numerals and non-numeric strings); case-insensitive by construction (numeric-only).
- **Advisory Version Suggestion:** Computed read-only in `ListPrivacyPoliciesUseCase` (or helper) as: if no policies exist -> `'1.0'`; else take highest `(major, minor)` across `ACTIVE`/`ARCHIVED` (or all policies) and suggest `${major}.${minor + 1}`. Suggestion is advisory only and never reserves a row.
- **Sorting:** List/history sorted by `published_at DESC NULLS FIRST, created_at DESC, id DESC` (never lexicographical string sort).
- **Draft Version Edit:** Allowed while `status === 'DRAFT'` (subject to `UNIQUE (version)`).

---

## 13. Draft Deletion & Version Reuse Strategy (`AR-02`, `PO-4B.6A-04`)

Evaluated options for version reuse after hard-deleting an unpublished `DRAFT`:
1. **Option 1 (RECOMMENDED — Allow Reuse of Never-Published Deleted Draft Versions):** Standard `UNIQUE (version)` on `privacy_policies`. If HR creates draft `1.1` by mistake and deletes it before publication, `1.1` can be created again cleanly. Any **published** (`ACTIVE`/`ARCHIVED`) row can never be deleted (trigger + FK), so published versions are **permanently unique and never reused**.
2. **Option 2 (Tombstone `DELETED_DRAFT` or Version-Reservation Table):** Permanently burns version numbers like `1.1` if a typo draft is deleted, forcing HR to skip to `1.2` unnecessarily.

**Recommendation:** Adopt **Option 1** (documented as `OD-01` for explicit PO confirmation before 4B.6A.3).

---

## 14. Complete Proposed Database Schema (Documentation Example Only)

```prisma
model PrivacyPolicy {
  id            String    @id @default(dbgenerated("gen_random_uuid()")) @db.Uuid
  version       String    @unique(map: "uq_privacy_policies_version") @db.VarChar(20)
  title         String    @db.VarChar(255)
  content       String    @db.Text
  contentFormat String    @default("MARKDOWN") @map("content_format") @db.VarChar(20)
  contentSha256 String    @map("content_sha256") @db.Char(64)
  status        String    @default("DRAFT") @db.VarChar(20)
  changeNotes   String?   @map("change_notes") @db.Text
  revision      Int       @default(1)
  createdById   String    @map("created_by_id") @db.Uuid
  updatedById   String?   @map("updated_by_id") @db.Uuid
  publishedById String?   @map("published_by_id") @db.Uuid
  createdAt     DateTime  @default(now()) @map("created_at") @db.Timestamptz(6)
  updatedAt     DateTime  @updatedAt @map("updated_at") @db.Timestamptz(6)
  publishedAt   DateTime? @map("published_at") @db.Timestamptz(6)
  archivedAt    DateTime? @map("archived_at") @db.Timestamptz(6)

  createdBy    User             @relation("PrivacyPolicyCreator", fields: [createdById], references: [id], onDelete: Restrict)
  updatedBy    User?            @relation("PrivacyPolicyEditor", fields: [updatedById], references: [id], onDelete: Restrict)
  publishedBy  User?            @relation("PrivacyPolicyPublisher", fields: [publishedById], references: [id], onDelete: Restrict)
  applications JobApplication[] @relation("ApplicationPrivacyPolicy")

  @@unique([id, version], map: "uq_privacy_policies_id_version")
  @@index([status, publishedAt(sort: Desc), createdAt(sort: Desc)], map: "privacy_policies_status_order_idx")
  @@map("privacy_policies")
}
```

*No `effective_at` or `locale` columns are added in MVP (deferred until scheduled publication or multi-locale careers portal is requested).*

---

## 15. Database Constraints & Indexes

```sql
-- Canonical checks on privacy_policies
ALTER TABLE "privacy_policies"
  ADD CONSTRAINT "chk_privacy_policies_version_format"
    CHECK ("version" ~ '^(0|[1-9][0-9]{0,8})\.(0|[1-9][0-9]{0,8})$' AND "version" <> '0.0'),
  ADD CONSTRAINT "chk_privacy_policies_title_non_empty"
    CHECK (length(trim("title")) > 0),
  ADD CONSTRAINT "chk_privacy_policies_content_non_empty"
    CHECK (length(trim("content")) > 0 AND octet_length("content") <= 262144),
  ADD CONSTRAINT "chk_privacy_policies_content_format"
    CHECK ("content_format" IN ('MARKDOWN')),
  ADD CONSTRAINT "chk_privacy_policies_sha256_hex"
    CHECK ("content_sha256" ~ '^[0-9a-f]{64}$'),
  ADD CONSTRAINT "chk_privacy_policies_status"
    CHECK ("status" IN ('DRAFT', 'ACTIVE', 'ARCHIVED')),
  ADD CONSTRAINT "chk_privacy_policies_revision_positive"
    CHECK ("revision" >= 1),
  ADD CONSTRAINT "chk_privacy_policies_lifecycle_timestamps"
    CHECK (
      ("status" = 'DRAFT'    AND "published_at" IS NULL     AND "published_by_id" IS NULL     AND "archived_at" IS NULL) OR
      ("status" = 'ACTIVE'   AND "published_at" IS NOT NULL AND "published_by_id" IS NOT NULL AND "archived_at" IS NULL) OR
      ("status" = 'ARCHIVED' AND "published_at" IS NOT NULL AND "published_by_id" IS NOT NULL AND "archived_at" IS NOT NULL AND "archived_at" >= "published_at")
    );

-- Mandatory single active policy partial unique index
CREATE UNIQUE INDEX "uq_privacy_policies_single_active"
  ON "privacy_policies" ((1))
  WHERE "status" = 'ACTIVE';
```

*Prisma Compatibility:* Manual SQL constraints, partial unique indexes, and triggers are appended to the custom Prisma migration SQL file and verified by preflight assertions in subsequent migrations (identical to Stage 4B.3 `20261203111500_add_idempotency_and_email_outbox/migration.sql`).

---

## 16. Published Policy Immutability (`AR-06` / Defense-in-Depth)

```sql
CREATE OR REPLACE FUNCTION protect_published_privacy_policy()
RETURNS TRIGGER AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status IN ('ACTIVE', 'ARCHIVED') THEN
      RAISE EXCEPTION 'IMMUTABILITY VIOLATION: published or archived privacy_policies row (%) cannot be deleted', OLD.id;
    END IF;
    RETURN OLD;
  END IF;

  IF TG_OP = 'UPDATE' THEN
    IF OLD.status = 'ARCHIVED' THEN
      RAISE EXCEPTION 'IMMUTABILITY VIOLATION: archived privacy_policies row (%) cannot be modified', OLD.id;
    END IF;

    IF OLD.status = 'ACTIVE' THEN
      -- Allow ONLY ACTIVE -> ARCHIVED transition mutating status, archived_at, updated_at
      IF NEW.status <> 'ARCHIVED'
         OR NEW.archived_at IS NULL
         OR NEW.id              IS DISTINCT FROM OLD.id
         OR NEW.version         IS DISTINCT FROM OLD.version
         OR NEW.title           IS DISTINCT FROM OLD.title
         OR NEW.content         IS DISTINCT FROM OLD.content
         OR NEW.content_format  IS DISTINCT FROM OLD.content_format
         OR NEW.content_sha256  IS DISTINCT FROM OLD.content_sha256
         OR NEW.change_notes    IS DISTINCT FROM OLD.change_notes
         OR NEW.revision        IS DISTINCT FROM OLD.revision
         OR NEW.created_by_id   IS DISTINCT FROM OLD.created_by_id
         OR NEW.updated_by_id   IS DISTINCT FROM OLD.updated_by_id
         OR NEW.published_by_id IS DISTINCT FROM OLD.published_by_id
         OR NEW.created_at      IS DISTINCT FROM OLD.created_at
         OR NEW.published_at    IS DISTINCT FROM OLD.published_at
      THEN
        RAISE EXCEPTION 'IMMUTABILITY VIOLATION: active privacy_policies row (%) only permits archival transition', OLD.id;
      END IF;
    END IF;
    RETURN NEW;
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_protect_published_privacy_policy
BEFORE UPDATE OR DELETE ON "privacy_policies"
FOR EACH ROW EXECUTE FUNCTION protect_published_privacy_policy();
```

*Boundary Note:* Triggers enforce integrity for all application and normal SQL roles, but do not prevent a privileged PostgreSQL superuser/table owner from disabling triggers during authorized maintenance.

---

## 17. Consent Reference Integrity (`PO-4B.6A-07`, `AR-03`)

- **Strategy Adopted: Option A — Nullable `privacy_policy_id UUID NULL` on `job_applications` + Composite FK + Published-Only Trigger.**
  - *Why Nullable at DB Level:* Even though `mso_recruitment.public` currently has `0` applications, other staging/pre-prod environments or historical test fixtures may contain env-backed applications without a `privacy_policies` row; never fabricate policy rows to satisfy a `NOT NULL` constraint. After provider cutover in Stage 4B.6A.5, `SubmitPublicApplicationUseCase` and `JobApplication.createPublicSubmission()` enforce non-null `privacyPolicyId` for all new database-backed submissions.
- **Composite FK Ensuring ID/Version Consistency (`AR-03`):**
  ```sql
  ALTER TABLE "job_applications"
    ADD COLUMN "privacy_policy_id" UUID NULL;

  ALTER TABLE "job_applications"
    ADD CONSTRAINT "job_applications_privacy_policy_fkey"
    FOREIGN KEY ("privacy_policy_id", "privacy_policy_version")
    REFERENCES "privacy_policies" ("id", "version")
    ON DELETE RESTRICT
    ON UPDATE RESTRICT;

  CREATE INDEX "job_applications_privacy_policy_id_consent_idx"
    ON "job_applications" ("privacy_policy_id", "privacy_consent_at" DESC, "id" DESC);
  ```
- **Preventing Draft References on Insert:**
  ```sql
  CREATE OR REPLACE FUNCTION enforce_application_policy_published()
  RETURNS TRIGGER AS $$
  DECLARE v_status VARCHAR(20);
  BEGIN
    IF NEW.privacy_policy_id IS NOT NULL THEN
      SELECT status INTO v_status FROM "privacy_policies" WHERE id = NEW.privacy_policy_id;
      IF v_status IS NULL OR v_status = 'DRAFT' THEN
        RAISE EXCEPTION 'CONSENT INTEGRITY VIOLATION: job_applications cannot reference unpublished privacy_policy (%)', NEW.privacy_policy_id;
      END IF;
    END IF;
    RETURN NEW;
  END;
  $$ LANGUAGE plpgsql;
  ```
- **Fingerprint & Response Preserved:** `privacyPolicyId` is NOT added to RFC 8785 request fingerprints or `PublicApplicationResponseDto`.

---

## 18. Consent Evidence Immutability (`AR-06`)

```sql
CREATE OR REPLACE FUNCTION protect_job_application_consent_immutability()
RETURNS TRIGGER AS $$
BEGIN
  IF NEW.privacy_policy_id      IS DISTINCT FROM OLD.privacy_policy_id
     OR NEW.privacy_policy_version IS DISTINCT FROM OLD.privacy_policy_version
     OR NEW.privacy_consent_at     IS DISTINCT FROM OLD.privacy_consent_at
  THEN
    RAISE EXCEPTION 'IMMUTABILITY VIOLATION: job_applications consent evidence (id=%) cannot be modified', OLD.id;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_protect_job_application_consent_immutability
BEFORE UPDATE ON "job_applications"
FOR EACH ROW EXECUTE FUNCTION protect_job_application_consent_immutability();
```

Ordinary operational updates (`status`, `current_stage_changed_at`, `assigned_recruiter_id`, `rejection_reason`, `withdrawn_reason`, `updated_at`) pass with zero overhead. Any exceptional legally mandated correction/erasure requires a formal audited governance migration outside ordinary application paths.

---

## 19. Restricted Markdown Contract (`PO-4B.6A-03`)

- **Allowed Constructs:** Headings (`h2`–`h4`, or `#`–`####`), paragraphs, ordered/unordered lists (max nesting depth `4`), bold (`**`), italic (`*`), blockquotes, horizontal rules, and safe links (`[label](url)` where URL scheme is strictly `https://` or `mailto:`).
- **Strictly Rejected (Fail-Closed `InvalidPrivacyPolicyContentException`, NEVER silently rewritten to alter legal meaning):**
  - Any raw HTML token (`<script>`, `<iframe>`, `<img>`, `<style>`, `<svg>`, `<object>`, `<embed>`, `<a ...>`, inline `on*` attributes).
  - Markdown images (`![alt](url)`) to prevent remote tracking pixels/SSRF/exfiltration.
  - Unsafe or obfuscated link schemes (`javascript:`, `data:`, `vbscript:`, `file:`, control-char/whitespace-obfuscated schemes, protocol-relative `//`).
  - Disallowed control characters (`0x00`–`0x08`, `0x0B`, `0x0C`, `0x0E`–`0x1F`, `0x7F`).
- **Bounds & Normalization:**
  - `title`: trimmed, `1..255` UTF-8 chars.
  - `content`: UTF-8, `\r\n` / `\r` normalized to `\n` before validation & hashing, `1..262,144` bytes (`256 KiB`), max `5,000` AST tokens, max nesting depth `4`.
  - `changeNotes`: optional, trimmed, max `2,000` chars.
- **Rendering Parity:** Both admin preview (Stage 5A) and public careers page (Stage 5B) MUST render from the exact same canonical Markdown with raw HTML disabled and `rel="noopener noreferrer" target="_blank"` on external `https:` links.

---

## 20. Dependency Evaluation

- **Existing Dependencies Audit (`apps/api/package.json`):** Contains `@nestjs/*`, `@prisma/client`, `argon2`, `cookie-parser`, `fast-xml-parser`, `jose`, `yauzl`, `zod`. **No Markdown AST parser is currently installed.**
- **Why Regex-Only Is Insufficient:** Nested/escaped CommonMark link/HTML edge cases (e.g., backslash escapes, reference-style links, HTML entity obfuscation in `javascript:` URLs) cannot be safely validated with regex alone.
- **Proposed Dependency (Pending Registry/Advisory Verification & Explicit PO Approval Before Stage 4B.6A.5):**
  - **Package:** `marked` (Lexer-only mode: `marked.lexer(content)` AST walk — never `marked.parse()` HTML output) **OR** `markdown-it` (token stream with `html: false`, `linkify: false`).
  - **Recommended Candidate:** `marked` (exact pinned version to be verified against npm registry & `pnpm audit` before installation; MIT license, zero runtime transitive dependencies, full Node 24 & TypeScript support).
  - **Status:** **PENDING REGISTRY & ADVISORY VERIFICATION + PO APPROVAL (`OD-04`)** — NOT installed in this stage.

---

## 21. Content Digest Contract

- **Exact Scope:** `content_sha256` is the lowercase hex SHA-256 of the **canonical normalized UTF-8 `content` bytes (`\n` line endings) only** — explicitly documented as a **content body integrity digest** (NOT a signature of title/version and NOT standalone legal non-repudiation).
- **Lifecycle:** Computed on `createDraft` and recomputed on `updateDraft`; verified on `publish` (re-validating Markdown & recomputing digest before activating); immutable once `ACTIVE`/`ARCHIVED`.

---

## 22. Repository Port Contracts (`IPrivacyPolicyRepository`)

```typescript
export interface PrivacyPolicyConsentSummary {
  readonly applicationId: string;
  readonly applicationNumber: string;
  readonly privacyConsentAt: Date;
  readonly privacyPolicyVersion: string;
}

export interface IPrivacyPolicyRepository {
  findById(id: string, tx?: ITransactionContext): Promise<PrivacyPolicy | null>;
  findByIdForUpdate(id: string, tx: ITransactionContext): Promise<PrivacyPolicy | null>;
  findByVersion(version: string, tx?: ITransactionContext): Promise<PrivacyPolicy | null>;
  findActive(tx?: ITransactionContext): Promise<PrivacyPolicy | null>;
  findPaginated(params: ListPrivacyPoliciesFilter): Promise<PaginatedResult<PrivacyPolicySummary>>;
  findHighestVersion(tx?: ITransactionContext): Promise<PrivacyPolicyVersion | null>;
  createDraft(policy: PrivacyPolicy, tx: ITransactionContext): Promise<void>;
  updateDraft(policy: PrivacyPolicy, expectedRevision: number, tx: ITransactionContext): Promise<void>;
  deleteDraft(id: string, expectedRevision: number, tx: ITransactionContext): Promise<void>;
  archiveActive(activeId: string, archivedAt: Date, tx: ITransactionContext): Promise<void>;
  activateDraft(draft: PrivacyPolicy, expectedRevision: number, tx: ITransactionContext): Promise<void>;
  findConsentSummaries(params: ListPrivacyPolicyConsentsFilter): Promise<PaginatedResult<PrivacyPolicyConsentSummary>>;
}
```

- Conditional updates (`WHERE id = $1 AND status = 'DRAFT' AND revision = $2`) throw `PrivacyPolicyRevisionConflictException` (HTTP 409) when `count === 0`.
- `findPaginated` and `findConsentSummaries` enforce deterministic ordering (`publishedAt DESC NULLS FIRST, createdAt DESC, id DESC` and `privacyConsentAt DESC, id DESC`) and `INT4` offset ceiling (`2,147,483,647`).

---

## 23. Asynchronous Active Privacy Policy Provider Contract

Replaces synchronous `IPrivacyPolicyProvider` in Stage 4B.6A.5:

```typescript
export interface ActivePrivacyPolicyRef {
  readonly id: string;
  readonly version: string;
}

export interface IActivePrivacyPolicyProvider {
  /** Unlocked fail-closed availability check (upfront before storage/tx). */
  getActivePolicy(): Promise<ActivePrivacyPolicyRef | null>;

  /**
   * Authoritative transaction-bound lookup for new/reclaimed submissions.
   * Acquires shared policy-stream advisory lock (Strategy B) inside `tx`
   * before reading the currently ACTIVE policy row.
   */
  getActivePolicyForSubmission(
    tx: ITransactionContext,
  ): Promise<ActivePrivacyPolicyRef | null>;
}
```

- Separating `getActivePolicy()` from `getActivePolicyForSubmission(tx: ITransactionContext)` makes it impossible at compile time to accidentally omit `tx` during authoritative submission validation.
- Invalid `tx` throws `InvalidTransactionContextException`; DB failure propagates fail-closed (HTTP 503).

---

## 24. Publication Locking Mechanism (Strategy B — `PO-4B.6A-08`, `AR-01`)

**Why Shared/Exclusive Transaction Advisory Locks Beat Row-Only `FOR SHARE`:**
In PostgreSQL `READ COMMITTED`, `SELECT ... FROM privacy_policies WHERE status = 'ACTIVE' FOR SHARE` waiting on an archiving publication returns **0 rows** after the old row becomes `ARCHIVED` (requiring fragile retry loops) and cannot serialize **concurrent first publications** when `0` rows exist.

**Recommended Strategy B Mechanism:**
- **Dedicated Advisory Lock Namespace:**
  - `PRIVACY_POLICY_STREAM_KEY1 = sha256('rms:privacy-policy:stream:active').readInt32BE(0)`
  - `PRIVACY_POLICY_STREAM_KEY2 = sha256('rms:privacy-policy:stream:v1').readInt32BE(0)`
  - Completely disjoint from `rms:apply:email:*` / `rms:apply:vacancy:*`.
- **New/Reclaimed Submission (`getActivePolicyForSubmission(tx)`):**
  1. `SET LOCAL lock_timeout = '5000ms'` (restored/scoped to tx; prevents unbounded waits).
  2. `SELECT pg_advisory_xact_lock_shared($key1, $key2)` — non-blocking among concurrent submissions; blocks ONLY if a publication holds the exclusive lock.
  3. `SELECT id, version FROM privacy_policies WHERE status = 'ACTIVE' LIMIT 1` — guaranteed fresh snapshot after any waiting publication commits!
- **Policy Publication (`PublishPrivacyPolicyUseCase`):**
  1. `SET LOCAL lock_timeout = '5000ms'`.
  2. `SELECT pg_advisory_xact_lock($key1, $key2)` — waits for in-flight submissions holding shared lock, and serializes concurrent publications (including first publication).
  3. Locks target draft `FOR UPDATE`, archives current `ACTIVE` (if any), activates draft (`status = 'ACTIVE'`), appends transactional audit logs, commits.
- **Safety Net:** `uq_privacy_policies_single_active` partial unique index enforces single-active invariant at DB level even if advisory locks were bypassed.

---

## 25. Global Lock Ordering & Deadlock Analysis (`AR-04`)

| Transaction | Exact Lock Acquisition Order |
| --- | --- |
| **Public Application Submission (New/Reclaimed)** | 1. `idempotency_records` row lock (`claimAtomic`, 5s timeout) -> 2. **Privacy policy stream SHARED advisory lock** (`pg_advisory_xact_lock_shared`, 5s timeout) -> 3. Candidate/vacancy advisory lock (`pg_advisory_xact_lock`) -> 4. `job_vacancies FOR SHARE` -> 5. **Fresh post-lock `clock.now()`** (evaluates vacancy deadline & sets `privacyConsentAt`) -> 6. `candidate_profiles` -> 7. `job_applications` (implicit `FOR KEY SHARE` FK on `privacy_policies`, `job_vacancies`, `candidate_profiles`) -> 8. `candidate_documents`, `application_stage_histories`, `business_audit_logs`, `email_outbox`, `idempotency_records` finalize. |
| **Completed Idempotency Replay** | 1. `idempotency_records` row lock only -> immediate replay return (zero policy/vacancy/application locks). |
| **Vacancy Closing** | 1. `job_vacancies FOR UPDATE` -> 2. `business_audit_logs`. |
| **Privacy Policy Publication** | 1. **Privacy policy stream EXCLUSIVE advisory lock** (`pg_advisory_xact_lock`, 5s timeout) -> 2. Target `privacy_policies` draft `FOR UPDATE` -> 3. Current `ACTIVE` `privacy_policies` row `UPDATE` (only `status`, `archived_at`, `updated_at` — **non-key columns**, so PostgreSQL acquires `FOR NO KEY UPDATE`, which does **NOT** conflict with `FOR KEY SHARE` from `job_applications` FK!) -> 4. Target draft `UPDATE` to `ACTIVE` -> 5. `business_audit_logs`. |
| **Draft Edit / Delete** | 1. Target `privacy_policies` draft `FOR UPDATE` (only `status = 'DRAFT'`) -> 2. `business_audit_logs`. |

**Critical Clock Invariant:** Because step 2 (policy shared lock) occurs **before** step 5 (`clock.now()`), if a submission waits on a concurrent publication and the vacancy deadline expires during that wait, step 5 evaluates the **fresh post-lock server clock** and rejects the expired vacancy (`VacancyNotOpenForApplicationException`).

**Residual Deadlock Analysis (`AR-04`):** Publication touches *only* `privacy_policies` and `business_audit_logs` (never `idempotency_records`, `job_vacancies`, or `candidate_profiles`), and archiving an `ACTIVE` policy mutates only non-key columns (`FOR NO KEY UPDATE`), avoiding FK key-share conflicts. Nevertheless, absolute zero deadlock risk is **not** claimed: unexpected future cross-table triggers/locks or PostgreSQL `40P01` deadlocks are bounded by `lock_timeout = 5000ms` and mapped cleanly to `DatabaseLockTimeoutException` / `DatabaseDeadlockException` (HTTP 503/409) with full transaction rollback.

```mermaid
sequenceDiagram
  participant Sub as Submission Tx (Conn A)
  participant Pub as Publish Tx (Conn B)
  participant PG as PostgreSQL
  Sub->>PG: 1. claimAtomic(idempotency)
  Sub->>PG: 2. pg_advisory_xact_lock_shared(policy_stream)
  Sub->>PG: 3. SELECT ACTIVE policy -> 1.0 (matches)
  Pub->>PG: pg_advisory_xact_lock(policy_stream) [BLOCKS on Conn A]
  Sub->>PG: 4. candidate lock -> vacancy FOR SHARE -> fresh clock -> INSERT app(policy=1.0) -> COMMIT
  PG-->>Pub: Exclusive policy lock granted
  Pub->>PG: Archive 1.0 -> Activate 1.1 -> Audit -> COMMIT
```

---

## 26. Publication Transaction Pseudocode

```text
PublishPrivacyPolicyUseCase.execute({ actor, policyId, expectedRevision, expectedActivePolicyId, ipAddress, userAgent }):
  1. Require actor.effectivePermissions includes 'privacy_policies.publish' (else 403).
  2. Validate UUID policyId, safe integer expectedRevision >= 1, optional UUID/null expectedActivePolicyId.
  3. unitOfWork.execute(async (tx) => {
       a. Acquire exclusive policy-stream advisory lock (5s lock_timeout).
       b. draft = await repo.findByIdForUpdate(policyId, tx); if (!draft) throw EntityNotFoundException.
       c. If (draft.status !== 'DRAFT') throw InvalidPrivacyPolicyTransitionException.
       d. If (draft.revision !== expectedRevision) throw PrivacyPolicyRevisionConflictException.
       e. currentActive = await repo.findActive(tx).
       f. If (expectedActivePolicyId !== undefined && (currentActive?.id ?? null) !== expectedActivePolicyId)
            throw StaleActivePrivacyPolicyException (HTTP 409 — requires HR reconfirmation).
       g. Re-validate draft.content via Markdown validator & verify sha256 === draft.contentSha256.
       h. now = clock.now().
       i. If (currentActive):
            currentActive.archive({ archivedAt: now });
            await repo.archiveActive(currentActive.id, now, tx);
            await auditRepo.append(PRIVACY_POLICY_ARCHIVED, tx);
       j. draft.publish({ publishedById: actor.userId, publishedAt: now });
       k. await repo.activateDraft(draft, expectedRevision, tx);
       l. await auditRepo.append(PRIVACY_POLICY_PUBLISHED, tx);
       m. return toPrivacyPolicyDetailDto(draft);
     })
```

*Atomicity:* Archival of `currentActive` and activation of `draft` commit in one transaction; external readers never observe a zero-active-policy gap, and any failure (including audit failure) rolls back cleanly preserving `currentActive`.

---

## 27. Public Application Integration Pseudocode

Changes to `SubmitPublicApplicationUseCase`:
1. Upfront (before storage): `const available = await this.deps.activePrivacyPolicyProvider.getActivePolicy(); if (!available) throw new InactivePrivacyPolicyException();` (fail-closed; no version equality check upfront).
2. Inside `unitOfWork.execute(tx)` after `idempotencyRepo.claimAtomic()`:
   - If `!claim.isNewClaim && COMPLETED` -> return validated replay immediately (zero policy lock, zero consent mutation).
   - If `claim.isNewClaim`:
     - `const activePolicy = await this.deps.activePrivacyPolicyProvider.getActivePolicyForSubmission(tx);` (acquires shared policy-stream lock + reads `ACTIVE` row).
     - If `!activePolicy || privacyPolicyVersion !== activePolicy.version` -> `throw new InactivePrivacyPolicyException()`.
     - Proceed to candidate/vacancy advisory lock -> vacancy `FOR SHARE` -> fresh `now = clock.now()` -> `JobApplication.createPublicSubmission({ ..., privacyPolicyId: activePolicy.id, privacyPolicyVersion: activePolicy.version, privacyConsentAt: now })` -> persist `job_applications` (with `privacy_policy_id`) -> document -> history -> audit (include `privacyPolicyId` & `privacyPolicyVersion`) -> outbox -> finalize idempotency.

---

## 28. Idempotency Compatibility Matrix (`PO-4B.6-08`)

All 12 scenarios preserved without changing RFC 8785 fingerprints, 48-hour retention, `MSO-YYMMDD-XXXXX` format, or minimal `PublicApplicationResponseDto`:
- New submission with active policy -> `201 Created` (`privacy_policy_id` + `privacy_policy_version` persisted).
- Identical completed replay (same active OR after `1.0 → 1.1` rotation) -> `201 Replay` (original response, zero DB writes, original consent untouched).
- Same key + changed `privacyPolicyVersion` or changed CV bytes -> `409 IdempotencyPayloadConflictException`.
- New key, expired key, or reclaimed claim with outdated `1.0` -> `400/409 InactivePrivacyPolicyException`.
- Empty `privacy_policies` table or DB lookup failure -> Fail-closed (`InactivePrivacyPolicyException` / `503`).
- Corrupted stored replay response -> `CorruptedIdempotencyResponseException`.
- Failed publication -> Previous active policy remains authoritative.

---

## 29. Administrative Use Case Contracts

| Use Case | Permission | Tx / Concurrency | Audit Event |
| --- | --- | --- | --- |
| `CreatePrivacyPolicyDraftUseCase` | `privacy_policies.manage` | Single tx; unique `version`; Markdown validation | `PRIVACY_POLICY_DRAFT_CREATED` |
| `UpdatePrivacyPolicyDraftUseCase` | `privacy_policies.manage` | Single tx; `DRAFT` only; `expectedRevision` check | `PRIVACY_POLICY_DRAFT_UPDATED` |
| `DeletePrivacyPolicyDraftUseCase` | `privacy_policies.manage` | Single tx; `DRAFT` only; `expectedRevision` check | `PRIVACY_POLICY_DRAFT_DELETED` |
| `PublishPrivacyPolicyUseCase` | `privacy_policies.publish` | Single tx; exclusive policy lock + `expectedRevision` + `expectedActivePolicyId` | `PRIVACY_POLICY_PUBLISHED` (+ `PRIVACY_POLICY_ARCHIVED`) |
| `ListPrivacyPoliciesUseCase` | `privacy_policies.read` | Read-only; paginated (`limit 1..100`, `INT4` offset cap) + `suggestedNextVersion` | None |
| `GetPrivacyPolicyDetailUseCase` | `privacy_policies.read` | Read-only; serves both detail view and authorized draft preview (no redundant preview endpoint needed) | None |
| `ListPrivacyPolicyConsentsUseCase` | `privacy_policies.read_consents` | Read-only; paginated (`limit 1..100`, `INT4` offset cap); restricted 4-field projection | Optional (`OD-05`) |
| `GetActivePrivacyPolicyUseCase` | Public (`@Public()`) | Read-only; active policy only; returns `null`/404 when empty | None |

---

## 30. RBAC Permission Matrix (`PO-4B.6A-06`, `PO-4B.6A-12`)

Canonical keys conforming to `chk_permissions_key_canonical` (`resource.action`):

| Canonical Key | `super-admin` | `hr-manager` | `recruiter` | `interviewer` | `management` |
| --- | :-: | :-: | :-: | :-: | :-: |
| `privacy_policies.read` | ✅ | ✅ | ❌ | ❌ | ✅ |
| `privacy_policies.manage` | ❌ | ✅ | ❌ | ❌ | ❌ |
| `privacy_policies.publish` | ❌ | ✅ | ❌ | ❌ | ❌ |
| `privacy_policies.read_consents` | ❌ | ✅ | ❌ | ❌ | ❌ |

- Enforced strictly by effective permissions (`PermissionsGuard`), never by role slug alone; multi-role users receive the union of active role permissions.
- `super-admin` receives read-only visibility without implicit business publication authority or candidate PII access.
- **Seed Coordination Note:** `permissions` and `menus` tables are currently empty in `mso_recruitment.public`; seeding these 4 permissions and menu entry coordinates with Stage 3C.5 (no seeds modified in Stage 4B.6A.2).

---

## 31. Menu & Navigation Design

- **Parent Menu:** `Settings` (`/settings`)
- **Child Menu:** `Privacy Policy` (`key: 'settings.privacy_policy'`, `route: '/settings/privacy-policy'`, `requiredPermission: 'privacy_policies.read'`)
- Menu visibility controls UI navigation only; backend guards enforce all permissions on every endpoint.

---

## 32. Administrative HTTP API Contracts

All routes require `AccessTokenAuthGuard`, `PermissionsGuard`, `CsrfOriginGuard` (on `POST`/`PATCH`/`DELETE`), strict Zod schemas (`.strict()` rejecting unknown keys), max JSON body `512 KiB`, and `Cache-Control: no-store`:

- `GET /api/v1/privacy-policies?status=&page=1&limit=20` (`privacy_policies.read`) -> `200` `{ items, totalCount, page, limit, suggestedNextVersion }`
- `GET /api/v1/privacy-policies/:id` (`privacy_policies.read`) -> `200` `PrivacyPolicyDetailDto` (reused for preview)
- `POST /api/v1/privacy-policies` (`privacy_policies.manage`) -> `201` `{ version, title, content, changeNotes? }`
- `PATCH /api/v1/privacy-policies/:id` (`privacy_policies.manage`) -> `200` `{ expectedRevision, version?, title?, content?, changeNotes? }`
- `DELETE /api/v1/privacy-policies/:id` (`privacy_policies.manage`) -> `204` (with `expectedRevision` query/body)
- `POST /api/v1/privacy-policies/:id/publish` (`privacy_policies.publish`) -> `200` `{ expectedRevision, expectedActivePolicyId }`
- `GET /api/v1/privacy-policies/:id/consents?page=1&limit=20` (`privacy_policies.read_consents`) -> `200` `{ items: PrivacyPolicyConsentSummary[], totalCount, page, limit }`

---

## 33. Public Active Policy API Contract (`PO-4B.6A-09`)

- **Route:** `GET /api/v1/public/privacy-policy` (`@Public()`, rate-limited).
- **Exact Response Allowlist (`200 OK`):** `{ version, title, content, contentFormat, publishedAt }`. Never exposes internal UUID `id`, drafts, archived policies, `createdById`/`publishedById`, `changeNotes`, `revision`, or audit metadata.
- **Error Responses:**
  - No active policy -> `404 Not Found` (`PRIVACY_POLICY_NOT_AVAILABLE`).
  - Database unavailable -> `503 Service Unavailable` (never serve stale fallback).
  - Integrity/corrupted active policy -> `500 Internal Server Error` (sanitized).
- **Recommended Cache Policy (`OD-03`):** **`Cache-Control: no-cache` + strong `ETag`** computed over the exact serialized public response (`sha256(JSON.stringify({ version, title, content, contentFormat, publishedAt }))`). Unlike a 60-second `max-age`, `no-cache` guarantees immediate legal notice freshness after HR publishes `1.1` while still saving bandwidth via `304 Not Modified` on low-traffic careers pages.
- **Historical Policy Copy Requests (`PO-4B.6A-09`):** Applicants requesting a copy of a previously accepted historical policy contact the company privacy contact; authorized HR retrieves the immutable archived policy via `GET /api/v1/privacy-policies/:id`.

---

## 34. Consent Metadata API Contract (`PO-4B.6A-12`, `AR-05`)

- **Classification:** **Restricted, potentially linkable metadata** (NOT anonymous data).
- **Projection Allowlist:** `{ applicationId, applicationNumber, privacyConsentAt, privacyPolicyVersion }`.
- **Prohibited Fields:** Candidate name, email, phone, address, DOB, CV metadata, storage key, cover letter, interview/evaluation data.
- **Protections:** Requires `privacy_policies.read_consents`, `Cache-Control: no-store`, `limit` `1..100`, `INT4` offset cap, no bulk export, no logging of response bodies.

---

## 35. Audit Event Contracts

Persisted via `IBusinessAuditLogRepository` (`business_audit_logs`, `resourceType: 'PrivacyPolicy'`):
- `PRIVACY_POLICY_DRAFT_CREATED`, `PRIVACY_POLICY_DRAFT_UPDATED`, `PRIVACY_POLICY_DRAFT_DELETED`, `PRIVACY_POLICY_PUBLISHED`, `PRIVACY_POLICY_ARCHIVED`.
- `payloadBefore` / `payloadAfter` include only minimal metadata (`policyId`, `version`, `status`, `revision`, `contentSha256`, `supersededPolicyId`, `supersededVersion`) — **never** full Markdown body text or candidate PII.
- All mutations and their audit events execute in the same `UnitOfWork` transaction (audit failure rolls back mutation).
- Optional read audit `PRIVACY_POLICY_CONSENTS_VIEWED` flagged in `OD-05`.

---

## 36. Error & Conflict Mapping

| Condition | Domain/App Exception | HTTP Status | Error Code |
| --- | --- | :-: | --- |
| Policy not found | `EntityNotFoundException` | 404 | `ENTITY_NOT_FOUND` |
| No active policy (public) | `ActivePrivacyPolicyNotFoundException` | 404 | `PRIVACY_POLICY_NOT_AVAILABLE` |
| No active / outdated policy (apply) | `InactivePrivacyPolicyException` | 400 | `INACTIVE_PRIVACY_POLICY` |
| Invalid version / Markdown / input | `InvalidPrivacyPolicyInputException` / `InvalidPrivacyPolicyContentException` | 400 | `INVALID_PRIVACY_POLICY_INPUT` / `INVALID_PRIVACY_POLICY_CONTENT` |
| Duplicate version | `DuplicateResourceException` | 409 | `DUPLICATE_PRIVACY_POLICY_VERSION` |
| Stale draft revision / active policy | `PrivacyPolicyRevisionConflictException` / `StaleActivePrivacyPolicyException` | 409 | `PRIVACY_POLICY_REVISION_CONFLICT` / `STALE_ACTIVE_PRIVACY_POLICY` |
| Edit/delete published or reactivate archived | `PublishedPolicyImmutableException` / `ArchivedPolicyReactivationForbiddenException` | 409 | `PUBLISHED_POLICY_IMMUTABLE` / `INVALID_PRIVACY_POLICY_TRANSITION` |
| Missing permission | `PermissionDeniedException` | 403 | `PERMISSION_DENIED` |
| Lock timeout / Deadlock / DB unavailable | `DatabaseLockTimeoutException` / `DatabaseDeadlockException` / `DatabaseUnavailableException` | 503 / 409 | `DATABASE_LOCK_TIMEOUT` / `DATABASE_DEADLOCK` / `SERVICE_UNAVAILABLE` |

---

## 37. Migration Design & Execution Plan

- **Proposed Migration Name:** `202612XX_add_privacy_policies_and_consent_fk` (single atomic additive migration in Stage 4B.6A.3; actual deployment to `mso_recruitment.public` requires separate explicit approval).
- **Preflight Checks (in migration SQL):** Verify `job_applications` exists, `trg_protect_stage_histories_immutability` exists, and no existing `privacy_policies` table collides.
- **DDL Order:** (1) Create `privacy_policies` table + `CHECK` constraints + `UNIQUE (version)` + `UNIQUE (id, version)` + `uq_privacy_policies_single_active` + listing index -> (2) Create `trg_protect_published_privacy_policy` -> (3) Add `job_applications.privacy_policy_id UUID NULL` + composite FK `job_applications_privacy_policy_fkey` + consent lookup index -> (4) Create `enforce_application_policy_published` and `trg_protect_job_application_consent_immutability` triggers.
- **Data Rule:** Table starts empty (`0` rows); zero fabricated historical rows; zero auto-activated version `1.0`.

---

## 38. Environment Provider Transition Plan (`PO-4B.6A-10`)

1. **Stage 4B.6A.3:** Define async `IActivePrivacyPolicyProvider` port alongside existing code (or keep existing `IPrivacyPolicyProvider` untouched until 4B.6A.5).
2. **Stage 4B.6A.4:** Implement `PrismaActivePrivacyPolicyProvider` & `PrismaPrivacyPolicyRepository`.
3. **Stage 4B.6A.5:** Cut over `SubmitPublicApplicationUseCase` and `PersistenceModule` DI binding from `EnvPrivacyPolicyProvider` to `PrismaActivePrivacyPolicyProvider`, update Stage 4B.6 tests to seed an active policy in disposable schemas, remove production `PRIVACY_POLICY_VERSION` env fallback, and document removal in `.env.example`.
4. **Failure/Rollback:** Never fall back to env vars on DB errors or empty tables.

---

## 39. Legal Governance Prerequisites

Preserves `PO-4B.6-07` and Indonesian Law No. 27 of 2022 (UU PDP) boundaries: planned initial version `1.0` is an identifier only. Before production activation, company Legal/HR must supply: Data Controller legal identity, DPO/privacy contact, processing purposes & lawful bases (acknowledging consent is not the sole lawful basis), personal data categories, internal/external recipients (including future Stage 4D external interviewers), retention schedule, data subject rights workflow, cross-border transfer disclosures (if any), and formal publication sign-off.

---

## 40. Future Dashboard Requirements (Stage 5A — No Implementation)

Menu `Settings > Privacy Policy` (`/settings/privacy-policy`): active policy summary or empty-state warning, version list with status badges, permission-gated actions, HR-friendly Markdown toolbar + live safe preview (library selection deferred to Stage 5A), advisory next-version suggestion, optimistic revision conflict banner, explicit publish confirmation modal (showing version, immutability warning, and prior-active archival warning), audited draft deletion confirmation, read-only archived viewer, and restricted consent summary table.

---

## 41. Future Careers Integration Requirements (Stage 5B — No Implementation)

Public form fetches `GET /api/v1/public/privacy-policy`, renders Markdown safely, shows unchecked-by-default mandatory consent checkbox carrying the fetched `version`, and submits that exact `version`. On `INACTIVE_PRIVACY_POLICY` (policy rotated while form was open): display updated policy, reset consent checkbox to unchecked, require explicit renewed consent, and generate a **new** `Idempotency-Key` (because changing `privacyPolicyVersion` changes the canonical fingerprint; reusing the old key after a completed submission yields 409 conflict).

---

## 42. Comprehensive Acceptance Test Matrix

| Group | Test IDs | Coverage Highlights | Target Stage |
| --- | --- | --- | --- |
| **Domain (`DM-01`..`DM-10`)** | `DM-01`..`DM-10` | Valid draft creation, invalid version (`0.0`, `01.0`, `v1`, `>20`, Unicode), invalid title/content, draft edit & revision increment, invalid transitions, archived reactivation rejection, published immutability, draft deletion rules | 4B.6A.3 |
| **Database (`DB-01`..`DB-13`)** | `DB-01`..`DB-13` | Unique version, `uq_privacy_policies_single_active`, status & timestamp CHECKs, trigger blocking published `UPDATE`/`DELETE` & archived `UPDATE`, composite FK ID/version mismatch rejection, unknown ID rejection, draft-reference trigger rejection, consent immutability trigger rejection, ordinary pipeline update compatibility, deleted-draft version reuse | 4B.6A.3 / 4B.6A.4 |
| **Use Cases (`UC-01`..`UC-14`)** | `UC-01`..`UC-14` | Permission checks, create/edit/stale-revision/delete+audit, initial & replacement publish, publish+archive transactional audit & rollback, detail/preview, history, restricted consent projection, zero candidate PII bypass | 4B.6A.5 |
| **Provider Integration (`PI-01`..`PI-10`)** | `PI-01`..`PI-10` | Empty table fail-closed, valid active policy, DB error fail-closed, invalid `tx` rejection, locked submission resolution, zero env fallback, new app `privacy_policy_id` persistence, outdated policy rejection, `PO-4B.6-08` replay across rotation, original consent preservation | 4B.6A.5 |
| **Content Security (`CS-01`..`CS-12`)** | `CS-01`..`CS-12` | Raw HTML, `<script>`, `on*` handlers, `javascript:`/`data:`/`vbscript:` URLs, obfuscated links, Markdown images, embedded objects, >256 KiB rejection, >4 nesting rejection, malformed Markdown, Unicode/control chars, preview/public parity | 4B.6A.5 / 4B.6A.6 |
| **HTTP (`HT-01`..`HT-12`)** | `HT-01`..`HT-12` | Auth, RBAC, CSRF, strict Zod validation, pagination/`INT4` bounds, public active policy response, 404 when empty, draft/archived non-exposure, safe error mapping, `no-cache`+`ETag` & `no-store` headers, consent metadata protection | 4B.6A.6 / 4B.6A.7 |

*Regression Baseline:* Preserve all `384` existing API automated tests.

---

## 43. Mandatory PostgreSQL Concurrency Test Design (`CT-01`..`CT-18`)

All 18 real PostgreSQL concurrency tests (`Stage 4B.6A.4` / `4B.6A.5` / `4B.6A.7`) MUST use deterministic `createDeferred()` barriers and verify **exact expected blocking and waiting backend PIDs** (`SELECT pg_backend_pid()` on each connection + `pg_blocking_pids(waitingPid)` containing `blockingPid`):
1. `CT-01` Concurrent first publication (0 active rows) -> serialized; 1 active.
2. `CT-02` Concurrent publication of two different drafts -> serialized; second fails `StaleActivePrivacyPolicyException` (with `expectedActivePolicyId`).
3. `CT-03` Concurrent publication of same draft -> 1 succeeds, 1 fails conflict.
4. `CT-04` Publication vs draft edit -> serialized; losing op fails revision/status conflict.
5. `CT-05` Publication vs draft delete -> serialized; no partial state.
6. `CT-06` Submission acquires shared policy lock first -> publication blocks (`pg_blocking_pids` proves `subPid` blocks `pubPid`), submission commits `1.0`, then publication commits `1.1`.
7. `CT-07` Publication acquires exclusive policy lock first -> submission blocks (`pg_blocking_pids` proves `pubPid` blocks `subPid`), publication commits `1.1`, submission wakes up and rejects outdated `1.0`.
8. `CT-08` Submission waiting while old `1.0` is archived -> wakes up after exclusive lock release and cleanly observes `1.1` (no `READ COMMITTED` empty-row glitch).
9. `CT-09` Publication rolls back while submission waits -> submission wakes up, sees `1.0` still active, and succeeds.
10. `CT-10` Multiple simultaneous submissions -> zero mutual blocking on shared policy lock.
11. `CT-11` Completed idempotency replay during active publication -> completes without blocking on policy lock.
12. `CT-12` Expired idempotency claim during publication -> waits for policy lock and validates against active version.
13. `CT-13` / `CT-14` Submission & publication 5-second `lock_timeout` -> typed timeout exception without leaking `lock_timeout` to pooled connections.
14. `CT-15` Deadlock recovery (`40P01`) -> clean rollback & typed error.
15. `CT-16` Vacancy deadline passes during policy lock wait -> fresh post-lock clock rejects expired vacancy.
16. `CT-17` Vacancy closing concurrent with policy-locked submission -> respects lock order without deadlock.
17. `CT-18` Audit persistence failure during publication -> rolls back both archival and activation.
18. *(Stage 4B.6 follow-up observation):* Add injected unrelated PostgreSQL `P2002` unique violation non-retry test in Stage 4B.6A.7.

---

## 44. Database Safety & Test Isolation

- `mso_recruitment.public` remains strictly read-only (`20` tables, `roles = 5`, remaining 19 tables = `0`, `10` applied migrations).
- Extend `apps/api/test/integration/postgres-test-harness.ts` allowlist (`lines 464, 511`) in Stage 4B.6A.3 to add `stage4b6a_it` and `stage4b6a_e2e` disposable schema prefixes with full ownership tracking, full migration replay, and guaranteed teardown.

---

## 45. Security Prerequisites & Backlog

Preserves `docs/SECURITY.md` Sections 15–16 (historical baseline: `41` workspace / `29` production advisories; `1 critical`, `13 high`, `13 moderate`, `2 low`):
- **Stage 4B.7 Gate (Unresolved):** `multer@2.0.2` (`>=2.5.0` or approved alternative) MUST be remediated before any multipart upload endpoint. Does not block Stage 4B.6A (no multipart endpoints).
- **Pre-Production HTTP Runtime Gates (Unresolved):** `body-parser@1.20.4`, `qs@6.14.3`, `@nestjs/core@10.4.22`, `zod@3.25.76` (in `packages/api-contracts`), `cross-spawn@7.0.6`. The system is **not production-ready** until these gates are remediated.

---

## 46. Exact Implementation Roadmap (Stages `4B.6A.3`..`4B.6A.7`)

| Substage | Exact Expected Files | Prerequisites | Exit / Stop Condition |
| --- | --- | --- | --- |
| **4B.6A.3** Domain, Ports & Migration | `modules/privacy-policy/domain/**`, `application/ports/privacy-policy.ports.ts`, `prisma/schema.prisma`, `prisma/migrations/202612XX_add_privacy_policies_and_consent_fk/migration.sql`, `postgres-test-harness.ts` (prefixes), domain & disposable-schema migration tests | PO approval of 4B.6A.2 + `OD-01`..`OD-05` | Domain & disposable migration tests pass; dev DB untouched until separate migration approval |
| **4B.6A.4** Persistence Adapters | `prisma-privacy-policy.repository.ts`, `prisma-active-privacy-policy.provider.ts`, `advisory-lock.helper.ts` + `prisma-unit-of-work.ts` shared/exclusive helpers, `port.tokens.ts`, `persistence.module.ts`, PG adapter tests (`DB-01`..`DB-13`, `CT-01`..`CT-05`) | 4B.6A.3 closed | All repository, trigger, and lock tests pass on disposable PG schemas |
| **4B.6A.5** Use Cases & Provider Cutover | 8 use cases + DTOs in `modules/privacy-policy/application/`, `markdown-privacy-policy-content.validator.ts`, updated `submit-public-application.use-case.ts` & `job-application.entity.ts` & `prisma-job-application.repository.ts`, unit + PG integration tests (`UC-01`..`UC-14`, `PI-01`..`PI-10`, `CS-01`..`CS-12`, `CT-06`..`CT-18`) | 4B.6A.4 closed + PO approval of Markdown lexer dependency (`OD-04`) | Content validation enforced in use cases; env fallback removed; 384+ regression green |
| **4B.6A.6** HTTP API, RBAC & Audit | `privacy-policies.controller.ts`, `public-privacy-policy.controller.ts`, `privacy-policy-http.schemas.ts`, `privacy-policy.module.ts`, `global-exception.filter.ts` mappings, HTTP unit tests (`HT-01`..`HT-12`) | 4B.6A.5 closed | Admin + public HTTP unit tests pass; `no-store` & `no-cache`+`ETag` verified |
| **4B.6A.7** PostgreSQL Integration & HTTP E2E | `test/e2e/privacy-policy-postgresql.e2e.test.ts`, full parallel PG + non-DB regression + DB preservation verification | 4B.6A.6 closed | Full E2E + concurrency + 384+ regression green; zero dev DB mutations |

---

## 47. Outstanding Decisions & Blockers (`OD-01`..`OD-06`)

| ID | Category | Item | Options & Recommendation | Blocks 4B.6A.3? |
| --- | --- | --- | --- | :-: |
| **OD-01** | PO Confirmation (`AR-02`) | Deleted unpublished draft version reuse | **(Recommended)** Allow reusing versions of *never-published* deleted drafts (`UNIQUE (version)`); published versions are permanently non-reusable. Alternative: permanent reservation table. | **Yes (blocks 4B.6A.3 schema)** |
| **OD-02** | Technical Choice | Publication optimistic preconditions (`expectedRevision` + `expectedActivePolicyId`) | **(Recommended)** Require both so HR never accidentally publishes an edited draft or silently supersedes a concurrently published policy. | No (recommended default) |
| **OD-03** | Technical Choice | Public endpoint cache policy | **(Recommended)** `Cache-Control: no-cache` + strong `ETag` (zero stale legal window). Alternative: `max-age=60`. | No (recommended default) |
| **OD-04** | Dependency Approval | Markdown AST lexer package (`marked` lexer-only or `markdown-it`) | **(Recommended)** Approve adding `marked` (pinned version after npm/advisory check) prior to Stage 4B.6A.5 for safe parser-based Markdown validation. | **Blocks 4B.6A.5** (not 4B.6A.3) |
| **OD-05** | PO Confirmation | Audit logging on `GET /privacy-policies/:id/consents` reads | **(Recommended)** Emit `PRIVACY_POLICY_CONSENTS_VIEWED` audit event on consent metadata list queries for full UU PDP access traceability. | No (blocks 4B.6A.5) |
| **OD-06** | Legal / Governance | Emergency active-policy deactivation without replacement & legal version `1.0` text | **(Recommended)** Keep manual deactivation without replacement prohibited in MVP; legal copy & retention schedule remain pre-production gate (`PO-4B.6-07`). | No (pre-production gate) |

---

## 48. Risks and Limitations

1. **Pending Markdown Dependency Approval (`OD-04`):** External npm registry & advisory verification must be executed before installing any Markdown parser in Stage 4B.6A.5.
2. **Unseeded `permissions` / `menus` Tables:** Dev DB seeding awaits Stage 3C.5; E2E tests will seed permissions in disposable schemas.
3. **Pending Legal Policy Text (`PO-4B.6-07`):** Public submissions remain fail-closed until company Legal/HR publishes version `1.0`.
4. **Pre-Existing Security Debt:** Stage 4B.7 Multer gate (`>=2.5.0`) and P1/P2 HTTP advisories remain unresolved.

---

## 49. Files Created or Modified

- Created: `docs/STAGE-4B.6A.2-PRIVACY-POLICY-MANAGEMENT-TECHNICAL-DESIGN.md` (this 50-section technical design).
- Modified (living documentation reconciliation): `docs/PROJECT.md`, `docs/ARCHITECTURE.md`, `docs/DATABASE.md`, `docs/RBAC.md`, `docs/SECURITY.md`, `docs/UI-UX.md`, `docs/RMS-PROJECT-STATUS-AND-ROADMAP-AUDIT.md`, and superseding AR-01 notice in `docs/STAGE-4B.6A.1-PRIVACY-POLICY-MANAGEMENT-AUDIT.md`.

*Zero production code, Prisma schema, migration, test, dependency, or database changes were performed.*

---

## 50. Final Technical Design Recommendation

This technical design resolves all six independent review observations (`AR-01` through `AR-06`), satisfies all twelve approved Product Owner decisions (`PO-4B.6A-01` through `PO-4B.6A-12`) and all eight Stage 4B.6 decisions (`PO-4B.6-01` through `PO-4B.6-08`), and provides an exact, implementation-ready contract for Stages `4B.6A.3` through `4B.6A.7`.

**Current Stage Status:** **STAGE 4B.6A.2 — TECHNICAL DESIGN COMPLETED — WAITING FOR INDEPENDENT REVIEW & PRODUCT OWNER APPROVAL**

Recommended next step: Conduct independent review of this technical design, confirm `OD-01` (deleted draft version reuse) and `OD-04` (Markdown lexer dependency authorization ahead of 4B.6A.5), and approve progression to **Stage 4B.6A.3 (Domain, Ports & Database Migration)**.
