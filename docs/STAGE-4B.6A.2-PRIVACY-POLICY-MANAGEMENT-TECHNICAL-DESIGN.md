# RMS — Stage 4B.6A.2 Privacy Policy Management Technical Design

> [!NOTE]
> **Closure & Implementation Note (5 December 2026):**
> Stage 4B.6A.2 was **APPROVED & CLOSED WITH MANDATORY IMPLEMENTATION CONDITIONS** (`eeea2b30dddbf7f188e32b5a4c430e18beb859bc`; carrying forward `TD-07`, `TD-08`, and `TD-09`). Stage 4B.6A.3 (Domain, Ports & Phase A Migration) has been implemented and verified in disposable PostgreSQL schemas (`docs/STAGE-4B.6A.3-IMPLEMENTATION-REPORT.md`), pending independent review and primary database migration approval.

**Date:** 5 December 2026 (Review Fix Revision — Resolving `TD-01` through `TD-06` & Incorporating Approved `OD-01` through `OD-06`)
**Project:** Recruitment Management System (RMS)
**Repository:** `americacapt13-bit/mso-rekrutmen`
**Branch:** `main`
**Technical Design Baseline:** `15f449f5be5359608a1a10708ab89f17f54c2ac1`
**Approved Stage 4B.6A.1 Audit Baseline:** `76a413e749cd08a9d651cf762116eecd5ee95ea1`  
**Approved Stage 4B.6 Closure Baseline:** `bd8eff3b919b2c09ac8531bb18b1ada8a8027bf7`  
**Approved Stage 4B.5 Closure Baseline:** `fb1d8309e22319bff2aa8654d14783e85aa97a30`  
**Runtime Baseline:** Node.js `v24.22.2` (`>=24.22.2 <25`), `pnpm 12.11.2`, PostgreSQL `18.3` (`mso_recruitment`, schema `public`, `localhost:5432`)  
**Status:** **STAGE 4B.6A.2 — TECHNICAL DESIGN REVIEW FIX COMPLETED — WAITING FOR INDEPENDENT REVIEW & PRODUCT OWNER APPROVAL**

---

## 1. Executive Summary

This document defines the complete, implementation-ready technical design for **Stage 4B.6A — Privacy Policy Management** within the Recruitment Management System (RMS) modular monolith. This revision incorporates all six newly approved Product Owner decisions (`OD-01` through `OD-06`) and resolves all six independent technical design review findings (`TD-01` through `TD-06`), while preserving `PO-4B.6-01`..`08`, `PO-4B.6A-01`..`12`, and `AR-01`..`06`.

Core design specifications:

1. **Dedicated Bounded Context (`PO-4B.6A-01`):** `apps/api/src/modules/privacy-policy` (`domain/`, `application/`, `presentation/`) with acyclic dependency direction.
2. **Complete Database Lifecycle & Two-Phase Consent Enforcement (`TD-01`, `TD-03`, `AR-03`, `AR-06`, `OD-06`):**
   - `privacy_policies` lifecycle (`INSERT → DRAFT → ACTIVE → ARCHIVED`) enforced by `trg_protect_privacy_policy_lifecycle` (`BEFORE INSERT OR UPDATE OR DELETE`) preventing direct `INSERT` as `ACTIVE`/`ARCHIVED`, blocking `DRAFT → ARCHIVED`, preserving exact reviewed draft content during `DRAFT → ACTIVE`, and blocking all edits/deletions on `ARCHIVED` rows.
   - Replacement-only archival enforced via PostgreSQL `DEFERRABLE INITIALLY DEFERRED` constraint trigger `trg_enforce_replacement_on_policy_archive` (`AFTER UPDATE OF status`) ensuring standalone archival cannot commit with zero active policies while supporting an empty initial table and first publication (`OD-06`).
   - Two-phase consent database enforcement (`TD-01`): **Phase A (Stage 4B.6A.3)** adds nullable `job_applications.privacy_policy_id UUID NULL` + composite FK `(privacy_policy_id, privacy_policy_version)` + draft-rejection trigger + `trg_protect_job_application_consent_immutability`; **Phase B (Stage 4B.6A.5 cutover migration)** upgrades the `BEFORE INSERT` trigger on `job_applications` to require `NEW.privacy_policy_id IS NOT NULL` AND `status = 'ACTIVE'` for every new post-cutover insert without breaking ordinary operational updates on legacy rows.
3. **Mandatory Publication Preconditions (`TD-02`, `OD-02`):** Both `expectedRevision` (positive safe int32) and `expectedActivePolicyId` (`string | null`, never omitted/undefined/empty) are strictly mandatory and unconditionally compared after acquiring the exclusive policy-stream lock.
4. **Disjoint 64-Bit Advisory Lock Namespace (`TD-04`, `PO-4B.6A-08`, `AR-04`):** Uses PostgreSQL's 1-`bigint` (`int8`, `objsubid = 1`) advisory lock key space (`PRIVACY_POLICY_STREAM_LOCK_KEY = 4_061_000_001n`), which is mathematically disjoint from the existing candidate/vacancy 2-`int4` (`objsubid = 2`) key space without modifying Stage 4B.6 lock derivation. Mapped strictly to existing `InfrastructureLockNotAvailableException` (`55P03` -> HTTP 503) and `InfrastructureTransientDatabaseException` (`40P01`/`P2034` -> HTTP 503).
5. **Canonical Versioning (`TD-05`, `OD-01`):** Canonical regex `^(0|[1-9][0-9]{0,8})\.(0|[1-9][0-9]{0,8})$` (max canonical length `19` chars, fits `VARCHAR(20)`), excluding `0.0`; UI may trim whitespace while API/domain/DB accept canonical strings only; advisory next-version suggestion considers all existing rows (`DRAFT`, `ACTIVE`, `ARCHIVED`) with explicit minor-overflow rollover and full-exhaustion `null` handling; deleted unpublished draft versions are reusable (`OD-01`).
6. **Public `no-cache` + Strong `ETag` (`OD-03`), Restricted Markdown (`OD-04`), & Mandatory Consent Read Audit (`OD-05`):** Strong `ETag` computed over deterministic serialized public response (`no-store` on 404/500/503); `marked` lexer-only concept approved conditionally pending exact-version security approval before Stage 4B.6A.5; fail-closed `PRIVACY_POLICY_CONSENTS_VIEWED` audit event on every successful `ListPrivacyPolicyConsentsUseCase` call.

*Strict Documentation-Only Notice:* Zero production code, Prisma schema, migration, dependency manifest, lockfile, or development database mutations occurred during this stage.

---

## 2. Verified Repository Baseline

| Check | Verified Value |
| --- | --- |
| Repository / Branch | `americacapt13-bit/mso-rekrutmen` / `main` |
| HEAD Commit | `15f449f5be5359608a1a10708ab89f17f54c2ac1` (exact technical design baseline) |
| Initial Working Tree | Clean |
| Runtime | Node.js `v24.22.2` (`>=24.22.2 <25`), `pnpm 12.11.2`, PostgreSQL `18.3` |
| Live DB (`mso_recruitment.public`, read-only verified) | `20` business tables (`roles = 5`, remaining 19 tables = `0`), `10` applied migrations (`0` failed), `["public"]` schema only |

---

## 3. Stage 4B.6A.1 Closure & Progress Record

- **Stage 4B.6A.1 (Audit & Requirement Analysis):** **APPROVED & CLOSED** (`76a413e749cd08a9d651cf762116eecd5ee95ea1`).
- **Stage 4B.6 (Application Use Cases):** **APPROVED & CLOSED** (`bd8eff3b919b2c09ac8531bb18b1ada8a8027bf7`; historical reported verification: `384` unique tests = `346` non-DB + `38` PostgreSQL across `123` suites, `10` applied migrations).
- **Stage 4B.6A.2 (Technical Design):** **TECHNICAL DESIGN REVIEW FIX COMPLETED — WAITING FOR INDEPENDENT REVIEW & PRODUCT OWNER APPROVAL**.
- **Progress Metrics (Unchanged Until Explicit Closure):** Stage 4B: **6 of 9 (~66.7%)**; Stage 4B.6A: **1 of 7 (~14.3%)**.

