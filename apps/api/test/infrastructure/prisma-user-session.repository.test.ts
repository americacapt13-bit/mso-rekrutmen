import { describe, it } from 'node:test';
import assert from 'node:assert';
import { Prisma } from '@prisma/client';
import {
  DuplicateResourceException,
  EntityNotFoundException,
  IClockPort,
  ITransactionContext,
} from '../../src/application/ports';
import {
  SessionRevokeReason,
  UserSession,
} from '../../src/modules/identity-access/domain';
import {
  InvalidTransactionContextException,
  PrismaService,
  PrismaTransactionContext,
} from '../../src/infrastructure/database';
import {
  PrismaUserSessionRepository,
  SESSION_CLEANUP_BATCH_SIZE,
} from '../../src/infrastructure/repositories';

function makeForeignTx(): ITransactionContext {
  return { transactionId: 'foreign-tx' };
}

function makeFixedClock(date: Date): IClockPort {
  return { now: () => date };
}

const VALID_HASH = 'a'.repeat(64);
const NOW = new Date('2026-11-20T09:00:00.000Z');
const EXPIRES_AT = new Date(NOW.getTime() + UserSession.SLIDING_DURATION_MS);
const ABSOLUTE_EXPIRES_AT = new Date(
  NOW.getTime() + UserSession.ABSOLUTE_DURATION_MS,
);

function makeSampleRecord(
  overrides: Partial<{
    id: string;
    userId: string;
    tokenFamilyId: string;
    refreshTokenHash: string;
    userAgent: string | null;
    ipAddress: string | null;
    expiresAt: Date;
    absoluteExpiresAt: Date;
    revokedAt: Date | null;
    revokeReason: string | null;
    lastUsedAt: Date;
    createdAt: Date;
  }> = {},
) {
  return {
    id: '11111111-1111-4111-8111-111111111111',
    userId: '22222222-2222-4222-8222-222222222222',
    tokenFamilyId: '33333333-3333-4333-8333-333333333333',
    refreshTokenHash: VALID_HASH,
    userAgent: 'Mozilla/5.0',
    ipAddress: '127.0.0.1',
    expiresAt: EXPIRES_AT,
    absoluteExpiresAt: ABSOLUTE_EXPIRES_AT,
    revokedAt: null,
    revokeReason: null,
    lastUsedAt: NOW,
    createdAt: NOW,
    ...overrides,
  };
}

