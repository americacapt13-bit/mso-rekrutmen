import 'reflect-metadata';
import { describe, it } from 'node:test';
import assert from 'node:assert';
import { generateKeyPairSync } from 'node:crypto';
import { BadRequestException } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import type { CookieOptions, Request, Response } from 'express';
import { AppModule } from '../../src/app.module';
import {
  ActorContext,
  InvalidCredentialsException,
  TokenReuseDetectedException,
} from '../../src/application/ports';
import {
  ACCESS_TOKEN_COOKIE_NAME,
  AuthenticatedRequest,
  REFRESH_TOKEN_COOKIE_NAME,
} from '../../src/common/http';
import { configureHttpApp } from '../../src/common/http/configure-http-app';
import { ZodValidationPipe } from '../../src/common/http/pipes';
import { PrismaService } from '../../src/infrastructure/database';
import {
  LoginUseCase,
  LogoutAllOwnSessionsUseCase,
  LogoutCurrentSessionUseCase,
  RefreshSessionTokenUseCase,
} from '../../src/modules/identity-access/application';
import type { AdminRevokeUserSessionsUseCase } from '../../src/modules/identity-access/application';
import {
  SessionExpiredException,
  SessionRevokedException,
  UserSuspendedException,
} from '../../src/modules/identity-access/domain';
import {
  ACCESS_TOKEN_COOKIE_MAX_AGE_MS,
  ACCESS_TOKEN_COOKIE_PATH,
  AdminRevokeUserSessionsRequestSchema,
  AuthController,
  AuthCookieHelper,
  AuthNoStoreMiddleware,
  LoginRequestSchema,
  REFRESH_TOKEN_COOKIE_MAX_AGE_MS,
  REFRESH_TOKEN_COOKIE_PATH,
  UserIdParamSchema,
  UserSessionsController,
} from '../../src/modules/identity-access/presentation';

interface RecordedCookieCall {
  readonly name: string;
  readonly value?: string;
  readonly options: CookieOptions;
}

function createMockResponse() {
  const setCalls: RecordedCookieCall[] = [];
  const clearCalls: RecordedCookieCall[] = [];
  const headers = new Map<string, string>();

  const res = {
    cookie(name: string, value: string, options: CookieOptions) {
      setCalls.push({ name, value, options });
      return res;
    },
    clearCookie(name: string, options: CookieOptions) {
      clearCalls.push({ name, options });
      return res;
    },
    setHeader(name: string, value: string) {
      headers.set(name.toLowerCase(), value);
      return res;
    },
  } as unknown as Response;

  return { res, setCalls, clearCalls, headers };
}