---

## 4. Source-of-Truth Review

Reconciled against `README.md`, `docs/PROJECT.md`, `docs/ARCHITECTURE.md`, `docs/DATABASE.md`, `docs/RBAC.md`, `docs/SECURITY.md`, `docs/UI-UX.md`, `docs/RMS-PROJECT-STATUS-AND-ROADMAP-AUDIT.md`, `docs/STAGE-4B.6A.1-PRIVACY-POLICY-MANAGEMENT-AUDIT.md`, prior `STAGE-4B.6` reports, and verified source code (`prisma/schema.prisma`, `prisma-unit-of-work.ts`, `advisory-lock.helper.ts`, `database-error.mapper.ts`, `public-application.ports.ts`, `env-privacy-policy.provider.ts`, `submit-public-application.use-case.ts`, `prisma-job-application.repository.ts`, `postgres-test-harness.ts`, `apps/api/package.json`).

---

## 5. Previously Approved Product Owner Decisions (`PO-4B.6-01`..`08`)

Preserved unchanged: `PO-4B.6-01` (Centralized HR), `PO-4B.6-02` (Recruiter assignment scope), `PO-4B.6-03`/`04` (Internal & external interviewers deferred to Stage 4D), `PO-4B.6-05`/`06` (Dynamic Privacy Policy Management in `Settings > Privacy Policy`, backend 4B.6A, admin UI 5A, public UI 5B), `PO-4B.6-07` (Planned initial version `1.0` without fabricated legal text or auto-activation), and `PO-4B.6-08` (48-hour identical completed idempotency replay across policy rotations; fail-closed availability).

---

## 6. Approved Stage 4B.6A Decisions (`PO-4B.6A-01`..`12` & `OD-01`..`06`)

All twelve `PO-4B.6A-01`..`12` decisions and all six `OD-01`..`06` decisions are **APPROVED**:

| ID | Status | Approved Requirement |
| --- | --- | --- |
| `PO-4B.6A-01`..`12` | **APPROVED** | Dedicated `privacy-policy` module, manual version + advisory suggestion, restricted Markdown, audited draft deletion, no archived reactivation, centralized HR publish without dual-approval, FK + version string, Strategy B locking, internal-only history, DB-backed provider without env fallback, deferred retention automation, restricted consent metadata with `privacy_policies.read_consents`. |
| **OD-01** | **APPROVED** | Never-published deleted draft versions may be reused (`UNIQUE (version)`); published versions can never be reused; draft deletion audited with distinct `policyId` UUIDs; no version-reservation table in MVP. |
| **OD-02** | **APPROVED** | Both `expectedRevision` and `expectedActivePolicyId` (`string \| null`, explicit `null` for first publication; omitted/undefined/empty rejected with `400`) are mandatory on publication. |
| **OD-03** | **APPROVED** | `Cache-Control: no-cache` + strong `ETag` over exact serialized public response (no positive freshness lifetime allowing stale policy reuse). |
| **OD-04** | **APPROVED IN PRINCIPLE** | `marked` lexer-only Markdown validation concept approved; exact version installation remains separately gated before Stage 4B.6A.5 pending full registry/advisory/compatibility verification. |
| **OD-05** | **APPROVED** | Every successful authorized consent metadata list query emits mandatory `PRIVACY_POLICY_CONSENTS_VIEWED` audit event (fail-closed if audit write fails; zero candidate PII/body in audit payload). |
| **OD-06** | **APPROVED** | No standalone manual deactivate/archive endpoints in MVP; archival occurs only inside atomic replacement publication; legal copy & retention schedule remain pre-production prerequisites. |

---

## 7. Independent Review Reconciliation Matrices (`AR-01`..`06` & `TD-01`..`06`)

- **`AR-01` through `AR-06`:** Fully preserved (Strategy B standardized, deleted-draft reuse finalized by `OD-01`, composite FK + trigger, honest deadlock analysis, restricted consent metadata classification, DB-level consent immutability).
- **`TD-01` through `TD-06` (Design Resolved):**
  - **TD-01 (`MEDIUM`):** Two-phase consent DB enforcement (Phase A compatibility in 4B.6A.3 + Phase B `BEFORE INSERT` post-cutover `NOT NULL` & `status = 'ACTIVE'` trigger in 4B.6A.5) — see §17 & §37.
  - **TD-02 (`MEDIUM`):** Mandatory `expectedRevision` & `expectedActivePolicyId: string | null` unconditionally validated in `PublishPrivacyPolicyCommand` & pseudocode — see §26 & §32.
  - **TD-03 (`MEDIUM`):** Complete lifecycle `BEFORE INSERT OR UPDATE OR DELETE` trigger + `DEFERRABLE INITIALLY DEFERRED` replacement-only archival constraint trigger — see §11 & §16.
  - **TD-04 (`LOW`):** Mathematically disjoint PostgreSQL 1-`bigint` (`objsubid = 1`) advisory lock key space for policy stream + exact `database-error.mapper.ts` SQLSTATE `55P03`/`40P01`/`P2034` -> HTTP `503` mapping — see §24, §25, §36.
  - **TD-05 (`LOW`):** Unambiguous canonical versioning contract (`max 19 chars`, UI-only trim, API/domain/DB canonical-only, all-status advisory suggestion with overflow rollover & exhaustion `null`, non-monotonic publication note) — see §12.
  - **TD-06 (`LOW`):** Implementation-ready acceptance test specifications (`DM-01`..`DM-12`, `DB-01`..`DB-18`, `UC-01`..`UC-16`, `PI-01`..`PI-12`, `CS-01`..`CS-14`, `HT-01`..`HT-14`, `CT-01`..`CT-19`) with exact preconditions, execution, DB/audit/security assertions, and cleanup — see §42–§43.

---

## 8. Architecture & Dependency Direction

```mermaid
flowchart LR
  P_Pres["privacy-policy/presentation<br/>(Admin & Public Controllers, Zod DTOs)"] --> P_App["privacy-policy/application<br/>(Use Cases, Repository & Validator Ports)"]
  P_App --> P_Dom["privacy-policy/domain<br/>(PrivacyPolicy Aggregate, PolicyVersion VO)"]
  A_App["application/application<br/>(SubmitPublicApplicationUseCase)"] --> A_Port["application/ports<br/>(IActivePrivacyPolicyProvider)"]
  Infra["infrastructure/<br/>(PrismaPrivacyPolicyRepository,<br/>PrismaActivePrivacyPolicyProvider,<br/>MarkdownPolicyValidator, PrismaUnitOfWork)"] --> P_App
  Infra --> A_Port
  Infra --> P_Dom
```

Zero circular dependencies; `application` never imports `privacy-policy` domain or Prisma; `infrastructure` binds both ports in `PersistenceModule`.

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

Infrastructure placement (`apps/api/src/infrastructure/`): `repositories/prisma-privacy-policy.repository.ts`, `services/prisma-active-privacy-policy.provider.ts`, `services/markdown-privacy-policy-content.validator.ts`, `database/advisory-lock.helper.ts`, `database/prisma-unit-of-work.ts`, `di/port.tokens.ts`, `persistence/persistence.module.ts`.

---

## 10. Domain Aggregate Design (`PrivacyPolicy`)

- **`PrivacyPolicyVersion` VO:** Accepts ONLY canonical strings matching `^(0|[1-9][0-9]{0,8})\.(0|[1-9][0-9]{0,8})$` excluding `0.0` (max canonical length `19` chars: `999999999.999999999`). No silent trimming inside domain/API; rejects leading zeros (`01.0`, `1.01`), Unicode digits, prefixes (`v1.0`), and surrounding whitespace.
- **`PrivacyPolicy` Aggregate (read-only getters, no public setters):**
  - `createDraft({ id, version, title, content, contentFormat, contentSha256, changeNotes, createdById, createdAt })`: sets `status = 'DRAFT'`, `revision = 1`, `updatedById = null`, `publishedById = null`, `publishedAt = null`, `archivedAt = null`.
  - `rehydrate(props)`: lossless reconstruction without mutating persisted fields.
  - `updateDraft({ version?, title?, content?, contentSha256?, changeNotes?, updatedById, updatedAt })`: requires `status === 'DRAFT'`; enforces `revision < 2_147_483_647` (`INT4` upper bound); increments `revision += 1`; sets `updatedById` and `updatedAt`.
  - `assertDraftDeletable()`: throws `PublishedPolicyImmutableException` if `status !== 'DRAFT'`.
  - `publish({ publishedById, publishedAt })`: requires `status === 'DRAFT'`; preserves exact `id`, `version`, `title`, `content`, `contentFormat`, `contentSha256`, `changeNotes`, `revision`, `createdById`, `updatedById`, `createdAt`; sets `status = 'ACTIVE'`, `publishedById`, `publishedAt`, `updatedAt = publishedAt`.
  - `archive({ archivedAt })`: requires `status === 'ACTIVE'`; sets `status = 'ARCHIVED'`, `archivedAt`, `updatedAt = archivedAt`.

