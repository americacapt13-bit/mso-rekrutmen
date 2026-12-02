import 'reflect-metadata';
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert';
import { generateKeyPairSync } from 'node:crypto';
import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Options,
  Post,
  Req,
  ServiceUnavailableException,
} from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import type { ApiErrorResponse } from '@repo/shared-types';
import cookieParser from 'cookie-parser';
import { z } from 'zod';
import { AppModule } from '../../src/app.module';
import type { ActorContext } from '../../src/application/ports';
import {
  ACCESS_TOKEN_COOKIE_NAME,
  ApiResponseHelper,
  AuthenticatedOnly,
  AuthenticatedRequest,
  CSRF_REQUESTED_WITH_VALUE,
  CurrentActor,
  Public,
  RequireAnyPermission,
  RequireCookieCsrf,
  RequirePermissions,
} from '../../src/common/http';
import { configureHttpApp } from '../../src/common/http/configure-http-app';
import { ZodValidationPipe } from '../../src/common/http/pipes';
import { PrismaService } from '../../src/infrastructure/database';
import {
  CLOCK_PORT,
  PERMISSION_REPOSITORY_PORT,
  ROLE_REPOSITORY_PORT,
  TOKEN_SERVICE_PORT,
  USER_REPOSITORY_PORT,
  USER_SESSION_REPOSITORY_PORT,
} from '../../src/infrastructure/di/port.tokens';
import type { Rs256TokenService } from '../../src/infrastructure/services';
import { Permission, Role } from '../../src/modules/access-management/domain';
import {
  EmailAddress,
  User,
  USER_STATUS,
  UserSession,
} from '../../src/modules/identity-access/domain';

const ProbeBodySchema = z
  .object({
    title: z.string().trim().min(3, 'Title must be at least 3 characters'),
  })
  .strict();

/**
 * Test-only probe controller mounted exclusively inside the E2E TestingModule
 * to exercise the real AppModule HTTP security pipeline without adding any
 * production endpoints.
 */
class E2eSecurityProbeController {
  publicGet() {
    return ApiResponseHelper.ok({ route: 'public' });
  }

  authenticatedGet(actor: ActorContext, req: AuthenticatedRequest) {
    return ApiResponseHelper.ok({
      userId: actor.userId,
      sessionId: actor.sessionId,
      authSource: req.authSource,
    });
  }

  authenticatedOptions(actor: ActorContext, req: AuthenticatedRequest) {
    return ApiResponseHelper.ok({
      method: 'OPTIONS',
      handlerReached: true,
      userId: actor.userId,
      authSource: req.authSource,
    });
  }

  authenticatedMutate(
    body: { title: string },
    actor: ActorContext,
    req: AuthenticatedRequest,
  ) {
    return ApiResponseHelper.ok({
      title: body.title,
      userId: actor.userId,
      authSource: req.authSource,
    });
  }

  cookieCsrfRequiredMutate(req: AuthenticatedRequest) {
    return ApiResponseHelper.ok({
      enforced: true,
      authSource: req.authSource,
    });
  }

  requireAll(actor: ActorContext) {
    return ApiResponseHelper.ok({ permissions: actor.effectivePermissions });
  }

  requireAny(actor: ActorContext) {
    return ApiResponseHelper.ok({ permissions: actor.effectivePermissions });
  }

  unannotatedDefaultDeny() {
    return ApiResponseHelper.ok({ unreachable: true });
  }

  throwUnexpected() {
    throw new Error(
      'SELECT * FROM users WHERE password_hash=$argon2id$secret_leak; token=Bearer_Secret',
    );
  }

  throwServiceUnavailable() {
    throw new ServiceUnavailableException(
      'postgresql://rms_user:SuperSecret!@localhost:5432/mso_recruitment SELECT * FROM user_sessions',
    );
  }
}

function decorateMethod(
  target: object,
  methodName: string,
  decorators: readonly MethodDecorator[],
): void {
  const descriptor = Object.getOwnPropertyDescriptor(target, methodName)!;
  for (const decorator of decorators) {
    decorator(target, methodName, descriptor);
  }
}

