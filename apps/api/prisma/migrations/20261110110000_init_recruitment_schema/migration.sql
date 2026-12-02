-- ========================================================================
-- TAHAP 1: PREFLIGHT VALIDATION & SAFE CANDIDATE_PROFILE REFACTORING
-- ========================================================================

-- 1.1 Tambahkan kolom identitas baru sebagai NULLABLE terlebih dahulu
ALTER TABLE "candidate_profiles"
ADD COLUMN IF NOT EXISTS "name" VARCHAR(255),
ADD COLUMN IF NOT EXISTS "email" VARCHAR(255);

-- 1.2 Backfill data identitas murni dari tabel users relasional yang sudah ada
UPDATE "candidate_profiles" cp
SET
    "name" = trim(u."name"),
    "email" = lower(trim(u."email"))
FROM "users" u
WHERE cp."user_id" = u."id";

-- 1.3 PREFLIGHT CHECK KETAT: Periksa anomali sebelum membuat constraint NOT NULL & UNIQUE
DO $$
DECLARE
    v_orphan_count INTEGER;
    v_invalid_email_count INTEGER;
    v_duplicate_email_count INTEGER;
    v_empty_name_count INTEGER;
BEGIN
    -- Periksa data profil tanpa user valid
    SELECT COUNT(*) INTO v_orphan_count
    FROM "candidate_profiles" cp
    WHERE cp."user_id" IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM "users" u WHERE u."id" = cp."user_id");

    IF v_orphan_count > 0 THEN
        RAISE EXCEPTION 'PREFLIGHT CHECK FAILED: Ditemukan % baris candidate_profiles tanpa data user valid. Migrasi dibatalkan. Lakukan resolusi manual.', v_orphan_count;
    END IF;

    -- Periksa email kosong atau tidak berformat dasar dari candidate_profiles
    -- Catatan: Validasi regex ini merupakan pemeriksaan format struktural dasar, bukan validasi penuh RFC 5322
    SELECT COUNT(*) INTO v_invalid_email_count
    FROM "candidate_profiles" cp
    WHERE cp."email" IS NULL
       OR trim(cp."email") = ''
       OR cp."email" !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$';

    IF v_invalid_email_count > 0 THEN
        RAISE EXCEPTION 'PREFLIGHT CHECK FAILED: Ditemukan % baris candidate_profiles dengan email kosong atau malformed. Migrasi dibatalkan.', v_invalid_email_count;
    END IF;

    -- Periksa nama kosong dari users
    SELECT COUNT(*) INTO v_empty_name_count
    FROM "candidate_profiles" cp
    WHERE cp."name" IS NULL OR trim(cp."name") = '';

    IF v_empty_name_count > 0 THEN
        RAISE EXCEPTION 'PREFLIGHT CHECK FAILED: Ditemukan % baris candidate_profiles dengan nama kosong. Migrasi dibatalkan.', v_empty_name_count;
    END IF;

    -- Periksa duplikasi email setelah normalisasi kanonik
    SELECT COUNT(*) INTO v_duplicate_email_count
    FROM (
        SELECT lower(trim("email")) AS norm_email
        FROM "candidate_profiles"
        GROUP BY lower(trim("email"))
        HAVING COUNT(*) > 1
    ) duplicates;

    IF v_duplicate_email_count > 0 THEN
        RAISE EXCEPTION 'PREFLIGHT CHECK FAILED: Ditemukan % duplikasi email setelah normalisasi pada candidate_profiles. Automated merging/deletion dilarang. Lakukan resolusi DBA manual.', v_duplicate_email_count;
    END IF;
END $$;

-- 1.4 Setelah 100% data valid, terapkan NOT NULL dan UNIQUE INDEX
ALTER TABLE "candidate_profiles"
ALTER COLUMN "name" SET NOT NULL,
ALTER COLUMN "email" SET NOT NULL;

CREATE UNIQUE INDEX "candidate_profiles_email_key" ON "candidate_profiles"("email");