---

## 11. Lifecycle Transition Matrix (`TD-03`, `OD-06`)

Allowed normal lifecycle: `INSERT → DRAFT`, `DRAFT → DRAFT`, `DRAFT → DELETE`, `DRAFT → ACTIVE`, `ACTIVE → ARCHIVED`, `ARCHIVED → (terminal)`.

| Current State | Operation | Target State | Permitted? | Enforcement Layers |
| --- | --- | --- | :-: | --- |
| *(none)* | `INSERT` | `DRAFT` | **Yes** | Domain + `trg_protect_privacy_policy_lifecycle` |
| *(none)* | `INSERT` | `ACTIVE` / `ARCHIVED` | **No** | Blocked by `BEFORE INSERT` trigger |
| `DRAFT` | `UPDATE` (draft fields) | `DRAFT` | **Yes** | Domain + conditional `WHERE status='DRAFT' AND revision=$expected` + trigger (`revision = OLD.revision + 1`, `id`/`created_*` immutable) |
| `DRAFT` | `DELETE` | *(removed)* | **Yes** | Audited (`PRIVACY_POLICY_DRAFT_DELETED`, distinct `policyId`) |
| `DRAFT` | `UPDATE` (publish) | `ACTIVE` | **Yes** | Domain + trigger verifying exact reviewed draft fields preserved |
| `DRAFT` | `UPDATE` | `ARCHIVED` | **No** | Blocked by domain + `BEFORE UPDATE` trigger |
| `ACTIVE` | `UPDATE` (inside replacement publish) | `ARCHIVED` | **Yes** | Domain + trigger (only `status`, `archived_at`, `updated_at` mutable) + deferred replacement trigger |
| `ACTIVE` | Standalone archive / deactivate | `ARCHIVED` | **No** | No API endpoint (`OD-06`) + rejected at `COMMIT` by deferred constraint trigger |
| `ACTIVE` | `UPDATE` (content/version/etc.) or `DELETE` | `ACTIVE` / `DRAFT` / *(removed)* | **No** | Blocked by domain + `BEFORE UPDATE OR DELETE` trigger |
| `ARCHIVED` | Any `UPDATE` or `DELETE` | Any | **No** | Blocked by domain + `BEFORE UPDATE OR DELETE` trigger (`PO-4B.6A-05`) |

---

## 12. Canonical Version Identifier Contract (`TD-05`, `PO-4B.6A-02`, `OD-01`)

- **Canonical Regex:** `^(0|[1-9][0-9]{0,8})\.(0|[1-9][0-9]{0,8})$` AND `version !== '0.0'`.
- **Actual Maximum Canonical Length:** `19` characters (`999999999.999999999` = 9 + 1 + 9), strictly fitting `VARCHAR(20)`.
- **Boundary Policy:** Future UI may trim surrounding whitespace before submitting; API Zod DTO, domain `PrivacyPolicyVersion`, and PostgreSQL `CHECK` constraint accept **only** canonical strings (rejecting surrounding whitespace, leading zeros like `01.0`/`1.01`, `v1.0`, `1`, `1.0.0`, Unicode digits, and `0.0`).
- **Advisory Next-Version Suggestion:** Computed from the highest numeric `(major, minor)` across **all** currently existing rows (`DRAFT`, `ACTIVE`, `ARCHIVED`) so UI does not suggest an already occupied draft version:
  - Empty table -> `'1.0'`.
  - If `maxMinor < 999_999_999` -> `${maxMajor}.${maxMinor + 1}`.
  - If `maxMinor === 999_999_999` and `maxMajor < 999_999_999` -> `${maxMajor + 1}.0` (major rollover).
  - If `maxMajor === 999_999_999 && maxMinor === 999_999_999` -> `null` (explicit no-suggestion result; never emits invalid version).
- **Publication Order:** Mandatory monotonic publication order is **not** imposed (not approved by PO); list chronology sorts by `published_at DESC NULLS FIRST, created_at DESC, id DESC`, while numeric comparison `(major, minor)` is used exclusively for advisory suggestions (`1.10 > 1.9`).
- **Version Test Cases (All 21 Specified):**
  - *Accepted:* `1.0`, `1.1`, `1.9`, `1.10`, `2.0`, `0.1`, `999999999.999999999`.
  - *Rejected:* `0.0`, `01.0`, `1.01`, `v1.0`, `1`, `1.0.0`, `' 1.0'`, `'1.0 '`, `'١.٠'` (Unicode digits), `1000000000.0` (10-digit overflow).
  - *Suggestion & Reuse:* Minor overflow `1.999999999 -> 2.0`; full exhaustion `999999999.999999999 -> null`; duplicate version -> `409 DUPLICATE_PRIVACY_POLICY_VERSION`; deleted unpublished draft version -> reusable (`OD-01`); published version -> non-reusable (`409`); multiple simultaneous drafts -> allowed.

---

## 13. Draft Deletion & Version Reuse Strategy (`OD-01`, `AR-02`)

Approved under **OD-01**: Hard-deleting an unpublished `DRAFT` removes the row and emits `PRIVACY_POLICY_DRAFT_DELETED` containing the deleted draft's unique `policyId` UUID, `version`, `revision`, and `contentSha256`. Because the row is removed, that never-published version string may be reused by a subsequent draft (which receives a brand-new `policyId` UUID, keeping audit history unambiguously distinct). Any published (`ACTIVE`/`ARCHIVED`) row is permanently non-deletable and non-reusable. No version-reservation table is added in MVP.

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
  @@index([status, publishedAt(sort: Desc), createdAt(sort: Desc), id(sort: Desc)], map: "privacy_policies_status_order_idx")
  @@map("privacy_policies")
}
```

---

## 15. Database Constraints & Indexes

```sql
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

CREATE UNIQUE INDEX "uq_privacy_policies_single_active"
  ON "privacy_policies" ((1))
  WHERE "status" = 'ACTIVE';
```

---

## 16. Complete Database Lifecycle Protection & Replacement-Only Archival (`TD-03`)

```sql
CREATE OR REPLACE FUNCTION protect_privacy_policy_lifecycle()
RETURNS TRIGGER AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'DRAFT' THEN
      RAISE EXCEPTION 'LIFECYCLE VIOLATION: privacy_policies rows must be inserted in DRAFT status (got: %)', NEW.status;
    END IF;
    IF NEW.revision <> 1 THEN
      RAISE EXCEPTION 'LIFECYCLE VIOLATION: new privacy_policies draft must start at revision 1 (got: %)', NEW.revision;
    END IF;
    RETURN NEW;
  END IF;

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

    IF OLD.status = 'DRAFT' THEN
      IF NEW.id IS DISTINCT FROM OLD.id
         OR NEW.created_by_id IS DISTINCT FROM OLD.created_by_id
         OR NEW.created_at IS DISTINCT FROM OLD.created_at
      THEN
        RAISE EXCEPTION 'IMMUTABILITY VIOLATION: draft identity/creation metadata (%) cannot be modified', OLD.id;
      END IF;

      IF NEW.status = 'DRAFT' THEN
        IF NEW.revision <> OLD.revision + 1 THEN
          RAISE EXCEPTION 'CONCURRENCY VIOLATION: draft update (%) must increment revision by 1', OLD.id;
        END IF;
        RETURN NEW;
      ELSIF NEW.status = 'ACTIVE' THEN
        -- Activation must preserve exact reviewed draft content & metadata
        IF NEW.version IS DISTINCT FROM OLD.version
           OR NEW.title IS DISTINCT FROM OLD.title
           OR NEW.content IS DISTINCT FROM OLD.content
           OR NEW.content_format IS DISTINCT FROM OLD.content_format
           OR NEW.content_sha256 IS DISTINCT FROM OLD.content_sha256
           OR NEW.change_notes IS DISTINCT FROM OLD.change_notes
           OR NEW.revision IS DISTINCT FROM OLD.revision
           OR NEW.updated_by_id IS DISTINCT FROM OLD.updated_by_id
        THEN
          RAISE EXCEPTION 'LIFECYCLE VIOLATION: DRAFT -> ACTIVE activation (%) must not mutate reviewed draft fields', OLD.id;
        END IF;
        RETURN NEW;
      ELSE
        RAISE EXCEPTION 'LIFECYCLE VIOLATION: DRAFT -> % transition (%) is prohibited', NEW.status, OLD.id;
      END IF;
    END IF;

    IF OLD.status = 'ACTIVE' THEN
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
      RETURN NEW;
    END IF;
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_protect_privacy_policy_lifecycle
BEFORE INSERT OR UPDATE OR DELETE ON "privacy_policies"
FOR EACH ROW EXECUTE FUNCTION protect_privacy_policy_lifecycle();

