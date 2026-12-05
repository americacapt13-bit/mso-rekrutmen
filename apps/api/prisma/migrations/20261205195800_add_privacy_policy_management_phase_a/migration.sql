-- =============================================================================
-- Stage 4B.6A.3 — Privacy Policy Management (Phase A Additive Migration)
-- Review Fix Revision (R01: Explicit Transaction, R02: search_path Safety,
--                      R04: Domain/DB Lifecycle & Whitespace Consistency)
-- =============================================================================
-- Additive, non-destructive, explicitly transactional migration introducing:
--   1. `privacy_policies` table with lifecycle constraints & single-active index
--   2. `trg_protect_privacy_policy_lifecycle` (BEFORE INSERT OR UPDATE OR DELETE)
--   3. `trg_enforce_replacement_on_policy_archive` (DEFERRABLE INITIALLY DEFERRED)
--   4. Nullable `job_applications.privacy_policy_id` + composite FK (id, version)
--   5. `trg_protect_job_application_consent_immutability` (BEFORE UPDATE)
--   6. Phase A `trg_enforce_application_policy_published` (BEFORE INSERT)
--
-- Preserves all existing historical rows, constraints, indexes, and triggers.
-- Does NOT seed any Privacy Policy records or permissions (`PO-4B.6-07`).
-- Does NOT include Phase B post-cutover enforcement (deferred to Stage 4B.6A.5).
-- =============================================================================

BEGIN;

-- 1. Preflight verification against current_schema() (safe for disposable schemas)
DO $$
DECLARE
  v_has_job_applications BOOLEAN;
  v_has_stage_history_trigger BOOLEAN;
  v_has_privacy_policies BOOLEAN;
BEGIN
  SELECT EXISTS (
    SELECT 1
    FROM information_schema.tables
    WHERE table_schema = current_schema()
      AND table_name = 'job_applications'
  ) INTO v_has_job_applications;

  IF NOT v_has_job_applications THEN
    RAISE EXCEPTION 'PREFLIGHT FAILED: Expected table "job_applications" is missing in schema "%".', current_schema();
  END IF;

  SELECT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_trigger t
    JOIN pg_catalog.pg_class c ON c.oid = t.tgrelid
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = current_schema()
      AND c.relname = 'application_stage_histories'
      AND t.tgname = 'trg_protect_stage_histories_immutability'
      AND NOT t.tgisinternal
  ) INTO v_has_stage_history_trigger;

  IF NOT v_has_stage_history_trigger THEN
    RAISE EXCEPTION 'PREFLIGHT FAILED: Expected immutability trigger "trg_protect_stage_histories_immutability" is missing in schema "%".', current_schema();
  END IF;

  SELECT EXISTS (
    SELECT 1
    FROM information_schema.tables
    WHERE table_schema = current_schema()
      AND table_name = 'privacy_policies'
  ) INTO v_has_privacy_policies;

  IF v_has_privacy_policies THEN
    RAISE EXCEPTION 'PREFLIGHT FAILED: Table "privacy_policies" already exists in schema "%".', current_schema();
  END IF;
END $$;

