import { after, before, describe, it } from 'node:test';
import assert from 'node:assert';
import { generateKeyPairSync, randomUUID } from 'node:crypto';
import { UserStatus } from '@prisma/client';
import {
  InvalidCredentialsException,
  TokenReuseDetectedException,
} from '../../src/application/ports';
import { loadRsaJwtConfig, RsaJwtConfig } from '../../src/common/config/jwt-key.config';
import {
  LoginUseCase,
  RefreshSessionTokenUseCase,
} from '../../src/modules/identity-access/application';
import { SessionRevokedException } from '../../src/modules/identity-access/domain';
import {
  PrismaService,
  PrismaUnitOfWork,
} from '../../src/infrastructure/database';
import {
  PrismaSecurityEventLogRepository,
  PrismaUserCredentialRepository,
  PrismaUserRepository,
  PrismaUserSessionRepository,
} from '../../src/infrastructure/repositories';
import {
  Argon2PasswordHasher,
  CryptoIdGenerator,
  Rs256TokenService,
  SystemClockAdapter,
} from '../../src/infrastructure/services';
import {
  createDeferred,
  verifyTargetDatabase,
  withTimeout,
} from './postgres-test-harness';

interface AuthPgContext {
  readonly prisma: PrismaService;
  readonly uow: PrismaUnitOfWork;
  readonly credRepo: PrismaUserCredentialRepository;
  readonly userRepo: PrismaUserRepository;
  readonly sessionRepo: PrismaUserSessionRepository;
  readonly securityRepo: PrismaSecurityEventLogRepository;
  readonly hasher: Argon2PasswordHasher;
  readonly tokenService: Rs256TokenService;
  readonly loginUseCase: LoginUseCase;
  readonly refreshUseCase: RefreshSessionTokenUseCase;
  disconnect(): Promise<void>;
}

async function createAuthPgContext(rsaConfig: RsaJwtConfig): Promise<AuthPgContext> {
  const prisma = new PrismaService();
  await prisma.$connect();
  const clock = new SystemClockAdapter();
  const idGen = new CryptoIdGenerator();
  const uow = new PrismaUnitOfWork(prisma);
  const credRepo = new PrismaUserCredentialRepository(prisma);
  const userRepo = new PrismaUserRepository(prisma);
  const sessionRepo = new PrismaUserSessionRepository(prisma, clock);
  const securityRepo = new PrismaSecurityEventLogRepository(prisma);
  const hasher = new Argon2PasswordHasher();
  const tokenService = new Rs256TokenService(clock, rsaConfig);

  return {
    prisma,
    uow,
    credRepo,
    userRepo,
    sessionRepo,
    securityRepo,
    hasher,
    tokenService,
    loginUseCase: new LoginUseCase(
      uow,
      credRepo,
      userRepo,
      sessionRepo,
      hasher,
      tokenService,
      securityRepo,
      idGen,
      clock,
    ),
    refreshUseCase: new RefreshSessionTokenUseCase(
      uow,
      sessionRepo,
      userRepo,
      tokenService,
      securityRepo,
      idGen,
      clock,
    ),
    disconnect: async () => {
      await prisma.$disconnect();
    },
  };
}

