import { Inject, Injectable } from '@nestjs/common';
import { Prisma, UserSession as PrismaUserSessionRecord } from '@prisma/client';
import {
  DuplicateResourceException,
  EntityNotFoundException,
  IClockPort,
  ITransactionContext,
  IUserSessionRepository,
} from '../../application/ports';
import {
  SessionRevokeReason,
  UserSession,
} from '../../modules/identity-access/domain';
import {
  InvalidTransactionContextException,
  mapPrismaDatabaseError,
  PrismaService,
  resolvePrismaClient,
} from '../database';
import { CLOCK_PORT } from '../di/port.tokens';

export const SESSION_CLEANUP_BATCH_SIZE = 1000;

const VALID_REVOKE_REASONS: ReadonlySet<string> = new Set<SessionRevokeReason>([
  'ROTATED',
  'USER_LOGOUT',
  'REUSE_DETECTED',
  'PASSWORD_CHANGED',
  'ADMIN_REVOCATION',
]);

interface RawUserSessionRow {
  readonly id: string;
  readonly userId: string;
  readonly tokenFamilyId: string;
  readonly refreshTokenHash: string;
  readonly userAgent: string | null;
  readonly ipAddress: string | null;
  readonly expiresAt: Date;
  readonly absoluteExpiresAt: Date;
  readonly revokedAt: Date | null;
  readonly revokeReason: string | null;
  readonly lastUsedAt: Date;
  readonly createdAt: Date;
}

function isRefreshTokenHashUniqueViolation(
  error: Prisma.PrismaClientKnownRequestError,
): boolean {
  if (error.code !== 'P2002') {
    return false;
  }
  const target = (error.meta as Record<string, unknown> | undefined)?.target;
  if (Array.isArray(target)) {
    return (
      target.length === 1 &&
      typeof target[0] === 'string' &&
      (target[0] === 'refresh_token_hash' || target[0] === 'refreshTokenHash')
    );
  }
  if (typeof target === 'string') {
    return (
      target.includes('user_sessions_refresh_token_hash_key') ||
      target.includes('refresh_token_hash')
    );
  }
  return false;
}

function parseRevokeReason(reason: string | null): SessionRevokeReason | null {
  if (reason === null) {
    return null;
  }
  if (!VALID_REVOKE_REASONS.has(reason)) {
    throw new Error(`Invalid persisted SessionRevokeReason: "${reason}"`);
  }
  return reason as SessionRevokeReason;
}

