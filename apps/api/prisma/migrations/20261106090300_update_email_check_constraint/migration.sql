-- Drop existing check constraint
ALTER TABLE "users" DROP CONSTRAINT IF EXISTS "chk_users_email_normalized";

-- Re-create check constraint requiring non-empty string, lowercase, and trimmed email
ALTER TABLE "users" ADD CONSTRAINT "chk_users_email_normalized" 
CHECK (
    "email" <> ''
    AND "email" = lower(trim("email"))
);