// Attach NestJS decorators programmatically so tsx executes test files without modifying tsconfig.json
Controller('e2e-probe')(E2eSecurityProbeController);
decorateMethod(E2eSecurityProbeController.prototype, 'publicGet', [
  Public(),
  Get('public'),
]);
decorateMethod(E2eSecurityProbeController.prototype, 'authenticatedGet', [
  AuthenticatedOnly(),
  Get('authenticated'),
]);
CurrentActor()(E2eSecurityProbeController.prototype, 'authenticatedGet', 0);
Req()(E2eSecurityProbeController.prototype, 'authenticatedGet', 1);

decorateMethod(E2eSecurityProbeController.prototype, 'authenticatedOptions', [
  AuthenticatedOnly(),
  Options('authenticated'),
  HttpCode(HttpStatus.OK),
]);
CurrentActor()(E2eSecurityProbeController.prototype, 'authenticatedOptions', 0);
Req()(E2eSecurityProbeController.prototype, 'authenticatedOptions', 1);

decorateMethod(E2eSecurityProbeController.prototype, 'authenticatedMutate', [
  AuthenticatedOnly(),
  Post('mutate'),
  HttpCode(HttpStatus.OK),
]);
Body(new ZodValidationPipe(ProbeBodySchema))(
  E2eSecurityProbeController.prototype,
  'authenticatedMutate',
  0,
);
CurrentActor()(E2eSecurityProbeController.prototype, 'authenticatedMutate', 1);
Req()(E2eSecurityProbeController.prototype, 'authenticatedMutate', 2);

decorateMethod(
  E2eSecurityProbeController.prototype,
  'cookieCsrfRequiredMutate',
  [
    AuthenticatedOnly(),
    RequireCookieCsrf(),
    Post('cookie-csrf-required'),
    HttpCode(HttpStatus.OK),
  ],
);
Req()(E2eSecurityProbeController.prototype, 'cookieCsrfRequiredMutate', 0);

decorateMethod(E2eSecurityProbeController.prototype, 'requireAll', [
  RequirePermissions('roles.read', 'roles.manage'),
  Get('require-all'),
]);
CurrentActor()(E2eSecurityProbeController.prototype, 'requireAll', 0);

decorateMethod(E2eSecurityProbeController.prototype, 'requireAny', [
  RequireAnyPermission('users.manage', 'users.deactivate'),
  Get('require-any'),
]);
CurrentActor()(E2eSecurityProbeController.prototype, 'requireAny', 0);

decorateMethod(E2eSecurityProbeController.prototype, 'unannotatedDefaultDeny', [
  Get('unannotated'),
]);
decorateMethod(E2eSecurityProbeController.prototype, 'throwUnexpected', [
  Public(),
  Get('throw-500'),
]);
decorateMethod(
  E2eSecurityProbeController.prototype,
  'throwServiceUnavailable',
  [Public(), Get('throw-503')],
);

