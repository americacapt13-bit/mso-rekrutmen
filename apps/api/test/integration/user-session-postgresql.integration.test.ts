import { after, before, describe, it } from 'node:test';
import assert from 'node:assert';
import { createHash, randomUUID } from 'node:crypto';
import { UserStatus } from '@prisma/client';
import {
  DuplicateResourceException,
  EntityNotFoundException,
  IClockPort,
} from '../../src/application/ports';
import {
  LogoutCurrentSessionUseCase,
  AdminRevokeUserSessionsUseCase,
} from '../../src/modules/identity-access/application';
import {
  UserDeactivatedException,
  UserSession,
} from '../../src/modules/identity-access/domain';
import {
  InfrastructureLockNotAvailableException,
  PrismaService,
  PrismaUnitOfWork,
} from '../../src/infrastructure/database';
import {
  PrismaBusinessAuditLogRepository,
  PrismaRoleRepository,
  PrismaSecurityEventLogRepository,
  PrismaUserRepository,
  PrismaUserSessionRepository,
} from '../../src/infrastructure/repositories';
import { SystemClockAdapter } from '../../src/infrastructure/services';
import {
  createDeferred,
  verifyTargetDatabase,
  withTimeout,
} from './postgres-test-harness';

function sha256Hex(seed: string): string {
  return createHash('sha256').update(seed).digest('hex');
}

interface SessionTestConnection {
  readonly prisma: PrismaService;
  readonly uow: PrismaUnitOfWork;
  readonly userRepo: PrismaUserRepository;
  readonly roleRepo: PrismaRoleRepository;
  readonly sessionRepo: PrismaUserSessionRepository;
  readonly auditRepo: PrismaBusinessAuditLogRepository;
  readonly securityRepo: PrismaSecurityEventLogRepository;
  readonly clock: IClockPort;
  disconnect(): Promise<void>;
}

async function createSessionTestConnection(
  clock: IClockPort = new SystemClockAdapter(),
): Promise<SessionTestConnection> {
  const prisma = new PrismaService();
  await prisma.$connect();
  const uow = new PrismaUnitOfWork(prisma);
  return {
    prisma,
    uow,
    userRepo: new PrismaUserRepository(prisma),
    roleRepo: new PrismaRoleRepository(prisma),
    sessionRepo: new PrismaUserSessionRepository(prisma, clock),
    auditRepo: new PrismaBusinessAuditLogRepository(prisma),
    securityRepo: new PrismaSecurityEventLogRepository(prisma),
    clock,
    disconnect: async () => {
      await prisma.$disconnect();
    },
  };
}

