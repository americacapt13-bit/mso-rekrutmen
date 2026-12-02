-- CreateTable
CREATE TABLE "business_audit_logs" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "actor_id" UUID,
    "action" VARCHAR(100) NOT NULL,
    "resource_type" VARCHAR(50) NOT NULL,
    "resource_id" UUID NOT NULL,
    "payload_before" JSONB,
    "payload_after" JSONB,
    "ip_address" VARCHAR(45),
    "user_agent" VARCHAR(500),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "business_audit_logs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "security_event_logs" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "user_id" UUID,
    "event_type" VARCHAR(100) NOT NULL,
    "severity" VARCHAR(20) NOT NULL DEFAULT 'INFO',
    "ip_address" VARCHAR(45),
    "user_agent" VARCHAR(500),
    "metadata" JSONB,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "security_event_logs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "business_audit_logs_resource_type_resource_id_idx" ON "business_audit_logs"("resource_type", "resource_id");

-- CreateIndex
CREATE INDEX "business_audit_logs_actor_id_idx" ON "business_audit_logs"("actor_id");

-- CreateIndex
CREATE INDEX "business_audit_logs_created_at_idx" ON "business_audit_logs"("created_at" DESC);

-- CreateIndex
CREATE INDEX "security_event_logs_event_type_severity_idx" ON "security_event_logs"("event_type", "severity");

-- CreateIndex
CREATE INDEX "security_event_logs_user_id_idx" ON "security_event_logs"("user_id");

-- CreateIndex
CREATE INDEX "security_event_logs_created_at_idx" ON "security_event_logs"("created_at" DESC);

-- AddForeignKey
ALTER TABLE "business_audit_logs" ADD CONSTRAINT "business_audit_logs_actor_id_fkey" FOREIGN KEY ("actor_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "security_event_logs" ADD CONSTRAINT "security_event_logs_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- CheckConstraint
ALTER TABLE "security_event_logs" ADD CONSTRAINT "chk_security_event_logs_severity"
CHECK ("severity" IN ('INFO', 'WARN', 'CRITICAL'));
