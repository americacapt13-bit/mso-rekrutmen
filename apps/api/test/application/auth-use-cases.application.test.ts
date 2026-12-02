import 'reflect-metadata';
import { describe, it } from 'node:test';
import assert from 'node:assert';
import { createHash, generateKeyPairSync, randomUUID } from 'node:crypto';
import { Test } from '@nestjs/testing';
import { AppModule } from '../../src/app.module';
import {
  AccessTokenClaims,
  AccessTokenResult,
  GeneratedOpaqueToken,
  IClockPort,
  IIdGenerator,
  InvalidCredentialsException,
  IPasswordHasher,
  ISecurityEventLogRepository,
  ITokenService,
  ITransactionContext,
  IUnitOfWork,
  IUserCredentialRepository,
  IUserRepository,
  IUserSessionRepository,
  SecurityEventLogEntry,
  TokenReuseDetectedException,
  UserCredentialRecord,
} from '../../src/application/ports';
import {
  AdminRevokeUserSessionsUseCase,
  DUMMY_ARGON2ID_PASSWORD_HASH,
  LoginUseCase,
  LogoutAllOwnSessionsUseCase,
  LogoutCurrentSessionUseCase,
  RefreshSessionTokenUseCase,
} from '../../src/modules/identity-access/application';
import { Argon2PasswordHasher } from '../../src/infrastructure/services';
import {
  EmailAddress,
  SessionExpiredException,
  SessionRevokedException,
  SessionRevokeReason,
  User,
  USER_STATUS,
  UserDeactivatedException,
  UserSession,
} from '../../src/modules/identity-access/domain';
import { PrismaService } from '../../src/infrastructure/database';
import { USER_CREDENTIAL_REPOSITORY_PORT } from '../../src/infrastructure/di/port.tokens';
import { PrismaUserCredentialRepository } from '../../src/infrastructure/repositories';

function sha256(val: string): string {
  return createHash('sha256').update(val, 'utf8').digest('hex');
}

class TrackingUnitOfWork implements IUnitOfWork {
  public commitCount = 0;
  public rollbackCount = 0;
  public lastTxId: string | null = null;
  private seq = 0;

  public async execute<T>(
    work: (tx: ITransactionContext) => Promise<T>,
  ): Promise<T> {
    this.seq += 1;
    const tx: ITransactionContext = { transactionId: `fake-tx-${this.seq}` };
    this.lastTxId = tx.transactionId;
    try {
      const result = await work(tx);
      this.commitCount += 1;
      return result;
    } catch (err) {
      this.rollbackCount += 1;
      throw err;
    }
  }

  public async acquireAdvisoryLock(): Promise<void> {
    // no-op in unit fake
  }
}

class FakeTokenService implements ITokenService {
  public generatedClaims: AccessTokenClaims[] = [];
  private counter = 0;

  public async generateAccessToken(
    claims: AccessTokenClaims,
  ): Promise<AccessTokenResult> {
    this.generatedClaims.push(claims);
    return {
      token: `jwt.${claims.sub}.${claims.sid}`,
      expiresAt: new Date('2026-11-20T10:15:00.000Z'),
    };
  }

  public async verifyAccessToken(): Promise<AccessTokenClaims> {
    throw new Error('Not used');
  }

  public async generateRefreshToken(): Promise<GeneratedOpaqueToken> {
    this.counter += 1;
    const rawToken = `raw-refresh-token-${this.counter}`;
    return { rawToken, tokenHash: this.hashToken(rawToken) };
  }

  public async generatePasswordResetToken(): Promise<GeneratedOpaqueToken> {
    this.counter += 1;
    const rawToken = `raw-reset-token-${this.counter}`;
    return { rawToken, tokenHash: this.hashToken(rawToken) };
  }

  public hashToken(rawToken: string): string {
    return sha256(rawToken);
  }
}

function makeUser(
  status: User['status'] = USER_STATUS.ACTIVE,
  email = 'staff@rms.test',
): User {
  const now = new Date('2026-11-01T00:00:00.000Z');
  return new User({
    id: 'usr-1',
    email: EmailAddress.create(email),
    name: 'Staff User',
    status,
    createdAt: now,
    updatedAt: now,
  });
}