describe('Stage 3C.2-F.2 — AuthCookieHelper Unit Tests', () => {
  it('should set access_token and refresh_token cookies with exact attributes in development/test (secure: false, host-only)', () => {
    const helper = new AuthCookieHelper(false);
    const { res, setCalls } = createMockResponse();

    helper.setAuthCookies(res, {
      accessToken: 'jwt-access-123',
      refreshToken: 'opaque-refresh-456',
    });

    assert.strictEqual(setCalls.length, 2);

    assert.strictEqual(setCalls[0].name, ACCESS_TOKEN_COOKIE_NAME);
    assert.strictEqual(setCalls[0].value, 'jwt-access-123');
    assert.deepStrictEqual(setCalls[0].options, {
      httpOnly: true,
      secure: false,
      sameSite: 'lax',
      path: ACCESS_TOKEN_COOKIE_PATH,
      maxAge: ACCESS_TOKEN_COOKIE_MAX_AGE_MS,
    });
    assert.strictEqual('domain' in setCalls[0].options, false);

    assert.strictEqual(setCalls[1].name, REFRESH_TOKEN_COOKIE_NAME);
    assert.strictEqual(setCalls[1].value, 'opaque-refresh-456');
    assert.deepStrictEqual(setCalls[1].options, {
      httpOnly: true,
      secure: false,
      sameSite: 'lax',
      path: REFRESH_TOKEN_COOKIE_PATH,
      maxAge: REFRESH_TOKEN_COOKIE_MAX_AGE_MS,
    });
    assert.strictEqual('domain' in setCalls[1].options, false);
    assert.notStrictEqual(setCalls[0].options.path, setCalls[1].options.path);
  });

  it('should set secure: true on both cookies in production mode', () => {
    const helper = new AuthCookieHelper(true);
    const { res, setCalls } = createMockResponse();

    helper.setAuthCookies(res, {
      accessToken: 'prod-access',
      refreshToken: 'prod-refresh',
    });

    assert.strictEqual(setCalls[0].options.secure, true);
    assert.strictEqual(setCalls[1].options.secure, true);
    assert.strictEqual('domain' in setCalls[0].options, false);
    assert.strictEqual('domain' in setCalls[1].options, false);
  });

  it('should clear both cookies independently using exact matching attributes and apply no-store headers', () => {
    const helper = new AuthCookieHelper(true);
    const { res, clearCalls, headers } = createMockResponse();

    helper.clearAuthCookies(res);
    helper.applyNoStoreHeaders(res);

    assert.strictEqual(clearCalls.length, 2);
    assert.strictEqual(clearCalls[0].name, ACCESS_TOKEN_COOKIE_NAME);
    assert.deepStrictEqual(clearCalls[0].options, {
      httpOnly: true,
      secure: true,
      sameSite: 'lax',
      path: ACCESS_TOKEN_COOKIE_PATH,
    });
    assert.strictEqual(clearCalls[1].name, REFRESH_TOKEN_COOKIE_NAME);
    assert.deepStrictEqual(clearCalls[1].options, {
      httpOnly: true,
      secure: true,
      sameSite: 'lax',
      path: REFRESH_TOKEN_COOKIE_PATH,
    });
    assert.strictEqual(headers.get('cache-control'), 'no-store');
    assert.strictEqual(headers.get('pragma'), 'no-cache');
  });
});

describe('Stage 3C.2-F.2 — Auth HTTP DTO & Zod Schema Unit Tests', () => {
  it('should enforce OQ-F3 Option A on LoginRequestSchema (no .email(), reject empty/unknown)', () => {
    const pipe = new ZodValidationPipe(LoginRequestSchema);

    // Non-empty malformed email passes Zod so LoginUseCase returns generic 401
    const parsed = pipe.transform({
      email: '  not-an-email-format  ',
      password: 'secret',
    });
    assert.deepStrictEqual(parsed, {
      email: 'not-an-email-format',
      password: 'secret',
    });

    // Empty email, empty password, or unknown property -> 400 BadRequestException
    assert.throws(() => pipe.transform({ email: '   ', password: 'pw' }), BadRequestException);
    assert.throws(() => pipe.transform({ email: 'a@b.c', password: '' }), BadRequestException);
    assert.throws(
      () => pipe.transform({ email: 'a@b.c', password: 'pw', extra: true }),
      BadRequestException,
    );
  });

  it('should validate AdminRevokeUserSessions UUID param and strict reason body', () => {
    const paramPipe = new ZodValidationPipe(UserIdParamSchema);
    const bodyPipe = new ZodValidationPipe(AdminRevokeUserSessionsRequestSchema);

    const validUuid = '11111111-2222-4333-8444-555555555555';
    assert.strictEqual(paramPipe.transform(validUuid), validUuid);
    assert.throws(() => paramPipe.transform('not-a-uuid'), BadRequestException);

    assert.deepStrictEqual(bodyPipe.transform({ reason: '  Compromised device  ' }), {
      reason: 'Compromised device',
    });
    assert.throws(() => bodyPipe.transform({ reason: '   ' }), BadRequestException);
    assert.throws(
      () => bodyPipe.transform({ reason: 'ok', extra: 1 }),
      BadRequestException,
    );
  });
});

