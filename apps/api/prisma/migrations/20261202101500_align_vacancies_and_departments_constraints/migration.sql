-- ============================================================================
-- Stage 4A.3 Forward Migration: align_vacancies_and_departments_constraints
-- Approved Design Reference: docs/STAGE-4A.2-VACANCY-DEPARTMENT-TECHNICAL-DESIGN.md §12
--
-- IMPORTANT EXECUTION POLICY:
-- 1. Operator MUST run external read-only preflight (§12.A) BEFORE executing this migration.
-- 2. Explicit BEGIN / COMMIT transaction boundary (F-03); do NOT rely on implicit wrapping.
-- 3. Automatic legacy status mapping (e.g. OPEN -> PUBLISHED, PAUSED -> CLOSED) is FORBIDDEN.
-- 4. Synthetic closure metadata (NOW(), CURRENT_TIMESTAMP, updated_at, created_by_id, etc.)
--    is FORBIDDEN.
-- 5. On any validation failure before COMMIT, PostgreSQL rolls back the entire transaction.
-- ============================================================================

BEGIN;

-- Langkah 3: Validasi format kanonik departments.code (R-03)
DO $$
DECLARE
    v_invalid_dept_code_count INTEGER;
BEGIN
    SELECT COUNT(*) INTO v_invalid_dept_code_count
    FROM "departments"
    WHERE char_length("code") < 2
       OR char_length("code") > 20
       OR "code" <> upper(trim("code"))
       OR "code" !~ '^[A-Z0-9]+(?:[-_][A-Z0-9]+)*$';

    IF v_invalid_dept_code_count > 0 THEN
        RAISE EXCEPTION
          'PREFLIGHT FAILED (R-03): Found % departments rows violating canonical code format (length 2..20, upper(trim(code)), ^[A-Z0-9]+(?:[-_][A-Z0-9]+)*$).',
          v_invalid_dept_code_count;
    END IF;
END $$;

-- Langkah 4: Drop CHECK constraint lama chk_job_vacancies_status DI DALAM TRANSAKSI
-- Wajib dilakukan sebelum Approved Legacy Status Mapping Slot karena constraint lama
-- hanya mengizinkan (DRAFT, OPEN, PAUSED, CLOSED, ARCHIVED) dan belum mengizinkan PUBLISHED.
ALTER TABLE "job_vacancies"
  DROP CONSTRAINT IF EXISTS "chk_job_vacancies_status";

-- Langkah 5: Approved Legacy Status Mapping Slot (F-02)
-- [MIGRATION GATE] Secara default blok ini KOSONG. Dilarang auto-mapping OPEN -> PUBLISHED
-- atau PAUSED -> CLOSED. Hanya boleh diisi statement mapping eksplisit setelah PO menyetujui
-- berdasarkan hasil external read-only preflight (§12.A). Jika data legacy masih ada tanpa
-- persetujuan mapping, Langkah 6 akan menghentikan dan me-rollback seluruh transaksi.

-- Langkah 6: Canonical Status Validation — memeriksa hasil mapping / status existing (F-02)
DO $$
DECLARE
    v_status_summary TEXT;
    v_open_count INTEGER;
    v_paused_count INTEGER;
    v_other_legacy_count INTEGER;
BEGIN
    SELECT COALESCE(
      string_agg(format('%s=%s', s.status, s.cnt), ', ' ORDER BY s.status),
      'EMPTY'
    )
    INTO v_status_summary
    FROM (
      SELECT "status", COUNT(*) AS cnt
      FROM "job_vacancies"
      GROUP BY "status"
    ) s;

    SELECT COUNT(*) FILTER (WHERE "status" = 'OPEN'),
           COUNT(*) FILTER (WHERE "status" = 'PAUSED'),
           COUNT(*) FILTER (WHERE "status" NOT IN ('DRAFT', 'PUBLISHED', 'CLOSED', 'ARCHIVED', 'OPEN', 'PAUSED'))
    INTO v_open_count, v_paused_count, v_other_legacy_count
    FROM "job_vacancies";

    IF (v_open_count + v_paused_count + v_other_legacy_count) > 0 THEN
        RAISE EXCEPTION
          'CANONICAL STATUS VALIDATION FAILED (F-02): Unmapped legacy job_vacancies statuses remain (OPEN=%, PAUSED=%, OTHER=%). Full distribution: [%]. Report to PO for explicit mapping approval; automatic mapping is forbidden.',
          v_open_count, v_paused_count, v_other_legacy_count, v_status_summary;
    END IF;