describe('Stage 3C.2-D — LoginUseCase Unit Tests', () => {
  it('should normalize email, verify password, create 14d/30d session with SHA-256 hash, update lastLoginAt in same tx, and issue minimal access token', async () => {
    const now = new Date('2026-11-20T10:00:00.000Z');
    const uow = new TrackingUnitOfWork();
    const tokenService = new FakeTokenService();
    const createdSessions: Array<{ session: UserSession; tx?: ITransactionContext }> = [];
    const lastLogins: Array<{ userId: string; at: Date; tx?: ITransactionContext }> = [];
    const secEvents: Array<{ entry: SecurityEventLogEntry; tx?: ITransactionContext }> = [];
    let queriedEmail = '';

    const user = makeUser(USER_STATUS.ACTIVE, 'hr.manager@rms.test');
    const lockCalls: Array<{ userId: string; tx?: ITransactionContext }> = [];
    const credRepo: IUserCredentialRepository = {
      findCredentialsByEmail: async (email) => {
        queriedEmail = email;
        return { user, passwordHash: '$argon2id$valid-hash' };
      },
    };
    const userRepo = {
      findByIdForUpdate: async (userId: string, tx: ITransactionContext) => {
        lockCalls.push({ userId, tx });
        return user;
      },
      updateLastLogin: async (userId: string, at: Date, tx?: ITransactionContext) => {
        lastLogins.push({ userId, at, tx });
      },
    } as unknown as IUserRepository;
    const sessionRepo = {
      create: async (session: UserSession, tx?: ITransactionContext) => {
        createdSessions.push({ session, tx });
      },
    } as unknown as IUserSessionRepository;
    const hasher: IPasswordHasher = {
      hash: async () => '$argon2id$unused',
      verify: async (plain, hash) => plain === 'Secret!123' && hash === '$argon2id$valid-hash',
    };
    const secLogger: ISecurityEventLogRepository = {
      append: async (entry, tx) => {
        secEvents.push({ entry, tx });
      },
    };
    let uuidSeq = 0;
    const idGen: IIdGenerator = {
      generateUuid: () => `uuid-${++uuidSeq}`,
    };
    const clock: IClockPort = { now: () => now };

    const useCase = new LoginUseCase(
      uow,
      credRepo,
      userRepo,
      sessionRepo,
      hasher,
      tokenService,
      secLogger,
      idGen,
      clock,
    );

    const result = await useCase.execute({
      email: '  HR.Manager@RMS.TEST  ',
      password: 'Secret!123',
      ipAddress: '127.0.0.1',
      userAgent: 'TestAgent/1.0',
    });

    assert.strictEqual(queriedEmail, 'hr.manager@rms.test');
    assert.strictEqual(uow.commitCount, 1);
    assert.strictEqual(createdSessions.length, 1);
    assert.strictEqual(lastLogins.length, 1);
    assert.strictEqual(secEvents.length, 1);

    // Same tx propagated across findByIdForUpdate, session create, updateLastLogin, and security log
    assert.strictEqual(lockCalls.length, 1);
    assert.ok(createdSessions[0].tx);
    assert.strictEqual(lockCalls[0].tx?.transactionId, createdSessions[0].tx?.transactionId);
    assert.strictEqual(createdSessions[0].tx?.transactionId, lastLogins[0].tx?.transactionId);
    assert.strictEqual(createdSessions[0].tx?.transactionId, secEvents[0].tx?.transactionId);

    // Session timing (14d sliding / 30d absolute) & SHA-256 hash only (never raw token)
    const persisted = createdSessions[0].session;
    assert.strictEqual(
      persisted.expiresAt.getTime(),
      now.getTime() + UserSession.SLIDING_DURATION_MS,
    );
    assert.strictEqual(
      persisted.absoluteExpiresAt.getTime(),
      now.getTime() + UserSession.ABSOLUTE_DURATION_MS,
    );
    assert.notStrictEqual(persisted.refreshTokenHash, result.refreshToken);
    assert.strictEqual(persisted.refreshTokenHash, sha256(result.refreshToken));
    assert.strictEqual(persisted.revokedAt, null);
    assert.strictEqual(persisted.revokeReason, null);

    // Access token claims minimal
    assert.deepStrictEqual(tokenService.generatedClaims, [
      { sub: user.id, sid: persisted.id, token_use: 'access' },
    ]);

    // Safe output (no passwordHash)
    assert.strictEqual('passwordHash' in result.user, false);
    assert.strictEqual(result.user.id, user.id);
    assert.strictEqual(result.user.lastLoginAt.getTime(), now.getTime());
    assert.strictEqual(secEvents[0].entry.eventType, 'AUTH_LOGIN_SUCCESS');
  });

  it('should return generic InvalidCredentialsException for unknown email, wrong password, or inactive account', async () => {
    const scenarios: Array<{
      label: string;
      cred: UserCredentialRecord | null;
      passwordOk: boolean;
    }> = [
      { label: 'unknown email', cred: null, passwordOk: false },
      { label: 'wrong password', cred: { user: makeUser(USER_STATUS.ACTIVE), passwordHash: '$argon2id$h' }, passwordOk: false },
      { label: 'suspended user', cred: { user: makeUser(USER_STATUS.SUSPENDED), passwordHash: '$argon2id$h' }, passwordOk: true },
      { label: 'deactivated user', cred: { user: makeUser(USER_STATUS.DEACTIVATED), passwordHash: '$argon2id$h' }, passwordOk: true },
      { label: 'pending user', cred: { user: makeUser(USER_STATUS.PENDING_VERIFICATION), passwordHash: '$argon2id$h' }, passwordOk: true },
    ];

    for (const sc of scenarios) {
      const uow = new TrackingUnitOfWork();
      const secEvents: SecurityEventLogEntry[] = [];
      const useCase = new LoginUseCase(
        uow,
        { findCredentialsByEmail: async () => sc.cred },
        {
          findByIdForUpdate: async () => sc.cred?.user ?? null,
          updateLastLogin: async () => undefined,
        } as unknown as IUserRepository,
        { create: async () => undefined } as unknown as IUserSessionRepository,
        { hash: async () => '', verify: async () => sc.passwordOk },
        new FakeTokenService(),
        { append: async (e) => { secEvents.push(e); } },
        { generateUuid: () => randomUUID() },
        { now: () => new Date('2026-11-20T10:00:00.000Z') },
      );

      await assert.rejects(
        () => useCase.execute({ email: 'staff@rms.test', password: 'pw' }),
        (err: unknown) =>
          err instanceof InvalidCredentialsException &&
          err.message === 'Invalid email or password.',
        `Failed generic check for scenario: ${sc.label}`,
      );
      assert.strictEqual(uow.commitCount, 0);
      assert.strictEqual(secEvents.length, 1);
      assert.strictEqual(secEvents[0].eventType, 'AUTH_LOGIN_FAILED');
    }
  });

  it('should reject login and roll back when user is ACTIVE on credential read but SUSPENDED, DEACTIVATED, or missing under FOR UPDATE lock', async () => {
    const raceCases: Array<{ label: string; lockedUser: User | null }> = [
      { label: 'ACTIVE -> SUSPENDED', lockedUser: makeUser(USER_STATUS.SUSPENDED) },
      { label: 'ACTIVE -> DEACTIVATED', lockedUser: makeUser(USER_STATUS.DEACTIVATED) },
      { label: 'ACTIVE -> missing', lockedUser: null },
    ];

    for (const rc of raceCases) {
      const uow = new TrackingUnitOfWork();
      let sessionCreates = 0;
      let lastLoginUpdates = 0;
      const secEvents: SecurityEventLogEntry[] = [];

      const useCase = new LoginUseCase(
        uow,
        { findCredentialsByEmail: async () => ({ user: makeUser(USER_STATUS.ACTIVE), passwordHash: '$argon2id$h' }) },
        {
          findByIdForUpdate: async () => rc.lockedUser,
          updateLastLogin: async () => { lastLoginUpdates += 1; },
        } as unknown as IUserRepository,
        { create: async () => { sessionCreates += 1; } } as unknown as IUserSessionRepository,
        { hash: async () => '', verify: async () => true },
        new FakeTokenService(),
        { append: async (e) => { secEvents.push(e); } },
        { generateUuid: () => randomUUID() },
        { now: () => new Date('2026-11-20T10:00:00.000Z') },
      );

      await assert.rejects(
        () => useCase.execute({ email: 'staff@rms.test', password: 'pw' }),
        (err: unknown) =>
          err instanceof InvalidCredentialsException &&
          err.message === 'Invalid email or password.',
        `Failed race case: ${rc.label}`,
      );

      assert.strictEqual(uow.rollbackCount, 1);
      assert.strictEqual(uow.commitCount, 0);
      assert.strictEqual(sessionCreates, 0);
      assert.strictEqual(lastLoginUpdates, 0);
      assert.strictEqual(secEvents.some((e) => e.eventType === 'AUTH_LOGIN_SUCCESS'), false);
      assert.strictEqual(secEvents.filter((e) => e.eventType === 'AUTH_LOGIN_FAILED').length, 1);
    }
  });

  it('should roll back transaction when database write fails during login', async () => {
    const uow = new TrackingUnitOfWork();
    const useCase = new LoginUseCase(
      uow,
      { findCredentialsByEmail: async () => ({ user: makeUser(), passwordHash: '$argon2id$h' }) },
      {
        findByIdForUpdate: async () => makeUser(),
        updateLastLogin: async () => { throw new Error('DB_WRITE_FAILED'); },
      } as unknown as IUserRepository,
      { create: async () => undefined } as unknown as IUserSessionRepository,
      { hash: async () => '', verify: async () => true },
      new FakeTokenService(),
      { append: async () => undefined },
      { generateUuid: () => randomUUID() },
      { now: () => new Date('2026-11-20T10:00:00.000Z') },
    );

    await assert.rejects(
      () => useCase.execute({ email: 'staff@rms.test', password: 'pw' }),
      /DB_WRITE_FAILED/,
    );
    assert.strictEqual(uow.rollbackCount, 1);
    assert.strictEqual(uow.commitCount, 0);
  });

  it('should run dummy Argon2id verify exact once on unknown email and null passwordHash, matching wrong-password generic failure with zero side effects', async () => {
    const cases: Array<{ label: string; cred: UserCredentialRecord | null }> = [
      { label: 'unknown email', cred: null },
      { label: 'null passwordHash', cred: { user: makeUser(USER_STATUS.ACTIVE), passwordHash: null } },
    ];

    let wrongPasswordError: Error | null = null;
    {
      const verifyCalls: Array<{ plain: string; hash: string }> = [];
      const wrongPwUc = new LoginUseCase(
        new TrackingUnitOfWork(),
        { findCredentialsByEmail: async () => ({ user: makeUser(USER_STATUS.ACTIVE), passwordHash: '$argon2id$real-account-hash' }) },
        {
          findByIdForUpdate: async () => makeUser(USER_STATUS.ACTIVE),
          updateLastLogin: async () => undefined,
        } as unknown as IUserRepository,
        { create: async () => undefined } as unknown as IUserSessionRepository,
        {
          hash: async () => '',
          verify: async (plain, hash) => {
            verifyCalls.push({ plain, hash });
            return false;
          },
        },
        new FakeTokenService(),
        { append: async () => undefined },
        { generateUuid: () => randomUUID() },
        { now: () => new Date('2026-11-20T10:00:00.000Z') },
      );

      try {
        await wrongPwUc.execute({ email: 'staff@rms.test', password: 'WrongPassword!1' });
      } catch (err) {
        wrongPasswordError = err as Error;
      }

      assert.ok(wrongPasswordError instanceof InvalidCredentialsException);
      assert.deepStrictEqual(verifyCalls, [
        { plain: 'WrongPassword!1', hash: '$argon2id$real-account-hash' },
      ]);
    }

    for (const c of cases) {
      const uow = new TrackingUnitOfWork();
      const verifyCalls: Array<{ plain: string; hash: string }> = [];
      let sessionCreates = 0;
      let lastLoginUpdates = 0;
      let lockCalls = 0;
      const secEvents: SecurityEventLogEntry[] = [];

      const useCase = new LoginUseCase(
        uow,
        { findCredentialsByEmail: async () => c.cred },
        {
          findByIdForUpdate: async () => {
            lockCalls += 1;
            return null;
          },
          updateLastLogin: async () => {
            lastLoginUpdates += 1;
          },
        } as unknown as IUserRepository,
        {
          create: async () => {
            sessionCreates += 1;
          },
        } as unknown as IUserSessionRepository,
        {
          hash: async () => '',
          verify: async (plain, hash) => {
            verifyCalls.push({ plain, hash });
            // Even if a faulty hasher returned true on dummy hash, login must still fail
            return true;
          },
        },
        new FakeTokenService(),
        {
          append: async (e) => {
            secEvents.push(e);
          },
        },
        { generateUuid: () => randomUUID() },
        { now: () => new Date('2026-11-20T10:00:00.000Z') },
      );

      let caughtError: Error | null = null;
      try {
        await useCase.execute({ email: 'missing@rms.test', password: 'CandidatePassword!1' });
      } catch (err) {
        caughtError = err as Error;
      }

      assert.ok(caughtError instanceof InvalidCredentialsException, `Expected InvalidCredentialsException for ${c.label}`);
      assert.strictEqual(caughtError.message, wrongPasswordError!.message);
      assert.strictEqual(caughtError.name, wrongPasswordError!.name);
      assert.deepStrictEqual(verifyCalls, [
        { plain: 'CandidatePassword!1', hash: DUMMY_ARGON2ID_PASSWORD_HASH },
      ]);
      assert.strictEqual(uow.commitCount, 0);
      assert.strictEqual(uow.rollbackCount, 0);
      assert.strictEqual(lockCalls, 0);
      assert.strictEqual(sessionCreates, 0);
      assert.strictEqual(lastLoginUpdates, 0);
      assert.strictEqual(secEvents.length, 1);
      assert.strictEqual(secEvents[0].eventType, 'AUTH_LOGIN_FAILED');
      assert.strictEqual(secEvents[0].severity, 'WARN');
      assert.strictEqual(secEvents.some((e) => e.eventType === 'AUTH_LOGIN_SUCCESS'), false);
    }
  });

  it('should fail safely with generic InvalidCredentialsException if dummy Argon2 verification throws an error', async () => {
    const uow = new TrackingUnitOfWork();
    let verifyCalls = 0;
    let sessionCreates = 0;
    let lastLoginUpdates = 0;
    const secEvents: SecurityEventLogEntry[] = [];

    const useCase = new LoginUseCase(
      uow,
      { findCredentialsByEmail: async () => null },
      {
        findByIdForUpdate: async () => null,
        updateLastLogin: async () => { lastLoginUpdates += 1; },
      } as unknown as IUserRepository,
      { create: async () => { sessionCreates += 1; } } as unknown as IUserSessionRepository,
      {
        hash: async () => '',
        verify: async () => {
          verifyCalls += 1;
          throw new Error('INTERNAL_ARGON2_FAILURE');
        },
      },
      new FakeTokenService(),
      { append: async (e) => { secEvents.push(e); } },
      { generateUuid: () => randomUUID() },
      { now: () => new Date('2026-11-20T10:00:00.000Z') },
    );

    await assert.rejects(
      () => useCase.execute({ email: 'nonexistent@rms.test', password: 'SomePassword!1' }),
      (err: unknown) =>
        err instanceof InvalidCredentialsException &&
        err.message === 'Invalid email or password.',
    );
    assert.strictEqual(verifyCalls, 1);
    assert.strictEqual(uow.commitCount, 0);
    assert.strictEqual(sessionCreates, 0);
    assert.strictEqual(lastLoginUpdates, 0);
    assert.strictEqual(secEvents.length, 1);
    assert.strictEqual(secEvents[0].eventType, 'AUTH_LOGIN_FAILED');
    assert.strictEqual(secEvents[0].severity, 'WARN');
  });

  it('should define a valid OWASP Argon2id dummy hash accepted by Argon2PasswordHasher', async () => {
    assert.ok(
      DUMMY_ARGON2ID_PASSWORD_HASH.startsWith('$argon2id$v=19$m=65536,t=3,p=1$'),
      'Dummy hash must match Argon2PasswordHasher OWASP parameters',
    );
    const realHasher = new Argon2PasswordHasher();
    const matched = await realHasher.verify(
      'arbitrary-login-attempt-password',
      DUMMY_ARGON2ID_PASSWORD_HASH,
    );
    assert.strictEqual(matched, false);
  });
});