-- Replacement-only archival: deferred constraint trigger verified at COMMIT
CREATE OR REPLACE FUNCTION enforce_replacement_on_policy_archive()
RETURNS TRIGGER AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM "privacy_policies" WHERE "status" = 'ACTIVE') THEN
    RAISE EXCEPTION 'LIFECYCLE VIOLATION: cannot commit archival of active privacy_policy (%) without an active replacement', OLD.id;
  END IF;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;

CREATE CONSTRAINT TRIGGER trg_enforce_replacement_on_policy_archive
AFTER UPDATE OF "status" ON "privacy_policies"
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW
WHEN (OLD.status = 'ACTIVE' AND NEW.status = 'ARCHIVED')
EXECUTE FUNCTION enforce_replacement_on_policy_archive();
```

*Security Boundary Disclosure:* Ordinary application DB roles must NOT hold `TRUNCATE`, `TRIGGER`, or table-owner/superuser privileges. Triggers protect against application bugs and ordinary SQL mutations, but cannot prevent a privileged PostgreSQL superuser/table owner from disabling triggers or issuing `TRUNCATE`; least-privilege DB roles remain mandatory.

---

## 17. Two-Phase Consent Reference Integrity (`TD-01`, `PO-4B.6A-07`, `AR-03`)

- **Why a `BEFORE INSERT` Trigger (Not `CHECK NOT VALID`):** In PostgreSQL, `CHECK (privacy_policy_id IS NOT NULL) NOT VALID` is re-evaluated on **every subsequent `UPDATE`** of existing rows, which would break ordinary pipeline `UPDATE`s on legacy applications whose `privacy_policy_id` is `NULL`. A two-phase `BEFORE INSERT` trigger preserves all legacy rows and ordinary updates while strictly enforcing new inserts post-cutover.
- **Phase A — Additive Compatibility Migration (Stage 4B.6A.3):**
  - Adds nullable `job_applications.privacy_policy_id UUID NULL`, composite FK `FOREIGN KEY (privacy_policy_id, privacy_policy_version) REFERENCES privacy_policies(id, version) ON DELETE RESTRICT ON UPDATE RESTRICT`, index `job_applications_privacy_policy_id_consent_idx`, `trg_protect_job_application_consent_immutability`, and Phase A `BEFORE INSERT` trigger `enforce_application_policy_published()` (when `NEW.privacy_policy_id IS NOT NULL`, verifies referenced row exists and `status <> 'DRAFT'`).
  - Preserves compatibility with `EnvPrivacyPolicyProvider` and all 384 Stage 4B.6 tests until Stage 4B.6A.5 cutover.
- **Phase B — Post-Cutover Database Enforcement (Stage 4B.6A.5 Cutover Migration):**
  - Replaces the `BEFORE INSERT` trigger function so every **new** `INSERT` into `job_applications` MUST satisfy:
    1. `NEW.privacy_policy_id IS NOT NULL` (blocks direct SQL `INSERT` with `NULL` policy ID).
    2. Referenced `privacy_policies` row has `status = 'ACTIVE'` (blocks new inserts referencing `DRAFT` OR `ARCHIVED`, while existing applications referencing `ARCHIVED` policies remain 100% valid and updatable on operational columns!).
  - **Concurrency Interaction:** Inside `SubmitPublicApplicationUseCase`, the shared policy-stream advisory lock (`pg_advisory_xact_lock_shared`) is held from step 2 until `COMMIT`, guaranteeing that the referenced policy remains `ACTIVE` when the Phase B `BEFORE INSERT` trigger executes!
- **Deployment Sequencing:** Deploy Stage 4B.6A.5 application code (or brief write-quiescence window) -> apply Phase B cutover migration -> zero env fallback (`PO-4B.6A-10`). If DB cutover succeeds before app deployment, old env-backed instances fail closed cleanly (no unreferenced rows created).

---

## 18. Consent Evidence Immutability (`AR-06`)

`trg_protect_job_application_consent_immutability` (`BEFORE UPDATE ON job_applications`) rejects any update where `privacy_policy_id`, `privacy_policy_version`, or `privacy_consent_at` `IS DISTINCT FROM OLD.*`, while permitting all operational updates (`status`, `current_stage_changed_at`, `assigned_recruiter_id`, `rejection_reason`, `withdrawn_reason`, `updated_at`).

---

## 19. Restricted Markdown Contract (`PO-4B.6A-03`, `OD-04`)

- **Allowed Markdown Subset:** Headings (`#`–`####` mapped deterministically to `h2`–`h5` or `h2`–`h4` with `#` -> `h2` to preserve page `h1` accessibility), paragraphs, ordered/unordered lists (max nesting depth `4`), `strong`, `em`, `blockquote`, `hr`, and inline links (`[text](url)` with strictly validated `https://` or `mailto:` schemes after URL decoding/control-char check).
- **Strictly Rejected (Fail-Closed `InvalidPrivacyPolicyContentException`):** Raw HTML tokens (`html`), escaped HTML that decodes to disallowed executable constructs, Markdown images (`image`), reference-style link definitions that obscure unsafe targets, unknown/unsupported GFM extensions (`table` if unsupported, `code`/`codespan` containing raw script if disallowed — explicitly allowlist token types only and reject unknown token types!), unsafe URL schemes (`javascript:`, `data:`, `vbscript:`, `file:`, `//`), and invalid Unicode/control chars (`0x00`–`0x08`, `0x0B`, `0x0C`, `0x0E`–`0x1F`, `0x7F`, unpaired surrogates).
- **Pre-Parse Resource-Exhaustion Guards:** Checking AST token count (`<= 5,000`) and nesting depth (`<= 4`) *only after* parsing is insufficient against catastrophic backtracking. Pre-parse guards MUST enforce: UTF-8 byte length `<= 262,144` bytes (`256 KiB`), line count `<= 4,000`, max single line length `<= 8,192` chars, and `\r\n`/`\r` -> `\n` normalization **before** invoking `marked.lexer()`.
- **Frontend Renderer Independence:** Lexer validation does NOT make arbitrary frontend rendering safe; Stage 5A preview and Stage 5B careers renderers MUST independently render from an allowlist AST/component renderer with raw HTML disabled and `rel="noopener noreferrer"`.

---

## 20. Dependency Evaluation (`OD-04`)

- **Status:** `marked` (lexer-only mode) is **APPROVED IN PRINCIPLE (`OD-04`)**, NOT yet authorized for installation.
- **Pre-Installation Gate (Required Before Stage 4B.6A.5):** Separate approval packet containing exact pinned version, live npm registry check, Node.js `v24.22.2` & TypeScript `~5.7.3` compatibility, license verification, direct/transitive dependency audit, security advisory check, parser ReDoS/resource bounds review, and exact `package.json`/`pnpm-lock.yaml` diff. Zero packages installed now.

