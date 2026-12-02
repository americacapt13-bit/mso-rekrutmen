-- Drop redundant non-unique indexes (covered by unique constraints)
DROP INDEX IF EXISTS "candidate_profiles_user_id_idx";
DROP INDEX IF EXISTS "users_email_idx";

-- Add check constraint to enforce database-level email normalization (lowercase, no whitespace)
ALTER TABLE "users" ADD CONSTRAINT "chk_users_email_normalized" CHECK ("email" = lower(trim("email")));