describe('Stage 3C.2-B — PrismaUserSessionRepository Unit Verification', () => {
  it('should map active (revokedAt = null) and revoked records for all 5 SessionRevokeReason values', async () => {
    const reasons: readonly (SessionRevokeReason | null)[] = [
      null,
      'ROTATED',
      'USER_LOGOUT',
      'REUSE_DETECTED',
      'PASSWORD_CHANGED',
      'ADMIN_REVOCATION',
    ];

    for (const reason of reasons) {
      const revokedAt = reason ? NOW : null;
      const globalPrisma = {
        userSession: {
          findUnique: async () =>
            makeSampleRecord({ revokedAt, revokeReason: reason }),
        },
      } as unknown as PrismaService;

      const repo = new PrismaUserSessionRepository(
        globalPrisma,
        makeFixedClock(NOW),
      );
      const result = await repo.findById('11111111-1111-4111-8111-111111111111');
      assert.ok(result instanceof UserSession);
      assert.strictEqual(result.revokedAt, revokedAt);
      assert.strictEqual(result.revokeReason, reason);
      assert.strictEqual(result.isRevoked(), reason !== null);
    }
  });

  it('should reject invalid persisted revokeReason values during domain mapping', async () => {
    const globalPrisma = {
      userSession: {
        findUnique: async () =>
          makeSampleRecord({ revokedAt: NOW, revokeReason: 'INVALID_REASON' }),
      },
    } as unknown as PrismaService;

    const repo = new PrismaUserSessionRepository(
      globalPrisma,
      makeFixedClock(NOW),
    );
    await assert.rejects(
      () => repo.findById('11111111-1111-4111-8111-111111111111'),
      /Invalid persisted SessionRevokeReason/,
    );
  });

  it('should always use provided tx context and reject foreign tx without touching global client', async () => {
    let globalCalls = 0;
    let txCalls = 0;

    const globalPrisma = {
      userSession: {
        create: async () => {
          globalCalls += 1;
        },
        findUnique: async () => {
          globalCalls += 1;
          return null;
        },
        update: async () => {
          globalCalls += 1;
        },
        updateMany: async () => {
          globalCalls += 1;
          return { count: 0 };
        },
      },
      $queryRaw: async () => {
        globalCalls += 1;
        return [];
      },
    } as unknown as PrismaService;

    const txClient = {
      userSession: {
        create: async () => {
          txCalls += 1;
        },
        findUnique: async () => {
          txCalls += 1;
          return makeSampleRecord();
        },
        update: async () => {
          txCalls += 1;
        },
        updateMany: async () => {
          txCalls += 1;
          return { count: 2 };
        },
      },
      $queryRaw: async () => {
        txCalls += 1;
        return [makeSampleRecord()];
      },
    } as unknown as Prisma.TransactionClient;

    const repo = new PrismaUserSessionRepository(
      globalPrisma,
      makeFixedClock(NOW),
    );
    const txCtx = new PrismaTransactionContext('tx-valid', txClient);
    const session = UserSession.createInitial({
      id: '11111111-1111-4111-8111-111111111111',
      userId: '22222222-2222-4222-8222-222222222222',
      tokenFamilyId: '33333333-3333-4333-8333-333333333333',
      refreshTokenHash: VALID_HASH,
      now: NOW,
    });

    await repo.create(session, txCtx);
    await repo.findById(session.id, txCtx);
    await repo.findByTokenHash(VALID_HASH, txCtx);
    await repo.findByTokenHashForUpdate(VALID_HASH, txCtx);
    await repo.update(session, txCtx);
    await repo.revokeSession(session.id, 'USER_LOGOUT', txCtx);
    assert.strictEqual(
      await repo.revokeTokenFamily(session.tokenFamilyId, 'REUSE_DETECTED', txCtx),
      2,
    );
    assert.strictEqual(
      await repo.revokeAllUserSessions(session.userId, 'ADMIN_REVOCATION', txCtx),
      2,
    );

    assert.strictEqual(txCalls, 8);
    assert.strictEqual(globalCalls, 0);

    // Foreign tx rejected on every tx-accepting method without touching global client
    const foreign = makeForeignTx();
    for (const op of [
      () => repo.create(session, foreign),
      () => repo.findById(session.id, foreign),
      () => repo.findByTokenHash(VALID_HASH, foreign),
      () => repo.findByTokenHashForUpdate(VALID_HASH, foreign),
      () =>
        repo.findByTokenHashForUpdate(
          VALID_HASH,
          undefined as unknown as ITransactionContext,
        ),
      () => repo.update(session, foreign),
      () => repo.revokeSession(session.id, 'USER_LOGOUT', foreign),
      () => repo.revokeTokenFamily(session.tokenFamilyId, 'REUSE_DETECTED', foreign),
      () => repo.revokeAllUserSessions(session.userId, 'USER_LOGOUT', foreign),
    ]) {
      await assert.rejects(
        op,
        (err: unknown) => err instanceof InvalidTransactionContextException,
      );
    }
    assert.strictEqual(globalCalls, 0);
  });

  it('should map P2002 on refresh_token_hash to DuplicateResourceException and P2025 on update to EntityNotFoundException', async () => {
    const p2002 = new Prisma.PrismaClientKnownRequestError('Unique violation', {
      code: 'P2002',
      clientVersion: '6.19.3',
      meta: { target: ['refresh_token_hash'] },
    });
    const p2025 = new Prisma.PrismaClientKnownRequestError('Record not found', {
      code: 'P2025',
      clientVersion: '6.19.3',
    });

    const globalPrisma = {
      userSession: {
        create: async () => {
          throw p2002;
        },
        update: async () => {
          throw p2025;
        },
      },
    } as unknown as PrismaService;

    const repo = new PrismaUserSessionRepository(
      globalPrisma,
      makeFixedClock(NOW),
    );
    const session = UserSession.createInitial({
      id: '11111111-1111-4111-8111-111111111111',
      userId: '22222222-2222-4222-8222-222222222222',
      tokenFamilyId: '33333333-3333-4333-8333-333333333333',
      refreshTokenHash: VALID_HASH,
      now: NOW,
    });

    await assert.rejects(
      () => repo.create(session),
      (err: unknown) =>
        err instanceof DuplicateResourceException &&
        err.code === 'DUPLICATE_REFRESH_TOKEN_HASH',
    );

    await assert.rejects(
      () => repo.update(session),
      (err: unknown) =>
        err instanceof EntityNotFoundException &&
        err.code === 'RESOURCE_NOT_FOUND',
    );
  });

  it('should filter revokedAt: null in revokeSession, revokeTokenFamily, and revokeAllUserSessions using clock.now()', async () => {
    const capturedCalls: Array<{ where: unknown; data: unknown }> = [];
    const globalPrisma = {
      userSession: {
        updateMany: async (args: { where: unknown; data: unknown }) => {
          capturedCalls.push(args);
          return { count: 1 };
        },
      },
    } as unknown as PrismaService;

    const repo = new PrismaUserSessionRepository(
      globalPrisma,
      makeFixedClock(NOW),
    );

    await repo.revokeSession('sess-1', 'USER_LOGOUT');
    await repo.revokeTokenFamily('fam-1', 'REUSE_DETECTED');
    await repo.revokeAllUserSessions('usr-1', 'ADMIN_REVOCATION');

    assert.deepStrictEqual(capturedCalls, [
      {
        where: { id: 'sess-1', revokedAt: null },
        data: { revokedAt: NOW, revokeReason: 'USER_LOGOUT' },
      },
      {
        where: { tokenFamilyId: 'fam-1', revokedAt: null },
        data: { revokedAt: NOW, revokeReason: 'REUSE_DETECTED' },
      },
      {
        where: { userId: 'usr-1', revokedAt: null },
        data: { revokedAt: NOW, revokeReason: 'ADMIN_REVOCATION' },
      },
    ]);
  });

  it('should issue parameterized Prisma.sql with FOR UPDATE in findByTokenHashForUpdate', async () => {
    let capturedSql: Prisma.Sql | undefined;
    const txClient = {
      $queryRaw: async (sql: Prisma.Sql) => {
        capturedSql = sql;
        return [makeSampleRecord()];
      },
    } as unknown as Prisma.TransactionClient;

    const repo = new PrismaUserSessionRepository(
      {} as unknown as PrismaService,
      makeFixedClock(NOW),
    );
    const txCtx = new PrismaTransactionContext('tx-lock', txClient);

    const found = await repo.findByTokenHashForUpdate(
      `  ${VALID_HASH.toUpperCase()}  `,
      txCtx,
    );
    assert.ok(found instanceof UserSession);
    assert.ok(capturedSql, 'Expected Prisma.sql query');
    assert.ok(capturedSql.strings.join(' ').includes('FROM user_sessions'));
    assert.ok(capturedSql.strings.join(' ').includes('FOR UPDATE'));
    assert.deepStrictEqual(capturedSql.values, [VALID_HASH]);
  });

  it('should execute deleteExpiredSessions in 1000-row FOR UPDATE SKIP LOCKED batches enforcing F-04 strict < rules', async () => {
    const batchReturns = [SESSION_CLEANUP_BATCH_SIZE, 250];
    const capturedQueries: Prisma.Sql[] = [];

    const globalPrisma = {
      $executeRaw: async (sql: Prisma.Sql) => {
        capturedQueries.push(sql);
        return batchReturns.shift() ?? 0;
      },
    } as unknown as PrismaService;

    const repo = new PrismaUserSessionRepository(
      globalPrisma,
      makeFixedClock(NOW),
    );
    const total = await repo.deleteExpiredSessions(NOW);

    assert.strictEqual(total, SESSION_CLEANUP_BATCH_SIZE + 250);
    assert.strictEqual(capturedQueries.length, 2);

    const sqlText = capturedQueries[0].strings.join('?');
    assert.ok(sqlText.includes('FOR UPDATE SKIP LOCKED'));
    assert.ok(sqlText.includes("revoke_reason = 'ROTATED' AND absolute_expires_at <"));
    assert.ok(sqlText.includes("revoke_reason <> 'ROTATED' AND revoked_at <"));
    assert.ok(sqlText.includes('revoked_at IS NULL AND (expires_at <'));
    assert.strictEqual(sqlText.includes('<='), false);
    assert.deepStrictEqual(capturedQueries[0].values, [
      NOW,
      NOW,
      NOW,
      NOW,
      SESSION_CLEANUP_BATCH_SIZE,
    ]);
  });
});
