import { Inject, Injectable } from '@nestjs/common';
import {
  IdempotencyRecord as PrismaIdempotencyRecordRow,
  Prisma,
} from '@prisma/client';
import {
  ClaimAtomicIdempotencyParams,
  ClaimAtomicIdempotencyResult,
  DEFAULT_IDEMPOTENCY_RETENTION_HOURS,
  EntityNotFoundException,
  IdempotencyLockTimeoutException,
  IIdempotencyRecord,
  IIdempotencyRepository,
  ITransactionContext,
} from '../../application/ports';
import {
  assertValidJsonObject,
  InfrastructureLockNotAvailableException,
  mapPrismaDatabaseError,
  PrismaService,
  resolvePrismaClient,
} from '../database';

export const IDEMPOTENCY_LOCK_TIMEOUT_MS = 5000;

interface RawIdempotencyRow {
  readonly id: string;
  readonly scope: string;
  readonly idempotencyKey: string;
  readonly requestHash: string;
  readonly status: string;
  readonly responseCode: number | null;
  readonly responseBody: unknown;
  readonly lockedAt: Date;
  readonly expiresAt: Date;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

@Injectable()
export class PrismaIdempotencyRepository implements IIdempotencyRepository {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  /**
   * Atomically claims an idempotency key inside the caller's transaction using
   * PostgreSQL `INSERT ... ON CONFLICT DO UPDATE WHERE expires_at < clock_timestamp() RETURNING`.
   * Captures a single `clock_timestamp()` per claim so transactions that began before expiry
   * still evaluate actual wall-clock time while keeping `expires_at = locked_at + retentionHours`
   * internally consistent. Preserves and restores any pre-existing transaction-local `lock_timeout`.
   */
  public async claimAtomic(
    params: ClaimAtomicIdempotencyParams,
    tx: ITransactionContext,
  ): Promise<ClaimAtomicIdempotencyResult> {
    const client = resolvePrismaClient(this.prisma, tx);
    const retentionHours =
      Number.isInteger(params.retentionHours) && params.retentionHours > 0
        ? params.retentionHours
        : DEFAULT_IDEMPOTENCY_RETENTION_HOURS;

    try {
      const [timeoutRow] = await client.$queryRaw<
        Array<{ currentLockTimeout: string }>
      >(
        Prisma.sql`SELECT current_setting('lock_timeout') AS "currentLockTimeout"`,
      );
      const previousLockTimeout = timeoutRow?.currentLockTimeout ?? '0';

      await client.$queryRaw(
        Prisma.sql`SELECT set_config('lock_timeout', ${`${IDEMPOTENCY_LOCK_TIMEOUT_MS}ms`}, true)`,
      );

      const claimed = await client.$queryRaw<RawIdempotencyRow[]>(
        Prisma.sql`
          WITH claim_clock AS (
            SELECT clock_timestamp() AS now_ts
          )
          INSERT INTO idempotency_records (
            scope,
            idempotency_key,
            request_hash,
            status,
            response_code,
            response_body,
            locked_at,
            expires_at,
            created_at,
            updated_at
          )
          SELECT
            ${params.scope},
            ${params.idempotencyKey},
            ${params.requestHash},
            'PROCESSING',
            NULL,
            NULL,
            now_ts,
            now_ts + make_interval(hours => ${retentionHours}::int4),
            now_ts,
            now_ts
          FROM claim_clock
          ON CONFLICT (scope, idempotency_key) DO UPDATE
            SET
              request_hash = EXCLUDED.request_hash,
              status = 'PROCESSING',
              response_code = NULL,
              response_body = NULL,
              locked_at = EXCLUDED.locked_at,
              expires_at = EXCLUDED.expires_at,
              updated_at = EXCLUDED.updated_at
            WHERE idempotency_records.expires_at < clock_timestamp()
          RETURNING
            id,
            scope,
            idempotency_key AS "idempotencyKey",
            request_hash AS "requestHash",
            status,
            response_code AS "responseCode",
            response_body AS "responseBody",
            locked_at AS "lockedAt",
            expires_at AS "expiresAt",
            created_at AS "createdAt",
            updated_at AS "updatedAt"
        `,
      );

      if (claimed[0]) {
        await client.$queryRaw(
          Prisma.sql`SELECT set_config('lock_timeout', ${previousLockTimeout}, true)`,
        );
        return {
          record: this.toRecord(claimed[0]),
          isNewClaim: true,
        };
      }

      // Zero rows returned: active non-expired record exists; read via follow-up SELECT.
      const existing = await client.idempotencyRecord.findUnique({
        where: {
          scope_idempotencyKey: {
            scope: params.scope,
            idempotencyKey: params.idempotencyKey,
          },
        },
      });

      await client.$queryRaw(
        Prisma.sql`SELECT set_config('lock_timeout', ${previousLockTimeout}, true)`,
      );

      if (!existing) {
        throw new EntityNotFoundException(
          'IdempotencyRecord',
          `${params.scope}:${params.idempotencyKey}`,
        );
      }

      return {
        record: this.toRecord(existing),
        isNewClaim: false,
      };
    } catch (error) {
      const mapped = mapPrismaDatabaseError(error);
      if (mapped instanceof InfrastructureLockNotAvailableException) {
        throw new IdempotencyLockTimeoutException();
      }
      throw mapped;
    }
  }

  public async findByScopeAndKey(
    scope: string,
    key: string,
    tx?: ITransactionContext,
  ): Promise<IIdempotencyRecord | null> {
    const client = resolvePrismaClient(this.prisma, tx);
    try {
      const row = await client.idempotencyRecord.findUnique({
        where: {
          scope_idempotencyKey: {
            scope,
            idempotencyKey: key,
          },
        },
      });
      return row ? this.toRecord(row) : null;
    } catch (error) {
      throw mapPrismaDatabaseError(error);
    }
  }

  public async finalize(
    params: {
      id: string;
      responseCode: number;
      responseBody: unknown;
    },
    tx: ITransactionContext,
  ): Promise<void> {
    const client = resolvePrismaClient(this.prisma, tx);
    const validatedBody = assertValidJsonObject(
      params.responseBody,
      'Idempotency responseBody',
    );

    try {
      const result = await client.idempotencyRecord.updateMany({
        where: {
          id: params.id,
          status: 'PROCESSING',
        },
        data: {
          status: 'COMPLETED',
          responseCode: params.responseCode,
          responseBody: validatedBody,
          updatedAt: new Date(),
        },
      });

      if (result.count !== 1) {
        throw new EntityNotFoundException('IdempotencyRecord', params.id);
      }
    } catch (error) {
      throw mapPrismaDatabaseError(error);
    }
  }

  public async deleteExpiredRecords(olderThan: Date): Promise<number> {
    try {
      const result = await this.prisma.idempotencyRecord.deleteMany({
        where: {
          expiresAt: {
            lt: olderThan,
          },
        },
      });
      return result.count;
    } catch (error) {
      throw mapPrismaDatabaseError(error);
    }
  }

  private toRecord(
    row: PrismaIdempotencyRecordRow | RawIdempotencyRow,
  ): IIdempotencyRecord {
    return {
      id: row.id,
      scope: row.scope,
      idempotencyKey: row.idempotencyKey,
      requestHash: row.requestHash,
      status: row.status as 'PROCESSING' | 'COMPLETED',
      responseCode: row.responseCode,
      responseBody: row.responseBody,
      lockedAt: row.lockedAt,
      expiresAt: row.expiresAt,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }
}
