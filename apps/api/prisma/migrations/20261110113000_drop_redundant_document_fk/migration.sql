-- Drop redundant foreign key constraint on candidate_documents(application_id)
-- The composite foreign key candidate_documents_application_candidate_fkey on (application_id, candidate_id)
-- already enforces referential integrity to job_applications(id, candidate_id) with strict candidate ownership.
ALTER TABLE "candidate_documents" DROP CONSTRAINT IF EXISTS "candidate_documents_application_id_fkey";