---

## 21. Content Digest Contract

`content_sha256` is the lowercase 64-hex SHA-256 of the normalized UTF-8 Markdown `content` body (`\n` line endings) only — explicitly a content integrity check, not a full-document signature or standalone legal non-repudiation. Recomputed on draft create/update, re-verified on publish, and optionally verified on public read (mismatch -> sanitized `500` corruption error).

---

## 22. Repository Port Contracts (`IPrivacyPolicyRepository`)

Unchanged from §22 of baseline design: `findById`, `findByIdForUpdate`, `findByVersion`, `findActive`, `findPaginated`, `findHighestVersion` (across all statuses `DRAFT`/`ACTIVE`/`ARCHIVED`), `createDraft`, `updateDraft(policy, expectedRevision, tx)`, `deleteDraft(id, expectedRevision, tx)`, `archiveActive(activeId, archivedAt, tx)`, `activateDraft(draft, expectedRevision, tx)`, and `findConsentSummaries`.

---

## 23. Asynchronous Active Privacy Policy Provider Contract

```typescript
export interface ActivePrivacyPolicyRef {
  readonly id: string;
  readonly version: string;
}

export interface IActivePrivacyPolicyProvider {
  getActivePolicy(): Promise<ActivePrivacyPolicyRef | null>;
  getActivePolicyForSubmission(tx: ITransactionContext): Promise<ActivePrivacyPolicyRef | null>;
}
```

- `getActivePolicy()` performs unlocked fail-closed availability check upfront.
- `getActivePolicyForSubmission(tx)` requires valid `PrismaTransactionContext`, acquires shared 64-bit policy-stream advisory lock (`5000ms` timeout), reads `ACTIVE` row inside `tx`, and returns `{ id, version } | null`. No env fallback; no cached fallback on DB error.

---

## 24. Publication Locking Mechanism — Disjoint 64-Bit Advisory Lock (`TD-04`, `PO-4B.6A-08`)

- **Existing Candidate/Vacancy Lock (`advisory-lock.helper.ts:14-32`):** Uses PostgreSQL's **2-`int4`** overload `pg_advisory_xact_lock(key1::int4, key2::int4)` (`pg_locks.objsubid = 2`). Preserved **completely untouched**.
- **Privacy Policy Stream Lock (Mathematically Disjoint 1-`bigint` Key Space):**
  - Uses PostgreSQL's **1-`bigint` (`int8`)** overload (`pg_locks.objsubid = 1`), which PostgreSQL's lock manager keeps **strictly separate** from all 2-`int4` locks (`objsubid = 2`), providing genuine mathematical namespace isolation without touching existing candidate/vacancy lock keys!
  - Reserved constant: `export const PRIVACY_POLICY_STREAM_LOCK_KEY = 4_061_000_001n;`
  - New/reclaimed submission: `SET LOCAL lock_timeout = '5000ms'` -> `SELECT pg_advisory_xact_lock_shared(${key}::bigint)` -> `SELECT id, version FROM privacy_policies WHERE status = 'ACTIVE' LIMIT 1`.
  - Publication: `SET LOCAL lock_timeout = '5000ms'` -> `SELECT pg_advisory_xact_lock(${key}::bigint)` -> target draft `FOR UPDATE` -> preconditions -> archive prior active -> activate draft -> audit -> commit.
- **Timeout & Error Contract (`database-error.mapper.ts:45-73`):**
  - `SET LOCAL lock_timeout = '5000ms'` is transaction-scoped (fits comfortably within `PRISMA_TX_TIMEOUT_MS = 10000` in `prisma-unit-of-work.ts:11` and never leaks to pooled connections).
  - SQLSTATE `55P03` -> `InfrastructureLockNotAvailableException` (HTTP `503 Service Unavailable`).
  - SQLSTATE `40P01` / Prisma `P2034` -> `InfrastructureTransientDatabaseException` (HTTP `503 Service Unavailable`).
  - No automatic retry on `55P03`/`40P01`; Stage 4B.6 quarantine file compensation cleans up owned files on confirmed rollback.

---

## 25. Global Lock Ordering & Residual Deadlock Analysis (`TD-04`, `AR-04`)

- **New/Reclaimed Submission Order:** (1) `idempotency_records` row lock (`claimAtomic`, 5s) -> (2) **Shared 64-bit policy-stream advisory lock** (5s) -> (3) Authoritative `SELECT ACTIVE` policy -> (4) 2-`int4` candidate/vacancy advisory lock -> (5) `job_vacancies FOR SHARE` -> (6) **Fresh post-lock `clock.now()`** -> (7) `candidate_profiles`, `job_applications` (Phase B `BEFORE INSERT` trigger + FK `FOR KEY SHARE`), `candidate_documents`, `application_stage_histories`, `business_audit_logs`, `email_outbox` -> (8) `idempotency_records` finalize -> (9) Commit.
- **Completed Replay:** Step (1) `idempotency_records` only (zero policy/vacancy locks).
- **Publication Order:** (1) **Exclusive 64-bit policy-stream advisory lock** (5s) -> (2) Target draft `FOR UPDATE` -> (3) Mandatory `expectedRevision` & `expectedActivePolicyId` checks -> (4) Content/digest revalidation -> (5) Archive prior active (`FOR NO KEY UPDATE` on non-key columns) -> (6) Activate draft -> (7) Transactional `business_audit_logs` -> (8) Commit (fires deferred replacement trigger).
- **Residual Risk Statement:** Absolute zero deadlock risk is **not** claimed; unexpected future cross-table locks or `40P01` deadlocks roll back atomically and map to `InfrastructureTransientDatabaseException` (HTTP `503`).

---

## 26. Corrected Publication Command & Pseudocode (`TD-02`, `OD-02`)

```typescript
export interface PublishPrivacyPolicyCommand {
  readonly policyId: string;
  readonly expectedRevision: number;
  readonly expectedActivePolicyId: string | null; // Mandatory; explicit null for first publication
}
```

```text
PublishPrivacyPolicyUseCase.execute(actor, command, requestMeta):
  1. Require actor.effectivePermissions includes 'privacy_policies.publish' (else 403).
  2. Validate command:
       - policyId: canonical UUID
       - expectedRevision: safe positive int32 (1..2_147_483_647)
       - expectedActivePolicyId: MUST be present; either explicit null OR canonical UUID
         (undefined, omitted, or '' -> 400 InvalidPrivacyPolicyInputException)
  3. unitOfWork.execute(async (tx) => {
       a. Acquire exclusive 64-bit policy-stream advisory lock (SET LOCAL lock_timeout = '5000ms').
       b. draft = await repo.findByIdForUpdate(command.policyId, tx);
          if (!draft) throw new EntityNotFoundException('PrivacyPolicy', command.policyId);
       c. if (draft.status !== 'DRAFT') throw new InvalidPrivacyPolicyTransitionException();
       d. if (draft.revision !== command.expectedRevision) throw new PrivacyPolicyRevisionConflictException();
       e. currentActive = await repo.findActive(tx);
       f. const actualActivePolicyId = currentActive?.id ?? null;
          if (actualActivePolicyId !== command.expectedActivePolicyId) {
            throw new StaleActivePrivacyPolicyException(); // Unconditional (TD-02 / OD-02)
          }
       g. Re-validate draft.content via Markdown validator & assert sha256 === draft.contentSha256.
       h. now = clock.now();
       i. if (currentActive) {
            currentActive.archive({ archivedAt: now });
            await repo.archiveActive(currentActive.id, now, tx);
            await auditRepo.append(PRIVACY_POLICY_ARCHIVED, tx);
          }
       j. draft.publish({ publishedById: actor.userId, publishedAt: now });
       k. await repo.activateDraft(draft, command.expectedRevision, tx);
       l. await auditRepo.append(PRIVACY_POLICY_PUBLISHED, tx);
       m. return toPrivacyPolicyDetailDto(draft);
     })
```

---

## 27. Public Application Integration Pseudocode