describe('Stage 3C.2-D — Auth Use Cases PostgreSQL Integration Tests', () => {
  let ctxA: AuthPgContext;
  let ctxB: AuthPgContext;
  const createdUserIds: string[] = [];

  before(async () => {
    const { privateKey, publicKey } = generateKeyPairSync('rsa', {
      modulusLength: 2048,
      publicKeyEncoding: { type: 'spki', format: 'pem' },
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    });
    const rsaConfig = loadRsaJwtConfig({
      JWT_PRIVATE_KEY: privateKey,
      JWT_PUBLIC_KEY: publicKey,
      JWT_KEY_ID: 'it-auth-kid',
      JWT_ISSUER: 'rms-api-it',
      JWT_AUDIENCE: 'rms-web-it',
    });

    ctxA = await createAuthPgContext(rsaConfig);
    ctxB = await createAuthPgContext(rsaConfig);
    await verifyTargetDatabase(ctxA.prisma);
    await verifyTargetDatabase(ctxB.prisma);
  });

  after(async () => {
    try {
      if (createdUserIds.length > 0) {
        await ctxA.prisma.userSession.deleteMany({
          where: { userId: { in: createdUserIds } },
        });
        await ctxA.prisma.securityEventLog.deleteMany({
          where: { userId: { in: createdUserIds } },
        });
        await ctxA.prisma.user.deleteMany({
          where: { id: { in: createdUserIds } },
        });
      }
    } finally {
      await ctxA.disconnect();
      await ctxB.disconnect();
    }
  });

  async function seedUser(label: string, plainPassword: string): Promise<{ id: string; email: string }> {
    const id = randomUUID();
    const email = `auth-it-${label}-${id}@rms.test`;
    const passwordHash = await ctxA.hasher.hash(plainPassword);
    createdUserIds.push(id);
    await ctxA.prisma.user.create({
      data: {
        id,
        email,
        name: `Auth IT ${label}`,
        passwordHash,
        status: UserStatus.ACTIVE,
      },
    });
    return { id, email };
  }

  it('1-5: Login -> normal refresh rotation -> ROTATED replay kills family + commits CRITICAL -> second replay logs WARN only', async () => {
    const { id: userId, email } = await seedUser('lifecycle', 'ValidPass#2026');

    // 1. Login with real Argon2id + RS256 + PostgreSQL session
    const loginRes = await ctxA.loginUseCase.execute({
      email: `  ${email.toUpperCase()}  `,
      password: 'ValidPass#2026',
      ipAddress: '127.0.0.1',
      userAgent: 'IT-Browser',
    });

    const verifiedAccess = await ctxB.tokenService.verifyAccessToken(loginRes.accessToken);
    assert.strictEqual(verifiedAccess.sub, userId);
    assert.strictEqual(verifiedAccess.sid, loginRes.sessionId);

    const s1 = await ctxB.sessionRepo.findById(loginRes.sessionId);
    assert.ok(s1);
    assert.strictEqual(s1.refreshTokenHash, ctxB.tokenService.hashToken(loginRes.refreshToken));
    assert.notStrictEqual(s1.refreshTokenHash, loginRes.refreshToken);

    // 2. Normal refresh creates child S2, revokes S1 as ROTATED, preserves tokenFamilyId & absoluteExpiresAt
    const refresh1 = await ctxA.refreshUseCase.execute({
      rawRefreshToken: loginRes.refreshToken,
      ipAddress: '127.0.0.1',
      userAgent: 'IT-Browser',
    });

    const s1After = await ctxB.sessionRepo.findById(loginRes.sessionId);
    const s2After = await ctxB.sessionRepo.findById(refresh1.sessionId);
    assert.strictEqual(s1After?.revokeReason, 'ROTATED');
    assert.strictEqual(s2After?.revokedAt, null);
    assert.strictEqual(s2After?.tokenFamilyId, s1.tokenFamilyId);
    assert.strictEqual(
      s2After?.absoluteExpiresAt.getTime(),
      s1.absoluteExpiresAt.getTime(),
    );

    // 3. Replaying parent S1 token triggers family-wide REUSE_DETECTED & commits CRITICAL event before throwing
    await assert.rejects(
      () => ctxA.refreshUseCase.execute({ rawRefreshToken: loginRes.refreshToken }),
      TokenReuseDetectedException,
    );

    const s2Killed = await ctxB.sessionRepo.findById(refresh1.sessionId);
    assert.strictEqual(s2Killed?.revokeReason, 'REUSE_DETECTED');
    assert.strictEqual((await ctxB.sessionRepo.findById(loginRes.sessionId))?.revokeReason, 'ROTATED');

    const criticalEventsAfterFirstReplay = await ctxB.prisma.securityEventLog.findMany({
      where: { userId, eventType: 'TOKEN_REUSE_DETECTED', severity: 'CRITICAL' },
    });
    assert.strictEqual(criticalEventsAfterFirstReplay.length, 1);

    // 4. Subsequent replay of S2 (REUSE_DETECTED) logs WARN without duplicating CRITICAL event
    await assert.rejects(
      () => ctxA.refreshUseCase.execute({ rawRefreshToken: refresh1.refreshToken }),
      TokenReuseDetectedException,
    );

    const criticalEventsAfterSecondReplay = await ctxB.prisma.securityEventLog.findMany({
      where: { userId, eventType: 'TOKEN_REUSE_DETECTED', severity: 'CRITICAL' },
    });
    const warnReplayEvents = await ctxB.prisma.securityEventLog.findMany({
      where: { userId, eventType: 'COMPROMISED_FAMILY_REPLAY', severity: 'WARN' },
    });
    assert.strictEqual(criticalEventsAfterSecondReplay.length, 1);
    assert.strictEqual(warnReplayEvents.length, 1);

    // 5. Wrong password rejected with generic InvalidCredentialsException
    await assert.rejects(
      () => ctxA.loginUseCase.execute({ email, password: 'WrongPassword!' }),
      InvalidCredentialsException,
    );
  });

  it('6: USER_LOGOUT revoked token returns SessionRevokedException without family revoke or CRITICAL event', async () => {
    const { id: userId, email } = await seedUser('logout-rev', 'ValidPass#2026');
    const loginRes = await ctxA.loginUseCase.execute({ email, password: 'ValidPass#2026' });
    await ctxA.sessionRepo.revokeSession(loginRes.sessionId, 'USER_LOGOUT');

    await assert.rejects(
      () => ctxA.refreshUseCase.execute({ rawRefreshToken: loginRes.refreshToken }),
      SessionRevokedException,
    );

    assert.strictEqual((await ctxB.sessionRepo.findById(loginRes.sessionId))?.revokeReason, 'USER_LOGOUT');
    const criticals = await ctxB.prisma.securityEventLog.findMany({
      where: { userId, severity: 'CRITICAL' },
    });
    assert.strictEqual(criticals.length, 0);
  });

  it('7 & 9: Concurrent refresh attempts prove PostgreSQL FOR UPDATE lock-wait via pg_stat_activity & pg_locks', async () => {
    const { id: userId, email } = await seedUser('concurrent', 'ValidPass#2026');
    const loginRes = await ctxA.loginUseCase.execute({ email, password: 'ValidPass#2026' });
    const tokenHash = ctxA.tokenService.hashToken(loginRes.refreshToken);

    const txALocked = createDeferred<number>();
    const releaseTxA = createDeferred<void>();

    // Hold FOR UPDATE on S1 in ctxA while ctxB runs real RefreshSessionTokenUseCase
    const txAPromise = ctxA.uow.execute(async (tx) => {
      const pidRows = await (tx as unknown as { client: PrismaService }).client.$queryRaw<
        Array<{ pid: number }>
      >`SELECT pg_backend_pid() AS pid`;
      const txAPid = pidRows[0].pid;

      const s1 = await ctxA.sessionRepo.findByTokenHashForUpdate(tokenHash, tx);
      assert.ok(s1);
      txALocked.resolve(txAPid);
      await withTimeout(releaseTxA.promise, 5000, 'releaseTxA');

      const { tokenHash: h2 } = await ctxA.tokenService.generateRefreshToken();
      const s2 = s1.rotate(randomUUID(), h2, null, null, new Date());
      await ctxA.sessionRepo.update(s1, tx);
      await ctxA.sessionRepo.create(s2, tx);
      return s2.id;
    });

    let refreshBPromise: Promise<unknown> | undefined;
    try {
      const txAPid = await withTimeout(txALocked.promise, 5000, 'txALocked');

      // Start real RefreshSessionTokenUseCase on independent ctxB
      refreshBPromise = ctxB.refreshUseCase.execute({
        rawRefreshToken: loginRes.refreshToken,
      });

      // Prove via pg_stat_activity + pg_blocking_pids + pg_locks that ctxB is blocked by txAPid
      const deadline = Date.now() + 5000;
      let observedBlockedByA = false;
      while (Date.now() < deadline) {
        const rows = await ctxA.prisma.$queryRaw<
          Array<{ pid: number; waitEventType: string | null; blockingPids: number[]; hasUngranted: boolean }>
        >`
          SELECT
            a.pid,
            a.wait_event_type AS "waitEventType",
            pg_blocking_pids(a.pid) AS "blockingPids",
            EXISTS (
              SELECT 1 FROM pg_locks l WHERE l.pid = a.pid AND l.granted = false
            ) AS "hasUngranted"
          FROM pg_stat_activity a
          WHERE a.datname = current_database()
            AND a.pid <> ${txAPid}
            AND a.wait_event_type = 'Lock'
        `;
        if (
          rows.some(
            (r) =>
              Array.isArray(r.blockingPids) &&
              r.blockingPids.includes(txAPid) &&
              r.hasUngranted,
          )
        ) {
          observedBlockedByA = true;
          break;
        }
        await new Promise((resolve) => setImmediate(resolve));
      }

      assert.strictEqual(
        observedBlockedByA,
        true,
        'Expected concurrent RefreshSessionTokenUseCase on ctxB to enter PostgreSQL Lock wait blocked by txA.',
      );

      releaseTxA.resolve();
      const childS2Id = await withTimeout(txAPromise, 5000, 'txAPromise');

      // ctxB resumes after txA commits rotation, observes ROTATED, revokes S2, commits CRITICAL, and throws
      await assert.rejects(
        () => withTimeout(refreshBPromise!, 5000, 'refreshBPromise'),
        TokenReuseDetectedException,
      );

      assert.strictEqual((await ctxA.sessionRepo.findById(childS2Id))?.revokeReason, 'REUSE_DETECTED');
      const criticals = await ctxA.prisma.securityEventLog.findMany({
        where: { userId, eventType: 'TOKEN_REUSE_DETECTED', severity: 'CRITICAL' },
      });
      assert.strictEqual(criticals.length, 1);
    } finally {
      releaseTxA.resolve();
      await Promise.allSettled([txAPromise, ...(refreshBPromise ? [refreshBPromise] : [])]);
    }
  });

  it('8: Rollback during refresh leaves zero partial child sessions and keeps parent unrevoked', async () => {
    const { id: userId, email } = await seedUser('rollback', 'ValidPass#2026');
    const loginRes = await ctxA.loginUseCase.execute({ email, password: 'ValidPass#2026' });

    const failingRefresh = new RefreshSessionTokenUseCase(
      ctxA.uow,
      ctxA.sessionRepo,
      ctxA.userRepo,
      ctxA.tokenService,
      {
        append: async () => {
          throw new Error('SIMULATED_AUDIT_FAILURE');
        },
      },
      new CryptoIdGenerator(),
      new SystemClockAdapter(),
    );

    await assert.rejects(
      () => failingRefresh.execute({ rawRefreshToken: loginRes.refreshToken }),
      /SIMULATED_AUDIT_FAILURE/,
    );

    const sessions = await ctxB.prisma.userSession.findMany({ where: { userId } });
    assert.strictEqual(sessions.length, 1);
    assert.strictEqual(sessions[0].id, loginRes.sessionId);
    assert.strictEqual(sessions[0].revokedAt, null);
  });

  it('10: Concurrent login revalidates user status under FOR UPDATE lock and rejects when user becomes DEACTIVATED mid-login', async () => {
    const { id: userId, email } = await seedUser('login-race', 'ValidPass#2026');
    const txALocked = createDeferred<number>();
    const releaseTxA = createDeferred<void>();

    // Connection A locks user row FOR UPDATE while user is still ACTIVE, then transitions to DEACTIVATED on release
    const txAPromise = ctxA.uow.execute(async (tx) => {
      const pidRows = await (tx as unknown as { client: PrismaService }).client.$queryRaw<
        Array<{ pid: number }>
      >`SELECT pg_backend_pid() AS pid`;
      const txAPid = pidRows[0].pid;

      const user = await ctxA.userRepo.findByIdForUpdate(userId, tx);
      assert.ok(user);
      txALocked.resolve(txAPid);
      await withTimeout(releaseTxA.promise, 5000, 'releaseTxA login-race');

      user.deactivate(new Date());
      await ctxA.userRepo.save(user, tx);
    });

    let loginBPromise: Promise<unknown> | undefined;
    try {
      const txAPid = await withTimeout(txALocked.promise, 5000, 'txALocked login-race');

      // Connection B starts LoginUseCase (reads ACTIVE credential, verifies Argon2id, then blocks on findByIdForUpdate)
      loginBPromise = ctxB.loginUseCase.execute({
        email,
        password: 'ValidPass#2026',
        ipAddress: '127.0.0.1',
        userAgent: 'Race-Browser',
      });

      const deadline = Date.now() + 5000;
      let observedBlockedByA = false;
      while (Date.now() < deadline) {
        const rows = await ctxA.prisma.$queryRaw<
          Array<{ blockingPids: number[]; hasUngranted: boolean }>
        >`
          SELECT
            pg_blocking_pids(a.pid) AS "blockingPids",
            EXISTS (
              SELECT 1 FROM pg_locks l WHERE l.pid = a.pid AND l.granted = false
            ) AS "hasUngranted"
          FROM pg_stat_activity a
          WHERE a.datname = current_database()
            AND a.pid <> ${txAPid}
            AND a.wait_event_type = 'Lock'
        `;
        if (
          rows.some(
            (r) =>
              Array.isArray(r.blockingPids) &&
              r.blockingPids.includes(txAPid) &&
              r.hasUngranted,
          )
        ) {
          observedBlockedByA = true;
          break;
        }
        await new Promise((resolve) => setImmediate(resolve));
      }

      assert.strictEqual(
        observedBlockedByA,
        true,
        'Expected LoginUseCase on ctxB to wait on PostgreSQL FOR UPDATE row lock held by ctxA.',
      );

      releaseTxA.resolve();
      await withTimeout(txAPromise, 5000, 'txAPromise login-race');

      // ctxB unblocks, reads DEACTIVATED under FOR UPDATE, rolls back, and rejects with generic InvalidCredentialsException
      await assert.rejects(
        () => withTimeout(loginBPromise!, 5000, 'loginBPromise'),
        InvalidCredentialsException,
      );

      // Verify zero sessions, lastLoginAt still null, zero AUTH_LOGIN_SUCCESS, 1 AUTH_LOGIN_FAILED
      const sessions = await ctxA.prisma.userSession.findMany({ where: { userId } });
      assert.strictEqual(sessions.length, 0);
      const userRecord = await ctxA.prisma.user.findUnique({ where: { id: userId } });
      assert.strictEqual(userRecord?.lastLoginAt, null);
      const successEvents = await ctxA.prisma.securityEventLog.findMany({
        where: { userId, eventType: 'AUTH_LOGIN_SUCCESS' },
      });
      const failedEvents = await ctxA.prisma.securityEventLog.findMany({
        where: { userId, eventType: 'AUTH_LOGIN_FAILED' },
      });
      assert.strictEqual(successEvents.length, 0);
      assert.strictEqual(failedEvents.length, 1);
    } finally {
      releaseTxA.resolve();
      await Promise.allSettled([txAPromise, ...(loginBPromise ? [loginBPromise] : [])]);
    }
  });
});