describe('Stage 3C.2-E.4 — HTTP Security Pipeline End-to-End Tests (Native fetch)', () => {
  const fixedNow = new Date('2026-11-23T04:00:00.000Z');
  const allowedOrigin = 'http://localhost:3000';

  let app: NestExpressApplication;
  let baseUrl: string;
  let tokenService: Rs256TokenService;
  let dbPingResult = true;

  const usersById = new Map<string, User>();
  const sessionsById = new Map<string, UserSession>();
  const rolesByUserId = new Map<string, Role[]>();
  const permissionsByRoleId = new Map<string, Permission[]>();

  const prevEnv: Record<string, string | undefined> = {};

  function createUser(
    id: string,
    status: User['status'] = USER_STATUS.ACTIVE,
  ): User {
    return new User({
      id,
      email: EmailAddress.create(`${id}@rms.test`),
      name: `User ${id}`,
      status,
      createdAt: fixedNow,
      updatedAt: fixedNow,
    });
  }

  function createSession(
    id: string,
    userId: string,
    opts?: { revoked?: boolean; expired?: boolean },
  ): UserSession {
    const createdAt = opts?.expired
      ? new Date(fixedNow.getTime() - 20 * 24 * 60 * 60 * 1000)
      : fixedNow;
    const session = UserSession.createInitial({
      id,
      userId,
      tokenFamilyId: `fam-${id}`,
      refreshTokenHash: 'b'.repeat(64),
      now: createdAt,
    });
    if (opts?.revoked) {
      session.revoke('USER_LOGOUT', fixedNow);
    }
    return session;
  }

  before(async () => {
    const { privateKey, publicKey } = generateKeyPairSync('rsa', {
      modulusLength: 2048,
      publicKeyEncoding: { type: 'spki', format: 'pem' },
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    });

    for (const key of [
      'JWT_PRIVATE_KEY',
      'JWT_PUBLIC_KEY',
      'JWT_KEY_ID',
      'JWT_ISSUER',
      'JWT_AUDIENCE',
      'CORS_ORIGIN',
    ]) {
      prevEnv[key] = process.env[key];
    }

    process.env.JWT_PRIVATE_KEY = privateKey;
    process.env.JWT_PUBLIC_KEY = publicKey;
    process.env.JWT_KEY_ID = 'e4-e2e-kid';
    process.env.JWT_ISSUER = 'rms-api';
    process.env.JWT_AUDIENCE = 'rms-web';
    process.env.CORS_ORIGIN = allowedOrigin;

    // Seed in-memory test fixtures for real HTTP pipeline verification
    const adminUser = createUser('usr-admin', USER_STATUS.ACTIVE);
    const basicUser = createUser('usr-basic', USER_STATUS.ACTIVE);
    const suspendedUser = createUser('usr-suspended', USER_STATUS.SUSPENDED);

    usersById.set(adminUser.id, adminUser);
    usersById.set(basicUser.id, basicUser);
    usersById.set(suspendedUser.id, suspendedUser);

    sessionsById.set('sess-admin', createSession('sess-admin', 'usr-admin'));
    sessionsById.set('sess-basic', createSession('sess-basic', 'usr-basic'));
    sessionsById.set(
      'sess-revoked',
      createSession('sess-revoked', 'usr-admin', { revoked: true }),
    );
    sessionsById.set(
      'sess-expired',
      createSession('sess-expired', 'usr-admin', { expired: true }),
    );
    sessionsById.set(
      'sess-suspended',
      createSession('sess-suspended', 'usr-suspended'),
    );

    const adminRole = new Role({
      id: 'role-admin',
      name: 'Admin',
      slug: 'admin',
      isSystem: false,
      isActive: true,
    });
    const readerRole = new Role({
      id: 'role-reader',
      name: 'Reader',
      slug: 'reader',
      isSystem: false,
      isActive: true,
    });

    rolesByUserId.set('usr-admin', [adminRole]);
    rolesByUserId.set('usr-basic', [readerRole]);
    rolesByUserId.set('usr-suspended', [adminRole]);

    permissionsByRoleId.set('role-admin', [
      Permission.create('roles', 'read'),
      Permission.create('roles', 'manage'),
      Permission.create('users', 'deactivate'),
    ]);
    permissionsByRoleId.set('role-reader', [Permission.create('roles', 'read')]);

    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
      controllers: [E2eSecurityProbeController],
    })
      .overrideProvider(PrismaService)
      .useValue({
        ping: async () => dbPingResult,
        $connect: async () => undefined,
        $disconnect: async () => undefined,
      })
      .overrideProvider(USER_REPOSITORY_PORT)
      .useValue({
        findById: async (id: string) => usersById.get(id) ?? null,
      })
      .overrideProvider(USER_SESSION_REPOSITORY_PORT)
      .useValue({
        findById: async (sid: string) => sessionsById.get(sid) ?? null,
      })
      .overrideProvider(ROLE_REPOSITORY_PORT)
      .useValue({
        findRolesByUserId: async (uid: string) => rolesByUserId.get(uid) ?? [],
      })
      .overrideProvider(PERMISSION_REPOSITORY_PORT)
      .useValue({
        findByRoleIds: async (roleIds: readonly string[]) =>
          roleIds.flatMap((rid) => permissionsByRoleId.get(rid) ?? []),
      })
      .overrideProvider(CLOCK_PORT)
      .useValue({ now: () => fixedNow })
      .compile();

    app = moduleRef.createNestApplication<NestExpressApplication>();
    configureHttpApp(app, allowedOrigin);
    await app.init();
    await app.listen(0, '127.0.0.1');

    const address = app.getHttpServer().address() as { port: number };
    baseUrl = `http://127.0.0.1:${address.port}/api/v1`;
    tokenService = moduleRef.get(TOKEN_SERVICE_PORT);
  });

  after(async () => {
    if (app) {
      await app.close();
    }
    for (const [k, v] of Object.entries(prevEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  async function issueJwt(sub: string, sid: string): Promise<string> {
    const res = await tokenService.generateAccessToken({
      sub,
      sid,
      token_use: 'access',
    });
    return res.token;
  }

  describe('A. Public Routes & HealthController', () => {
    it('should allow GET /api/v1/health/liveness and @Public() routes without auth and emit security headers', async () => {
      const livenessRes = await fetch(`${baseUrl}/health/liveness`);
      assert.strictEqual(livenessRes.status, 200);
      assert.strictEqual(livenessRes.headers.get('x-content-type-options'), 'nosniff');
      assert.strictEqual(livenessRes.headers.get('x-frame-options'), 'DENY');
      assert.strictEqual(livenessRes.headers.get('referrer-policy'), 'no-referrer');
      assert.strictEqual(livenessRes.headers.get('x-powered-by'), null);

      const body = (await livenessRes.json()) as {
        success: boolean;
        data: { status: string };
      };
      assert.strictEqual(body.success, true);
      assert.strictEqual(body.data.status, 'ok');

      const pubRes = await fetch(`${baseUrl}/e2e-probe/public`);
      assert.strictEqual(pubRes.status, 200);
    });

    it('should return 200 on readiness when DB healthy and sanitized 503 when DB unavailable', async () => {
      dbPingResult = true;
      const okRes = await fetch(`${baseUrl}/health/readiness`);
      assert.strictEqual(okRes.status, 200);

      dbPingResult = false;
      const failRes = await fetch(`${baseUrl}/health/readiness`);
      assert.strictEqual(failRes.status, 503);
      const errBody = (await failRes.json()) as ApiErrorResponse;
      assert.strictEqual(errBody.success, false);
      assert.strictEqual(errBody.statusCode, 503);
      assert.strictEqual(errBody.error, 'SERVICE_UNAVAILABLE');
      assert.strictEqual(
        errBody.message,
        'Service temporarily unavailable. Please retry shortly.',
      );
      dbPingResult = true;
    });
  });

  describe('B. Authentication Precedence & Live Session Validation', () => {
    it('should reject missing token (401), invalid cookie (401), and NOT fallback to Bearer when cookie is invalid', async () => {
      const validJwt = await issueJwt('usr-admin', 'sess-admin');

      // Missing token
      const noTokenRes = await fetch(`${baseUrl}/e2e-probe/authenticated`);
      assert.strictEqual(noTokenRes.status, 401);
      const noTokenBody = (await noTokenRes.json()) as ApiErrorResponse;
      assert.strictEqual(noTokenBody.success, false);
      assert.strictEqual(noTokenBody.error, 'UNAUTHORIZED');

      // Invalid cookie alone
      const badCookieRes = await fetch(`${baseUrl}/e2e-probe/authenticated`, {
        headers: { cookie: `${ACCESS_TOKEN_COOKIE_NAME}=invalid.jwt.value` },
      });
      assert.strictEqual(badCookieRes.status, 401);

      // Invalid cookie + valid Bearer MUST still reject (no downgrade/fallback)
      const noFallbackRes = await fetch(`${baseUrl}/e2e-probe/authenticated`, {
        headers: {
          cookie: `${ACCESS_TOKEN_COOKIE_NAME}=invalid.jwt.value`,
          authorization: `Bearer ${validJwt}`,
        },
      });
      assert.strictEqual(noFallbackRes.status, 401);
      const noFallbackBody = (await noFallbackRes.json()) as ApiErrorResponse;
      assert.strictEqual(noFallbackBody.error, 'INVALID_ACCESS_TOKEN');
    });

    it('should authenticate valid Bearer fallback and valid Cookie and reject revoked, expired, and suspended sessions', async () => {
      const adminJwt = await issueJwt('usr-admin', 'sess-admin');

      // Valid Bearer
      const bearerRes = await fetch(`${baseUrl}/e2e-probe/authenticated`, {
        headers: { authorization: `Bearer ${adminJwt}` },
      });
      assert.strictEqual(bearerRes.status, 200);
      const bearerBody = (await bearerRes.json()) as {
        data: { userId: string; authSource: string };
      };
      assert.strictEqual(bearerBody.data.userId, 'usr-admin');
      assert.strictEqual(bearerBody.data.authSource, 'bearer');

      // Valid Cookie
      const cookieRes = await fetch(`${baseUrl}/e2e-probe/authenticated`, {
        headers: { cookie: `${ACCESS_TOKEN_COOKIE_NAME}=${adminJwt}` },
      });
      assert.strictEqual(cookieRes.status, 200);
      const cookieBody = (await cookieRes.json()) as {
        data: { authSource: string };
      };
      assert.strictEqual(cookieBody.data.authSource, 'cookie');

      // Revoked session
      const revokedJwt = await issueJwt('usr-admin', 'sess-revoked');
      const revokedRes = await fetch(`${baseUrl}/e2e-probe/authenticated`, {
        headers: { authorization: `Bearer ${revokedJwt}` },
      });
      assert.strictEqual(revokedRes.status, 401);
      assert.strictEqual(
        ((await revokedRes.json()) as ApiErrorResponse).error,
        'SESSION_REVOKED',
      );

      // Expired session
      const expiredJwt = await issueJwt('usr-admin', 'sess-expired');
      const expiredRes = await fetch(`${baseUrl}/e2e-probe/authenticated`, {
        headers: { authorization: `Bearer ${expiredJwt}` },
      });
      assert.strictEqual(expiredRes.status, 401);
      assert.strictEqual(
        ((await expiredRes.json()) as ApiErrorResponse).error,
        'SESSION_EXPIRED',
      );

      // Suspended user -> 401 ACCOUNT_UNAVAILABLE
      const suspendedJwt = await issueJwt('usr-suspended', 'sess-suspended');
      const suspendedRes = await fetch(`${baseUrl}/e2e-probe/authenticated`, {
        headers: { authorization: `Bearer ${suspendedJwt}` },
      });
      assert.strictEqual(suspendedRes.status, 401);
      assert.strictEqual(
        ((await suspendedRes.json()) as ApiErrorResponse).error,
        'ACCOUNT_UNAVAILABLE',
      );
    });
  });

  describe('C. CSRF Origin & X-Requested-With Enforcement', () => {
    it('should enforce CSRF on cookie mutations, exempt normal Bearer & safe methods, and enforce @RequireCookieCsrf() even on Bearer', async () => {
      const adminJwt = await issueJwt('usr-admin', 'sess-admin');
      const validBody = JSON.stringify({ title: 'Valid Title' });

      // Cookie mutation without Origin -> 403
      const noOrigin = await fetch(`${baseUrl}/e2e-probe/mutate`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          cookie: `${ACCESS_TOKEN_COOKIE_NAME}=${adminJwt}`,
          'x-requested-with': CSRF_REQUESTED_WITH_VALUE,
        },
        body: validBody,
      });
      assert.strictEqual(noOrigin.status, 403);
      assert.strictEqual(
        ((await noOrigin.json()) as ApiErrorResponse).error,
        'CSRF_VALIDATION_FAILED',
      );

      // Cookie mutation with disallowed Origin -> 403
      const badOrigin = await fetch(`${baseUrl}/e2e-probe/mutate`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          cookie: `${ACCESS_TOKEN_COOKIE_NAME}=${adminJwt}`,
          origin: 'https://evil.attacker.test',
          'x-requested-with': CSRF_REQUESTED_WITH_VALUE,
        },
        body: validBody,
      });
      assert.strictEqual(badOrigin.status, 403);

      // Cookie mutation with valid Origin but missing X-Requested-With -> 403
      const noXrw = await fetch(`${baseUrl}/e2e-probe/mutate`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          cookie: `${ACCESS_TOKEN_COOKIE_NAME}=${adminJwt}`,
          origin: allowedOrigin,
        },
        body: validBody,
      });
      assert.strictEqual(noXrw.status, 403);

      // Cookie mutation with valid Origin + X-Requested-With -> 200
      const validCookieMutate = await fetch(`${baseUrl}/e2e-probe/mutate`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          cookie: `${ACCESS_TOKEN_COOKIE_NAME}=${adminJwt}`,
          origin: allowedOrigin,
          'x-requested-with': CSRF_REQUESTED_WITH_VALUE,
        },
        body: validBody,
      });
      assert.strictEqual(validCookieMutate.status, 200);

      // Normal Bearer mutation without CSRF -> 200 (exempt)
      const bearerMutate = await fetch(`${baseUrl}/e2e-probe/mutate`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${adminJwt}`,
        },
        body: validBody,
      });
      assert.strictEqual(bearerMutate.status, 200);

      // @RequireCookieCsrf() endpoint with Bearer WITHOUT CSRF -> 403
      const bearerForcedFail = await fetch(
        `${baseUrl}/e2e-probe/cookie-csrf-required`,
        {
          method: 'POST',
          headers: { authorization: `Bearer ${adminJwt}` },
        },
      );
      assert.strictEqual(bearerForcedFail.status, 403);

      // @RequireCookieCsrf() endpoint with Bearer WITH valid CSRF -> 200
      const bearerForcedOk = await fetch(
        `${baseUrl}/e2e-probe/cookie-csrf-required`,
        {
          method: 'POST',
          headers: {
            authorization: `Bearer ${adminJwt}`,
            origin: allowedOrigin,
            'x-requested-with': CSRF_REQUESTED_WITH_VALUE,
          },
        },
      );
      assert.strictEqual(bearerForcedOk.status, 200);

      // Safe methods (GET, HEAD, OPTIONS) with valid access cookie and NO Origin / NO X-Requested-With must be exempt from CSRF
      const safeGet = await fetch(`${baseUrl}/e2e-probe/authenticated`, {
        method: 'GET',
        headers: { cookie: `${ACCESS_TOKEN_COOKIE_NAME}=${adminJwt}` },
      });
      assert.strictEqual(safeGet.status, 200);

      const safeHead = await fetch(`${baseUrl}/e2e-probe/authenticated`, {
        method: 'HEAD',
        headers: { cookie: `${ACCESS_TOKEN_COOKIE_NAME}=${adminJwt}` },
      });
      assert.strictEqual(safeHead.status, 200);

      // Production browser CORS preflight (configureHttpApp): handled by Express CORS middleware
      // (preflightContinue: false -> 204 No Content) BEFORE NestJS global guards execute.
      const corsPreflight = await fetch(`${baseUrl}/e2e-probe/authenticated`, {
        method: 'OPTIONS',
        headers: {
          origin: allowedOrigin,
          'access-control-request-method': 'POST',
          'access-control-request-headers': 'content-type,x-requested-with',
        },
      });
      assert.strictEqual(corsPreflight.status, 204);
      assert.notStrictEqual(corsPreflight.status, 403);
      assert.strictEqual(
        corsPreflight.headers.get('access-control-allow-origin'),
        allowedOrigin,
      );
      assert.strictEqual(
        corsPreflight.headers.get('access-control-allow-credentials'),
        'true',
      );
    });

    it('should prove OPTIONS traverses AccessTokenAuthGuard -> CsrfOriginGuard (exempt) -> PermissionsGuard -> authenticatedOptions() in isolated pipeline without CORS short-circuit', async () => {
      const isolatedModuleRef = await Test.createTestingModule({
        imports: [AppModule],
        controllers: [E2eSecurityProbeController],
      })
        .overrideProvider(PrismaService)
        .useValue({
          ping: async () => true,
          $connect: async () => undefined,
          $disconnect: async () => undefined,
        })
        .overrideProvider(USER_REPOSITORY_PORT)
        .useValue({
          findById: async (id: string) => usersById.get(id) ?? null,
        })
        .overrideProvider(USER_SESSION_REPOSITORY_PORT)
        .useValue({
          findById: async (sid: string) => sessionsById.get(sid) ?? null,
        })
        .overrideProvider(ROLE_REPOSITORY_PORT)
        .useValue({
          findRolesByUserId: async (uid: string) => rolesByUserId.get(uid) ?? [],
        })
        .overrideProvider(PERMISSION_REPOSITORY_PORT)
        .useValue({
          findByRoleIds: async (roleIds: readonly string[]) =>
            roleIds.flatMap((rid) => permissionsByRoleId.get(rid) ?? []),
        })
        .overrideProvider(CLOCK_PORT)
        .useValue({ now: () => fixedNow })
        .compile();

      const isolatedApp =
        isolatedModuleRef.createNestApplication<NestExpressApplication>();
      isolatedApp.use(cookieParser());
      isolatedApp.setGlobalPrefix('api/v1');
      await isolatedApp.init();
      await isolatedApp.listen(0, '127.0.0.1');

      try {
        const address = isolatedApp.getHttpServer().address() as {
          port: number;
        };
        const isolatedBaseUrl = `http://127.0.0.1:${address.port}/api/v1`;
        const isolatedTokenService: Rs256TokenService =
          isolatedModuleRef.get(TOKEN_SERVICE_PORT);
        const { token: adminJwt } =
          await isolatedTokenService.generateAccessToken({
            sub: 'usr-admin',
            sid: 'sess-admin',
            token_use: 'access',
          });

        // 1. Without cookie -> proves AccessTokenAuthGuard actually executes on OPTIONS (401)
        const unauthOptions = await fetch(
          `${isolatedBaseUrl}/e2e-probe/authenticated`,
          { method: 'OPTIONS' },
        );
        assert.strictEqual(unauthOptions.status, 401);

        // 2. With valid access cookie and NO Origin / NO X-Requested-With -> traverses all 3 guards and executes authenticatedOptions()
        const safeOptions = await fetch(
          `${isolatedBaseUrl}/e2e-probe/authenticated`,
          {
            method: 'OPTIONS',
            headers: { cookie: `${ACCESS_TOKEN_COOKIE_NAME}=${adminJwt}` },
          },
        );
        assert.strictEqual(safeOptions.status, 200);
        const safeOptionsBody = (await safeOptions.json()) as {
          success: boolean;
          data: {
            method: string;
            handlerReached: boolean;
            userId: string;
            authSource: string;
          };
        };
        assert.strictEqual(safeOptionsBody.success, true);
        assert.deepStrictEqual(safeOptionsBody.data, {
          method: 'OPTIONS',
          handlerReached: true,
          userId: 'usr-admin',
          authSource: 'cookie',
        });
      } finally {
        await isolatedApp.close();
      }
    });
  });

  describe('D. Authorization (ALL, ANY, Default-Deny)', () => {
    it('should enforce ALL, ANY, and default-deny semantics based on live ActorContext', async () => {
      const adminJwt = await issueJwt('usr-admin', 'sess-admin');
      const basicJwt = await issueJwt('usr-basic', 'sess-basic');

      // ALL satisfied for admin -> 200
      const allOk = await fetch(`${baseUrl}/e2e-probe/require-all`, {
        headers: { authorization: `Bearer ${adminJwt}` },
      });
      assert.strictEqual(allOk.status, 200);

      // ALL unsatisfied for basic (only has roles.read, lacks roles.manage) -> 403
      const allFail = await fetch(`${baseUrl}/e2e-probe/require-all`, {
        headers: { authorization: `Bearer ${basicJwt}` },
      });
      assert.strictEqual(allFail.status, 403);
      assert.strictEqual(
        ((await allFail.json()) as ApiErrorResponse).error,
        'PERMISSION_DENIED',
      );

      // ANY satisfied for admin (has users.deactivate) -> 200
      const anyOk = await fetch(`${baseUrl}/e2e-probe/require-any`, {
        headers: { authorization: `Bearer ${adminJwt}` },
      });
      assert.strictEqual(anyOk.status, 200);

      // ANY unsatisfied for basic -> 403
      const anyFail = await fetch(`${baseUrl}/e2e-probe/require-any`, {
        headers: { authorization: `Bearer ${basicJwt}` },
      });
      assert.strictEqual(anyFail.status, 403);

      // Unannotated route -> default-deny 403 even for admin
      const unannotated = await fetch(`${baseUrl}/e2e-probe/unannotated`, {
        headers: { authorization: `Bearer ${adminJwt}` },
      });
      assert.strictEqual(unannotated.status, 403);
      assert.strictEqual(
        ((await unannotated.json()) as ApiErrorResponse).error,
        'ACCESS_POLICY_NOT_DECLARED',
      );
    });
  });

  describe('E & F. Exception Handling & ApiErrorResponse Contract', () => {
    it('should return 400 VALIDATION_ERROR from ZodValidationPipe and sanitized 500/503 without sensitive leakage', async () => {
      const adminJwt = await issueJwt('usr-admin', 'sess-admin');

      // ZodValidationPipe 400
      const invalidRes = await fetch(`${baseUrl}/e2e-probe/mutate`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${adminJwt}`,
        },
        body: JSON.stringify({ title: 'ab', unexpectedField: true }),
      });
      assert.strictEqual(invalidRes.status, 400);
      const invalidBody = (await invalidRes.json()) as ApiErrorResponse;
      assert.strictEqual(invalidBody.success, false);
      assert.strictEqual(invalidBody.statusCode, 400);
      assert.strictEqual(invalidBody.error, 'VALIDATION_ERROR');
      assert.ok(invalidBody.errors?.title);
      assert.ok(invalidBody.errors?._root);
      assert.strictEqual(invalidBody.path, '/api/v1/e2e-probe/mutate');
      assert.strictEqual('stack' in invalidBody, false);

      // Unexpected 500 sanitized
      const err500Res = await fetch(`${baseUrl}/e2e-probe/throw-500`);
      assert.strictEqual(err500Res.status, 500);
      const err500Body = (await err500Res.json()) as ApiErrorResponse;
      assert.strictEqual(err500Body.success, false);
      assert.strictEqual(err500Body.statusCode, 500);
      assert.strictEqual(err500Body.error, 'INTERNAL_SERVER_ERROR');
      assert.strictEqual(
        err500Body.message,
        'An unexpected internal error occurred.',
      );
      const raw500 = JSON.stringify(err500Body);
      assert.strictEqual(raw500.includes('SELECT'), false);
      assert.strictEqual(raw500.includes('argon2id'), false);
      assert.strictEqual(raw500.includes('Bearer_Secret'), false);

      // 503 sanitized
      const err503Res = await fetch(`${baseUrl}/e2e-probe/throw-503`);
      assert.strictEqual(err503Res.status, 503);
      const err503Body = (await err503Res.json()) as ApiErrorResponse;
      assert.strictEqual(err503Body.success, false);
      assert.strictEqual(err503Body.statusCode, 503);
      assert.strictEqual(err503Body.error, 'SERVICE_UNAVAILABLE');
      assert.strictEqual(
        err503Body.message,
        'Service temporarily unavailable. Please retry shortly.',
      );
      const raw503 = JSON.stringify(err503Body);
      assert.strictEqual(raw503.includes('postgresql://'), false);
      assert.strictEqual(raw503.includes('SuperSecret!'), false);
      assert.strictEqual(raw503.includes('SELECT'), false);
    });
  });
});