END $$;

-- Langkah 7: Penambahan kolom closed_at & closed_by_id, FK ON DELETE RESTRICT, dan index (OQ-4A1-02 & F-01)
ALTER TABLE "job_vacancies"
  ADD COLUMN "closed_at" TIMESTAMPTZ(6),
  ADD COLUMN "closed_by_id" UUID;

ALTER TABLE "job_vacancies"
  ADD CONSTRAINT "job_vacancies_closed_by_id_fkey"
  FOREIGN KEY ("closed_by_id") REFERENCES "users"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE INDEX "job_vacancies_closed_by_id_idx"
  ON "job_vacancies"("closed_by_id");

-- Langkah 8: Conditional Closure Backfill Slot (F-01)
-- [MIGRATION GATE] Pada skenario terdapat record CLOSED/ARCHIVED, blok backfill HANYA boleh
-- ditambahkan di sini (sebelum Langkah 9) setelah sumber historis valid & terverifikasi disetujui
-- secara eksplisit oleh PO. Dilarang menggunakan NOW(), CURRENT_TIMESTAMP, updated_at, default actor,
-- created_by_id, atau synthetic ID. Tanpa backfill yang disetujui, Langkah 9 akan me-rollback transaksi.

-- Langkah 9: Final Validation — Canonical Status & Closure Metadata Pasca-Kolom (F-01 & F-02)
DO $$
DECLARE
    v_noncanonical_status INTEGER;
    v_missing_closure_meta INTEGER;
    v_unexpected_closure_meta INTEGER;
BEGIN
    SELECT COUNT(*) INTO v_noncanonical_status
    FROM "job_vacancies"
    WHERE "status" NOT IN ('DRAFT', 'PUBLISHED', 'CLOSED', 'ARCHIVED');

    IF v_noncanonical_status > 0 THEN
        RAISE EXCEPTION
          'FINAL VALIDATION FAILED (F-02): Found % job_vacancies rows with non-canonical status.',
          v_noncanonical_status;
    END IF;

    SELECT COUNT(*) INTO v_missing_closure_meta
    FROM "job_vacancies"
    WHERE "status" IN ('CLOSED', 'ARCHIVED')
      AND ("closed_at" IS NULL OR "closed_by_id" IS NULL);

    IF v_missing_closure_meta > 0 THEN
        RAISE EXCEPTION
          'POST-COLUMN VALIDATION FAILED (F-01): Found % CLOSED/ARCHIVED job_vacancies rows without verified closed_at/closed_by_id. Migration aborted (rolled back); requires PO-approved backfill from a verified historical source.',
          v_missing_closure_meta;
    END IF;

    SELECT COUNT(*) INTO v_unexpected_closure_meta
    FROM "job_vacancies"
    WHERE "status" IN ('DRAFT', 'PUBLISHED')
      AND ("closed_at" IS NOT NULL OR "closed_by_id" IS NOT NULL);

    IF v_unexpected_closure_meta > 0 THEN
        RAISE EXCEPTION
          'POST-COLUMN VALIDATION FAILED (F-01): Found % DRAFT/PUBLISHED job_vacancies rows with non-null closed_at/closed_by_id.',
          v_unexpected_closure_meta;
    END IF;
END $$;

-- Langkah 10: Pemasangan CHECK Constraints Baru (OQ-4A1-02, R-01, R-03)
ALTER TABLE "job_vacancies"
  ADD CONSTRAINT "chk_job_vacancies_status"
  CHECK ("status" IN ('DRAFT', 'PUBLISHED', 'CLOSED', 'ARCHIVED'));

ALTER TABLE "job_vacancies"
  ADD CONSTRAINT "chk_job_vacancies_closure_consistency"
  CHECK (
    (
      "status" IN ('DRAFT', 'PUBLISHED')
      AND "closed_at" IS NULL
      AND "closed_by_id" IS NULL
    )
    OR
    (
      "status" IN ('CLOSED', 'ARCHIVED')
      AND "closed_at" IS NOT NULL
      AND "closed_by_id" IS NOT NULL
    )
  );

ALTER TABLE "departments"
  DROP CONSTRAINT IF EXISTS "chk_departments_code_format";

ALTER TABLE "departments"
  ADD CONSTRAINT "chk_departments_code_format"
  CHECK (
    char_length("code") BETWEEN 2 AND 20
    AND "code" = upper(trim("code"))
    AND "code" ~ '^[A-Z0-9]+(?:[-_][A-Z0-9]+)*$'
  );

COMMIT;
