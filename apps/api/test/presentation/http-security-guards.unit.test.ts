import 'reflect-metadata';
import { describe, it } from 'node:test';
import assert from 'node:assert';
import { generateKeyPairSync } from 'node:crypto';
import {
  ExecutionContext,
  ForbiddenException,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import type {
  AccessTokenClaims,
  IClockPort,
  IPermissionRepository,
  IRoleRepository,
  ITokenService,
  IUserRepository,
  IUserSessionRepository,
} from '../../src/application/ports';
import {
  ACCESS_TOKEN_COOKIE_NAME,
  AuthenticatedOnly,
  AuthenticatedRequest,
  CSRF_REQUESTED_WITH_VALUE,
  Public,
  REFRESH_TOKEN_COOKIE_NAME,
  RequireAnyPermission,
  RequireCookieCsrf,
  RequirePermissions,
} from '../../src/common/http';
import {
  AccessTokenAuthGuard,
  CsrfOriginGuard,
  PermissionsGuard,
} from '../../src/common/http/guards';
import { ActorContextBuilderService } from '../../src/common/http/services';
import {
  CLOCK_PORT,
  PERMISSION_REPOSITORY_PORT,
  ROLE_REPOSITORY_PORT,
  TOKEN_SERVICE_PORT,
  USER_REPOSITORY_PORT,
  USER_SESSION_REPOSITORY_PORT,
} from '../../src/infrastructure/di/port.tokens';
import { Rs256TokenService } from '../../src/infrastructure/services';
import {
  Permission,
  PermissionDeniedException,
  Role,
} from '../../src/modules/access-management/domain';
import {
  EmailAddress,
  User,
  USER_STATUS,
  UserSession,
} from '../../src/modules/identity-access/domain';

function makeUser(
  id = 'usr-1',
  status: User['status'] = USER_STATUS.ACTIVE,
  deletedAt: Date | null = null,
): User {
  const now = new Date('2026-11-01T00:00:00.000Z');
  return new User({
    id,
    email: EmailAddress.create(`${id}@rms.test`),
    name: `User ${id}`,
    status,
    deletedAt,
    createdAt: now,
    updatedAt: now,
  });
}

function makeRole(
  id: string,
  slug: string,
  isActive = true,
  cachedPermissions: Permission[] = [],
): Role {
  return new Role({
    id,
    name: slug,
    slug,
    isSystem: false,
    isActive,
    permissions: cachedPermissions,
  });
}

function makeActiveSession(
  id = 'sess-1',
  userId = 'usr-1',
  now = new Date('2026-11-20T10:00:00.000Z'),
): UserSession {
  return UserSession.createInitial({
    id,
    userId,
    tokenFamilyId: 'fam-1',
    refreshTokenHash: 'a'.repeat(64),
    now,
  });
}

function makeContext(
  request: Partial<AuthenticatedRequest>,
  handler: (...args: unknown[]) => unknown,
  controllerClass: new (...args: unknown[]) => unknown,
): ExecutionContext {
  return {
    getHandler: () => handler,
    getClass: () => controllerClass,
    switchToHttp: () => ({
      getRequest: () => request,
    }),
  } as unknown as ExecutionContext;
}

function makeRsaConfig() {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
  return {
    privateKeyPem: privateKey,
    publicKeyPem: publicKey,
    privateKey: privateKey as unknown as never,
    publicKey: publicKey as unknown as never,
    keyId: 'test-e2-kid',
    issuer: 'rms-api',
    audience: 'rms-web',
  };
}

describe('Stage 3C.2-E.2 — ActorContextBuilderService Unit Tests', () => {
  it('should build ActorContext with empty roles and permissions when user has no active roles', async () => {
    let findByRoleIdsCalled = false;
    const builder = new ActorContextBuilderService(
      { findRolesByUserId: async () => [] } as unknown as IRoleRepository,
      {
        findByRoleIds: async () => {
          findByRoleIdsCalled = true;
          return [];
        },
      } as unknown as IPermissionRepository,
    );

    const actor = await builder.build(makeUser('usr-empty'), 'sess-empty');
    assert.deepStrictEqual(actor, {
      userId: 'usr-empty',
      sessionId: 'sess-empty',
      activeRoles: [],
      effectivePermissions: [],
    });
    assert.strictEqual(findByRoleIdsCalled, false);
  });

  it('should build ActorContext for single and multiple active roles, excluding inactive roles and ignoring stale Role.permissions cache', async () => {
    const staleCachedPerm = Permission.create('stale', 'cached');
    const activeRoleA = makeRole('role-a', 'recruiter', true, [staleCachedPerm]);
    const activeRoleB = makeRole('role-b', 'interviewer', true, []);
    const inactiveRole = makeRole('role-inactive', 'legacy-admin', false, [
      Permission.create('roles', 'manage'),
    ]);

    let queriedRoleIds: readonly string[] = [];
    const builder = new ActorContextBuilderService(
      {
        findRolesByUserId: async () => [activeRoleA, inactiveRole, activeRoleB],
      } as unknown as IRoleRepository,
      {
        findByRoleIds: async (roleIds: readonly string[]) => {
          queriedRoleIds = roleIds;
          return [
            Permission.create('vacancies', 'read'),
            Permission.create('interviews', 'evaluate'),
            Permission.create('vacancies', 'read'), // duplicate across roles
          ];
        },
      } as unknown as IPermissionRepository,
    );

    const actor = await builder.build(makeUser('usr-multi'), 'sess-multi');

    assert.deepStrictEqual(queriedRoleIds, ['role-a', 'role-b']);
    assert.deepStrictEqual(actor.activeRoles, ['interviewer', 'recruiter']);
    assert.deepStrictEqual(actor.effectivePermissions, [
      'interviews.evaluate',
      'vacancies.read',
    ]);
    assert.strictEqual(
      actor.effectivePermissions.includes('stale.cached'),
      false,
    );
    assert.strictEqual(
      actor.effectivePermissions.includes('roles.manage'),
      false,
    );
  });

  it('should propagate repository failure without producing a partial ActorContext', async () => {
    const builder = new ActorContextBuilderService(
      {
        findRolesByUserId: async () => [makeRole('role-a', 'recruiter', true)],
      } as unknown as IRoleRepository,
      {
        findByRoleIds: async () => {
          throw new Error('PERMISSION_REPO_DOWN');
        },
      } as unknown as IPermissionRepository,
    );

    await assert.rejects(
      () => builder.build(makeUser('usr-1'), 'sess-1'),
      /PERMISSION_REPO_DOWN/,
    );
  });
});

describe('Stage 3C.2-E.2 — AccessTokenAuthGuard Unit Tests', () => {
  const reflector = new Reflector();
  const baseNow = new Date('2026-11-20T10:00:00.000Z');

  class TestController {
    @Public()
    publicRoute(): void {}

    @AuthenticatedOnly()
    protectedRoute(): void {}

    unannotatedRoute(): void {}
  }

  function createGuard(overrides: {
    tokenService?: Partial<ITokenService>;
    userSessionRepo?: Partial<IUserSessionRepository>;
    userRepo?: Partial<IUserRepository>;
    roleRepo?: Partial<IRoleRepository>;
    permissionRepo?: Partial<IPermissionRepository>;
    clock?: IClockPort;
  } = {}) {
    const builder = new ActorContextBuilderService(
      (overrides.roleRepo ?? {
        findRolesByUserId: async () => [makeRole('r1', 'hr-manager', true)],
      }) as IRoleRepository,
      (overrides.permissionRepo ?? {
        findByRoleIds: async () => [Permission.create('roles', 'read')],
      }) as IPermissionRepository,
    );

    const guard = new AccessTokenAuthGuard(
      reflector,
      (overrides.tokenService ?? {
        verifyAccessToken: async () => ({
          sub: 'usr-1',
          sid: 'sess-1',
          token_use: 'access' as const,
        }),
      }) as ITokenService,
      (overrides.userSessionRepo ?? {
        findById: async () => makeActiveSession('sess-1', 'usr-1', baseNow),
      }) as IUserSessionRepository,
      (overrides.userRepo ?? {
        findById: async () => makeUser('usr-1', USER_STATUS.ACTIVE),
      }) as IUserRepository,
      overrides.clock ?? { now: () => baseNow },
      builder,
    );

    return guard;
  }

  it('should bypass authentication on @Public() route', async () => {
    const guard = createGuard();
    const req: Partial<AuthenticatedRequest> = {};
    const ctx = makeContext(req, TestController.prototype.publicRoute, TestController);

    const allowed = await guard.canActivate(ctx);
    assert.strictEqual(allowed, true);
    assert.strictEqual(req.actor, undefined);
  });

  it('should reject protected and unannotated routes without token (default-deny)', async () => {
    const guard = createGuard();
    for (const handler of [
      TestController.prototype.protectedRoute,
      TestController.prototype.unannotatedRoute,
    ]) {
      const req: Partial<AuthenticatedRequest> = { headers: {}, cookies: {} };
      const ctx = makeContext(req, handler, TestController);
      await assert.rejects(() => guard.canActivate(ctx), UnauthorizedException);
      assert.strictEqual(req.actor, undefined);
      assert.strictEqual(req.authSource, undefined);
    }
  });

  it('should authenticate valid Cookie token and valid Bearer fallback and populate ActorContext + authSource', async () => {
    const guard = createGuard();

    // Cookie token
    const cookieReq: Partial<AuthenticatedRequest> = {
      cookies: { [ACCESS_TOKEN_COOKIE_NAME]: 'valid-cookie-jwt' },
      headers: {},
    };
    const cookieAllowed = await guard.canActivate(
      makeContext(cookieReq, TestController.prototype.protectedRoute, TestController),
    );
    assert.strictEqual(cookieAllowed, true);
    assert.strictEqual(cookieReq.authSource, 'cookie');
    assert.deepStrictEqual(cookieReq.actor, {
      userId: 'usr-1',
      sessionId: 'sess-1',
      activeRoles: ['hr-manager'],
      effectivePermissions: ['roles.read'],
    });

    // Bearer fallback when cookie absent
    const bearerReq: Partial<AuthenticatedRequest> = {
      cookies: {},
      headers: { authorization: 'Bearer valid-bearer-jwt' },
    };
    const bearerAllowed = await guard.canActivate(
      makeContext(bearerReq, TestController.prototype.protectedRoute, TestController),
    );
    assert.strictEqual(bearerAllowed, true);
    assert.strictEqual(bearerReq.authSource, 'bearer');
    assert.strictEqual(bearerReq.actor?.userId, 'usr-1');
  });

  it('should NOT fallback to valid Bearer when access_token cookie is present but invalid', async () => {
    const verifiedTokens: string[] = [];
    const guard = createGuard({
      tokenService: {
        verifyAccessToken: async (tok: string) => {
          verifiedTokens.push(tok);
          if (tok === 'valid-bearer-jwt') {
            return { sub: 'usr-1', sid: 'sess-1', token_use: 'access' };
          }
          throw new Error('INVALID_COOKIE_JWT');
        },
      },
    });

    const req: Partial<AuthenticatedRequest> = {
      cookies: { [ACCESS_TOKEN_COOKIE_NAME]: 'bad-cookie-jwt' },
      headers: { authorization: 'Bearer valid-bearer-jwt' },
    };

    await assert.rejects(
      () =>
        guard.canActivate(
          makeContext(req, TestController.prototype.protectedRoute, TestController),
        ),
      UnauthorizedException,
    );
    assert.deepStrictEqual(verifiedTokens, ['bad-cookie-jwt']);
    assert.strictEqual(req.actor, undefined);
    assert.strictEqual(req.authSource, undefined);
  });

  it('should reject expired JWT via real Rs256TokenService and reject non-access token_use', async () => {
    let currentTime = new Date('2026-11-20T10:00:00.000Z');
    const clock: IClockPort = { now: () => currentTime };
    const { privateKey, publicKey } = generateKeyPairSync('rsa', {
      modulusLength: 2048,
      publicKeyEncoding: { type: 'spki', format: 'pem' },
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    });
    const prevEnv = {
      JWT_PRIVATE_KEY: process.env.JWT_PRIVATE_KEY,
      JWT_PUBLIC_KEY: process.env.JWT_PUBLIC_KEY,
      JWT_KEY_ID: process.env.JWT_KEY_ID,
      JWT_ISSUER: process.env.JWT_ISSUER,
      JWT_AUDIENCE: process.env.JWT_AUDIENCE,
    };
    process.env.JWT_PRIVATE_KEY = privateKey;
    process.env.JWT_PUBLIC_KEY = publicKey;
    process.env.JWT_KEY_ID = 'e2-exp-kid';
    process.env.JWT_ISSUER = 'rms-api';
    process.env.JWT_AUDIENCE = 'rms-web';

    try {
      const realTokenService = new Rs256TokenService(clock);
      realTokenService.onModuleInit();
      const { token } = await realTokenService.generateAccessToken({
        sub: 'usr-1',
        sid: 'sess-1',
        token_use: 'access',
      });

      // Advance clock past 15m TTL
      currentTime = new Date('2026-11-20T10:16:00.000Z');
      const guard = createGuard({ tokenService: realTokenService, clock });
      const req: Partial<AuthenticatedRequest> = {
        cookies: { [ACCESS_TOKEN_COOKIE_NAME]: token },
      };

      await assert.rejects(
        () =>
          guard.canActivate(
            makeContext(req, TestController.prototype.protectedRoute, TestController),
          ),
        UnauthorizedException,
      );
      assert.strictEqual(req.actor, undefined);
    } finally {
      for (const [k, v] of Object.entries(prevEnv)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }

    // Non-access token_use rejected
    const badUseGuard = createGuard({
      tokenService: {
        verifyAccessToken: async () =>
          ({ sub: 'usr-1', sid: 'sess-1', token_use: 'refresh' }) as unknown as AccessTokenClaims,
      },
    });
    const req2: Partial<AuthenticatedRequest> = {
      headers: { authorization: 'Bearer some-jwt' },
    };
    await assert.rejects(
      () =>
        badUseGuard.canActivate(
          makeContext(req2, TestController.prototype.protectedRoute, TestController),
        ),
      UnauthorizedException,
    );
  });

  it('should reject missing session, revoked session, expired session, and session owned by another user', async () => {
    // Missing session
    const missingGuard = createGuard({
      userSessionRepo: { findById: async () => null },
    });
    await assert.rejects(
      () =>
        missingGuard.canActivate(
          makeContext(
            { headers: { authorization: 'Bearer jwt' } },
            TestController.prototype.protectedRoute,
            TestController,
          ),
        ),
      UnauthorizedException,
    );

    // Revoked session
    const revokedSession = makeActiveSession('sess-1', 'usr-1', baseNow);
    revokedSession.revoke('USER_LOGOUT', baseNow);
    const revokedGuard = createGuard({
      userSessionRepo: { findById: async () => revokedSession },
    });
    await assert.rejects(
      () =>
        revokedGuard.canActivate(
          makeContext(
            { headers: { authorization: 'Bearer jwt' } },
            TestController.prototype.protectedRoute,
            TestController,
          ),
        ),
      (err: unknown) =>
        err instanceof UnauthorizedException &&
        (err.getResponse() as { code?: string }).code === 'SESSION_REVOKED',
    );

    // Expired session (15 days later)
    const expiredGuard = createGuard({
      clock: { now: () => new Date('2026-12-06T10:00:00.000Z') },
    });
    await assert.rejects(
      () =>
        expiredGuard.canActivate(
          makeContext(
            { headers: { authorization: 'Bearer jwt' } },
            TestController.prototype.protectedRoute,
            TestController,
          ),
        ),
      (err: unknown) =>
        err instanceof UnauthorizedException &&
        (err.getResponse() as { code?: string }).code === 'SESSION_EXPIRED',
    );

    // Wrong user owner
    const wrongOwnerGuard = createGuard({
      userSessionRepo: {
        findById: async () => makeActiveSession('sess-1', 'usr-other', baseNow),
      },
    });
    await assert.rejects(
      () =>
        wrongOwnerGuard.canActivate(
          makeContext(
            { headers: { authorization: 'Bearer jwt' } },
            TestController.prototype.protectedRoute,
            TestController,
          ),
        ),
      UnauthorizedException,
    );
  });

  it('should reject non-authenticable users with ACCOUNT_UNAVAILABLE and fail closed on repository failure', async () => {
    const invalidUsers = [
      null,
      makeUser('usr-1', USER_STATUS.SUSPENDED),
      makeUser('usr-1', USER_STATUS.DEACTIVATED),
      makeUser('usr-1', USER_STATUS.PENDING_VERIFICATION),
      makeUser('usr-1', USER_STATUS.ACTIVE, new Date('2026-11-19T00:00:00.000Z')),
    ];

    for (const user of invalidUsers) {
      const guard = createGuard({
        userRepo: { findById: async () => user },
      });
      const req: Partial<AuthenticatedRequest> = {
        headers: { authorization: 'Bearer jwt' },
      };
      await assert.rejects(
        () =>
          guard.canActivate(
            makeContext(req, TestController.prototype.protectedRoute, TestController),
          ),
        (err: unknown) =>
          err instanceof UnauthorizedException &&
          (err.getResponse() as { code?: string }).code === 'ACCOUNT_UNAVAILABLE',
      );
      assert.strictEqual(req.actor, undefined);
      assert.strictEqual(req.authSource, undefined);
    }

    // Repository failure fails closed with zero partial context
    const repoFailGuard = createGuard({
      roleRepo: {
        findRolesByUserId: async () => {
          throw new Error('DB_UNAVAILABLE');
        },
      },
    });
    const reqFail: Partial<AuthenticatedRequest> = {
      headers: { authorization: 'Bearer jwt' },
    };
    await assert.rejects(
      () =>
        repoFailGuard.canActivate(
          makeContext(reqFail, TestController.prototype.protectedRoute, TestController),
        ),
      UnauthorizedException,
    );
    assert.strictEqual(reqFail.actor, undefined);
    assert.strictEqual(reqFail.authSource, undefined);
  });
});

describe('Stage 3C.2-E.2 — PermissionsGuard Unit Tests', () => {
  const reflector = new Reflector();
  const guard = new PermissionsGuard(reflector);

  @AuthenticatedOnly()
  class MixedController {
    @Public()
    publicOverride(): void {}

    authenticatedOnlyMethod(): void {}

    @RequirePermissions('roles.read', 'roles.manage')
    allPermsMethod(): void {}

    @RequireAnyPermission('users.manage', 'users.deactivate')
    anyPermMethod(): void {}
  }

  class UnannotatedController {
    defaultDenyMethod(): void {}
  }

  const makeActor = (effectivePermissions: string[]) => ({
    userId: 'usr-1',
    sessionId: 'sess-1',
    activeRoles: ['hr-manager'],
    effectivePermissions,
  });

  it('should allow @Public() method overriding class @AuthenticatedOnly() without actor', () => {
    const allowed = guard.canActivate(
      makeContext({}, MixedController.prototype.publicOverride, MixedController),
    );
    assert.strictEqual(allowed, true);
  });

  it('should allow @AuthenticatedOnly() with valid actor and fail closed without actor', () => {
    assert.strictEqual(
      guard.canActivate(
        makeContext(
          { actor: makeActor([]) },
          MixedController.prototype.authenticatedOnlyMethod,
          MixedController,
        ),
      ),
      true,
    );

    assert.throws(
      () =>
        guard.canActivate(
          makeContext(
            {},
            MixedController.prototype.authenticatedOnlyMethod,
            MixedController,
          ),
        ),
      UnauthorizedException,
    );
  });

  it('should enforce ALL semantics for @RequirePermissions and ANY semantics for @RequireAnyPermission', () => {
    // ALL satisfied
    assert.strictEqual(
      guard.canActivate(
        makeContext(
          { actor: makeActor(['roles.read', 'roles.manage']) },
          MixedController.prototype.allPermsMethod,
          MixedController,
        ),
      ),
      true,
    );

    // ALL not satisfied (method overrides class @AuthenticatedOnly)
    assert.throws(
      () =>
        guard.canActivate(
          makeContext(
            { actor: makeActor(['roles.read']) },
            MixedController.prototype.allPermsMethod,
            MixedController,
          ),
        ),
      PermissionDeniedException,
    );

    // ANY satisfied
    assert.strictEqual(
      guard.canActivate(
        makeContext(
          { actor: makeActor(['users.deactivate']) },
          MixedController.prototype.anyPermMethod,
          MixedController,
        ),
      ),
      true,
    );

    // ANY not satisfied
    assert.throws(
      () =>
        guard.canActivate(
          makeContext(
            { actor: makeActor(['roles.read']) },
            MixedController.prototype.anyPermMethod,
            MixedController,
          ),
        ),
      PermissionDeniedException,
    );
  });

  it('should enforce default-deny on routes without access metadata', () => {
    assert.throws(
      () =>
        guard.canActivate(
          makeContext(
            { actor: makeActor(['roles.manage', 'users.manage']) },
            UnannotatedController.prototype.defaultDenyMethod,
            UnannotatedController,
          ),
        ),
      (err: unknown) =>
        err instanceof ForbiddenException &&
        (err.getResponse() as { code?: string }).code ===
          'ACCESS_POLICY_NOT_DECLARED',
    );
  });
});

describe('Stage 3C.2-E.2 — CsrfOriginGuard Unit Tests', () => {
  const reflector = new Reflector();
  const guard = new CsrfOriginGuard(reflector, ['http://localhost:3000', '*']);

  class AuthSampleController {
    @Public()
    login(): void {}

    @Public()
    @RequireCookieCsrf()
    refresh(): void {}

    @AuthenticatedOnly()
    logout(): void {}
  }

  it('should exempt safe HTTP methods and Bearer-authenticated mutations', () => {
    for (const method of ['GET', 'HEAD', 'OPTIONS']) {
      assert.strictEqual(
        guard.canActivate(
          makeContext(
            { method, authSource: 'cookie', headers: {} },
            AuthSampleController.prototype.logout,
            AuthSampleController,
          ),
        ),
        true,
      );
    }

    assert.strictEqual(
      guard.canActivate(
        makeContext(
          { method: 'POST', authSource: 'bearer', headers: {} },
          AuthSampleController.prototype.logout,
          AuthSampleController,
        ),
      ),
      true,
    );
  });

  it('should exempt public login endpoint without @RequireCookieCsrf()', () => {
    assert.strictEqual(
      guard.canActivate(
        makeContext(
          { method: 'POST', headers: {} },
          AuthSampleController.prototype.login,
          AuthSampleController,
        ),
      ),
      true,
    );
  });

  it('should allow cookie-authenticated mutation with allowed Origin and valid X-Requested-With', () => {
    assert.strictEqual(
      guard.canActivate(
        makeContext(
          {
            method: 'POST',
            authSource: 'cookie',
            headers: {
              origin: 'http://localhost:3000',
              'x-requested-with': CSRF_REQUESTED_WITH_VALUE,
            },
          },
          AuthSampleController.prototype.logout,
          AuthSampleController,
        ),
      ),
      true,
    );
  });

  it('should reject cookie-authenticated mutations with missing/disallowed Origin or missing/wrong X-Requested-With', () => {
    const failingHeaders: Array<Record<string, string | undefined>> = [
      { 'x-requested-with': CSRF_REQUESTED_WITH_VALUE }, // missing Origin
      { origin: 'https://evil.example.com', 'x-requested-with': CSRF_REQUESTED_WITH_VALUE }, // disallowed Origin (wildcard ignored!)
      { origin: 'not-a-valid-url', 'x-requested-with': CSRF_REQUESTED_WITH_VALUE }, // malformed Origin
      { origin: 'http://localhost:3000' }, // missing X-Requested-With
      { origin: 'http://localhost:3000', 'x-requested-with': 'Fetch' }, // wrong X-Requested-With
    ];

    for (const headers of failingHeaders) {
      assert.throws(
        () =>
          guard.canActivate(
            makeContext(
              { method: 'POST', authSource: 'cookie', headers },
              AuthSampleController.prototype.logout,
              AuthSampleController,
            ),
          ),
        (err: unknown) =>
          err instanceof ForbiddenException &&
          (err.getResponse() as { code?: string }).code ===
            'CSRF_VALIDATION_FAILED',
      );
    }
  });

  it('should enforce CSRF on @Public() @RequireCookieCsrf() refresh endpoint', () => {
    assert.throws(
      () =>
        guard.canActivate(
          makeContext(
            {
              method: 'POST',
              cookies: { [REFRESH_TOKEN_COOKIE_NAME]: 'raw-refresh' },
              headers: {},
            },
            AuthSampleController.prototype.refresh,
            AuthSampleController,
          ),
        ),
      ForbiddenException,
    );

    assert.strictEqual(
      guard.canActivate(
        makeContext(
          {
            method: 'POST',
            cookies: { [REFRESH_TOKEN_COOKIE_NAME]: 'raw-refresh' },
            headers: {
              origin: 'http://localhost:3000',
              'x-requested-with': CSRF_REQUESTED_WITH_VALUE,
            },
          },
          AuthSampleController.prototype.refresh,
          AuthSampleController,
        ),
      ),
      true,
    );
  });

  it('should enforce @RequireCookieCsrf() even when authSource is bearer, while keeping normal Bearer endpoints exempt', () => {
    // Normal endpoint (without @RequireCookieCsrf): Bearer mutation remains exempt without CSRF headers
    assert.strictEqual(
      guard.canActivate(
        makeContext(
          {
            method: 'POST',
            authSource: 'bearer',
            headers: {},
          },
          AuthSampleController.prototype.logout,
          AuthSampleController,
        ),
      ),
      true,
    );

    // @RequireCookieCsrf() endpoint with Bearer and missing Origin -> 403 CSRF_VALIDATION_FAILED
    assert.throws(
      () =>
        guard.canActivate(
          makeContext(
            {
              method: 'POST',
              authSource: 'bearer',
              headers: { 'x-requested-with': CSRF_REQUESTED_WITH_VALUE },
            },
            AuthSampleController.prototype.refresh,
            AuthSampleController,
          ),
        ),
      (err: unknown) =>
        err instanceof ForbiddenException &&
        (err.getResponse() as { code?: string }).code ===
          'CSRF_VALIDATION_FAILED',
    );

    // @RequireCookieCsrf() endpoint with Bearer and disallowed Origin -> 403 CSRF_VALIDATION_FAILED
    assert.throws(
      () =>
        guard.canActivate(
          makeContext(
            {
              method: 'POST',
              authSource: 'bearer',
              headers: {
                origin: 'https://evil.example.com',
                'x-requested-with': CSRF_REQUESTED_WITH_VALUE,
              },
            },
            AuthSampleController.prototype.refresh,
            AuthSampleController,
          ),
        ),
      (err: unknown) =>
        err instanceof ForbiddenException &&
        (err.getResponse() as { code?: string }).code ===
          'CSRF_VALIDATION_FAILED',
    );

    // @RequireCookieCsrf() endpoint with Bearer and valid Origin + X-Requested-With -> PASS
    assert.strictEqual(
      guard.canActivate(
        makeContext(
          {
            method: 'POST',
            authSource: 'bearer',
            headers: {
              origin: 'http://localhost:3000',
              'x-requested-with': CSRF_REQUESTED_WITH_VALUE,
            },
          },
          AuthSampleController.prototype.refresh,
          AuthSampleController,
        ),
      ),
      true,
    );
  });
});

describe('Stage 3C.2-E.2 — NestJS DI Integration Test (Guards + ActorContextBuilderService)', () => {
  it('should wire ActorContextBuilderService, AccessTokenAuthGuard, CsrfOriginGuard, and PermissionsGuard via NestJS DI tokens', async () => {
    const now = new Date('2026-11-20T10:00:00.000Z');
    const moduleRef = await Test.createTestingModule({
      providers: [
        ActorContextBuilderService,
        AccessTokenAuthGuard,
        CsrfOriginGuard,
        PermissionsGuard,
        {
          provide: TOKEN_SERVICE_PORT,
          useValue: {
            verifyAccessToken: async () => ({
              sub: 'usr-di',
              sid: 'sess-di',
              token_use: 'access',
            }),
          },
        },
        {
          provide: USER_SESSION_REPOSITORY_PORT,
          useValue: {
            findById: async () => makeActiveSession('sess-di', 'usr-di', now),
          },
        },
        {
          provide: USER_REPOSITORY_PORT,
          useValue: {
            findById: async () => makeUser('usr-di', USER_STATUS.ACTIVE),
          },
        },
        {
          provide: ROLE_REPOSITORY_PORT,
          useValue: {
            findRolesByUserId: async () => [makeRole('r-di', 'super-admin', true)],
          },
        },
        {
          provide: PERMISSION_REPOSITORY_PORT,
          useValue: {
            findByRoleIds: async () => [Permission.create('roles', 'manage')],
          },
        },
        {
          provide: CLOCK_PORT,
          useValue: { now: () => now },
        },
      ],
    }).compile();

    try {
      const authGuard = moduleRef.get(AccessTokenAuthGuard);
      const csrfGuard = moduleRef.get(CsrfOriginGuard);
      const permGuard = moduleRef.get(PermissionsGuard);

      class DiController {
        @RequirePermissions('roles.manage')
        mutate(): void {}
      }

      const req: Partial<AuthenticatedRequest> = {
        method: 'POST',
        cookies: { [ACCESS_TOKEN_COOKIE_NAME]: 'cookie-jwt' },
        headers: {
          origin: 'http://localhost:3000',
          'x-requested-with': CSRF_REQUESTED_WITH_VALUE,
        },
      };
      const ctx = makeContext(req, DiController.prototype.mutate, DiController);

      assert.strictEqual(await authGuard.canActivate(ctx), true);
      assert.strictEqual(csrfGuard.canActivate(ctx), true);
      assert.strictEqual(permGuard.canActivate(ctx), true);
      assert.strictEqual(req.actor?.userId, 'usr-di');
      assert.strictEqual(req.authSource, 'cookie');
    } finally {
      await moduleRef.close();
    }
  });
});

// Unused helper guard check
void makeRsaConfig;