describe('Stage 3C.2-B — PrismaUserSessionRepository PostgreSQL Integration Tests (ST-01..ST-13 & CT-01..CT-06)', () => {
  let ctxA: SessionTestConnection;
  let ctxB: SessionTestConnection;
  const createdUserIds: string[] = [];
  const createdSessionIds: string[] = [];
  const auditActorIds: string[] = [];
  const auditResourceIds: string[] = [];
  const securityUserIds: string[] = [];

  async function createTestUser(label: string, status: UserStatus = UserStatus.ACTIVE): Promise<string> {
    const id = randomUUID();
    createdUserIds.push(id);
    securityUserIds.push(id);
    auditResourceIds.push(id);
    await ctxA.prisma.user.create({
      data: {
        id,
        email: `session-it-${label}-${id}@rms.test`,
        name: `Session IT ${label}`,
        status,
      },
    });
    return id;
  }

  function trackSession(id: string): string {
    createdSessionIds.push(id);
    return id;
  }

  before(async () => {
    ctxA = await createSessionTestConnection();
    ctxB = await createSessionTestConnection();
    await verifyTargetDatabase(ctxA.prisma);
    await verifyTargetDatabase(ctxB.prisma);
  });

  after(async () => {
    try {
      if (createdSessionIds.length > 0) {
        await ctxA.prisma.userSession.deleteMany({
          where: { id: { in: createdSessionIds } },
        });
      }
      if (createdUserIds.length > 0) {
        await ctxA.prisma.userSession.deleteMany({
          where: { userId: { in: createdUserIds } },
        });
        await ctxA.prisma.userRole.deleteMany({
          where: { userId: { in: createdUserIds } },
        });
      }
      if (auditActorIds.length > 0 || auditResourceIds.length > 0) {
        await ctxA.prisma.businessAuditLog.deleteMany({
          where: {
            OR: [
              ...(auditActorIds.length > 0 ? [{ actorId: { in: auditActorIds } }] : []),
              ...(auditResourceIds.length > 0 ? [{ resourceId: { in: auditResourceIds } }] : []),
            ],
          },
        });
      }
      if (securityUserIds.length > 0) {
        await ctxA.prisma.securityEventLog.deleteMany({
          where: { userId: { in: securityUserIds } },
        });
      }
      if (createdUserIds.length > 0) {
        await ctxA.prisma.user.deleteMany({
          where: { id: { in: createdUserIds } },
        });
      }
    } finally {
      await ctxA.disconnect();
      await ctxB.disconnect();
    }
  });

  it('ST-01 & ST-04: should create session, read from independent connection, and find by token hash', async () => {
    const userId = await createTestUser('st01');
    const now = new Date('2026-11-20T09:00:00.000Z');
    const hash = sha256Hex(`st01-${userId}`);
    const session = UserSession.createInitial({
      id: trackSession(randomUUID()),
      userId,
      tokenFamilyId: randomUUID(),
      refreshTokenHash: hash,
      ipAddress: '127.0.0.1',
      userAgent: 'RMS-IT-ST01',
      now,
    });

    await ctxA.sessionRepo.create(session);

    const byId = await ctxB.sessionRepo.findById(session.id);
    assert.ok(byId instanceof UserSession);
    assert.strictEqual(byId.id, session.id);
    assert.strictEqual(byId.userId, userId);
    assert.strictEqual(byId.tokenFamilyId, session.tokenFamilyId);
    assert.strictEqual(byId.refreshTokenHash, hash);
    assert.strictEqual(byId.revokedAt, null);
    assert.strictEqual(byId.revokeReason, null);
    assert.strictEqual(byId.expiresAt.getTime(), session.expiresAt.getTime());
    assert.strictEqual(
      byId.absoluteExpiresAt.getTime(),
      session.absoluteExpiresAt.getTime(),
    );

    const byHash = await ctxB.sessionRepo.findByTokenHash(hash.toUpperCase());
    assert.ok(byHash);
    assert.strictEqual(byHash.id, session.id);

    const missing = await ctxB.sessionRepo.findByTokenHash(sha256Hex('unknown-st04'));
    assert.strictEqual(missing, null);
  });

  it('ST-02 & ST-03: should enforce token hash uniqueness (DuplicateResourceException) and DB CHECK constraints (23514)', async () => {
    const userId = await createTestUser('st02');
    const now = new Date('2026-11-20T09:00:00.000Z');
    const dupHash = sha256Hex(`st02-dup-${userId}`);

    const first = UserSession.createInitial({
      id: trackSession(randomUUID()),
      userId,
      tokenFamilyId: randomUUID(),
      refreshTokenHash: dupHash,
      now,
    });
    await ctxA.sessionRepo.create(first);

    const second = UserSession.createInitial({
      id: trackSession(randomUUID()),
      userId,
      tokenFamilyId: randomUUID(),
      refreshTokenHash: dupHash,
      now,
    });
    await assert.rejects(
      () => ctxA.sessionRepo.create(second),
      (err: unknown) =>
        err instanceof DuplicateResourceException &&
        err.code === 'DUPLICATE_REFRESH_TOKEN_HASH',
    );

    // Non-64-hex hash violates chk_user_sessions_token_hash_sha256
    const badHashSession = UserSession.createInitial({
      id: trackSession(randomUUID()),
      userId,
      tokenFamilyId: randomUUID(),
      refreshTokenHash: 'bad-hash',
      now,
    });
    await assert.rejects(() => ctxA.sessionRepo.create(badHashSession), /23514|chk_user_sessions_token_hash_sha256/);

    // Non-existent session update -> EntityNotFoundException
    const ghost = UserSession.createInitial({
      id: randomUUID(),
      userId,
      tokenFamilyId: randomUUID(),
      refreshTokenHash: sha256Hex('ghost-update'),
      now,
    });
    await assert.rejects(
      () => ctxA.sessionRepo.update(ghost),
      (err: unknown) => err instanceof EntityNotFoundException,
    );
  });

  it('ST-05 & ST-07: should atomically rotate refresh token and detect ROTATED replay via family revocation', async () => {
    const userId = await createTestUser('st05');
    const familyId = randomUUID();
    const t0 = new Date('2026-11-20T09:00:00.000Z');
    const t1 = new Date('2026-11-20T09:15:00.000Z');
    const t2 = new Date('2026-11-20T09:30:00.000Z');

    const h1 = sha256Hex(`st05-h1-${userId}`);
    const h2 = sha256Hex(`st05-h2-${userId}`);
    const h3 = sha256Hex(`st05-h3-${userId}`);

    const s1 = UserSession.createInitial({
      id: trackSession(randomUUID()),
      userId,
      tokenFamilyId: familyId,
      refreshTokenHash: h1,
      now: t0,
    });
    await ctxA.sessionRepo.create(s1);

    // Rotate S1 -> S2 atomically
    const s2Id = trackSession(randomUUID());
    await ctxA.uow.execute(async (tx) => {
      const locked = await ctxA.sessionRepo.findByTokenHashForUpdate(h1, tx);
      assert.ok(locked);
      const s2 = locked.rotate(s2Id, h2, 'Agent-2', '127.0.0.1', t1);
      await ctxA.sessionRepo.update(locked, tx);
      await ctxA.sessionRepo.create(s2, tx);
    });

    // Rotate S2 -> S3 atomically
    const s3Id = trackSession(randomUUID());
    await ctxA.uow.execute(async (tx) => {
      const locked = await ctxA.sessionRepo.findByTokenHashForUpdate(h2, tx);
      assert.ok(locked);
      const s3 = locked.rotate(s3Id, h3, 'Agent-3', '127.0.0.1', t2);
      await ctxA.sessionRepo.update(locked, tx);
      await ctxA.sessionRepo.create(s3, tx);
    });

    const persistedS1 = await ctxB.sessionRepo.findById(s1.id);
    const persistedS3 = await ctxB.sessionRepo.findById(s3Id);
    assert.strictEqual(persistedS1?.revokeReason, 'ROTATED');
    assert.strictEqual(persistedS3?.revokedAt, null);
    assert.strictEqual(persistedS3?.tokenFamilyId, familyId);
    assert.strictEqual(
      persistedS3?.absoluteExpiresAt.getTime(),
      s1.absoluteExpiresAt.getTime(),
    );

    // ST-07: Replay S1 (ROTATED) -> revoke active S3 in family while preserving ROTATED on S1 & S2
    const revokedCount = await ctxA.uow.execute(async (tx) => {
      const replayed = await ctxA.sessionRepo.findByTokenHashForUpdate(h1, tx);
      assert.strictEqual(replayed?.revokeReason, 'ROTATED');
      const count = await ctxA.sessionRepo.revokeTokenFamily(
        replayed!.tokenFamilyId,
        'REUSE_DETECTED',
        tx,
      );
      await ctxA.securityRepo.append(
        {
          userId,
          eventType: 'TOKEN_REUSE_DETECTED',
          severity: 'CRITICAL',
          metadata: { tokenFamilyId: familyId, replayedSessionId: s1.id },
        },
        tx,
      );
      return count;
    });

    assert.strictEqual(revokedCount, 1);
    assert.strictEqual((await ctxB.sessionRepo.findById(s1.id))?.revokeReason, 'ROTATED');
    assert.strictEqual((await ctxB.sessionRepo.findById(s2Id))?.revokeReason, 'ROTATED');
    assert.strictEqual((await ctxB.sessionRepo.findById(s3Id))?.revokeReason, 'REUSE_DETECTED');
  });

  it('ST-06: should serialize concurrent refresh attempts via FOR UPDATE on two independent connections', async () => {
    const userId = await createTestUser('st06');
    const familyId = randomUUID();
    const t0 = new Date('2026-11-20T09:00:00.000Z');
    const t1 = new Date('2026-11-20T09:05:00.000Z');
    const h1 = sha256Hex(`st06-h1-${userId}`);
    const h2 = sha256Hex(`st06-h2-${userId}`);

    const s1 = UserSession.createInitial({
      id: trackSession(randomUUID()),
      userId,
      tokenFamilyId: familyId,
      refreshTokenHash: h1,
      now: t0,
    });
    await ctxA.sessionRepo.create(s1);

    const txALocked = createDeferred<number>();
    const txBStarted = createDeferred<number>();
    const releaseTxA = createDeferred<void>();
    const s2Id = trackSession(randomUUID());

    const txAPromise = ctxA.uow.execute(async (tx) => {
      const pidRows = await (tx as unknown as { client: PrismaService }).client.$queryRaw<
        Array<{ pid: number }>
      >`SELECT pg_backend_pid() AS pid`;
      const txAPid = pidRows[0].pid;

      const locked = await ctxA.sessionRepo.findByTokenHashForUpdate(h1, tx);
      assert.ok(locked);
      txALocked.resolve(txAPid);
      await withTimeout(releaseTxA.promise, 5000, 'releaseTxA');
      const s2 = locked.rotate(s2Id, h2, null, null, t1);
      await ctxA.sessionRepo.update(locked, tx);
      await ctxA.sessionRepo.create(s2, tx);
    });

    let txBPromise: Promise<string | null> | undefined;
    try {
      const txAPid = await withTimeout(txALocked.promise, 5000, 'txALocked');

      // Sub-check 1: Immediate conflicting FOR UPDATE with short lock_timeout throws 55P03
      await assert.rejects(
        () =>
          ctxB.uow.execute(async (tx) => {
            await (tx as unknown as { client: PrismaService }).client.$executeRaw`SET LOCAL lock_timeout = '100ms'`;
            return ctxB.sessionRepo.findByTokenHashForUpdate(h1, tx);
          }),
        (err: unknown) => err instanceof InfrastructureLockNotAvailableException,
      );

      // Sub-check 2: Start txB on independent connection; capture its backend PID before blocking on FOR UPDATE
      txBPromise = ctxB.uow.execute(async (tx) => {
        const pidRows = await (tx as unknown as { client: PrismaService }).client.$queryRaw<
          Array<{ pid: number }>
        >`SELECT pg_backend_pid() AS pid`;
        txBStarted.resolve(pidRows[0].pid);

        const afterTxA = await ctxB.sessionRepo.findByTokenHashForUpdate(h1, tx);
        if (afterTxA?.revokeReason === 'ROTATED') {
          await ctxB.sessionRepo.revokeTokenFamily(
            afterTxA.tokenFamilyId,
            'REUSE_DETECTED',
            tx,
          );
        }
        return afterTxA?.revokeReason ?? null;
      });

      const txBPid = await withTimeout(txBStarted.promise, 5000, 'txBStarted');
      assert.notStrictEqual(txBPid, txAPid, 'txA and txB must run on distinct PostgreSQL backends.');

      // Deterministically verify via pg_stat_activity + pg_blocking_pids + pg_locks that txB is waiting on txA
      const deadline = Date.now() + 5000;
      let lockWaitEvidence: {
        waitEventType: string | null;
        waitEvent: string | null;
        blockingPids: number[];
        hasUngrantedLock: boolean;
      } | null = null;

      while (Date.now() < deadline) {
        const rows = await ctxA.prisma.$queryRaw<
          Array<{
            waitEventType: string | null;
            waitEvent: string | null;
            blockingPids: number[];
            hasUngrantedLock: boolean;
          }>
        >`
          SELECT
            a.wait_event_type AS "waitEventType",
            a.wait_event AS "waitEvent",
            pg_blocking_pids(a.pid) AS "blockingPids",
            EXISTS (
              SELECT 1
              FROM pg_locks l
              WHERE l.pid = a.pid AND l.granted = false
            ) AS "hasUngrantedLock"
          FROM pg_stat_activity a
          WHERE a.pid = ${txBPid}
        `;
        const row = rows[0];
        if (
          row &&
          row.waitEventType === 'Lock' &&
          Array.isArray(row.blockingPids) &&
          row.blockingPids.includes(txAPid) &&
          row.hasUngrantedLock
        ) {
          lockWaitEvidence = row;
          break;
        }
        await new Promise((resolve) => setImmediate(resolve));
      }

      assert.ok(
        lockWaitEvidence,
        `Expected txB (pid=${txBPid}) to enter PostgreSQL Lock wait blocked by txA (pid=${txAPid}) with pg_locks.granted=false.`,
      );
      assert.strictEqual(lockWaitEvidence.waitEventType, 'Lock');
      assert.strictEqual(lockWaitEvidence.blockingPids.includes(txAPid), true);
      assert.strictEqual(lockWaitEvidence.hasUngrantedLock, true);

      // Only release txA AFTER deterministic lock-wait condition is confirmed
      releaseTxA.resolve();
      await withTimeout(txAPromise, 5000, 'txAPromise');
      const observedReasonByTxB = await withTimeout(txBPromise, 5000, 'txBPromise');

      assert.strictEqual(observedReasonByTxB, 'ROTATED');
      assert.strictEqual(
        (await ctxA.sessionRepo.findById(s2Id))?.revokeReason,
        'REUSE_DETECTED',
      );
    } finally {
      releaseTxA.resolve();
      await Promise.allSettled([txAPromise, ...(txBPromise ? [txBPromise] : [])]);
    }
  });

  it('ST-08: should enforce session ownership on LogoutCurrentSessionUseCase and keep other sessions active', async () => {
    const userA = await createTestUser('st08-a');
    const userB = await createTestUser('st08-b');
    const now = new Date('2026-11-20T09:00:00.000Z');

    const s1 = UserSession.createInitial({
      id: trackSession(randomUUID()),
      userId: userA,
      tokenFamilyId: randomUUID(),
      refreshTokenHash: sha256Hex(`st08-s1-${userA}`),
      now,
    });
    const s2 = UserSession.createInitial({
      id: trackSession(randomUUID()),
      userId: userA,
      tokenFamilyId: randomUUID(),
      refreshTokenHash: sha256Hex(`st08-s2-${userA}`),
      now,
    });
    const s3 = UserSession.createInitial({
      id: trackSession(randomUUID()),
      userId: userB,
      tokenFamilyId: randomUUID(),
      refreshTokenHash: sha256Hex(`st08-s3-${userB}`),
      now,
    });
    await ctxA.sessionRepo.create(s1);
    await ctxA.sessionRepo.create(s2);
    await ctxA.sessionRepo.create(s3);

    const logoutCurrent = new LogoutCurrentSessionUseCase(
      ctxA.uow,
      ctxA.sessionRepo,
      ctxA.securityRepo,
    );

    // Cross-user revocation attempt rejected
    await assert.rejects(
      () =>
        logoutCurrent.execute({
          actor: {
            userId: userB,
            sessionId: s1.id,
            activeRoles: [],
            effectivePermissions: [],
          },
        }),
      (err: unknown) => err instanceof EntityNotFoundException,
    );
    assert.strictEqual((await ctxB.sessionRepo.findById(s1.id))?.revokedAt, null);

    // Owner revocation succeeds and leaves S2 and S3 active
    await logoutCurrent.execute({
      actor: {
        userId: userA,
        sessionId: s1.id,
        activeRoles: [],
        effectivePermissions: [],
      },
    });

    assert.strictEqual((await ctxB.sessionRepo.findById(s1.id))?.revokeReason, 'USER_LOGOUT');
    assert.strictEqual((await ctxB.sessionRepo.findById(s2.id))?.revokedAt, null);
    assert.strictEqual((await ctxB.sessionRepo.findById(s3.id))?.revokedAt, null);
  });

  it('ST-09 & ST-10: should revoke token family idempotently and revoke all user sessions via AdminRevokeUserSessionsUseCase', async () => {
    const adminId = await createTestUser('st10-admin');
    auditActorIds.push(adminId);
    const targetUser = await createTestUser('st10-target');
    const otherUser = await createTestUser('st10-other');
    const now = new Date('2026-11-20T09:00:00.000Z');

    const fam1 = randomUUID();
    const fam2 = randomUUID();

    // Family 1: 2 active rows
    const f1a = UserSession.createInitial({
      id: trackSession(randomUUID()),
      userId: targetUser,
      tokenFamilyId: fam1,
      refreshTokenHash: sha256Hex(`st09-f1a-${targetUser}`),
      now,
    });
    const f1b = UserSession.createInitial({
      id: trackSession(randomUUID()),
      userId: targetUser,
      tokenFamilyId: fam1,
      refreshTokenHash: sha256Hex(`st09-f1b-${targetUser}`),
      now,
    });
    // Family 2: 1 active + 1 already rotated
    const f2active = UserSession.createInitial({
      id: trackSession(randomUUID()),
      userId: targetUser,
      tokenFamilyId: fam2,
      refreshTokenHash: sha256Hex(`st09-f2a-${targetUser}`),
      now,
    });
    const f2rotated = UserSession.createInitial({
      id: trackSession(randomUUID()),
      userId: targetUser,
      tokenFamilyId: fam2,
      refreshTokenHash: sha256Hex(`st09-f2r-${targetUser}`),
      now,
    });
    f2rotated.revoke('ROTATED', now);

    const otherSess = UserSession.createInitial({
      id: trackSession(randomUUID()),
      userId: otherUser,
      tokenFamilyId: randomUUID(),
      refreshTokenHash: sha256Hex(`st10-other-${otherUser}`),
      now,
    });

    for (const s of [f1a, f1b, f2active, f2rotated, otherSess]) {
      await ctxA.sessionRepo.create(s);
    }

    // ST-09: Family 1 revocation returns 2; repeat returns 0
    assert.strictEqual(
      await ctxA.sessionRepo.revokeTokenFamily(fam1, 'REUSE_DETECTED'),
      2,
    );
    assert.strictEqual(
      await ctxA.sessionRepo.revokeTokenFamily(fam1, 'REUSE_DETECTED'),
      0,
    );
    assert.strictEqual((await ctxB.sessionRepo.findById(f2active.id))?.revokedAt, null);

    // ST-10: Admin revoke all remaining active sessions for targetUser (1 active; preserves ROTATED & REUSE_DETECTED)
    const adminRevoke = new AdminRevokeUserSessionsUseCase(
      ctxA.uow,
      ctxA.userRepo,
      ctxA.roleRepo,
      ctxA.sessionRepo,
      ctxA.auditRepo,
      ctxA.securityRepo,
    );
    const result = await adminRevoke.execute({
      actor: {
        userId: adminId,
        sessionId: randomUUID(),
        activeRoles: ['super-admin'],
        effectivePermissions: ['users.manage'],
      },
      targetUserId: targetUser,
      reason: 'Compromised laptop reported',
    });

    assert.strictEqual(result.revokedCount, 1);
    assert.strictEqual((await ctxB.sessionRepo.findById(f2active.id))?.revokeReason, 'ADMIN_REVOCATION');
    assert.strictEqual((await ctxB.sessionRepo.findById(f2rotated.id))?.revokeReason, 'ROTATED');
    assert.strictEqual((await ctxB.sessionRepo.findById(f1a.id))?.revokeReason, 'REUSE_DETECTED');
    assert.strictEqual((await ctxB.sessionRepo.findById(otherSess.id))?.revokedAt, null);
  });

  it('ST-12 & ST-13: should handle user deactivation + session revocation and discard writes on transaction rollback', async () => {
    const userId = await createTestUser('st12');
    const now = new Date('2026-11-20T09:00:00.000Z');
    const s1 = UserSession.createInitial({
      id: trackSession(randomUUID()),
      userId,
      tokenFamilyId: randomUUID(),
      refreshTokenHash: sha256Hex(`st12-s1-${userId}`),
      now,
    });
    await ctxA.sessionRepo.create(s1);

    // ST-13: Rollback discards session create & update
    const rolledBackId = randomUUID();
    await assert.rejects(
      () =>
        ctxA.uow.execute(async (tx) => {
          await ctxA.sessionRepo.revokeSession(s1.id, 'USER_LOGOUT', tx);
          await ctxA.sessionRepo.create(
            UserSession.createInitial({
              id: rolledBackId,
              userId,
              tokenFamilyId: randomUUID(),
              refreshTokenHash: sha256Hex(`st13-rb-${userId}`),
              now,
            }),
            tx,
          );
          throw new Error('Force rollback ST-13');
        }),
      /Force rollback ST-13/,
    );

    assert.strictEqual((await ctxB.sessionRepo.findById(s1.id))?.revokedAt, null);
    assert.strictEqual(await ctxB.sessionRepo.findById(rolledBackId), null);

    // ST-12: Deactivate user + revoke all sessions atomically
    await ctxA.uow.execute(async (tx) => {
      const user = await ctxA.userRepo.findByIdForUpdate(userId, tx);
      assert.ok(user);
      user.deactivate(now);
      await ctxA.userRepo.save(user, tx);
      await ctxA.sessionRepo.revokeAllUserSessions(userId, 'ADMIN_REVOCATION', tx);
    });

    const reloadedUser = await ctxB.userRepo.findById(userId);
    assert.ok(reloadedUser);
    assert.throws(() => reloadedUser.ensureCanAuthenticate(), UserDeactivatedException);
    assert.strictEqual((await ctxB.sessionRepo.findById(s1.id))?.revokeReason, 'ADMIN_REVOCATION');
  });

  it('ST-11 & CT-01..CT-05: should enforce exact F-04 strict < cleanup boundaries across all session categories', async () => {
    const userId = await createTestUser('ct-bounds');
    // Use an isolated historical epoch cutoff (year 2000) so only rows created by this test qualify
    const T = new Date('2000-06-15T12:00:00.000Z');
    const createdBefore = new Date('2000-01-01T00:00:00.000Z');
    const Tminus1ms = new Date(T.getTime() - 1);
    const Tplus1ms = new Date(T.getTime() + 1);
    const Tplus20d = new Date(T.getTime() + 20 * 24 * 60 * 60 * 1000);
    const Tminus10d = new Date(T.getTime() - 10 * 24 * 60 * 60 * 1000);

    const makeRow = (
      label: string,
      opts: {
        tokenFamilyId?: string;
        expiresAt: Date;
        absoluteExpiresAt: Date;
        revokedAt?: Date | null;
        revokeReason?: UserSession['revokeReason'];
      },
    ): UserSession =>
      new UserSession({
        id: trackSession(randomUUID()),
        userId,
        tokenFamilyId: opts.tokenFamilyId ?? randomUUID(),
        refreshTokenHash: sha256Hex(`ct-${label}-${userId}`),
        expiresAt: opts.expiresAt,
        absoluteExpiresAt: opts.absoluteExpiresAt,
        revokedAt: opts.revokedAt ?? null,
        revokeReason: opts.revokeReason ?? null,
        lastUsedAt: createdBefore,
        createdAt: createdBefore,
      });

    // CT-01: Just before cutoff (T - 1ms) -> ALL 3 MUST BE DELETED
    const ct01Unrevoked = makeRow('ct01-unrev', {
      expiresAt: Tminus1ms,
      absoluteExpiresAt: Tplus20d,
    });
    const ct01Rotated = makeRow('ct01-rot', {
      expiresAt: Tminus1ms,
      absoluteExpiresAt: Tminus1ms,
      revokedAt: Tminus10d,
      revokeReason: 'ROTATED',
    });
    const ct01Terminal = makeRow('ct01-term', {
      expiresAt: Tplus20d,
      absoluteExpiresAt: Tplus20d,
      revokedAt: Tminus1ms,
      revokeReason: 'USER_LOGOUT',
    });

    // CT-02: Exactly at cutoff (= T) -> 0 DELETED (strict <)
    const ct02Unrevoked = makeRow('ct02-unrev', {
      expiresAt: T,
      absoluteExpiresAt: Tplus20d,
    });
    const ct02Rotated = makeRow('ct02-rot', {
      expiresAt: Tminus1ms,
      absoluteExpiresAt: T,
      revokedAt: Tminus10d,
      revokeReason: 'ROTATED',
    });
    const ct02Terminal = makeRow('ct02-term', {
      expiresAt: Tplus20d,
      absoluteExpiresAt: Tplus20d,
      revokedAt: T,
      revokeReason: 'PASSWORD_CHANGED',
    });

    // CT-03: Just after cutoff (T + 1ms) -> 0 DELETED
    const ct03Unrevoked = makeRow('ct03-unrev', {
      expiresAt: Tplus1ms,
      absoluteExpiresAt: Tplus20d,
    });
    const ct03Rotated = makeRow('ct03-rot', {
      expiresAt: Tminus1ms,
      absoluteExpiresAt: Tplus1ms,
      revokedAt: Tminus10d,
      revokeReason: 'ROTATED',
    });
    const ct03Terminal = makeRow('ct03-term', {
      expiresAt: Tplus20d,
      absoluteExpiresAt: Tplus20d,
      revokedAt: Tplus1ms,
      revokeReason: 'ADMIN_REVOCATION',
    });

    // CT-04: Recently rotated token with active descendant in the SAME token family -> BOTH RETAINED
    const ct04FamilyId = randomUUID();
    const ct04Rotated = makeRow('ct04-rot', {
      tokenFamilyId: ct04FamilyId,
      expiresAt: Tminus1ms,
      absoluteExpiresAt: Tplus20d,
      revokedAt: Tminus10d,
      revokeReason: 'ROTATED',
    });
    const ct04ActiveDescendant = makeRow('ct04-desc', {
      tokenFamilyId: ct04FamilyId,
      expiresAt: Tplus20d,
      absoluteExpiresAt: Tplus20d,
    });

    // CT-05: Family reached absolute expiration (both rotated & unrevoked) -> BOTH DELETED
    const ct05Rotated = makeRow('ct05-rot', {
      expiresAt: Tminus1ms,
      absoluteExpiresAt: Tminus1ms,
      revokedAt: Tminus10d,
      revokeReason: 'ROTATED',
    });
    const ct05UnrevokedAbs = makeRow('ct05-abs', {
      expiresAt: Tminus1ms,
      absoluteExpiresAt: Tminus1ms,
    });

    const allRows = [
      ct01Unrevoked,
      ct01Rotated,
      ct01Terminal,
      ct02Unrevoked,
      ct02Rotated,
      ct02Terminal,
      ct03Unrevoked,
      ct03Rotated,
      ct03Terminal,
      ct04Rotated,
      ct04ActiveDescendant,
      ct05Rotated,
      ct05UnrevokedAbs,
    ];
    for (const row of allRows) {
      await ctxA.sessionRepo.create(row);
    }

    const deletedCount = await ctxA.sessionRepo.deleteExpiredSessions(T);
    assert.strictEqual(deletedCount, 5); // CT-01 (3) + CT-05 (2)

    for (const shouldBeDeleted of [
      ct01Unrevoked,
      ct01Rotated,
      ct01Terminal,
      ct05Rotated,
      ct05UnrevokedAbs,
    ]) {
      assert.strictEqual(await ctxB.sessionRepo.findById(shouldBeDeleted.id), null);
    }

    for (const shouldRemain of [
      ct02Unrevoked,
      ct02Rotated,
      ct02Terminal,
      ct03Unrevoked,
      ct03Rotated,
      ct03Terminal,
      ct04Rotated,
      ct04ActiveDescendant,
    ]) {
      assert.ok(
        await ctxB.sessionRepo.findById(shouldRemain.id),
        `Expected session ${shouldRemain.id} to be retained`,
      );
    }

    // Explicitly verify CT-04 shared token family retention
    const retainedCt04Rotated = await ctxB.sessionRepo.findById(ct04Rotated.id);
    const retainedCt04Descendant = await ctxB.sessionRepo.findById(
      ct04ActiveDescendant.id,
    );
    assert.ok(retainedCt04Rotated);
    assert.ok(retainedCt04Descendant);
    assert.strictEqual(retainedCt04Rotated.tokenFamilyId, ct04FamilyId);
    assert.strictEqual(retainedCt04Descendant.tokenFamilyId, ct04FamilyId);
    assert.strictEqual(
      retainedCt04Rotated.tokenFamilyId,
      retainedCt04Descendant.tokenFamilyId,
    );
    assert.strictEqual(retainedCt04Rotated.revokeReason, 'ROTATED');
    assert.strictEqual(retainedCt04Descendant.revokedAt, null);
  });

  it('CT-06: should skip FOR UPDATE locked rows during concurrent cleanup via FOR UPDATE SKIP LOCKED', async () => {
    const userId = await createTestUser('ct06');
    const T = new Date('2000-06-15T12:00:00.000Z');
    const createdBefore = new Date('2000-01-01T00:00:00.000Z');
    const Tminus1ms = new Date(T.getTime() - 1);

    const lockedHash = sha256Hex(`ct06-locked-${userId}`);
    const unlockedHash = sha256Hex(`ct06-unlocked-${userId}`);

    const lockedRow = new UserSession({
      id: trackSession(randomUUID()),
      userId,
      tokenFamilyId: randomUUID(),
      refreshTokenHash: lockedHash,
      expiresAt: Tminus1ms,
      absoluteExpiresAt: Tminus1ms,
      revokedAt: null,
      revokeReason: null,
      lastUsedAt: createdBefore,
      createdAt: createdBefore,
    });
    const unlockedRow = new UserSession({
      id: trackSession(randomUUID()),
      userId,
      tokenFamilyId: randomUUID(),
      refreshTokenHash: unlockedHash,
      expiresAt: Tminus1ms,
      absoluteExpiresAt: Tminus1ms,
      revokedAt: null,
      revokeReason: null,
      lastUsedAt: createdBefore,
      createdAt: createdBefore,
    });

    await ctxA.sessionRepo.create(lockedRow);
    await ctxA.sessionRepo.create(unlockedRow);

    const lockAcquired = createDeferred<void>();
    const releaseLock = createDeferred<void>();

    const txAPromise = ctxA.uow.execute(async (tx) => {
      const found = await ctxA.sessionRepo.findByTokenHashForUpdate(lockedHash, tx);
      assert.ok(found);
      lockAcquired.resolve();
      await withTimeout(releaseLock.promise, 5000, 'releaseLock CT-06');
    });

    try {
      await withTimeout(lockAcquired.promise, 5000, 'lockAcquired CT-06');

      // Cleanup on ctxB completes immediately without blocking, deleting only unlockedRow
      const firstPassDeleted = await withTimeout(
        ctxB.sessionRepo.deleteExpiredSessions(T),
        3000,
        'deleteExpiredSessions while locked',
      );
      assert.strictEqual(firstPassDeleted, 1);
      assert.strictEqual(await ctxB.sessionRepo.findById(unlockedRow.id), null);
      assert.ok(await ctxB.sessionRepo.findById(lockedRow.id));

      // Release lock -> next cleanup pass deletes the previously locked row
      releaseLock.resolve();
      await withTimeout(txAPromise, 5000, 'txAPromise CT-06');

      const secondPassDeleted = await ctxB.sessionRepo.deleteExpiredSessions(T);
      assert.strictEqual(secondPassDeleted, 1);
      assert.strictEqual(await ctxB.sessionRepo.findById(lockedRow.id), null);
    } finally {
      releaseLock.resolve();
      await Promise.allSettled([txAPromise]);
    }
  });
});