describe('Stage 3C.2-F.2 — AuthController & UserSessionsController Unit Tests', () => {
  const actor: ActorContext = {
    userId: 'usr-1',
    sessionId: 'sess-1',
    activeRoles: ['hr-manager'],
    effectivePermissions: ['users.manage'],
  };
  const meta = { ipAddress: '127.0.0.1', userAgent: 'UnitTest/1.0' };

  it('login should set HttpOnly cookies, apply no-store headers, and NEVER expose accessToken or refreshToken in JSON', async () => {
    const expiresAt = new Date('2026-11-23T12:15:00.000Z');
    const lastLoginAt = new Date('2026-11-23T12:00:00.000Z');
    const controller = new AuthController(
      {
        execute: async () => ({
          accessToken: 'secret-jwt',
          accessTokenExpiresAt: expiresAt,
          refreshToken: 'secret-refresh',
          sessionId: 'sess-1',
          user: {
            id: 'usr-1',
            email: 'hr@rms.test',
            name: 'HR Manager',
            status: 'ACTIVE',
            lastLoginAt,
          },
        }),
      } as unknown as LoginUseCase,
      {} as RefreshSessionTokenUseCase,
      {} as LogoutCurrentSessionUseCase,
      {} as LogoutAllOwnSessionsUseCase,
      new AuthCookieHelper(false),
    );

    const { res, setCalls, headers } = createMockResponse();
    const response = await controller.login(
      { email: 'hr@rms.test', password: 'Password!123' },
      meta,
      res,
    );

    assert.strictEqual(setCalls.length, 2);
    assert.strictEqual(headers.get('cache-control'), 'no-store');
    assert.strictEqual(headers.get('pragma'), 'no-cache');
    assert.strictEqual('accessToken' in response.data, false);
    assert.strictEqual('refreshToken' in response.data, false);
    assert.deepStrictEqual(response.data, {
      user: {
        id: 'usr-1',
        email: 'hr@rms.test',
        name: 'HR Manager',
        status: 'ACTIVE',
        lastLoginAt,
      },
      sessionId: 'sess-1',
      accessTokenExpiresAt: expiresAt,
    });
  });

  it('refresh should read ONLY from req.cookies, rotate cookies without exposing tokens in JSON, and clear cookies on auth failures', async () => {
    const expiresAt = new Date('2026-11-23T12:30:00.000Z');
    let capturedRawToken = '';

    const okController = new AuthController(
      {} as LoginUseCase,
      {
        execute: async (cmd: { rawRefreshToken: string }) => {
          capturedRawToken = cmd.rawRefreshToken;
          return {
            accessToken: 'new-jwt',
            accessTokenExpiresAt: expiresAt,
            refreshToken: 'new-refresh',
            sessionId: 'sess-2',
          };
        },
      } as unknown as RefreshSessionTokenUseCase,
      {} as LogoutCurrentSessionUseCase,
      {} as LogoutAllOwnSessionsUseCase,
      new AuthCookieHelper(false),
    );

    // Missing cookie (even if body/Authorization header present) -> clears cookies & throws InvalidCredentialsException
    const missingRes = createMockResponse();
    await assert.rejects(
      () =>
        okController.refresh(
          {
            cookies: {},
            headers: { authorization: 'Bearer ignored-token' },
            body: { refreshToken: 'ignored-body-token' },
          } as unknown as AuthenticatedRequest,
          meta,
          missingRes.res,
        ),
      InvalidCredentialsException,
    );
    assert.strictEqual(missingRes.clearCalls.length, 2);

    // Valid cookie -> rotates cookies and returns only sessionId & accessTokenExpiresAt
    const successRes = createMockResponse();
    const refreshed = await okController.refresh(
      {
        cookies: { [REFRESH_TOKEN_COOKIE_NAME]: 'cookie-refresh-token' },
      } as unknown as AuthenticatedRequest,
      meta,
      successRes.res,
    );
    assert.strictEqual(capturedRawToken, 'cookie-refresh-token');
    assert.strictEqual(successRes.setCalls.length, 2);
    assert.strictEqual('accessToken' in refreshed.data, false);
    assert.strictEqual('refreshToken' in refreshed.data, false);
    assert.deepStrictEqual(refreshed.data, {
      sessionId: 'sess-2',
      accessTokenExpiresAt: expiresAt,
    });

    // Auth/session failures -> clear both cookies before rethrowing
    const failureCases: Error[] = [
      new TokenReuseDetectedException(),
      new SessionRevokedException('USER_LOGOUT'),
      new SessionExpiredException('SLIDING'),
      new InvalidCredentialsException(),
      new UserSuspendedException(),
    ];

    for (const failure of failureCases) {
      const failController = new AuthController(
        {} as LoginUseCase,
        {
          execute: async () => {
            throw failure;
          },
        } as unknown as RefreshSessionTokenUseCase,
        {} as LogoutCurrentSessionUseCase,
        {} as LogoutAllOwnSessionsUseCase,
        new AuthCookieHelper(false),
      );
      const failMock = createMockResponse();
      await assert.rejects(
        () =>
          failController.refresh(
            {
              cookies: { [REFRESH_TOKEN_COOKIE_NAME]: 'bad-or-reused-token' },
            } as unknown as AuthenticatedRequest,
            meta,
            failMock.res,
          ),
        (err) => err === failure,
      );
      assert.strictEqual(failMock.clearCalls.length, 2);
    }
  });

  it('logout and logout-all should clear cookies after success, while AdminRevoke never clears admin cookies', async () => {
    const authController = new AuthController(
      {} as LoginUseCase,
      {} as RefreshSessionTokenUseCase,
      { execute: async () => undefined } as unknown as LogoutCurrentSessionUseCase,
      { execute: async () => ({ revokedCount: 3 }) } as unknown as LogoutAllOwnSessionsUseCase,
      new AuthCookieHelper(false),
    );

    const logoutRes = createMockResponse();
    const logoutOutput = await authController.logout(actor, meta, logoutRes.res);
    assert.strictEqual(logoutRes.clearCalls.length, 2);
    assert.deepStrictEqual(logoutOutput.data, { loggedOut: true });

    const logoutAllRes = createMockResponse();
    const logoutAllOutput = await authController.logoutAll(actor, meta, logoutAllRes.res);
    assert.strictEqual(logoutAllRes.clearCalls.length, 2);
    assert.deepStrictEqual(logoutAllOutput.data, { revokedCount: 3 });

    // AdminRevokeUserSessions via UserSessionsController never touches admin cookies
    let capturedAdminCmd: Record<string, unknown> | null = null;
    const userSessionsController = new UserSessionsController({
      execute: async (cmd: Record<string, unknown>) => {
        capturedAdminCmd = cmd;
        return { revokedCount: 2 };
      },
    } as unknown as AdminRevokeUserSessionsUseCase);

    const targetId = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
    const revokeOutput = await userSessionsController.revokeUserSessions(
      targetId,
      { reason: 'Security incident' },
      actor,
      meta,
    );
    assert.deepStrictEqual(capturedAdminCmd, {
      actor,
      targetUserId: targetId,
      reason: 'Security incident',
      ipAddress: '127.0.0.1',
      userAgent: 'UnitTest/1.0',
    });
    assert.deepStrictEqual(revokeOutput.data, {
      targetUserId: targetId,
      revokedCount: 2,
    });
  });
});