@Injectable()
export class PrismaUserSessionRepository implements IUserSessionRepository {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(CLOCK_PORT) private readonly clock: IClockPort,
  ) {}

  public async create(
    session: UserSession,
    tx?: ITransactionContext,
  ): Promise<void> {
    const client = resolvePrismaClient(this.prisma, tx);
    try {
      await client.userSession.create({
        data: {
          id: session.id,
          userId: session.userId,
          tokenFamilyId: session.tokenFamilyId,
          refreshTokenHash: session.refreshTokenHash.trim().toLowerCase(),
          userAgent: session.userAgent,
          ipAddress: session.ipAddress,
          expiresAt: session.expiresAt,
          absoluteExpiresAt: session.absoluteExpiresAt,
          revokedAt: session.revokedAt,
          revokeReason: session.revokeReason,
          lastUsedAt: session.lastUsedAt,
          createdAt: session.createdAt,
        },
      });
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        isRefreshTokenHashUniqueViolation(error)
      ) {
        throw new DuplicateResourceException(
          'DUPLICATE_REFRESH_TOKEN_HASH',
          'A session with the provided refresh token hash already exists.',
        );
      }
      throw mapPrismaDatabaseError(error);
    }
  }

  public async findById(
    sessionId: string,
    tx?: ITransactionContext,
  ): Promise<UserSession | null> {
    const client = resolvePrismaClient(this.prisma, tx);
    try {
      const record = await client.userSession.findUnique({
        where: { id: sessionId },
      });
      return record ? this.toDomain(record) : null;
    } catch (error) {
      throw mapPrismaDatabaseError(error);
    }
  }

  public async findByTokenHash(
    refreshTokenHash: string,
    tx?: ITransactionContext,
  ): Promise<UserSession | null> {
    const client = resolvePrismaClient(this.prisma, tx);
    const normalizedHash = refreshTokenHash.trim().toLowerCase();
    try {
      const record = await client.userSession.findUnique({
        where: { refreshTokenHash: normalizedHash },
      });
      return record ? this.toDomain(record) : null;
    } catch (error) {
      throw mapPrismaDatabaseError(error);
    }
  }

  public async findByTokenHashForUpdate(
    refreshTokenHash: string,
    tx: ITransactionContext,
  ): Promise<UserSession | null> {
    if (!tx) {
      throw new InvalidTransactionContextException(
        'findByTokenHashForUpdate requires an active ITransactionContext.',
      );
    }
    const client = resolvePrismaClient(this.prisma, tx);
    const normalizedHash = refreshTokenHash.trim().toLowerCase();
    try {
      const rows = await client.$queryRaw<RawUserSessionRow[]>(
        Prisma.sql`
          SELECT
            id,
            user_id AS "userId",
            token_family_id AS "tokenFamilyId",
            refresh_token_hash AS "refreshTokenHash",
            user_agent AS "userAgent",
            ip_address AS "ipAddress",
            expires_at AS "expiresAt",
            absolute_expires_at AS "absoluteExpiresAt",
            revoked_at AS "revokedAt",
            revoke_reason AS "revokeReason",
            last_used_at AS "lastUsedAt",
            created_at AS "createdAt"
          FROM user_sessions
          WHERE refresh_token_hash = ${normalizedHash}
          FOR UPDATE
        `,
      );
      const row = rows[0];
      return row ? this.toDomain(row) : null;
    } catch (error) {
      throw mapPrismaDatabaseError(error);
    }
  }

  public async update(
    session: UserSession,
    tx?: ITransactionContext,
  ): Promise<void> {
    const client = resolvePrismaClient(this.prisma, tx);
    try {
      await client.userSession.update({
        where: { id: session.id },
        data: {
          refreshTokenHash: session.refreshTokenHash.trim().toLowerCase(),
          userAgent: session.userAgent,
          ipAddress: session.ipAddress,
          expiresAt: session.expiresAt,
          revokedAt: session.revokedAt,
          revokeReason: session.revokeReason,
          lastUsedAt: session.lastUsedAt,
        },
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError) {
        if (error.code === 'P2025') {
          throw new EntityNotFoundException('UserSession', session.id);
        }
        if (isRefreshTokenHashUniqueViolation(error)) {
          throw new DuplicateResourceException(
            'DUPLICATE_REFRESH_TOKEN_HASH',
            'A session with the provided refresh token hash already exists.',
          );
        }
      }
      throw mapPrismaDatabaseError(error);
    }
  }

  public async revokeSession(
    sessionId: string,
    reason: string,
    tx?: ITransactionContext,
  ): Promise<void> {
    const client = resolvePrismaClient(this.prisma, tx);
    try {
      await client.userSession.updateMany({
        where: {
          id: sessionId,
          revokedAt: null,
        },
        data: {
          revokedAt: this.clock.now(),
          revokeReason: reason,
        },
      });
    } catch (error) {
      throw mapPrismaDatabaseError(error);
    }
  }

  public async revokeTokenFamily(
    tokenFamilyId: string,
    reason: string,
    tx?: ITransactionContext,
  ): Promise<number> {
    const client = resolvePrismaClient(this.prisma, tx);
    try {
      const result = await client.userSession.updateMany({
        where: {
          tokenFamilyId,
          revokedAt: null,
        },
        data: {
          revokedAt: this.clock.now(),
          revokeReason: reason,
        },
      });
      return result.count;
    } catch (error) {
      throw mapPrismaDatabaseError(error);
    }
  }

  public async revokeAllUserSessions(
    userId: string,
    reason: string,
    tx?: ITransactionContext,
  ): Promise<number> {
    const client = resolvePrismaClient(this.prisma, tx);
    try {
      const result = await client.userSession.updateMany({
        where: {
          userId,
          revokedAt: null,
        },
        data: {
          revokedAt: this.clock.now(),
          revokeReason: reason,
        },
      });
      return result.count;
    } catch (error) {
      throw mapPrismaDatabaseError(error);
    }
  }

  public async deleteExpiredSessions(olderThan: Date): Promise<number> {
    let totalDeleted = 0;
    try {
      for (;;) {
        const deletedInBatch = await this.prisma.$executeRaw(
          Prisma.sql`
            WITH doomed AS (
              SELECT id
              FROM user_sessions
              WHERE
                (revoked_at IS NULL AND (expires_at < ${olderThan} OR absolute_expires_at < ${olderThan}))
                OR (revoked_at IS NOT NULL AND revoke_reason = 'ROTATED' AND absolute_expires_at < ${olderThan})
                OR (revoked_at IS NOT NULL AND revoke_reason <> 'ROTATED' AND revoked_at < ${olderThan})
              ORDER BY id ASC
              LIMIT ${SESSION_CLEANUP_BATCH_SIZE}
              FOR UPDATE SKIP LOCKED
            )
            DELETE FROM user_sessions
            WHERE id IN (SELECT id FROM doomed)
          `,
        );

        totalDeleted += Number(deletedInBatch);
        if (Number(deletedInBatch) < SESSION_CLEANUP_BATCH_SIZE) {
          break;
        }
      }
      return totalDeleted;
    } catch (error) {
      throw mapPrismaDatabaseError(error);
    }
  }

  private toDomain(
    record: PrismaUserSessionRecord | RawUserSessionRow,
  ): UserSession {
    return new UserSession({
      id: record.id,
      userId: record.userId,
      tokenFamilyId: record.tokenFamilyId,
      refreshTokenHash: record.refreshTokenHash,
      userAgent: record.userAgent,
      ipAddress: record.ipAddress,
      expiresAt: record.expiresAt,
      absoluteExpiresAt: record.absoluteExpiresAt,
      revokedAt: record.revokedAt,
      revokeReason: parseRevokeReason(record.revokeReason),
      lastUsedAt: record.lastUsedAt,
      createdAt: record.createdAt,
    });
  }
}
