-- ============================================================================
-- Stage 4B.3 Additive Forward Migration: add_idempotency_and_email_outbox
-- Approved Design Reference:
--   - docs/STAGE-4B.2-CANDIDATE-PUBLIC-APPLICATION-DESIGN.md
--   - docs/reports/PHASE-1.4-B-SCHEMA-RECONCILIATION-REPORT.md
--
-- EXECUTION POLICY:
-- 1. Purely additive migration: creates `idempotency_records` and `email_outbox`
--    without altering existing tables, rows, constraints, indexes, or triggers.
-- 2. Explicit BEGIN / COMMIT transaction boundary.
-- 3. Preflight verifies existing recruitment baseline invariants and fails
--    closed before any DDL is applied if drift or incompatible data is detected.
-- ============================================================================

BEGIN;

-- ----------------------------------------------------------------------------
-- 1. Preflight Verification (Existing Schema & Data Compatibility)
-- ----------------------------------------------------------------------------
DO $$
DECLARE
    v_existing_idempotency BOOLEAN;
    v_existing_outbox BOOLEAN;
    v_has_active_app_index BOOLEAN;
    v_has_stage_history_trigger BOOLEAN;
    v_invalid_candidate_rows INTEGER;
    v_invalid_application_rows INTEGER;
    v_duplicate_active_apps INTEGER;
BEGIN
    SELECT EXISTS (
        SELECT 1
        FROM information_schema.tables
        WHERE table_schema = current_schema()
          AND table_name = 'idempotency_records'
    ) INTO v_existing_idempotency;

    IF v_existing_idempotency THEN
        RAISE EXCEPTION
          'PREFLIGHT FAILED: Table "idempotency_records" already exists in schema "%". Aborting additive migration.',
          current_schema();
    END IF;

    SELECT EXISTS (
        SELECT 1
        FROM information_schema.tables
        WHERE table_schema = current_schema()
          AND table_name = 'email_outbox'
    ) INTO v_existing_outbox;

    IF v_existing_outbox THEN
        RAISE EXCEPTION
          'PREFLIGHT FAILED: Table "email_outbox" already exists in schema "%". Aborting additive migration.',
          current_schema();
    END IF;

    SELECT EXISTS (
        SELECT 1
        FROM pg_indexes
        WHERE schemaname = current_schema()
          AND tablename = 'job_applications'
          AND indexname = 'uq_active_application_per_candidate_vacancy'
    ) INTO v_has_active_app_index;

    IF NOT v_has_active_app_index THEN
        RAISE EXCEPTION
          'PREFLIGHT FAILED: Expected partial unique index "uq_active_application_per_candidate_vacancy" is missing on "job_applications".';
    END IF;

    SELECT EXISTS (
        SELECT 1
        FROM pg_trigger t
        JOIN pg_class c ON c.oid = t.tgrelid
        JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = current_schema()
          AND c.relname = 'application_stage_histories'
          AND t.tgname = 'trg_protect_stage_histories_immutability'
          AND NOT t.tgisinternal
    ) INTO v_has_stage_history_trigger;

    IF NOT v_has_stage_history_trigger THEN
        RAISE EXCEPTION
          'PREFLIGHT FAILED: Expected immutability trigger "trg_protect_stage_histories_immutability" is missing on "application_stage_histories".';
    END IF;

    SELECT COUNT(*) INTO v_invalid_candidate_rows
    FROM "candidate_profiles"
    WHERE "email" = ''
       OR "email" <> lower(trim("email"))
       OR "name" = ''
       OR "name" <> trim("name");

    IF v_invalid_candidate_rows > 0 THEN
        RAISE EXCEPTION
          'PREFLIGHT FAILED: Found % incompatible candidate_profiles rows violating email/name normalization invariants.',
          v_invalid_candidate_rows;
    END IF;

    SELECT COUNT(*) INTO v_invalid_application_rows
    FROM "job_applications"
    WHERE "candidate_name_snapshot" = ''
       OR "candidate_name_snapshot" <> trim("candidate_name_snapshot")
       OR "privacy_policy_version" = ''
       OR "privacy_policy_version" <> trim("privacy_policy_version");

    IF v_invalid_application_rows > 0 THEN
        RAISE EXCEPTION
          'PREFLIGHT FAILED: Found % incompatible job_applications rows violating snapshot/privacy_policy_version invariants.',
          v_invalid_application_rows;
    END IF;

    SELECT COUNT(*) INTO v_duplicate_active_apps
    FROM (
        SELECT "candidate_id", "vacancy_id"
        FROM "job_applications"
        WHERE "status" IN ('SUBMITTED', 'SCREENING', 'SHORTLISTED', 'INTERVIEW', 'OFFER')
        GROUP BY "candidate_id", "vacancy_id"
        HAVING COUNT(*) > 1
    ) dup;

    IF v_duplicate_active_apps > 0 THEN
        RAISE EXCEPTION
          'PREFLIGHT FAILED: Found % (candidate_id, vacancy_id) pairs with multiple active job_applications.',
          v_duplicate_active_apps;
    END IF;
END $$;