-- 2. Create `privacy_policies` table
CREATE TABLE "privacy_policies" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "version" VARCHAR(20) NOT NULL,
  "title" VARCHAR(255) NOT NULL,
  "content" TEXT NOT NULL,
  "content_format" VARCHAR(20) NOT NULL DEFAULT 'MARKDOWN',
  "content_sha256" CHAR(64) NOT NULL,
  "status" VARCHAR(20) NOT NULL DEFAULT 'DRAFT',
  "change_notes" TEXT,
  "revision" INTEGER NOT NULL DEFAULT 1,
  "created_by_id" UUID NOT NULL,
  "updated_by_id" UUID,
  "published_by_id" UUID,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "published_at" TIMESTAMPTZ(6),
  "archived_at" TIMESTAMPTZ(6),

  CONSTRAINT "privacy_policies_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "uq_privacy_policies_version" UNIQUE ("version"),
  CONSTRAINT "uq_privacy_policies_id_version" UNIQUE ("id", "version"),
  CONSTRAINT "privacy_policies_created_by_id_fkey"
    FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "privacy_policies_updated_by_id_fkey"
    FOREIGN KEY ("updated_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "privacy_policies_published_by_id_fkey"
    FOREIGN KEY ("published_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE,

  -- Canonical ASCII MAJOR.MINOR (max 9 digits each, max 19 chars, no leading zeros, no 0.0, no trailing newline)
  CONSTRAINT "chk_privacy_policies_version_format"
    CHECK (
      "version" ~ '^(0|[1-9][0-9]{0,8})\.(0|[1-9][0-9]{0,8})$'
      AND "version" !~ E'[\r\n]'
      AND length("version") <= 19
      AND "version" <> '0.0'
    ),
  -- Reject empty or whitespace-only title (ASCII spaces/tabs/CR/LF + Unicode whitespace)
  CONSTRAINT "chk_privacy_policies_title_non_empty"
    CHECK (
      NOT ("title" ~ E'^[\\s\\u00A0\\u1680\\u2000-\\u200A\\u2028\\u2029\\u202F\\u205F\\u3000\\uFEFF]*$')
      AND length("title") <= 255
    ),
  -- Reject empty or whitespace-only content while preserving valid multiline Markdown (<= 256 KiB UTF-8)
  CONSTRAINT "chk_privacy_policies_content_non_empty"
    CHECK (
      NOT ("content" ~ E'^[\\s\\u00A0\\u1680\\u2000-\\u200A\\u2028\\u2029\\u202F\\u205F\\u3000\\uFEFF]*$')
      AND octet_length("content") <= 262144
    ),
  CONSTRAINT "chk_privacy_policies_content_format"
    CHECK ("content_format" IN ('MARKDOWN')),
  CONSTRAINT "chk_privacy_policies_sha256_hex"
    CHECK ("content_sha256" ~ '^[0-9a-f]{64}$' AND "content_sha256" !~ E'[\r\n]'),
  CONSTRAINT "chk_privacy_policies_status"
    CHECK ("status" IN ('DRAFT', 'ACTIVE', 'ARCHIVED')),
  CONSTRAINT "chk_privacy_policies_revision_positive"
    CHECK ("revision" >= 1),
  CONSTRAINT "chk_privacy_policies_lifecycle_timestamps"
    CHECK (
      ("status" = 'DRAFT'    AND "published_at" IS NULL     AND "published_by_id" IS NULL     AND "archived_at" IS NULL) OR
      ("status" = 'ACTIVE'   AND "published_at" IS NOT NULL AND "published_by_id" IS NOT NULL AND "archived_at" IS NULL) OR
      ("status" = 'ARCHIVED' AND "published_at" IS NOT NULL AND "published_by_id" IS NOT NULL AND "archived_at" IS NOT NULL AND "archived_at" >= "published_at")
    )
);

-- 3. Indexes on `privacy_policies`
CREATE UNIQUE INDEX "uq_privacy_policies_single_active"
  ON "privacy_policies" ((1))
  WHERE "status" = 'ACTIVE';

CREATE INDEX "privacy_policies_status_order_idx"
  ON "privacy_policies" ("status", "published_at" DESC, "created_at" DESC, "id" DESC);

-- 4. Lifecycle protection trigger (`TD-03`, `R02`, `R04`)
CREATE OR REPLACE FUNCTION protect_privacy_policy_lifecycle()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'DRAFT' THEN
      RAISE EXCEPTION 'LIFECYCLE VIOLATION: privacy_policies rows must be inserted in DRAFT status (got: %)', NEW.status;
    END IF;
    IF NEW.revision <> 1 THEN
      RAISE EXCEPTION 'LIFECYCLE VIOLATION: new privacy_policies draft must start at revision 1 (got: %)', NEW.revision;
    END IF;
    IF NEW.updated_by_id IS NOT NULL THEN
      RAISE EXCEPTION 'LIFECYCLE VIOLATION: new privacy_policies draft must have NULL updated_by_id';
    END IF;
    IF NEW.updated_at IS DISTINCT FROM NEW.created_at THEN
      RAISE EXCEPTION 'LIFECYCLE VIOLATION: new privacy_policies draft must initialize updated_at equal to created_at';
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
        IF NEW.revision IS DISTINCT FROM (OLD.revision + 1) THEN
          RAISE EXCEPTION 'CONCURRENCY VIOLATION: draft update (%) must increment revision by exactly 1', OLD.id;
        END IF;
        RETURN NEW;
      ELSIF NEW.status = 'ACTIVE' THEN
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
        IF NEW.updated_at IS DISTINCT FROM NEW.published_at THEN
          RAISE EXCEPTION 'LIFECYCLE VIOLATION: DRAFT -> ACTIVE activation (%) must set updated_at equal to published_at', OLD.id;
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
      IF NEW.updated_at IS DISTINCT FROM NEW.archived_at THEN
        RAISE EXCEPTION 'LIFECYCLE VIOLATION: ACTIVE -> ARCHIVED transition (%) must set updated_at equal to archived_at', OLD.id;
      END IF;
      RETURN NEW;
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_protect_privacy_policy_lifecycle
BEFORE INSERT OR UPDATE OR DELETE ON "privacy_policies"
FOR EACH ROW EXECUTE FUNCTION protect_privacy_policy_lifecycle();

-- 5. Deferred replacement-only archival constraint trigger (`TD-03`, `OD-06`, `R02`)
-- Resolves target relation strictly in TG_TABLE_SCHEMA with locked search_path = pg_catalog
CREATE OR REPLACE FUNCTION enforce_replacement_on_policy_archive()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
DECLARE
  v_has_active BOOLEAN;
BEGIN
  EXECUTE pg_catalog.format(
    'SELECT EXISTS (SELECT 1 FROM %I.%I WHERE "status" = ''ACTIVE'')',
    TG_TABLE_SCHEMA,
    'privacy_policies'
  ) INTO v_has_active;

  IF NOT v_has_active THEN
    RAISE EXCEPTION 'LIFECYCLE VIOLATION: cannot commit archival of active privacy_policy (%) without an active replacement', OLD.id;
  END IF;
  RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER trg_enforce_replacement_on_policy_archive
AFTER UPDATE OF "status" ON "privacy_policies"
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW
WHEN (OLD.status = 'ACTIVE' AND NEW.status = 'ARCHIVED')
EXECUTE FUNCTION enforce_replacement_on_policy_archive();

-- 6. Additive nullable consent reference + composite FK on `job_applications` (`PO-4B.6A-07`, `AR-03`)
ALTER TABLE "job_applications"
  ADD COLUMN "privacy_policy_id" UUID;

ALTER TABLE "job_applications"
  ADD CONSTRAINT "job_applications_privacy_policy_fkey"
  FOREIGN KEY ("privacy_policy_id", "privacy_policy_version")
  REFERENCES "privacy_policies" ("id", "version")
  ON DELETE RESTRICT
  ON UPDATE RESTRICT;

CREATE INDEX "job_applications_privacy_policy_id_consent_idx"
  ON "job_applications" ("privacy_policy_id", "privacy_consent_at" DESC, "id" DESC);

-- 7. Consent evidence immutability trigger on `job_applications` (`AR-06`, `R02`)
CREATE OR REPLACE FUNCTION protect_job_application_consent_immutability()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  IF NEW.privacy_policy_id      IS DISTINCT FROM OLD.privacy_policy_id
     OR NEW.privacy_policy_version IS DISTINCT FROM OLD.privacy_policy_version
     OR NEW.privacy_consent_at     IS DISTINCT FROM OLD.privacy_consent_at
  THEN
    RAISE EXCEPTION 'IMMUTABILITY VIOLATION: job_applications consent evidence (id=%) cannot be modified', OLD.id;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_protect_job_application_consent_immutability
BEFORE UPDATE ON "job_applications"
FOR EACH ROW EXECUTE FUNCTION protect_job_application_consent_immutability();

-- 8. Phase A published-policy reference validation trigger (`TD-01` Phase A, `R02`)
-- Resolves target relation strictly in TG_TABLE_SCHEMA with locked search_path = pg_catalog
CREATE OR REPLACE FUNCTION enforce_application_policy_published()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
DECLARE
  v_status VARCHAR(20);
BEGIN
  IF NEW.privacy_policy_id IS NOT NULL THEN
    EXECUTE pg_catalog.format(
      'SELECT "status" FROM %I.%I WHERE "id" = $1',
      TG_TABLE_SCHEMA,
      'privacy_policies'
    ) INTO v_status USING NEW.privacy_policy_id;

    IF v_status IS NULL OR v_status = 'DRAFT' THEN
      RAISE EXCEPTION 'CONSENT INTEGRITY VIOLATION: job_applications cannot reference missing or DRAFT privacy_policy (%)', NEW.privacy_policy_id;
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_enforce_application_policy_published
BEFORE INSERT ON "job_applications"
FOR EACH ROW EXECUTE FUNCTION enforce_application_policy_published();

COMMIT;
