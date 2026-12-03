import { ITransactionContext } from '../common';

export const DEFAULT_IDEMPOTENCY_RETENTION_HOURS = 48;

export interface IIdempotencyRecord {
  readonly id: string;
  readonly scope: string;
  readonly idempotencyKey: string;
  readonly requestHash: string;
  readonly status: 'PROCESSING' | 'COMPLETED';
  readonly responseCode: number | null;
  readonly responseBody: unknown;
  readonly lockedAt?: Date;
  readonly expiresAt: Date;
  readonly createdAt?: Date;
  readonly updatedAt?: Date;
}

export interface ClaimAtomicIdempotencyParams {
  readonly scope: string;
  readonly idempotencyKey: string;
  readonly requestHash: string;
  readonly retentionHours: number;
}

export interface ClaimAtomicIdempotencyResult {
  readonly record: IIdempotencyRecord;
  readonly isNewClaim: boolean;
}

export interface IIdempotencyRepository {
  /**
   * Atomically claims an idempotency key inside the database transaction.
   * Reclaims expired keys via ON CONFLICT DO UPDATE WHERE expires_at < NOW().
   * If RETURNING produces zero rows (because an active non-expired record exists),
   * the implementation MUST execute a follow-up SELECT to return the existing record.
   */
  claimAtomic(
    params: ClaimAtomicIdempotencyParams,
    tx: ITransactionContext,
  ): Promise<ClaimAtomicIdempotencyResult>;

  findByScopeAndKey(
    scope: string,
    key: string,
    tx?: ITransactionContext,
  ): Promise<IIdempotencyRecord | null>;

  finalize(
    params: {
      id: string;
      responseCode: number;
      responseBody: unknown;
    },
    tx: ITransactionContext,
  ): Promise<void>;

  deleteExpiredRecords(olderThan: Date): Promise<number>;
}

export interface BusinessAuditLogEntry {
  readonly actorId: string | null;
  readonly action: string;
  readonly resourceType: string;
  readonly resourceId: string;
  readonly payloadBefore?: unknown;
  readonly payloadAfter?: unknown;
  readonly ipAddress?: string | null;
  readonly userAgent?: string | null;
}

export interface IBusinessAuditLogRepository {
  append(
    event: BusinessAuditLogEntry,
    tx?: ITransactionContext,
  ): Promise<void>;
}

export type SecurityEventSeverity = 'INFO' | 'WARN' | 'CRITICAL';

export interface SecurityEventLogEntry {
  readonly userId: string | null;
  readonly eventType: string;
  readonly severity: SecurityEventSeverity;
  readonly ipAddress?: string | null;
  readonly userAgent?: string | null;
  readonly metadata?: unknown;
}

export interface ISecurityEventLogRepository {
  append(
    event: SecurityEventLogEntry,
    tx?: ITransactionContext,
  ): Promise<void>;
}

export interface EmailOutboxRecord {
  readonly id: string;
  readonly recipient: string;
  readonly subject: string;
  readonly template: string;
  readonly payload: Record<string, unknown>;
  readonly status: 'PENDING' | 'PROCESSING' | 'SENT' | 'FAILED';
  readonly retryCount: number;
  readonly nextRetryAt: Date | null;
  readonly leaseToken: string | null;
  readonly leaseExpiresAt: Date | null;
  readonly sentAt: Date | null;
  readonly errorMessage: string | null;
  readonly createdAt: Date;
}

export interface EnqueueEmailOutboxInput {
  readonly recipient: string;
  readonly subject: string;
  readonly template: string;
  readonly payload: Record<string, unknown>;
}

/**
 * Narrowly scoped transactional outbox enqueue port for API use cases (Stage 4B).
 * Worker consumer operations (lease, retry, SMTP dispatch) remain on `IEmailOutboxRepository` (Stage 4F).
 */
export interface IEmailOutboxEnqueuer {
  enqueue(
    email: EnqueueEmailOutboxInput,
    tx: ITransactionContext,
  ): Promise<void>;
}

export interface IEmailOutboxRepository extends IEmailOutboxEnqueuer {
  claimPendingBatch(
    params: {
      workerId: string;
      leaseToken: string;
      leaseDurationSeconds: number;
      batchSize: number;
    },
    tx: ITransactionContext,
  ): Promise<EmailOutboxRecord[]>;

  markAsSent(
    id: string,
    claimedToken: string,
    tx?: ITransactionContext,
  ): Promise<void>;

  markAsFailed(
    id: string,
    claimedToken: string,
    error: string,
    nextRetryAt: Date,
    tx?: ITransactionContext,
  ): Promise<void>;
}