describe('Stage 3C.2-F.2 — AuthNoStoreMiddleware Unit & HTTP Pipeline Tests', () => {
  it('should set Cache-Control: no-store and Pragma: no-cache and invoke next()', () => {
    const middleware = new AuthNoStoreMiddleware();
    const { res, headers } = createMockResponse();
    let nextCalled = false;

    middleware.use({} as Request, res, () => {
      nextCalled = true;
    });

    assert.strictEqual(nextCalled, true);
    assert.strictEqual(headers.get('cache-control'), 'no-store');
    assert.strictEqual(headers.get('pragma'), 'no-cache');
  });

  it('should apply no-store headers on controller success (200), auth guard failure (401), CSRF guard failure (403), and Zod pipe failure (400)', async () => {
    const { privateKey, publicKey } = generateKeyPairSync('rsa', {
      modulusLength: 2048,
      publicKeyEncoding: { type: 'spki', format: 'pem' },
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    });

    const prevEnv: Record<string, string | undefined> = {};
    for (const k of [
      'JWT_PRIVATE_KEY',
      'JWT_PUBLIC_KEY',
      'JWT_KEY_ID',
      'JWT_ISSUER',
      'JWT_AUDIENCE',
      'CORS_ORIGIN',
    ]) {
      prevEnv[k] = process.env[k];
    }
    process.env.JWT_PRIVATE_KEY = privateKey;
    process.env.JWT_PUBLIC_KEY = publicKey;
    process.env.JWT_KEY_ID = 'f2-nostore-kid';
    process.env.JWT_ISSUER = 'rms-api';
    process.env.JWT_AUDIENCE = 'rms-web';
    process.env.CORS_ORIGIN = 'http://localhost:3000';

    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(PrismaService)
      .useValue({
        ping: async () => true,
        $connect: async () => undefined,
        $disconnect: async () => undefined,
      })
      .overrideProvider(LoginUseCase)
      .useValue({
        execute: async () => ({
          accessToken: 'jwt-ok',
          accessTokenExpiresAt: new Date('2026-11-23T13:00:00.000Z'),
          refreshToken: 'refresh-ok',
          sessionId: 'sess-ok',
          user: {
            id: 'usr-1',
            email: 'hr@rms.test',
            name: 'HR',
            status: 'ACTIVE',
            lastLoginAt: new Date('2026-11-23T12:45:00.000Z'),
          },
        }),
      })
      .compile();

    const app = moduleRef.createNestApplication<NestExpressApplication>();
    configureHttpApp(app, 'http://localhost:3000');
    await app.init();
    await app.listen(0, '127.0.0.1');

    try {
      const address = app.getHttpServer().address() as { port: number };
      const baseUrl = `http://127.0.0.1:${address.port}/api/v1`;

      // 1. Controller success (200)
      const loginOk = await fetch(`${baseUrl}/auth/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email: 'hr@rms.test', password: 'Password!123' }),
      });
      assert.strictEqual(loginOk.status, 200);
      assert.strictEqual(loginOk.headers.get('cache-control'), 'no-store');
      assert.strictEqual(loginOk.headers.get('pragma'), 'no-cache');

      // 2. Zod validation pipe rejection (400) — runs before controller
      const loginInvalid = await fetch(`${baseUrl}/auth/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email: '', password: '', extra: true }),
      });
      assert.strictEqual(loginInvalid.status, 400);
      assert.strictEqual(loginInvalid.headers.get('cache-control'), 'no-store');
      assert.strictEqual(loginInvalid.headers.get('pragma'), 'no-cache');

      // 3. Authentication guard rejection (401) — runs before controller
      const logoutUnauth = await fetch(`${baseUrl}/auth/logout`, {
        method: 'POST',
      });
      assert.strictEqual(logoutUnauth.status, 401);
      assert.strictEqual(logoutUnauth.headers.get('cache-control'), 'no-store');
      assert.strictEqual(logoutUnauth.headers.get('pragma'), 'no-cache');

      const logoutAllUnauth = await fetch(`${baseUrl}/auth/logout-all`, {
        method: 'POST',
      });
      assert.strictEqual(logoutAllUnauth.status, 401);
      assert.strictEqual(logoutAllUnauth.headers.get('cache-control'), 'no-store');
      assert.strictEqual(logoutAllUnauth.headers.get('pragma'), 'no-cache');

      // 4. CSRF guard rejection (403) — runs before controller
      const refreshNoCsrf = await fetch(`${baseUrl}/auth/refresh`, {
        method: 'POST',
        headers: { cookie: `${REFRESH_TOKEN_COOKIE_NAME}=some-token` },
      });
      assert.strictEqual(refreshNoCsrf.status, 403);
      assert.strictEqual(refreshNoCsrf.headers.get('cache-control'), 'no-store');
      assert.strictEqual(refreshNoCsrf.headers.get('pragma'), 'no-cache');

      // 5. Non-auth route (GET /health/liveness) is NOT affected by AuthNoStoreMiddleware
      const healthRes = await fetch(`${baseUrl}/health/liveness`);
      assert.strictEqual(healthRes.status, 200);
      assert.strictEqual(healthRes.headers.get('cache-control'), null);
      assert.strictEqual(healthRes.headers.get('pragma'), null);
    } finally {
      await app.close();
      for (const [k, v] of Object.entries(prevEnv)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
  });
});