1. Upfront (before storage): `const available = await activePrivacyPolicyProvider.getActivePolicy(); if (!available) throw new InactivePrivacyPolicyException();`.
2. Inside `unitOfWork.execute(tx)` after `idempotencyRepo.claimAtomic()`:
   - `!claim.isNewClaim && COMPLETED` -> return validated stored `201` replay immediately (no policy lock, no consent mutation).
   - `claim.isNewClaim`:
     - `const activePolicy = await activePrivacyPolicyProvider.getActivePolicyForSubmission(tx);` (acquires shared 64-bit policy lock + reads `ACTIVE` row).
     - `if (!activePolicy || privacyPolicyVersion !== activePolicy.version) throw new InactivePrivacyPolicyException();`
     - Proceed to candidate/vacancy 2-`int4` advisory lock -> vacancy `FOR SHARE` -> fresh `now = clock.now()` -> persist `job_applications` with `privacyPolicyId: activePolicy.id`, `privacyPolicyVersion: activePolicy.version`, `privacyConsentAt: now` -> document -> history -> audit -> outbox -> finalize idempotency.

---

## 28. Idempotency Compatibility Matrix (`PO-4B.6-08`)

Preserves all 12 scenarios from Stage 4B.6 without modifying RFC 8785 fingerprints, 48-hour retention, `MSO-YYMMDD-XXXXX`, or minimal `PublicApplicationResponseDto` (completed replay creates zero application rows and skips the policy lock; new/expired/reclaimed claims enforce the active policy under the shared lock).

---

## 29. Administrative Use Case Contracts (`OD-02`, `OD-05`)

- `CreatePrivacyPolicyDraftUseCase` (`privacy_policies.manage`): canonical version + Markdown validation + `PRIVACY_POLICY_DRAFT_CREATED`.
- `UpdatePrivacyPolicyDraftUseCase` (`privacy_policies.manage`): `DRAFT` only + `expectedRevision` + `PRIVACY_POLICY_DRAFT_UPDATED`.
- `DeletePrivacyPolicyDraftUseCase` (`privacy_policies.manage`): `DRAFT` only + `expectedRevision` + `PRIVACY_POLICY_DRAFT_DELETED` (distinct `policyId`).
- `PublishPrivacyPolicyUseCase` (`privacy_policies.publish`): mandatory `expectedRevision` + `expectedActivePolicyId: string | null` + exclusive 64-bit lock + `PRIVACY_POLICY_PUBLISHED` (+ `PRIVACY_POLICY_ARCHIVED`).
- `ListPrivacyPoliciesUseCase` (`privacy_policies.read`): paginated (`limit 1..100`, `INT4` offset cap) + `suggestedNextVersion` across all statuses.
- `GetPrivacyPolicyDetailUseCase` (`privacy_policies.read`): detail & authorized preview.
- `ListPrivacyPolicyConsentsUseCase` (`privacy_policies.read_consents`, **OD-05**): **NOT purely read-only** — executes paginated consent query + mandatory fail-closed `PRIVACY_POLICY_CONSENTS_VIEWED` audit append (if audit fails, returns sanitized error and exposes zero consent rows).
- `GetActivePrivacyPolicyUseCase` (`@Public()`): active policy allowlist only.

---

## 30. RBAC Permission Matrix

Canonical permissions (`privacy_policies.read`, `privacy_policies.manage`, `privacy_policies.publish`, `privacy_policies.read_consents`): `hr-manager` has all 4; `super-admin` & `management` have `.read` only; `recruiter` & `interviewer` have none. Effective permissions are authoritative; zero implicit `super-admin` bypass; zero implicit candidate PII access; seeding coordinated with Stage 3C.5.

---

## 31. Menu & Navigation Design

`Settings > Privacy Policy` (`/settings/privacy-policy`), `key: 'settings.privacy_policy'`, `requiredPermission: 'privacy_policies.read'` (UI visibility only; backend guards remain authoritative).

---

## 32. Administrative HTTP API Contracts

All 7 routes under `/api/v1/privacy-policies` require `AccessTokenAuthGuard`, `PermissionsGuard`, `CsrfOriginGuard` (mutations), strict `.strict()` Zod DTOs, max body `512 KiB`, and `Cache-Control: no-store`.
- `POST /api/v1/privacy-policies/:id/publish`: requires `{ expectedRevision: z.number().int().min(1).max(2147483647), expectedActivePolicyId: z.string().uuid().nullable() }.strict()` — omitted `expectedActivePolicyId` or `""` returns `400`; stale active ID or revision returns `409`.

---

## 33. Public Active Policy API & Strong ETag Contract (`OD-03`)

- **Route:** `GET /api/v1/public/privacy-policy` (`@Public()`, rate-limited).
- **Exact Response Allowlist:** `{ version, title, content, contentFormat: 'MARKDOWN', publishedAt }` (no internal `id`, actor IDs, drafts, archived versions, change notes, or revision).
- **Cache & Strong ETag Contract (`OD-03`):**
  - `200 OK` / `304 Not Modified`: `Cache-Control: no-cache` + strong ETag `"<sha256-of-deterministic-serialized-body>"` (no `W/` weak prefix; computed over the exact deterministic JSON response payload actually transmitted; disables dynamic compression mutation of ETag or derives distinct ETag per encoding).
  - Always queries current active DB policy on every request before evaluating `If-None-Match` -> returns `304` (empty body) ONLY when the live active policy matches the client's ETag; never serves obsolete policy or stale fallback on DB failure.
  - Failure responses (`404 PRIVACY_POLICY_NOT_AVAILABLE`, `500`, `503`): `Cache-Control: no-store` (zero caching of errors).

---

## 34. Consent Metadata API & Mandatory Read Audit (`OD-05`, `AR-05`)

- **Route:** `GET /api/v1/privacy-policies/:id/consents?page=1&limit=20` (`privacy_policies.read_consents`, `Cache-Control: no-store`).
- **Allowlist:** `{ applicationId, applicationNumber, privacyConsentAt, privacyPolicyVersion }` (classified as **restricted, potentially linkable metadata**).
- **Mandatory Audit (`PRIVACY_POLICY_CONSENTS_VIEWED`):** Executed inside a consistent unit with the query (or before returning results, fail-closed on audit failure). Audit `payloadAfter`: `{ policyId, policyVersion, page, limit, returnedCount }` + `actorId`, `ipAddress`, `userAgent`, `createdAt`. Never logs candidate PII, consent item lists, or response bodies. Applies to empty result pages and repeated authorized reads alike; denied `403` requests are logged via security/authz failure path, not `PRIVACY_POLICY_CONSENTS_VIEWED`.

---

## 35. Audit Event Contracts

All 6 events persisted in `business_audit_logs` (`resourceType: 'PrivacyPolicy'`): `PRIVACY_POLICY_DRAFT_CREATED`, `PRIVACY_POLICY_DRAFT_UPDATED`, `PRIVACY_POLICY_DRAFT_DELETED`, `PRIVACY_POLICY_PUBLISHED`, `PRIVACY_POLICY_ARCHIVED`, and `PRIVACY_POLICY_CONSENTS_VIEWED`. Mutations and their audit events share one `UnitOfWork` transaction (audit failure rolls back mutation).

---

## 36. Error & Conflict Mapping (Reconciled with `database-error.mapper.ts`)

- `400`: `InvalidPrivacyPolicyInputException` (incl. omitted/empty `expectedActivePolicyId`, non-canonical version), `InvalidPrivacyPolicyContentException`, `InactivePrivacyPolicyException`.
- `403`: `PermissionDeniedException`.
- `404`: `EntityNotFoundException`, `ActivePrivacyPolicyNotFoundException` (`PRIVACY_POLICY_NOT_AVAILABLE`).
- `409`: `DuplicateResourceException` (`DUPLICATE_PRIVACY_POLICY_VERSION`), `PrivacyPolicyRevisionConflictException`, `StaleActivePrivacyPolicyException`, `PublishedPolicyImmutableException`, `ArchivedPolicyReactivationForbiddenException`, `IdempotencyPayloadConflictException`.
- `503`: `InfrastructureLockNotAvailableException` (SQLSTATE `55P03`), `InfrastructureTransientDatabaseException` (SQLSTATE `40P01`, Prisma `P2034`), DB unavailable.

---