-- 1.5 Lepas keterikatan mandatory 1:1 ke users
ALTER TABLE "candidate_profiles" DROP CONSTRAINT IF EXISTS "candidate_profiles_user_id_fkey";
ALTER TABLE "candidate_profiles" DROP CONSTRAINT IF EXISTS "candidate_profiles_user_id_key";
DROP INDEX IF EXISTS "candidate_profiles_user_id_key";
ALTER TABLE "candidate_profiles" ALTER COLUMN "user_id" DROP NOT NULL;

-- 1.6 Pasang Foreign Key baru (ON DELETE SET NULL) dan UNIQUE INDEX STANDAR untuk Post-MVP
ALTER TABLE "candidate_profiles" ADD CONSTRAINT "candidate_profiles_user_id_fkey"
FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Unique index standar mengizinkan banyak baris bernilai NULL (NULLS DISTINCT default di PostgreSQL)
CREATE UNIQUE INDEX "candidate_profiles_user_id_key" ON "candidate_profiles"("user_id");

-- 1.7 Pasang CHECK constraints pada candidate_profiles (Sintaks divalidasi presisi)
ALTER TABLE "candidate_profiles" ADD CONSTRAINT "chk_candidate_profiles_email_normalized"
CHECK ("email" <> '' AND "email" = lower(trim("email")));

ALTER TABLE "candidate_profiles" ADD CONSTRAINT "chk_candidate_profiles_name_not_empty"
CHECK ("name" <> '' AND "name" = trim("name"));

-- ========================================================================
-- TAHAP 2: PEMBUATAN TABEL REKRUTMEN BESERTA CHECK CONSTRAINTS LENGKAP
-- ========================================================================

-- 2.1 Tabel departments
CREATE TABLE "departments" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "name" VARCHAR(100) NOT NULL,
    "code" VARCHAR(20) NOT NULL,
    "description" TEXT,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    CONSTRAINT "departments_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "departments_code_key" ON "departments"("code");
CREATE INDEX "departments_is_active_idx" ON "departments"("is_active");
ALTER TABLE "departments" ADD CONSTRAINT "chk_departments_code_format"
CHECK ("code" <> '' AND "code" = upper(trim("code")));

-- 2.2 Tabel job_vacancies
CREATE TABLE "job_vacancies" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "department_id" UUID NOT NULL,
    "title" VARCHAR(255) NOT NULL,
    "slug" VARCHAR(255) NOT NULL,
    "description" TEXT NOT NULL,
    "requirements" TEXT NOT NULL,
    "employment_type" VARCHAR(50) NOT NULL DEFAULT 'FULL_TIME',
    "work_location" VARCHAR(100) NOT NULL,
    "status" VARCHAR(30) NOT NULL DEFAULT 'DRAFT',
    "quota" INTEGER,
    "published_at" TIMESTAMPTZ(6),
    "closing_at" TIMESTAMPTZ(6),
    "created_by_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    CONSTRAINT "job_vacancies_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "job_vacancies_slug_key" ON "job_vacancies"("slug");
CREATE INDEX "job_vacancies_department_id_idx" ON "job_vacancies"("department_id");
CREATE INDEX "job_vacancies_status_idx" ON "job_vacancies"("status");
CREATE INDEX "job_vacancies_published_at_idx" ON "job_vacancies"("published_at");
CREATE INDEX "job_vacancies_lookup_idx" ON "job_vacancies"("status", "published_at" DESC);
ALTER TABLE "job_vacancies" ADD CONSTRAINT "job_vacancies_department_id_fkey"
FOREIGN KEY ("department_id") REFERENCES "departments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "job_vacancies" ADD CONSTRAINT "job_vacancies_created_by_id_fkey"
FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- CHECK constraints job_vacancies
ALTER TABLE "job_vacancies" ADD CONSTRAINT "chk_job_vacancies_slug_normalized"
CHECK ("slug" <> '' AND "slug" = lower(trim("slug")));
ALTER TABLE "job_vacancies" ADD CONSTRAINT "chk_job_vacancies_status"
CHECK ("status" IN ('DRAFT', 'OPEN', 'PAUSED', 'CLOSED', 'ARCHIVED'));
ALTER TABLE "job_vacancies" ADD CONSTRAINT "chk_job_vacancies_employment_type"
CHECK ("employment_type" IN ('FULL_TIME', 'PART_TIME', 'CONTRACT', 'INTERNSHIP'));
ALTER TABLE "job_vacancies" ADD CONSTRAINT "chk_job_vacancies_dates"
CHECK ("closing_at" IS NULL OR "published_at" IS NULL OR "closing_at" > "published_at");
ALTER TABLE "job_vacancies" ADD CONSTRAINT "chk_job_vacancies_quota"
CHECK ("quota" IS NULL OR "quota" > 0);

