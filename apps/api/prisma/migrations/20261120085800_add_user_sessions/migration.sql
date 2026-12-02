-- CreateTable
CREATE TABLE "user_sessions" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "user_id" UUID NOT NULL,
    "token_family_id" UUID NOT NULL,
    "refresh_token_hash" VARCHAR(64) NOT NULL,
    "user_agent" VARCHAR(500),
    "ip_address" VARCHAR(45),
    "expires_at" TIMESTAMPTZ(6) NOT NULL,
    "absolute_expires_at" TIMESTAMPTZ(6) NOT NULL,
    "revoked_at" TIMESTAMPTZ(6),
    "revoke_reason" VARCHAR(30),
    "last_used_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "user_sessions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex (Unique Constraint)
CREATE UNIQUE INDEX "user_sessions_refresh_token_hash_key" ON "user_sessions"("refresh_token_hash");

-- CreateIndex (5 Secondary Indexes per SM-04)
CREATE INDEX "user_sessions_user_id_revoked_at_idx" ON "user_sessions"("user_id", "revoked_at");

CREATE INDEX "user_sessions_token_family_id_revoked_at_idx" ON "user_sessions"("token_family_id", "revoked_at");

CREATE INDEX "user_sessions_expires_at_idx" ON "user_sessions"("expires_at");

CREATE INDEX "user_sessions_absolute_expires_at_idx" ON "user_sessions"("absolute_expires_at");

CREATE INDEX "user_sessions_revoked_at_idx" ON "user_sessions"("revoked_at") WHERE "revoked_at" IS NOT NULL;

-- AddForeignKey (1 FK with ON DELETE CASCADE)
ALTER TABLE "user_sessions" ADD CONSTRAINT "user_sessions_user_id_fkey"
FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- CheckConstraints (4 CHECK Constraints per SM-04)
ALTER TABLE "user_sessions" ADD CONSTRAINT "chk_user_sessions_token_hash_sha256"
CHECK ("refresh_token_hash" ~ '^[0-9a-f]{64}$');

ALTER TABLE "user_sessions" ADD CONSTRAINT "chk_user_sessions_expiry_bounds"
CHECK ("expires_at" <= "absolute_expires_at" AND "absolute_expires_at" > "created_at");

ALTER TABLE "user_sessions" ADD CONSTRAINT "chk_user_sessions_revocation_pair"
CHECK (
    ("revoked_at" IS NULL AND "revoke_reason" IS NULL)
    OR ("revoked_at" IS NOT NULL AND "revoke_reason" IS NOT NULL)
);

ALTER TABLE "user_sessions" ADD CONSTRAINT "chk_user_sessions_revoke_reason"
CHECK (
    "revoke_reason" IS NULL
    OR "revoke_reason" IN ('ROTATED', 'USER_LOGOUT', 'REUSE_DETECTED', 'PASSWORD_CHANGED', 'ADMIN_REVOCATION')
);