## 37. Two-Phase Migration Design & Deployment Plan (`TD-01`)

- **Migration 1 — Phase A (Stage 4B.6A.3):** `202612XX_add_privacy_policies_and_consent_fk` — creates `privacy_policies` (constraints, `uq_privacy_policies_single_active`, `trg_protect_privacy_policy_lifecycle`, `trg_enforce_replacement_on_policy_archive`) + adds nullable `job_applications.privacy_policy_id` + composite FK + `trg_protect_job_application_consent_immutability` + Phase A draft-rejection insert trigger.
- **Migration 2 — Phase B (Stage 4B.6A.5 Cutover):** `202612XX_enforce_post_cutover_application_consent_policy` — upgrades `job_applications` `BEFORE INSERT` trigger to require `NEW.privacy_policy_id IS NOT NULL` AND `status = 'ACTIVE'` for all new inserts while leaving legacy rows and operational updates untouched.
- Both migrations require separate explicit PO execution approval before running against `mso_recruitment.public`; zero fabricated historical rows; zero auto-activated version `1.0`.

---

## 38. Environment Provider Transition Plan (`PO-4B.6A-10`)

Stage 4B.6A.3 introduces async port; Stage 4B.6A.4 implements `PrismaActivePrivacyPolicyProvider`; Stage 4B.6A.5 cuts over `SubmitPublicApplicationUseCase` & `PersistenceModule`, removes production `PRIVACY_POLICY_VERSION` env fallback, and applies Phase B cutover migration in disposable schemas (dev DB execution separately approved).

---

## 39. Legal Governance Prerequisites (`OD-06`, `PO-4B.6-07`)

No standalone deactivate/archive endpoints; empty initial table; planned version `1.0` requires formal company legal sign-off covering UU PDP (Law No. 27 of 2022) controller identity, privacy contact, lawful bases, data categories, recipients, retention periods, data subject rights, and cross-border disclosures before activation.

---

## 40–41. Future Dashboard (Stage 5A) & Public Careers (Stage 5B)

- **Stage 5A:** `Settings > Privacy Policy` with mandatory publish confirmation modal passing exact `expectedRevision` & `expectedActivePolicyId` (`null` on first publish), HR-friendly Markdown toolbar, safe preview, read-only history, audited draft deletion, and restricted consent summary tab.
- **Stage 5B:** Fetches `GET /api/v1/public/privacy-policy` (`no-cache` + `ETag`), displays exact policy & version, requires unchecked-by-default explicit consent, and on `INACTIVE_PRIVACY_POLICY` resets checkbox and generates a new `Idempotency-Key` after candidate reviews the new policy.

---

## 42. Implementation-Ready Acceptance Test Specifications (`TD-06`)

*(Classification: **Newly designed tests — not yet implemented, not yet executed.** Historical Stage 4B.6 passing baseline of `384` unique tests remains preserved separately.)*

### A. Domain Tests (`Stage 4B.6A.3`)

| ID | Title & Ref | Preconditions / Fixture | Steps & Expected Result | Assertions & Cleanup |
| --- | --- | --- | --- | --- |
| `DM-01` | Valid draft creation (`PO-4B.6A-02`) | Valid UUIDs, version `'1.0'`, title, canonical Markdown | `PrivacyPolicy.createDraft()` -> succeeds | `status='DRAFT'`, `revision=1`, `publishedAt=null`, `archivedAt=null`; in-memory |
| `DM-02` | Canonical version matrix (`TD-05`) | All 21 version inputs (`1.0`..`0.1`, `0.0`, `01.0`, `1.01`, `v1.0`, `1`, `1.0.0`, whitespace, Unicode, overflow) | `PrivacyPolicyVersion.create()` -> accepts valid 7, rejects invalid 10 with `InvalidPrivacyPolicyInputException` | Exact tuple `(major, minor)` & `compare('1.10','1.9') > 0`; in-memory |
| `DM-03` | Advisory suggestion & overflow (`TD-05`) | Empty set; `[1.0, 1.9, 1.10]`; `[1.999999999]`; `[999999999.999999999]` | `suggestNextVersion()` -> `'1.0'`, `'1.11'`, `'2.0'`, `null` | Never emits invalid version; in-memory |
| `DM-04`..`DM-10` | Title/content validation, draft edit revision increment & `INT4` cap, `DRAFT→ACTIVE` field preservation, `ACTIVE→ARCHIVED`, `ARCHIVED` reactivation rejection, published immutability, `assertDraftDeletable` | Draft/Active/Archived aggregates | Invoke mutations -> valid transitions succeed; invalid throw typed domain exceptions | Exact getter immutability; in-memory |

### B. Database & Trigger Tests (`Stage 4B.6A.3` Phase A & `Stage 4B.6A.5` Phase B — Disposable PG Schema `stage4b6a_it_*`)

| ID | Title & Ref | Stage | Setup & Execution | Expected Result & Exact DB Assertions |
| --- | --- | --- | --- | --- |
| `DB-01`..`DB-03` | Unique version, `uq_privacy_policies_single_active`, status/timestamp/version CHECKs | 4B.6A.3 | Direct SQL `INSERT`/`UPDATE` violating each constraint | PostgreSQL rejects (`23505` / `23514`); 0 corrupted rows; schema dropped in `after()` |
| `DB-04` | Direct `INSERT` as `ACTIVE` or `ARCHIVED` rejected (`TD-03`) | 4B.6A.3 | SQL `INSERT ... VALUES (..., 'ACTIVE', ...)` and `'ARCHIVED'` | Rejected by `trg_protect_privacy_policy_lifecycle`; 0 rows inserted |
| `DB-05` | `DRAFT → ARCHIVED` & field mutation during `DRAFT → ACTIVE` rejected (`TD-03`) | 4B.6A.3 | SQL `UPDATE` draft to `ARCHIVED`; SQL `UPDATE` draft to `ACTIVE` while altering `content` | Both rejected by `trg_protect_privacy_policy_lifecycle`; draft unchanged |
| `DB-06` | Published/Archived `DELETE` & `ARCHIVED` `UPDATE` rejected (`TD-03`) | 4B.6A.3 | SQL `DELETE` active/archived; SQL `UPDATE` archived | All rejected by trigger; rows intact |
| `DB-07` | Standalone archival without replacement rejected at `COMMIT` (`TD-03`, `OD-06`) | 4B.6A.3 | Tx updates sole `ACTIVE` row to `ARCHIVED` and commits | `COMMIT` fails (`trg_enforce_replacement_on_policy_archive`); prior `ACTIVE` remains `ACTIVE` |
| `DB-08`..`DB-10` | Composite FK ID/version mismatch, unknown ID, and `DRAFT` reference rejected (`AR-03`) | 4B.6A.3 | `INSERT job_applications` with mismatched `(id, '9.9')`, random UUID, or `DRAFT` policy ID | Rejected (`23503` / trigger exception); 0 application rows created |
| `DB-11`..`DB-12` | Consent immutability trigger vs ordinary pipeline updates (`AR-06`) | 4B.6A.3 | `UPDATE job_applications` mutating `privacy_policy_id`/`version`/`consent_at` vs mutating `status`/`assigned_recruiter_id` | Consent mutations rejected; operational updates succeed |
| `DB-13` | Deleted draft version reuse vs published non-reuse (`OD-01`) | 4B.6A.3 | Create draft `1.1`, delete it, recreate `1.1` (succeeds); publish `1.1`, try creating `1.1` (fails `23505`) | Exact row count = `1` |
| `DB-14`..`DB-18` | Phase B post-cutover enforcement (`TD-01`) | 4B.6A.5 | Legacy row (`privacy_policy_id = NULL`) preserved & operational `UPDATE` succeeds (`DB-14`); post-cutover `INSERT` with `NULL` policy ID rejected (`DB-15`); post-cutover `INSERT` referencing `ARCHIVED` policy rejected (`DB-16`); existing `ARCHIVED` app row remains valid & updatable (`DB-17`); `ACTIVE` reference accepted (`DB-18`) | Exact trigger rejection & preserved legacy/archived rows |

### C. Application Use Cases, Provider Integration, Content Security & HTTP (`Stage 4B.6A.5`–`4B.6A.7`)