-- ----------------------------------------------------------------------------
-- 2. CreateTable: idempotency_records
-- ----------------------------------------------------------------------------
CREATE TABLE "idempotency_records" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "scope" VARCHAR(100) NOT NULL,
    "idempotency_key" VARCHAR(128) NOT NULL,
    "request_hash" VARCHAR(64) NOT NULL,
    "status" VARCHAR(20) NOT NULL DEFAULT 'PROCESSING',
    "response_code" INTEGER,
    "response_body" JSONB,
    "locked_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_at" TIMESTAMPTZ(6) NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "idempotency_records_pkey" PRIMARY KEY ("id")
);

-- CreateIndex: Composite uniqueness (scope, idempotency_key) & expiry cleanup index
CREATE UNIQUE INDEX "uq_idempotency_scope_key"
    ON "idempotency_records"("scope", "idempotency_key");

CREATE INDEX "idempotency_records_expires_at_idx"
    ON "idempotency_records"("expires_at");

-- CheckConstraints: idempotency_records
ALTER TABLE "idempotency_records" ADD CONSTRAINT "chk_idempotency_records_scope_not_empty"
CHECK ("scope" <> '' AND "scope" = lower(trim("scope")));

ALTER TABLE "idempotency_records" ADD CONSTRAINT "chk_idempotency_records_key_format"
CHECK (
    char_length("idempotency_key") BETWEEN 1 AND 128
    AND "idempotency_key" !~ '[[:cntrl:]]'
);

ALTER TABLE "idempotency_records" ADD CONSTRAINT "chk_idempotency_records_request_hash_sha256"
CHECK ("request_hash" ~ '^[0-9a-f]{64}$');

ALTER TABLE "idempotency_records" ADD CONSTRAINT "chk_idempotency_records_status"
CHECK ("status" IN ('PROCESSING', 'COMPLETED'));

ALTER TABLE "idempotency_records" ADD CONSTRAINT "chk_idempotency_records_status_response_consistency"
CHECK (
    (
        "status" = 'PROCESSING'
        AND "response_code" IS NULL
        AND "response_body" IS NULL
    )
    OR
    (
        "status" = 'COMPLETED'
        AND "response_code" IS NOT NULL
        AND "response_code" BETWEEN 100 AND 599
        AND "response_body" IS NOT NULL
    )
);

ALTER TABLE "idempotency_records" ADD CONSTRAINT "chk_idempotency_records_expiry_after_lock"
CHECK ("expires_at" > "locked_at");

-- ----------------------------------------------------------------------------
-- 3. CreateTable: email_outbox
-- ----------------------------------------------------------------------------
CREATE TABLE "email_outbox" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "recipient" VARCHAR(255) NOT NULL,
    "subject" VARCHAR(255) NOT NULL,
    "template" VARCHAR(100) NOT NULL,
    "payload" JSONB NOT NULL,
    "status" VARCHAR(20) NOT NULL DEFAULT 'PENDING',
    "retry_count" INTEGER NOT NULL DEFAULT 0,
    "next_retry_at" TIMESTAMPTZ(6),
    "lease_token" UUID,
    "lease_expires_at" TIMESTAMPTZ(6),
    "sent_at" TIMESTAMPTZ(6),
    "error_message" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "email_outbox_pkey" PRIMARY KEY ("id")
);

-- CreateIndex: Worker claim polling index & lease fencing token index
CREATE INDEX "email_outbox_claim_idx"
    ON "email_outbox"("status", "next_retry_at", "lease_expires_at", "created_at");

CREATE INDEX "email_outbox_lease_token_idx"
    ON "email_outbox"("lease_token");

-- CheckConstraints: email_outbox
ALTER TABLE "email_outbox" ADD CONSTRAINT "chk_email_outbox_recipient_not_empty"
CHECK ("recipient" <> '' AND "recipient" = lower(trim("recipient")));

ALTER TABLE "email_outbox" ADD CONSTRAINT "chk_email_outbox_subject_not_empty"
CHECK ("subject" <> '' AND "subject" = trim("subject"));

ALTER TABLE "email_outbox" ADD CONSTRAINT "chk_email_outbox_template_not_empty"
CHECK ("template" <> '' AND "template" = trim("template"));

ALTER TABLE "email_outbox" ADD CONSTRAINT "chk_email_outbox_status"
CHECK ("status" IN ('PENDING', 'PROCESSING', 'SENT', 'FAILED'));

ALTER TABLE "email_outbox" ADD CONSTRAINT "chk_email_outbox_retry_count"
CHECK ("retry_count" >= 0);

ALTER TABLE "email_outbox" ADD CONSTRAINT "chk_email_outbox_lease_pair"
CHECK (
    ("lease_token" IS NULL AND "lease_expires_at" IS NULL)
    OR ("lease_token" IS NOT NULL AND "lease_expires_at" IS NOT NULL)
);

ALTER TABLE "email_outbox" ADD CONSTRAINT "chk_email_outbox_sent_consistency"
CHECK (
    ("status" = 'SENT' AND "sent_at" IS NOT NULL)
    OR ("status" <> 'SENT' AND "sent_at" IS NULL)
);

COMMIT;