-- 2.3 Tabel job_applications
CREATE TABLE "job_applications" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "application_number" VARCHAR(50) NOT NULL,
    "vacancy_id" UUID NOT NULL,
    "candidate_id" UUID NOT NULL,
    "candidate_name_snapshot" VARCHAR(255) NOT NULL,
    "candidate_phone_snapshot" VARCHAR(30),
    "status" VARCHAR(30) NOT NULL DEFAULT 'SUBMITTED',
    "applied_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "current_stage_changed_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "assigned_recruiter_id" UUID,
    "cover_letter" TEXT,
    "rejection_reason" TEXT,
    "withdrawn_reason" TEXT,
    "privacy_consent_at" TIMESTAMPTZ(6) NOT NULL,
    "privacy_policy_version" VARCHAR(20) NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    CONSTRAINT "job_applications_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "job_applications_id_candidate_key" UNIQUE ("id", "candidate_id")
);
CREATE UNIQUE INDEX "job_applications_application_number_key" ON "job_applications"("application_number");
CREATE INDEX "job_applications_candidate_id_idx" ON "job_applications"("candidate_id");
CREATE INDEX "job_applications_status_idx" ON "job_applications"("status");
CREATE INDEX "job_applications_pipeline_idx" ON "job_applications"("vacancy_id", "status");
CREATE INDEX "job_applications_assigned_recruiter_id_idx" ON "job_applications"("assigned_recruiter_id");
ALTER TABLE "job_applications" ADD CONSTRAINT "job_applications_vacancy_id_fkey"
FOREIGN KEY ("vacancy_id") REFERENCES "job_vacancies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "job_applications" ADD CONSTRAINT "job_applications_candidate_id_fkey"
FOREIGN KEY ("candidate_id") REFERENCES "candidate_profiles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "job_applications" ADD CONSTRAINT "job_applications_assigned_recruiter_id_fkey"
FOREIGN KEY ("assigned_recruiter_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Partial Unique Index Re-Application Policy
CREATE UNIQUE INDEX "uq_active_application_per_candidate_vacancy"
ON "job_applications" ("candidate_id", "vacancy_id")
WHERE "status" IN ('SUBMITTED', 'SCREENING', 'SHORTLISTED', 'INTERVIEW', 'OFFER');

-- CHECK constraints job_applications
ALTER TABLE "job_applications" ADD CONSTRAINT "chk_job_applications_status"
CHECK ("status" IN ('SUBMITTED', 'SCREENING', 'SHORTLISTED', 'INTERVIEW', 'OFFER', 'REJECTED', 'WITHDRAWN', 'HIRED'));
ALTER TABLE "job_applications" ADD CONSTRAINT "chk_job_applications_policy_version"
CHECK ("privacy_policy_version" <> '' AND "privacy_policy_version" = trim("privacy_policy_version"));
ALTER TABLE "job_applications" ADD CONSTRAINT "chk_job_applications_name_snapshot"
CHECK ("candidate_name_snapshot" <> '' AND "candidate_name_snapshot" = trim("candidate_name_snapshot"));

-- 2.4 Tabel candidate_documents (Pilihan 1 — Termasuk Kolom Worker Fencing & Retry)
CREATE TABLE "candidate_documents" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "candidate_id" UUID NOT NULL,
    "application_id" UUID,
    "document_type" VARCHAR(50) NOT NULL DEFAULT 'CV',
    "original_filename" VARCHAR(255) NOT NULL,
    "storage_key" VARCHAR(500) NOT NULL,
    "mime_type" VARCHAR(100) NOT NULL,
    "size_bytes" BIGINT NOT NULL,
    "checksum_sha256" VARCHAR(64),
    "scan_status" VARCHAR(30) NOT NULL DEFAULT 'PENDING',
    "lease_owner" VARCHAR(100),
    "lease_token" UUID,
    "lease_expires_at" TIMESTAMPTZ(6),
    "retry_count" INT NOT NULL DEFAULT 0,
    "next_retry_at" TIMESTAMPTZ(6),
    "failure_code" VARCHAR(50),
    "uploaded_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    CONSTRAINT "candidate_documents_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "candidate_documents_storage_key_key" ON "candidate_documents"("storage_key");
CREATE INDEX "candidate_documents_candidate_id_idx" ON "candidate_documents"("candidate_id");
CREATE INDEX "candidate_documents_application_id_idx" ON "candidate_documents"("application_id");
CREATE INDEX "candidate_documents_claim_idx" ON "candidate_documents"("scan_status", "next_retry_at", "lease_expires_at", "created_at");
CREATE INDEX "candidate_documents_lease_token_idx" ON "candidate_documents"("lease_token");
ALTER TABLE "candidate_documents" ADD CONSTRAINT "candidate_documents_candidate_id_fkey"
FOREIGN KEY ("candidate_id") REFERENCES "candidate_profiles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "candidate_documents" ADD CONSTRAINT "candidate_documents_application_id_fkey"
FOREIGN KEY ("application_id") REFERENCES "job_applications"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "candidate_documents" ADD CONSTRAINT "candidate_documents_application_candidate_fkey"
FOREIGN KEY ("application_id", "candidate_id") REFERENCES "job_applications"("id", "candidate_id")
ON DELETE RESTRICT ON UPDATE CASCADE;

-- CHECK constraints candidate_documents
ALTER TABLE "candidate_documents" ADD CONSTRAINT "chk_candidate_documents_size"
CHECK ("size_bytes" > 0 AND "size_bytes" <= 5242880);
ALTER TABLE "candidate_documents" ADD CONSTRAINT "chk_candidate_documents_type"
CHECK ("document_type" IN ('CV', 'COVER_LETTER', 'PORTFOLIO', 'CERTIFICATE', 'TRANSCRIPT', 'OTHER'));
ALTER TABLE "candidate_documents" ADD CONSTRAINT "chk_candidate_documents_scan"
CHECK ("scan_status" IN ('PENDING', 'SCANNING', 'CLEAN', 'INFECTED', 'FAILED'));
ALTER TABLE "candidate_documents" ADD CONSTRAINT "chk_candidate_documents_retry_count"
CHECK ("retry_count" >= 0);
ALTER TABLE "candidate_documents" ADD CONSTRAINT "chk_candidate_documents_failure_code"
CHECK ("failure_code" IS NULL OR "failure_code" IN ('FILE_NOT_FOUND', 'CHECKSUM_MISMATCH', 'INVALID_PAYLOAD', 'SCAN_TIMEOUT', 'MALWARE_DETECTED', 'EXCEEDED_MAX_RETRIES', 'AV_ENGINE_ERROR'));

-- 2.5 Tabel application_stage_histories
CREATE TABLE "application_stage_histories" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "application_id" UUID NOT NULL,
    "from_status" VARCHAR(30),
    "to_status" VARCHAR(30) NOT NULL,
    "changed_by_id" UUID,
    "reason" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "application_stage_histories_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "stage_histories_application_id_idx" ON "application_stage_histories"("application_id");
CREATE INDEX "stage_histories_created_at_idx" ON "application_stage_histories"("created_at");
ALTER TABLE "application_stage_histories" ADD CONSTRAINT "stage_histories_application_id_fkey"
FOREIGN KEY ("application_id") REFERENCES "job_applications"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "application_stage_histories" ADD CONSTRAINT "stage_histories_changed_by_id_fkey"
FOREIGN KEY ("changed_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- CHECK constraints application_stage_histories
ALTER TABLE "application_stage_histories" ADD CONSTRAINT "chk_stage_histories_to_status"
CHECK ("to_status" IN ('SUBMITTED', 'SCREENING', 'SHORTLISTED', 'INTERVIEW', 'OFFER', 'REJECTED', 'WITHDRAWN', 'HIRED'));
ALTER TABLE "application_stage_histories" ADD CONSTRAINT "chk_stage_histories_from_status"
CHECK ("from_status" IS NULL OR "from_status" IN ('SUBMITTED', 'SCREENING', 'SHORTLISTED', 'INTERVIEW', 'OFFER', 'REJECTED', 'WITHDRAWN', 'HIRED'));

-- Immutability Trigger Protection for stage histories
CREATE OR REPLACE FUNCTION prevent_stage_history_mutation()
RETURNS TRIGGER AS $$
BEGIN
    RAISE EXCEPTION 'IMMUTABILITY VIOLATION: application_stage_histories is an append-only audit trail and cannot be updated or deleted (Operation: %)', TG_OP;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_protect_stage_histories_immutability
BEFORE UPDATE OR DELETE ON "application_stage_histories"
FOR EACH ROW EXECUTE FUNCTION prevent_stage_history_mutation();

-- 2.6 Tabel interviews
CREATE TABLE "interviews" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "application_id" UUID NOT NULL,
    "scheduled_by_id" UUID NOT NULL,
    "title" VARCHAR(255) NOT NULL,
    "round" INTEGER NOT NULL DEFAULT 1,
    "starts_at" TIMESTAMPTZ(6) NOT NULL,
    "ends_at" TIMESTAMPTZ(6) NOT NULL,
    "location_or_url" VARCHAR(500),
    "status" VARCHAR(30) NOT NULL DEFAULT 'SCHEDULED',
    "notes" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    CONSTRAINT "interviews_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "interviews_application_id_idx" ON "interviews"("application_id");
CREATE INDEX "interviews_starts_at_idx" ON "interviews"("starts_at");
CREATE INDEX "interviews_status_idx" ON "interviews"("status");
ALTER TABLE "interviews" ADD CONSTRAINT "interviews_application_id_fkey"
FOREIGN KEY ("application_id") REFERENCES "job_applications"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "interviews" ADD CONSTRAINT "interviews_scheduled_by_id_fkey"
FOREIGN KEY ("scheduled_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- CHECK constraints interviews
ALTER TABLE "interviews" ADD CONSTRAINT "chk_interviews_time_range"
CHECK ("ends_at" > "starts_at");
ALTER TABLE "interviews" ADD CONSTRAINT "chk_interviews_status"
CHECK ("status" IN ('SCHEDULED', 'COMPLETED', 'CANCELLED', 'RESCHEDULED'));
ALTER TABLE "interviews" ADD CONSTRAINT "chk_interviews_round"
CHECK ("round" >= 1);

-- 2.7 Tabel interview_feedback
CREATE TABLE "interview_feedback" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "interview_id" UUID NOT NULL,
    "interviewer_id" UUID NOT NULL,
    "rating" INTEGER NOT NULL,
    "recommendation" VARCHAR(50) NOT NULL,
    "strengths" TEXT,
    "weaknesses" TEXT,
    "comments" TEXT,
    "submitted_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    CONSTRAINT "interview_feedback_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "interview_feedback_interview_interviewer_key" UNIQUE ("interview_id", "interviewer_id")
);
CREATE INDEX "interview_feedback_interview_id_idx" ON "interview_feedback"("interview_id");
CREATE INDEX "interview_feedback_interviewer_id_idx" ON "interview_feedback"("interviewer_id");
ALTER TABLE "interview_feedback" ADD CONSTRAINT "interview_feedback_interview_id_fkey"
FOREIGN KEY ("interview_id") REFERENCES "interviews"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "interview_feedback" ADD CONSTRAINT "interview_feedback_interviewer_id_fkey"
FOREIGN KEY ("interviewer_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- CHECK constraints interview_feedback
ALTER TABLE "interview_feedback" ADD CONSTRAINT "chk_interview_feedback_rating"
CHECK ("rating" >= 1 AND "rating" <= 5);
ALTER TABLE "interview_feedback" ADD CONSTRAINT "chk_interview_feedback_recommendation"
CHECK ("recommendation" IN ('STRONG_HIRE', 'HIRE', 'NO_HIRE', 'STRONG_NO_HIRE'));

