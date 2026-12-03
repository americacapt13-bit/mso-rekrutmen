import { describe, it } from 'node:test';
import assert from 'node:assert';
import * as fs from 'node:fs';
import * as path from 'node:path';
import {
  DEFAULT_IDEMPOTENCY_RETENTION_HOURS,
  EmailOutboxRecord,
  IEmailOutboxEnqueuer,
  IEmailOutboxRepository,
  IIdempotencyRecord,
} from '../../src/application/ports';

const ROOT_DIR = path.resolve(__dirname, '../..');
const SCHEMA_PATH = path.join(ROOT_DIR, 'prisma', 'schema.prisma');
const MIGRATION_PATH = path.join(
  ROOT_DIR,
  'prisma',
  'migrations',
  '20261203111500_add_idempotency_and_email_outbox',
  'migration.sql',
);

describe('Stage 4B.3 — IdempotencyRecord & EmailOutbox Schema & Migration Contract Verification', () => {
  const schemaText = fs.readFileSync(SCHEMA_PATH, 'utf-8');
  const migrationSql = fs.readFileSync(MIGRATION_PATH, 'utf-8');

  describe('IdempotencyRecord Schema & SQL Constraints', () => {
    it('should define IdempotencyRecord model in schema.prisma with approved columns, types, and indexes', () => {
      const modelMatch = schemaText.match(
        /model IdempotencyRecord \{[\s\S]*?\n\}/,
      );
      assert.ok(modelMatch, 'IdempotencyRecord model must exist in schema.prisma');
      const block = modelMatch[0];

      assert.ok(block.includes('@db.Uuid'));
      assert.ok(block.includes('scope          String   @db.VarChar(100)'));
      assert.ok(block.includes('idempotencyKey String   @map("idempotency_key") @db.VarChar(128)'));
      assert.ok(block.includes('requestHash    String   @map("request_hash") @db.VarChar(64)'));
      assert.ok(block.includes('status         String   @default("PROCESSING") @db.VarChar(20)'));
      assert.ok(block.includes('responseCode   Int?     @map("response_code")'));
      assert.ok(block.includes('responseBody   Json?    @map("response_body") @db.JsonB'));
      assert.ok(block.includes('lockedAt       DateTime @default(now()) @map("locked_at") @db.Timestamptz(6)'));
      assert.ok(block.includes('expiresAt      DateTime @map("expires_at") @db.Timestamptz(6)'));
      assert.ok(block.includes('createdAt      DateTime @default(now()) @map("created_at") @db.Timestamptz(6)'));
      assert.ok(block.includes('updatedAt      DateTime @default(now()) @updatedAt @map("updated_at") @db.Timestamptz(6)'));
      assert.ok(block.includes('@@unique([scope, idempotencyKey], map: "uq_idempotency_scope_key")'));
      assert.ok(block.includes('@@index([expiresAt], map: "idempotency_records_expires_at_idx")'));
      assert.ok(block.includes('@@map("idempotency_records")'));
    });

    it('should enforce all required idempotency_records SQL constraints and 48-hour retention constant', () => {
      assert.strictEqual(DEFAULT_IDEMPOTENCY_RETENTION_HOURS, 48);

      assert.ok(migrationSql.includes('BEGIN;'));
      assert.ok(migrationSql.includes('COMMIT;'));
      assert.ok(migrationSql.includes('CREATE TABLE "idempotency_records"'));
      assert.ok(migrationSql.includes('CREATE UNIQUE INDEX "uq_idempotency_scope_key"'));
      assert.ok(migrationSql.includes('CREATE INDEX "idempotency_records_expires_at_idx"'));
      assert.ok(migrationSql.includes('chk_idempotency_records_scope_not_empty'));
      assert.ok(migrationSql.includes('chk_idempotency_records_key_format'));
      assert.ok(migrationSql.includes('BETWEEN 1 AND 128'));
      assert.ok(migrationSql.includes('chk_idempotency_records_request_hash_sha256'));
      assert.ok(migrationSql.includes("^[0-9a-f]{64}$"));
      assert.ok(migrationSql.includes('chk_idempotency_records_status'));
      assert.ok(migrationSql.includes("('PROCESSING', 'COMPLETED')"));
      assert.ok(migrationSql.includes('chk_idempotency_records_status_response_consistency'));
      assert.ok(migrationSql.includes('chk_idempotency_records_expiry_after_lock'));
    });

    it('should match IIdempotencyRecord port contract structure', () => {
      const now = new Date('2026-12-03T04:00:00.000Z');
      const expiresAt = new Date(
        now.getTime() + DEFAULT_IDEMPOTENCY_RETENTION_HOURS * 60 * 60 * 1000,
      );
      const record: IIdempotencyRecord = {
        id: '00000000-0000-4000-8000-000000000001',
        scope: 'public_application_submit',
        idempotencyKey: 'idem-key-123',
        requestHash: 'a'.repeat(64),
        status: 'COMPLETED',
        responseCode: 201,
        responseBody: { applicationId: 'app-1', status: 'SUBMITTED' },
        lockedAt: now,
        expiresAt,
        createdAt: now,
        updatedAt: now,
      };
      assert.strictEqual(record.status, 'COMPLETED');
      assert.strictEqual(
        (record.expiresAt.getTime() - now.getTime()) / (60 * 60 * 1000),
        48,
      );
    });
  });

  describe('EmailOutbox Schema & Worker Contract Compatibility', () => {
    it('should define EmailOutbox model in schema.prisma aligned with EmailOutboxRecord', () => {
      const modelMatch = schemaText.match(/model EmailOutbox \{[\s\S]*?\n\}/);
      assert.ok(modelMatch, 'EmailOutbox model must exist in schema.prisma');
      const block = modelMatch[0];

      assert.ok(block.includes('recipient      String    @db.VarChar(255)'));
      assert.ok(block.includes('subject        String    @db.VarChar(255)'));
      assert.ok(block.includes('template       String    @db.VarChar(100)'));
      assert.ok(block.includes('payload        Json      @db.JsonB'));
      assert.ok(block.includes('status         String    @default("PENDING") @db.VarChar(20)'));
      assert.ok(block.includes('retryCount     Int       @default(0) @map("retry_count")'));
      assert.ok(block.includes('nextRetryAt    DateTime? @map("next_retry_at") @db.Timestamptz(6)'));
      assert.ok(block.includes('leaseToken     String?   @map("lease_token") @db.Uuid'));
      assert.ok(block.includes('leaseExpiresAt DateTime? @map("lease_expires_at") @db.Timestamptz(6)'));
      assert.ok(block.includes('sentAt         DateTime? @map("sent_at") @db.Timestamptz(6)'));
      assert.ok(block.includes('errorMessage   String?   @map("error_message") @db.Text'));
      assert.ok(block.includes('createdAt      DateTime  @default(now()) @map("created_at") @db.Timestamptz(6)'));
      assert.ok(
        block.includes(
          '@@index([status, nextRetryAt, leaseExpiresAt, createdAt], map: "email_outbox_claim_idx")',
        ),
      );
      assert.ok(block.includes('@@index([leaseToken], map: "email_outbox_lease_token_idx")'));
      assert.ok(block.includes('@@map("email_outbox")'));
    });

    it('should enforce all required email_outbox SQL constraints and preserve existing schema safety', () => {
      assert.ok(migrationSql.includes('CREATE TABLE "email_outbox"'));
      assert.ok(migrationSql.includes('CREATE INDEX "email_outbox_claim_idx"'));
      assert.ok(migrationSql.includes('CREATE INDEX "email_outbox_lease_token_idx"'));
      assert.ok(migrationSql.includes('chk_email_outbox_recipient_not_empty'));
      assert.ok(migrationSql.includes('chk_email_outbox_subject_not_empty'));
      assert.ok(migrationSql.includes('chk_email_outbox_template_not_empty'));
      assert.ok(migrationSql.includes('chk_email_outbox_status'));
      assert.ok(migrationSql.includes("('PENDING', 'PROCESSING', 'SENT', 'FAILED')"));
      assert.ok(migrationSql.includes('chk_email_outbox_retry_count'));
      assert.ok(migrationSql.includes('chk_email_outbox_lease_pair'));
      assert.ok(migrationSql.includes('chk_email_outbox_sent_consistency'));

      // Additive migration safety: must not drop or alter existing tables/triggers
      assert.ok(!/\bDROP\s+TABLE\b/i.test(migrationSql));
      assert.ok(!/\bDROP\s+TRIGGER\b/i.test(migrationSql));
      assert.ok(!/\bTRUNCATE\b/i.test(migrationSql));
      assert.ok(migrationSql.includes('uq_active_application_per_candidate_vacancy'));
      assert.ok(migrationSql.includes('trg_protect_stage_histories_immutability'));
    });

    it('should maintain EmailOutboxRecord and IEmailOutboxEnqueuer / IEmailOutboxRepository compatibility', () => {
      const record: EmailOutboxRecord = {
        id: '00000000-0000-4000-8000-000000000002',
        recipient: 'candidate@example.com',
        subject: 'Application Received',
        template: 'application-confirmation',
        payload: {
          applicationId: 'app-1',
          applicationNumber: 'APP-20261203-A1B2C',
        },
        status: 'PENDING',
        retryCount: 0,
        nextRetryAt: null,
        leaseToken: null,
        leaseExpiresAt: null,
        sentAt: null,
        errorMessage: null,
        createdAt: new Date('2026-12-03T04:00:00.000Z'),
      };
      assert.strictEqual(record.status, 'PENDING');
      assert.strictEqual(record.retryCount, 0);

      // Verify IEmailOutboxRepository is assignable to IEmailOutboxEnqueuer
      const assertAssignable = (repo: IEmailOutboxRepository): IEmailOutboxEnqueuer => repo;
      assert.strictEqual(typeof assertAssignable, 'function');
    });
  });
});