describe('Stage 3C.2-D — RefreshSessionTokenUseCase Unit Tests', () => {
  it('should hash token, rotate parent (ROTATED) to child with same family & capped expiry, and issue new tokens', async () => {
    const createdAt = new Date('2026-11-01T00:00:00.000Z');
    // Day 25 -> sliding (+14d = Day 39) must be capped at absolute (Day 31)
    const rotateAt = new Date('2026-11-26T00:00:00.000Z');
    const rawOld = 'raw-old-token';
    const parent = new UserSession({
      id: 'sess-parent',
      userId: 'usr-1',
      tokenFamilyId: 'fam-1',
      refreshTokenHash: sha256(rawOld),
      expiresAt: new Date('2026-11-30T00:00:00.000Z'),
      absoluteExpiresAt: new Date(createdAt.getTime() + UserSession.ABSOLUTE_DURATION_MS),
      revokedAt: null,
      revokeReason: null,
      lastUsedAt: new Date('2026-11-16T00:00:00.000Z'),
      createdAt: new Date('2026-11-16T00:00:00.000Z'),
    });

    const uow = new TrackingUnitOfWork();
    const tokenService = new FakeTokenService();
    let updatedParent: UserSession | null = null;
    let createdChild: UserSession | null = null;
    let lookedUpHash = '';

    const useCase = new RefreshSessionTokenUseCase(
      uow,
      {
        findByTokenHashForUpdate: async (h: string) => {
          lookedUpHash = h;
          return parent;
        },
        update: async (s: UserSession) => {
          updatedParent = s;
        },
        create: async (s: UserSession) => {
          createdChild = s;
        },
      } as unknown as IUserSessionRepository,
      { findById: async () => makeUser() } as unknown as IUserRepository,
      tokenService,
      { append: async () => undefined },
      { generateUuid: () => 'sess-child' },
      { now: () => rotateAt },
    );

    const result = await useCase.execute({ rawRefreshToken: rawOld });

    assert.strictEqual(lookedUpHash, sha256(rawOld));
    assert.strictEqual(uow.commitCount, 1);
    assert.strictEqual(updatedParent!.revokeReason, 'ROTATED');
    assert.strictEqual(createdChild!.id, 'sess-child');
    assert.strictEqual(createdChild!.tokenFamilyId, 'fam-1');
    assert.strictEqual(
      createdChild!.absoluteExpiresAt.getTime(),
      parent.absoluteExpiresAt.getTime(),
    );
    assert.strictEqual(
      createdChild!.expiresAt.getTime(),
      parent.absoluteExpiresAt.getTime(),
      'Sliding expiry must be capped at absoluteExpiresAt',
    );
    assert.notStrictEqual(createdChild!.refreshTokenHash, result.refreshToken);
    assert.strictEqual(result.sessionId, 'sess-child');
    assert.deepStrictEqual(tokenService.generatedClaims, [
      { sub: 'usr-1', sid: 'sess-child', token_use: 'access' },
    ]);
  });

  it('should commit family-wide REUSE_DETECTED + CRITICAL security event BEFORE throwing TokenReuseDetectedException on ROTATED replay', async () => {
    const now = new Date('2026-11-20T10:00:00.000Z');
    const rotatedParent = UserSession.createInitial({
      id: 'sess-rot',
      userId: 'usr-1',
      tokenFamilyId: 'fam-compromised',
      refreshTokenHash: sha256('replayed-token'),
      now,
    });
    rotatedParent.revoke('ROTATED', now);

    const uow = new TrackingUnitOfWork();
    let revokedFamilyArg: { familyId: string; reason: string } | null = null;
    const secEvents: SecurityEventLogEntry[] = [];

    const useCase = new RefreshSessionTokenUseCase(
      uow,
      {
        findByTokenHashForUpdate: async () => rotatedParent,
        revokeTokenFamily: async (familyId: string, reason: string) => {
          revokedFamilyArg = { familyId, reason };
          return 1;
        },
      } as unknown as IUserSessionRepository,
      {} as unknown as IUserRepository,
      new FakeTokenService(),
      { append: async (e) => { secEvents.push(e); } },
      { generateUuid: () => 'unused' },
      { now: () => now },
    );

    await assert.rejects(
      () => useCase.execute({ rawRefreshToken: 'replayed-token' }),
      TokenReuseDetectedException,
    );

    // Crucial: transaction MUST have committed (NOT rolled back!)
    assert.strictEqual(uow.commitCount, 1);
    assert.strictEqual(uow.rollbackCount, 0);
    assert.deepStrictEqual(revokedFamilyArg, {
      familyId: 'fam-compromised',
      reason: 'REUSE_DETECTED',
    });
    assert.strictEqual(secEvents.length, 1);
    assert.strictEqual(secEvents[0].eventType, 'TOKEN_REUSE_DETECTED');
    assert.strictEqual(secEvents[0].severity, 'CRITICAL');
  });

  it('should handle REUSE_DETECTED replay idempotently with WARN and without repeated family revocation or CRITICAL alert', async () => {
    const now = new Date('2026-11-20T10:00:00.000Z');
    const alreadyKilled = UserSession.createInitial({
      id: 'sess-killed',
      userId: 'usr-1',
      tokenFamilyId: 'fam-killed',
      refreshTokenHash: sha256('killed-token'),
      now,
    });
    alreadyKilled.revoke('REUSE_DETECTED', now);

    const uow = new TrackingUnitOfWork();
    let familyRevokeCalls = 0;
    const secEvents: SecurityEventLogEntry[] = [];

    const useCase = new RefreshSessionTokenUseCase(
      uow,
      {
        findByTokenHashForUpdate: async () => alreadyKilled,
        revokeTokenFamily: async () => {
          familyRevokeCalls += 1;
          return 0;
        },
      } as unknown as IUserSessionRepository,
      {} as unknown as IUserRepository,
      new FakeTokenService(),
      { append: async (e) => { secEvents.push(e); } },
      { generateUuid: () => 'unused' },
      { now: () => now },
    );

    await assert.rejects(
      () => useCase.execute({ rawRefreshToken: 'killed-token' }),
      TokenReuseDetectedException,
    );

    assert.strictEqual(uow.commitCount, 1);
    assert.strictEqual(familyRevokeCalls, 0);
    assert.strictEqual(secEvents.length, 1);
    assert.strictEqual(secEvents[0].severity, 'WARN');
    assert.strictEqual(secEvents[0].eventType, 'COMPROMISED_FAMILY_REPLAY');
  });

  it('should reject USER_LOGOUT, PASSWORD_CHANGED, and ADMIN_REVOCATION as normal SessionRevokedException without family revoke or CRITICAL event', async () => {
    const reasons: readonly SessionRevokeReason[] = [
      'USER_LOGOUT',
      'PASSWORD_CHANGED',
      'ADMIN_REVOCATION',
    ];
    const now = new Date('2026-11-20T10:00:00.000Z');

    for (const reason of reasons) {
      const revoked = UserSession.createInitial({
        id: `sess-${reason}`,
        userId: 'usr-1',
        tokenFamilyId: 'fam-normal',
        refreshTokenHash: sha256(`tok-${reason}`),
        now,
      });
      revoked.revoke(reason, now);

      let familyRevokeCalls = 0;
      const secEvents: SecurityEventLogEntry[] = [];
      const uow = new TrackingUnitOfWork();

      const useCase = new RefreshSessionTokenUseCase(
        uow,
        {
          findByTokenHashForUpdate: async () => revoked,
          revokeTokenFamily: async () => {
            familyRevokeCalls += 1;
            return 0;
          },
        } as unknown as IUserSessionRepository,
        {} as unknown as IUserRepository,
        new FakeTokenService(),
        { append: async (e) => { secEvents.push(e); } },
        { generateUuid: () => 'unused' },
        { now: () => now },
      );

      await assert.rejects(
        () => useCase.execute({ rawRefreshToken: `tok-${reason}` }),
        SessionRevokedException,
      );
      assert.strictEqual(familyRevokeCalls, 0);
      assert.strictEqual(secEvents.length, 0);
      assert.strictEqual(revoked.revokeReason, reason);
    }
  });

  it('should reject missing token, expired sliding/absolute sessions, non-authenticable user, and roll back on reuse-log failure', async () => {
    const createdAt = new Date('2026-11-01T00:00:00.000Z');

    // Missing token
    const missingUc = new RefreshSessionTokenUseCase(
      new TrackingUnitOfWork(),
      { findByTokenHashForUpdate: async () => null } as unknown as IUserSessionRepository,
      {} as unknown as IUserRepository,
      new FakeTokenService(),
      { append: async () => undefined },
      { generateUuid: () => 'id' },
      { now: () => createdAt },
    );
    await assert.rejects(
      () => missingUc.execute({ rawRefreshToken: 'unknown' }),
      InvalidCredentialsException,
    );

    // Sliding expired (Day 15)
    const activeSess = UserSession.createInitial({
      id: 's-exp',
      userId: 'usr-1',
      tokenFamilyId: 'fam-exp',
      refreshTokenHash: sha256('tok-exp'),
      now: createdAt,
    });
    const slidingUc = new RefreshSessionTokenUseCase(
      new TrackingUnitOfWork(),
      { findByTokenHashForUpdate: async () => activeSess } as unknown as IUserSessionRepository,
      { findById: async () => makeUser() } as unknown as IUserRepository,
      new FakeTokenService(),
      { append: async () => undefined },
      { generateUuid: () => 'id' },
      { now: () => new Date('2026-11-16T00:00:00.000Z') },
    );
    await assert.rejects(
      () => slidingUc.execute({ rawRefreshToken: 'tok-exp' }),
      SessionExpiredException,
    );

    // Deactivated user
    const deactivatedUc = new RefreshSessionTokenUseCase(
      new TrackingUnitOfWork(),
      { findByTokenHashForUpdate: async () => activeSess } as unknown as IUserSessionRepository,
      { findById: async () => makeUser(USER_STATUS.DEACTIVATED) } as unknown as IUserRepository,
      new FakeTokenService(),
      { append: async () => undefined },
      { generateUuid: () => 'id' },
      { now: () => new Date('2026-11-05T00:00:00.000Z') },
    );
    await assert.rejects(
      () => deactivatedUc.execute({ rawRefreshToken: 'tok-exp' }),
      UserDeactivatedException,
    );

    // Rollback when CRITICAL security event append fails during reuse detection
    const rotSess = UserSession.createInitial({
      id: 's-rot-fail',
      userId: 'usr-1',
      tokenFamilyId: 'fam-fail',
      refreshTokenHash: sha256('tok-rot-fail'),
      now: createdAt,
    });
    rotSess.revoke('ROTATED', createdAt);
    const failUow = new TrackingUnitOfWork();
    const failUc = new RefreshSessionTokenUseCase(
      failUow,
      {
        findByTokenHashForUpdate: async () => rotSess,
        revokeTokenFamily: async () => 1,
      } as unknown as IUserSessionRepository,
      {} as unknown as IUserRepository,
      new FakeTokenService(),
      { append: async () => { throw new Error('AUDIT_DB_DOWN'); } },
      { generateUuid: () => 'id' },
      { now: () => createdAt },
    );
    await assert.rejects(
      () => failUc.execute({ rawRefreshToken: 'tok-rot-fail' }),
      /AUDIT_DB_DOWN/,
    );
    assert.strictEqual(failUow.rollbackCount, 1);
    assert.strictEqual(failUow.commitCount, 0);
  });

  it('should resolve IdentityAccessModule use cases and USER_CREDENTIAL_REPOSITORY_PORT from AppModule DI', async () => {
    const { privateKey, publicKey } = generateKeyPairSync('rsa', {
      modulusLength: 2048,
      publicKeyEncoding: { type: 'spki', format: 'pem' },
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    });
    const prev = {
      JWT_PRIVATE_KEY: process.env.JWT_PRIVATE_KEY,
      JWT_PUBLIC_KEY: process.env.JWT_PUBLIC_KEY,
      JWT_KEY_ID: process.env.JWT_KEY_ID,
      JWT_ISSUER: process.env.JWT_ISSUER,
      JWT_AUDIENCE: process.env.JWT_AUDIENCE,
    };
    process.env.JWT_PRIVATE_KEY = privateKey;
    process.env.JWT_PUBLIC_KEY = publicKey;
    process.env.JWT_KEY_ID = 'di-auth-kid';
    process.env.JWT_ISSUER = 'rms-api';
    process.env.JWT_AUDIENCE = 'rms-web';

    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(PrismaService)
      .useValue({ ping: async () => true, $connect: async () => undefined, $disconnect: async () => undefined })
      .compile();

    try {
      await moduleRef.init();
      assert.ok(moduleRef.get(USER_CREDENTIAL_REPOSITORY_PORT) instanceof PrismaUserCredentialRepository);
      assert.ok(moduleRef.get(LoginUseCase, { strict: false }) instanceof LoginUseCase);
      assert.ok(moduleRef.get(RefreshSessionTokenUseCase, { strict: false }) instanceof RefreshSessionTokenUseCase);
      assert.ok(moduleRef.get(LogoutCurrentSessionUseCase, { strict: false }) instanceof LogoutCurrentSessionUseCase);
      assert.ok(moduleRef.get(LogoutAllOwnSessionsUseCase, { strict: false }) instanceof LogoutAllOwnSessionsUseCase);
      assert.ok(moduleRef.get(AdminRevokeUserSessionsUseCase, { strict: false }) instanceof AdminRevokeUserSessionsUseCase);
    } finally {
      await moduleRef.close();
      for (const [k, v] of Object.entries(prev)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
  });
});