- **Use Cases (`UC-01`..`UC-16`):** Permission denial (`403`), draft CRUD + stale revision (`409`), draft deletion audit with distinct `policyId` (`OD-01`), publication mandatory `expectedActivePolicyId` (`400` on omitted/empty, `200` on explicit `null` first publish, `409` on mismatch — `TD-02`/`OD-02`), replacement publish + dual atomic audit + audit rollback, `ListPrivacyPolicyConsentsUseCase` mandatory `PRIVACY_POLICY_CONSENTS_VIEWED` audit (`UC-15`) & fail-closed on audit failure (`UC-16`, zero rows returned — `OD-05`), zero candidate PII fields (`AR-05`).
- **Provider Integration (`PI-01`..`PI-12`):** Empty table fail-closed, DB error fail-closed (`503`), invalid `tx` rejection, locked submission resolution persisting `privacy_policy_id` + `privacy_policy_version`, outdated policy rejection, `PO-4B.6-08` replay across rotation (zero new rows, original consent intact), zero env fallback even if `PRIVACY_POLICY_VERSION` is set in `process.env`.
- **Content Security (`CS-01`..`CS-14`):** Raw HTML, `<script>`, `on*`, `javascript:`/`data:`/`vbscript:`, obfuscated links, Markdown images, unknown token rejection, >256 KiB pre-parse rejection, >4,000 lines / >8,192 line-length pre-parse rejection, >5,000 tokens, >4 nesting depth, control chars/unpaired surrogates, `\r\n` normalization & SHA-256 parity.
- **HTTP (`HT-01`..`HT-14`):** Auth/RBAC/CSRF/`.strict()` Zod, `POST /publish` omitted vs explicit `null` `expectedActivePolicyId`, `GET /public/privacy-policy` `Cache-Control: no-cache` + strong `ETag` + `If-None-Match` -> `304` + rotation invalidating `304` -> `200` (`OD-03`), `404`/`500`/`503` `Cache-Control: no-store`, draft/archived non-exposure, consent endpoint `no-store` & zero PII.

---

## 43. Mandatory PostgreSQL Concurrency Test Design (`CT-01`..`CT-19`, `TD-06`)

All 19 real PostgreSQL concurrency tests use two connections (`prismaA`, `prismaB`), deterministic `createDeferred()` barriers, and assert exact `pg_backend_pid()` and `pg_blocking_pids(waitingPid).includes(blockingPid)`:
- `CT-01`..`CT-05`: Concurrent first publication (both explicit `null` -> 1 wins, 1 gets `409 StaleActivePrivacyPolicyException`), concurrent publication of two drafts, same draft, publication vs draft edit, publication vs draft delete.
- `CT-06`..`CT-09`: Submission acquires shared 64-bit lock first (`subPid` blocks `pubPid` -> commits `1.0`, then `pub` commits `1.1`); publication acquires exclusive 64-bit lock first (`pubPid` blocks `subPid` -> commits `1.1`, `sub` wakes and rejects `1.0`); submission waiting while `1.0` archived cleanly observes `1.1`; publication rollback while submission waits -> submission commits `1.0`.
- `CT-10`: Two independent submissions on different candidates/vacancies acquire shared 64-bit lock concurrently with zero mutual policy-lock blocking (`pg_blocking_pids` empty).
- `CT-11`..`CT-12`: Completed replay during active publication succeeds immediately without blocking; expired claim waits on shared lock and validates against newly active policy.
- `CT-13`..`CT-15`: 5s `lock_timeout` (`55P03` -> `InfrastructureLockNotAvailableException` + quarantine cleanup + no timeout leak to pool) on submission & publication; `40P01` deadlock recovery (`InfrastructureTransientDatabaseException`).
- `CT-16`..`CT-18`: Vacancy deadline expires during policy lock wait (fresh post-lock clock rejects); concurrent vacancy close vs policy-locked submission; audit write failure rolls back both archival and activation.
- `CT-19` (Stage 4B.6 follow-up): Injected unrelated PostgreSQL `P2002` unique violation during submission is NOT retried as an application-number collision (`1` attempt only).

---

## 44–45. Database Safety, Test Isolation & Security Backlog

- `mso_recruitment.public` remains strictly read-only (`20` tables, `roles = 5`, remaining 19 tables `0`, `10` migrations). Future tests use allowlisted disposable prefixes `stage4b6a_it` / `stage4b6a_e2e`.
- Preserves historical security backlog (`docs/SECURITY.md` §15–16: `41` workspace / `29` prod advisories; unresolved Stage 4B.7 `multer@2.0.2` -> `>=2.5.0` gate; unresolved P1/P2 HTTP advisories). System is **not production-ready**.

---

## 46. Exact Implementation Roadmap (Stages `4B.6A.3`..`4B.6A.7`)

- **4B.6A.3 (Domain, Ports & Phase A Migration):** `modules/privacy-policy/domain/**`, ports, `schema.prisma`, Migration 1 (Phase A), `postgres-test-harness.ts` prefixes, `DM-01`..`DM-10` & `DB-01`..`DB-13`. Dev DB execution separately approved.
- **4B.6A.4 (Persistence Adapters):** `PrismaPrivacyPolicyRepository`, `PrismaActivePrivacyPolicyProvider`, 64-bit advisory lock helpers on `PrismaUnitOfWork`, `PersistenceModule`, `CT-01`..`CT-05`.
- **4B.6A.5 (Use Cases, Markdown Validator & Phase B Cutover):** Requires prior exact-version approval of `marked` (`OD-04`). Implements 8 use cases (incl. `OD-02` & `OD-05`), `MarkdownPrivacyPolicyContentValidator`, cuts over `SubmitPublicApplicationUseCase` (removing env fallback), adds Migration 2 (Phase B post-cutover `BEFORE INSERT` trigger), runs `UC-01`..`UC-16`, `PI-01`..`PI-12`, `CS-01`..`CS-14`, `DB-14`..`DB-18`, `CT-06`..`CT-18`, + 384 regression baseline.
- **4B.6A.6 (HTTP API, RBAC & Audit):** Admin & public controllers (`no-store` & `no-cache`+strong `ETag`), Zod DTOs, exception filter mappings, `HT-01`..`HT-14`.
- **4B.6A.7 (PostgreSQL Integration & HTTP E2E):** Full E2E + `CT-01`..`CT-19` + parallel PG + non-DB regression + DB preservation check.

---

## 47. Separately Gated Prerequisites (No Re-Request of `OD-01`..`06`)

All six `OD-01`..`06` decisions are **APPROVED**. Only the following separate execution/governance gates remain:
1. Exact `marked` package version & security approval prior to Stage 4B.6A.5 (`OD-04`).
2. Separate approval to execute Phase A / Phase B migrations against `mso_recruitment.public`.
3. Company legal approval of version `1.0` privacy policy copy and retention schedule (`PO-4B.6-07`, `OD-06`).
4. Stage 4B.7 Multer security remediation (`>=2.5.0`) and pre-production P1/P2 security remediation.

---

## 48–50. Risks, Files & Final Recommendation

- **Risks:** Pending `marked` version audit (`OD-04`), unseeded dev `permissions`/`menus` (Stage 3C.5), pending legal copy (`PO-4B.6-07`), and pre-existing security backlog.
- **Files Changed:** `docs/STAGE-4B.6A.2-PRIVACY-POLICY-MANAGEMENT-TECHNICAL-DESIGN.md`, `docs/STAGE-4B.6A.2-TECHNICAL-DESIGN-REVIEW-FIX-REPORT.md`, and reconciled living docs (`PROJECT.md`, `ARCHITECTURE.md`, `DATABASE.md`, `SECURITY.md`, `RMS-PROJECT-STATUS-AND-ROADMAP-AUDIT.md`).
- **Final Recommendation:** All six review findings (`TD-01`..`TD-06`) are **Design Resolved** and all six decisions (`OD-01`..`OD-06`) are incorporated.

**Current Status:** **STAGE 4B.6A.2 — TECHNICAL DESIGN REVIEW FIX COMPLETED — WAITING FOR INDEPENDENT REVIEW & PRODUCT OWNER APPROVAL**
