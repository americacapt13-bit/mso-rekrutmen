import 'reflect-metadata';
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert';
import { createHash, generateKeyPairSync, randomUUID } from 'node:crypto';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { UserStatus } from '@prisma/client';
import type { ApiErrorResponse } from '@repo/shared-types';
import { AppModule } from '../../src/app.module';
import {
  ACCESS_TOKEN_COOKIE_NAME,
  CSRF_REQUESTED_WITH_VALUE,
  REFRESH_TOKEN_COOKIE_NAME,
} from '../../src/common/http';
import { configureHttpApp } from '../../src/common/http/configure-http-app';
import { PrismaService } from '../../src/infrastructure/database';
import {
  PASSWORD_HASHER_PORT,
  TOKEN_SERVICE_PORT,
} from '../../src/infrastructure/di/port.tokens';
import type {
  Argon2PasswordHasher,
  Rs256TokenService,
} from '../../src/infrastructure/services';
import {
  ACCESS_TOKEN_COOKIE_PATH,
  REFRESH_TOKEN_COOKIE_PATH,
} from '../../src/modules/identity-access/presentation';
import {
  FixtureTracker,
  verifyTargetDatabase,
} from '../integration/postgres-test-harness';

interface ParsedSetCookie {
  readonly name: string;
  readonly value: string;
  readonly raw: string;
  readonly httpOnly: boolean;
  readonly secure: boolean;
  readonly sameSite: string | null;
  readonly path: string | null;
  readonly domain: string | null;
  readonly maxAge: number | null;
  readonly expires: string | null;
}

function parseSetCookies(res: globalThis.Response): Map<string, ParsedSetCookie> {
  const map = new Map<string, ParsedSetCookie>();
  const rawList = res.headers.getSetCookie();
  for (const raw of rawList) {
    const parts = raw.split(';').map((p) => p.trim());
    const [nameValue, ...attrs] = parts;
    const eqIdx = nameValue.indexOf('=');
    if (eqIdx <= 0) continue;
    const name = nameValue.slice(0, eqIdx).trim();
    const value = nameValue.slice(eqIdx + 1).trim();

    let httpOnly = false;
    let secure = false;
    let sameSite: string | null = null;
    let path: string | null = null;
    let domain: string | null = null;
    let maxAge: number | null = null;
    let expires: string | null = null;

    for (const attr of attrs) {
      const lower = attr.toLowerCase();
      if (lower === 'httponly') {
        httpOnly = true;
      } else if (lower === 'secure') {
        secure = true;
      } else if (lower.startsWith('samesite=')) {
        sameSite = attr.slice('samesite='.length).trim();
      } else if (lower.startsWith('path=')) {
        path = attr.slice('path='.length).trim();
      } else if (lower.startsWith('domain=')) {
        domain = attr.slice('domain='.length).trim();
      } else if (lower.startsWith('max-age=')) {
        maxAge = Number.parseInt(attr.slice('max-age='.length).trim(), 10);
      } else if (lower.startsWith('expires=')) {
        expires = attr.slice('expires='.length).trim();
      }
    }

    map.set(name, {
      name,
      value,
      raw,
      httpOnly,
      secure,
      sameSite,
      path,
      domain,
      maxAge,
      expires,
    });
  }
  return map;
}

function assertClearedCookie(
  cookie: ParsedSetCookie | undefined,
  expectedPath: string,
): void {
  assert.ok(cookie, `Expected cleared Set-Cookie header for path ${expectedPath}`);
  assert.strictEqual(cookie.value, '');
  assert.strictEqual(cookie.httpOnly, true);
  assert.strictEqual(cookie.sameSite?.toLowerCase(), 'lax');
  assert.strictEqual(cookie.path, expectedPath);
  assert.strictEqual(cookie.domain, null);
  assert.strictEqual(cookie.secure, false);
  const isExpired =
    cookie.maxAge === 0 ||
    (cookie.expires !== null && new Date(cookie.expires).getTime() <= 0);
  assert.strictEqual(isExpired, true, `Cookie ${cookie.name} must be expired/cleared`);
}

function sha256(raw: string): string {
  return createHash('sha256').update(raw, 'utf8').digest('hex');
}

describe('Stage 3C.2-F.3 — PostgreSQL-Backed HTTP Authentication E2E (Real AppModule + Native fetch)', () => {
  const allowedOrigin = 'http://localhost:3000';
  const testRunUa = `RMS-E2E-F3-${randomUUID().slice(0, 8)}`;
  const tracker = new FixtureTracker();

  let app: NestExpressApplication;
  let baseUrl: string;
  let prisma: PrismaService;
  let passwordHasher: Argon2PasswordHasher;
  let tokenService: Rs256TokenService;
  let sharedPasswordHash: string;

  const prevEnv: Record<string, string | undefined> = {};

  function csrfHeaders(): Record<string, string> {
    return {
      origin: allowedOrigin,
      'x-requested-with': CSRF_REQUESTED_WITH_VALUE,
      'user-agent': testRunUa,
    };
  }

  async function createAuthUser(opts?: {
    status?: UserStatus;
    roleSlug?: string;
  }): Promise<{ id: string; email: string; password: string }> {
    const password = 'E2eValidPassword!2026';
    const user = await tracker.createTestUser(prisma, {
      status: opts?.status ?? UserStatus.ACTIVE,
      emailPrefix: 'e2e-auth',
    });

    await prisma.user.update({
      where: { id: user.id },
      data: { passwordHash: sharedPasswordHash },
    });

    if (opts?.roleSlug) {
      const existingRole = await prisma.role.findUnique({
        where: { slug: opts.roleSlug },
      });
      assert.ok(
        existingRole,
        `Required seeded role "${opts.roleSlug}" must exist in mso_recruitment.`,
      );
      await prisma.userRole.create({
        data: {
          userId: user.id,
          roleId: existingRole.id,
        },
      });
    }

    return { id: user.id, email: user.email, password };
  }

  async function loginViaHttp(email: string, password: string) {
    const res = await fetch(`${baseUrl}/auth/login`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'user-agent': testRunUa,
      },
      body: JSON.stringify({ email, password }),
    });
    const cookies = parseSetCookies(res);
    const body = (await res.json()) as Record<string, unknown>;
    return { res, cookies, body };
  }

  before(async () => {
    // Strict fail-closed NODE_ENV check BEFORE touching database (no default fallback)
    assert.strictEqual(
      process.env.NODE_ENV,
      'development',
      `Refusing to run PostgreSQL E2E unless NODE_ENV is explicitly "development" (received: "${String(process.env.NODE_ENV)}").`,
    );

    const { privateKey, publicKey } = generateKeyPairSync('rsa', {
      modulusLength: 2048,
      publicKeyEncoding: { type: 'spki', format: 'pem' },
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    });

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
    process.env.JWT_KEY_ID = 'f3-pg-e2e-kid';
    process.env.JWT_ISSUER = 'rms-api';
    process.env.JWT_AUDIENCE = 'rms-web';
    process.env.CORS_ORIGIN = allowedOrigin;

    // Real AppModule — ZERO repository or use-case overrides
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleRef.createNestApplication<NestExpressApplication>();
    configureHttpApp(app, allowedOrigin);
    await app.init();

    prisma = moduleRef.get(PrismaService);
    passwordHasher = moduleRef.get(PASSWORD_HASHER_PORT);
    tokenService = moduleRef.get(TOKEN_SERVICE_PORT);

    // Fail-closed PostgreSQL target database verification BEFORE creating any fixture
    await verifyTargetDatabase(prisma);

    // Pre-compute Argon2id hash once for test fixtures
    sharedPasswordHash = await passwordHasher.hash('E2eValidPassword!2026');

    await app.listen(0, '127.0.0.1');
    const address = app.getHttpServer().address() as { port: number };
    baseUrl = `http://127.0.0.1:${address.port}/api/v1`;
  });

  after(async () => {
    try {
      if (prisma) {
        const userIds = Array.from(tracker.userIds);
        const roleIds = Array.from(tracker.roleIds);
        const permissionIds = Array.from(tracker.permissionIds);
        const auditActorIds = Array.from(tracker.auditActorIds);
        const auditResourceIds = Array.from(tracker.auditResourceIds);
        const securityUserIds = Array.from(tracker.securityUserIds);

        if (userIds.length > 0) {
          await prisma.userSession.deleteMany({
            where: { userId: { in: userIds } },
          });
        }
        // Clean up null-userId AUTH_LOGIN_FAILED rows created strictly by this test run's unique User-Agent
        await prisma.securityEventLog.deleteMany({
          where: {
            userId: null,
            userAgent: testRunUa,
          },
        });
        await tracker.cleanup(prisma);

        // Post-cleanup verification: assert ZERO leftover fixtures across all tracked tables
        if (userIds.length > 0) {
          assert.strictEqual(
            await prisma.user.count({ where: { id: { in: userIds } } }),
            0,
            'Expected zero leftover test users',
          );
          assert.strictEqual(
            await prisma.userSession.count({
              where: { userId: { in: userIds } },
            }),
            0,
            'Expected zero leftover test user_sessions',
          );
        }
        if (roleIds.length > 0) {
          assert.strictEqual(
            await prisma.role.count({ where: { id: { in: roleIds } } }),
            0,
            'Expected zero leftover test roles',
          );
        }
        if (permissionIds.length > 0) {
          assert.strictEqual(
            await prisma.permission.count({
              where: { id: { in: permissionIds } },
            }),
            0,
            'Expected zero leftover test permissions',
          );
        }
        if (userIds.length > 0 || roleIds.length > 0) {
          assert.strictEqual(
            await prisma.userRole.count({
              where: {
                OR: [
                  ...(userIds.length > 0 ? [{ userId: { in: userIds } }] : []),
                  ...(roleIds.length > 0 ? [{ roleId: { in: roleIds } }] : []),
                ],
              },
            }),
            0,
            'Expected zero leftover test user_roles',
          );
        }
        if (roleIds.length > 0 || permissionIds.length > 0) {
          assert.strictEqual(
            await prisma.rolePermission.count({
              where: {
                OR: [
                  ...(roleIds.length > 0 ? [{ roleId: { in: roleIds } }] : []),
                  ...(permissionIds.length > 0
                    ? [{ permissionId: { in: permissionIds } }]
                    : []),
                ],
              },
            }),
            0,
            'Expected zero leftover test role_permissions',
          );
        }
        if (auditActorIds.length > 0 || auditResourceIds.length > 0) {
          assert.strictEqual(
            await prisma.businessAuditLog.count({
              where: {
                OR: [
                  ...(auditActorIds.length > 0
                    ? [{ actorId: { in: auditActorIds } }]
                    : []),
                  ...(auditResourceIds.length > 0
                    ? [{ resourceId: { in: auditResourceIds } }]
                    : []),
                ],
              },
            }),
            0,
            'Expected zero leftover test business_audit_logs',
          );
        }
        if (securityUserIds.length > 0) {
          assert.strictEqual(
            await prisma.securityEventLog.count({
              where: { userId: { in: securityUserIds } },
            }),
            0,
            'Expected zero leftover test security_event_logs (tracked users)',
          );
        }
        assert.strictEqual(
          await prisma.securityEventLog.count({
            where: { userId: null, userAgent: testRunUa },
          }),
          0,
          'Expected zero leftover test security_event_logs (null userId)',
        );
      }
    } finally {
      if (app) {
        await app.close();
      }
      for (const [k, v] of Object.entries(prevEnv)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
  });

  it('E2E-01 & E2E-13: Login succeeds, sets HttpOnly cookies with exact flags/paths, no tokens in JSON, no-store headers, and persists PostgreSQL session + lastLoginAt + AUTH_LOGIN_SUCCESS', async () => {
    const user = await createAuthUser();
    const { res, cookies, body } = await loginViaHttp(user.email, user.password);

    assert.strictEqual(res.status, 200);
    assert.strictEqual(res.headers.get('cache-control'), 'no-store');
    assert.strictEqual(res.headers.get('pragma'), 'no-cache');

    const data = body.data as Record<string, unknown>;
    assert.strictEqual('accessToken' in data, false);
    assert.strictEqual('refreshToken' in data, false);
    assert.ok(typeof data.sessionId === 'string');

    const accessCookie = cookies.get(ACCESS_TOKEN_COOKIE_NAME);
    const refreshCookie = cookies.get(REFRESH_TOKEN_COOKIE_NAME);
    assert.ok(accessCookie && accessCookie.value.length > 20);
    assert.ok(refreshCookie && refreshCookie.value.length === 64);

    // Verify exact cookie flags (E2E-13)
    assert.strictEqual(accessCookie.httpOnly, true);
    assert.strictEqual(accessCookie.sameSite?.toLowerCase(), 'lax');
    assert.strictEqual(accessCookie.path, ACCESS_TOKEN_COOKIE_PATH);
    assert.strictEqual(accessCookie.domain, null);
    assert.strictEqual(accessCookie.secure, false);

    assert.strictEqual(refreshCookie.httpOnly, true);
    assert.strictEqual(refreshCookie.sameSite?.toLowerCase(), 'lax');
    assert.strictEqual(refreshCookie.path, REFRESH_TOKEN_COOKIE_PATH);
    assert.strictEqual(refreshCookie.domain, null);
    assert.strictEqual(refreshCookie.secure, false);

    // Verify PostgreSQL state
    const dbSession = await prisma.userSession.findUnique({
      where: { id: data.sessionId as string },
    });
    assert.ok(dbSession);
    assert.strictEqual(dbSession.userId, user.id);
    assert.strictEqual(dbSession.revokedAt, null);
    assert.strictEqual(dbSession.refreshTokenHash, sha256(refreshCookie.value));
    assert.notStrictEqual(dbSession.refreshTokenHash, refreshCookie.value);

    const dbUser = await prisma.user.findUnique({ where: { id: user.id } });
    assert.ok(dbUser?.lastLoginAt instanceof Date);

    const secEvents = await prisma.securityEventLog.findMany({
      where: { userId: user.id, eventType: 'AUTH_LOGIN_SUCCESS' },
    });
    assert.strictEqual(secEvents.length, 1);
  });

  it('E2E-02 & E2E-03: Login failure (wrong password, unknown email, malformed email) and inactive users (SUSPENDED, DEACTIVATED) return generic 401 INVALID_CREDENTIALS with zero sessions created', async () => {
    const activeUser = await createAuthUser({ status: UserStatus.ACTIVE });
    const suspendedUser = await createAuthUser({ status: UserStatus.SUSPENDED });
    const deactivatedUser = await createAuthUser({
      status: UserStatus.DEACTIVATED,
    });

    const cases = [
      { email: activeUser.email, password: 'WrongPassword!999' },
      { email: `unknown-${randomUUID()}@rms.test`, password: 'AnyPassword!123' },
      { email: 'not-an-email-format', password: 'AnyPassword!123' },
      { email: suspendedUser.email, password: suspendedUser.password },
      { email: deactivatedUser.email, password: deactivatedUser.password },
    ];

    for (const c of cases) {
      const { res, body } = await loginViaHttp(c.email, c.password);
      assert.strictEqual(res.status, 401);
      assert.strictEqual(res.headers.get('cache-control'), 'no-store');
      assert.strictEqual(res.headers.get('pragma'), 'no-cache');
      const err = body as unknown as ApiErrorResponse;
      assert.strictEqual(err.error, 'INVALID_CREDENTIALS');
    }

    const sessionsCount = await prisma.userSession.count({
      where: {
        userId: { in: [activeUser.id, suspendedUser.id, deactivatedUser.id] },
      },
    });
    assert.strictEqual(sessionsCount, 0);
  });

  it('E2E-04 & E2E-05: Refresh rotates session atomically (preserving family & absoluteExpiresAt) and replay of ROTATED token commits family revocation + CRITICAL event before returning 401 + clearing cookies', async () => {
    const user = await createAuthUser();
    const login = await loginViaHttp(user.email, user.password);
    assert.strictEqual(login.res.status, 200);

    const s1Id = (login.body.data as { sessionId: string }).sessionId;
    const s1Refresh = login.cookies.get(REFRESH_TOKEN_COOKIE_NAME)!.value;
    const dbS1Before = await prisma.userSession.findUnique({ where: { id: s1Id } });
    assert.ok(dbS1Before);

    // E2E-04: Valid refresh
    const refreshRes = await fetch(`${baseUrl}/auth/refresh`, {
      method: 'POST',
      headers: {
        ...csrfHeaders(),
        cookie: `${REFRESH_TOKEN_COOKIE_NAME}=${s1Refresh}`,
      },
    });
    assert.strictEqual(refreshRes.status, 200);
    assert.strictEqual(refreshRes.headers.get('cache-control'), 'no-store');
    assert.strictEqual(refreshRes.headers.get('pragma'), 'no-cache');

    const refreshCookies = parseSetCookies(refreshRes);
    const refreshBody = (await refreshRes.json()) as {
      data: Record<string, unknown>;
    };
    assert.strictEqual('accessToken' in refreshBody.data, false);
    assert.strictEqual('refreshToken' in refreshBody.data, false);

    const s2Id = refreshBody.data.sessionId as string;
    const s2Refresh = refreshCookies.get(REFRESH_TOKEN_COOKIE_NAME)!.value;
    assert.notStrictEqual(s2Id, s1Id);
    assert.notStrictEqual(s2Refresh, s1Refresh);

    const dbS1After = await prisma.userSession.findUnique({ where: { id: s1Id } });
    const dbS2 = await prisma.userSession.findUnique({ where: { id: s2Id } });
    assert.strictEqual(dbS1After?.revokeReason, 'ROTATED');
    assert.ok(dbS1After?.revokedAt instanceof Date);
    assert.ok(dbS2);
    assert.strictEqual(dbS2.revokedAt, null);
    assert.strictEqual(dbS2.tokenFamilyId, dbS1Before.tokenFamilyId);
    assert.strictEqual(
      dbS2.absoluteExpiresAt.getTime(),
      dbS1Before.absoluteExpiresAt.getTime(),
    );

    // E2E-05: Replay old ROTATED refresh token
    const replayRes = await fetch(`${baseUrl}/auth/refresh`, {
      method: 'POST',
      headers: {
        ...csrfHeaders(),
        cookie: `${REFRESH_TOKEN_COOKIE_NAME}=${s1Refresh}`,
      },
    });
    assert.strictEqual(replayRes.status, 401);
    const replayBody = (await replayRes.json()) as ApiErrorResponse;
    assert.strictEqual(replayBody.error, 'TOKEN_REUSE_DETECTED');

    // Verify both cookies cleared with exact matching paths
    const replayCleared = parseSetCookies(replayRes);
    assertClearedCookie(
      replayCleared.get(ACCESS_TOKEN_COOKIE_NAME),
      ACCESS_TOKEN_COOKIE_PATH,
    );
    assertClearedCookie(
      replayCleared.get(REFRESH_TOKEN_COOKIE_NAME),
      REFRESH_TOKEN_COOKIE_PATH,
    );

    // Verify PostgreSQL committed family revocation & CRITICAL security event despite 401 error
    const dbS2AfterReplay = await prisma.userSession.findUnique({
      where: { id: s2Id },
    });
    assert.strictEqual(dbS2AfterReplay?.revokeReason, 'REUSE_DETECTED');
    assert.ok(dbS2AfterReplay?.revokedAt instanceof Date);

    const criticalEvents = await prisma.securityEventLog.findMany({
      where: {
        userId: user.id,
        eventType: 'TOKEN_REUSE_DETECTED',
        severity: 'CRITICAL',
      },
    });
    assert.strictEqual(criticalEvents.length, 1);
  });

  it('E2E-06 & E2E-09: Logout revokes ONLY current session, clears cookies, keeps second session active, and subsequent request with revoked session returns 401 SESSION_REVOKED', async () => {
    const user = await createAuthUser();
    const login1 = await loginViaHttp(user.email, user.password);
    const login2 = await loginViaHttp(user.email, user.password);

    const s1Id = (login1.body.data as { sessionId: string }).sessionId;
    const s2Id = (login2.body.data as { sessionId: string }).sessionId;
    const s1Access = login1.cookies.get(ACCESS_TOKEN_COOKIE_NAME)!.value;

    const logoutRes = await fetch(`${baseUrl}/auth/logout`, {
      method: 'POST',
      headers: {
        ...csrfHeaders(),
        cookie: `${ACCESS_TOKEN_COOKIE_NAME}=${s1Access}`,
      },
    });
    assert.strictEqual(logoutRes.status, 200);
    assert.strictEqual(logoutRes.headers.get('cache-control'), 'no-store');

    const cleared = parseSetCookies(logoutRes);
    assertClearedCookie(cleared.get(ACCESS_TOKEN_COOKIE_NAME), ACCESS_TOKEN_COOKIE_PATH);
    assertClearedCookie(cleared.get(REFRESH_TOKEN_COOKIE_NAME), REFRESH_TOKEN_COOKIE_PATH);

    const dbS1 = await prisma.userSession.findUnique({ where: { id: s1Id } });
    const dbS2 = await prisma.userSession.findUnique({ where: { id: s2Id } });
    assert.strictEqual(dbS1?.revokeReason, 'USER_LOGOUT');
    assert.strictEqual(dbS2?.revokedAt, null);

    // E2E-09: Reusing s1's cryptographically valid JWT must immediately fail with 401 SESSION_REVOKED
    const revokedReq = await fetch(`${baseUrl}/auth/logout`, {
      method: 'POST',
      headers: {
        ...csrfHeaders(),
        cookie: `${ACCESS_TOKEN_COOKIE_NAME}=${s1Access}`,
      },
    });
    assert.strictEqual(revokedReq.status, 401);
    assert.strictEqual(
      ((await revokedReq.json()) as ApiErrorResponse).error,
      'SESSION_REVOKED',
    );
  });

  it('E2E-07: Logout-all revokes all active sessions of caller without affecting other users', async () => {
    const userA = await createAuthUser();
    const userB = await createAuthUser();

    const a1 = await loginViaHttp(userA.email, userA.password);
    await loginViaHttp(userA.email, userA.password);
    const b1 = await loginViaHttp(userB.email, userB.password);

    const a1Access = a1.cookies.get(ACCESS_TOKEN_COOKIE_NAME)!.value;
    const b1Id = (b1.body.data as { sessionId: string }).sessionId;

    const logoutAllRes = await fetch(`${baseUrl}/auth/logout-all`, {
      method: 'POST',
      headers: {
        ...csrfHeaders(),
        cookie: `${ACCESS_TOKEN_COOKIE_NAME}=${a1Access}`,
      },
    });
    assert.strictEqual(logoutAllRes.status, 200);
    const body = (await logoutAllRes.json()) as {
      data: { revokedCount: number };
    };
    assert.strictEqual(body.data.revokedCount, 2);

    const cleared = parseSetCookies(logoutAllRes);
    assertClearedCookie(cleared.get(ACCESS_TOKEN_COOKIE_NAME), ACCESS_TOKEN_COOKIE_PATH);
    assertClearedCookie(cleared.get(REFRESH_TOKEN_COOKIE_NAME), REFRESH_TOKEN_COOKIE_PATH);

    const remainingActiveA = await prisma.userSession.count({
      where: { userId: userA.id, revokedAt: null },
    });
    assert.strictEqual(remainingActiveA, 0);

    const dbB1 = await prisma.userSession.findUnique({ where: { id: b1Id } });
    assert.strictEqual(dbB1?.revokedAt, null);
  });

  it('E2E-08 & E2E-12: Admin revoke revokes target sessions atomically with audit+security logs without clearing admin cookies, and enforces RBAC & Super Admin hierarchy', async () => {
    // Reuse existing `users.manage` permission if seeded, otherwise create an isolated tracked fixture permission
    let usersManagePerm = await prisma.permission.findUnique({
      where: { key: 'users.manage' },
    });
    if (!usersManagePerm) {
      const createdPerm = await tracker.createTestPermission(prisma, {
        resource: 'users',
        action: 'manage',
        key: 'users.manage',
      });
      usersManagePerm = await prisma.permission.findUnique({
        where: { id: createdPerm.id },
      });
    }
    assert.ok(usersManagePerm, 'users.manage permission must be available for E2E-08/12');

    // Create an isolated test role holding `users.manage` (never mutates any seeded role)
    const usersManagerRole = await tracker.createTestRole(prisma, {
      name: 'E2E Users Manager',
    });
    await prisma.rolePermission.create({
      data: {
        roleId: usersManagerRole.id,
        permissionId: usersManagePerm.id,
      },
    });

    const superAdmin = await createAuthUser({ roleSlug: 'super-admin' });
    await prisma.userRole.create({
      data: { userId: superAdmin.id, roleId: usersManagerRole.id },
    });

    const nonSuperAdminManager = await createAuthUser({ roleSlug: 'hr-manager' });
    await prisma.userRole.create({
      data: { userId: nonSuperAdminManager.id, roleId: usersManagerRole.id },
    });

    const recruiter = await createAuthUser({ roleSlug: 'recruiter' });
    const targetUser = await createAuthUser();

    const targetLogin = await loginViaHttp(targetUser.email, targetUser.password);
    const superLogin = await loginViaHttp(superAdmin.email, superAdmin.password);
    const hrLogin = await loginViaHttp(
      nonSuperAdminManager.email,
      nonSuperAdminManager.password,
    );
    const recruiterLogin = await loginViaHttp(recruiter.email, recruiter.password);

    const superAccess = superLogin.cookies.get(ACCESS_TOKEN_COOKIE_NAME)!.value;
    const hrAccess = hrLogin.cookies.get(ACCESS_TOKEN_COOKIE_NAME)!.value;
    const recruiterAccess = recruiterLogin.cookies.get(ACCESS_TOKEN_COOKIE_NAME)!.value;
    const targetSessionId = (targetLogin.body.data as { sessionId: string }).sessionId;

    // E2E-12 (1): Recruiter (lacks users.manage / users.deactivate) -> 403 PERMISSION_DENIED
    const forbiddenNoPerm = await fetch(
      `${baseUrl}/users/${targetUser.id}/sessions/revoke`,
      {
        method: 'POST',
        headers: {
          ...csrfHeaders(),
          'content-type': 'application/json',
          cookie: `${ACCESS_TOKEN_COOKIE_NAME}=${recruiterAccess}`,
        },
        body: JSON.stringify({ reason: 'Unauthorized attempt' }),
      },
    );
    assert.strictEqual(forbiddenNoPerm.status, 403);
    assert.strictEqual(
      ((await forbiddenNoPerm.json()) as ApiErrorResponse).error,
      'PERMISSION_DENIED',
    );

    // E2E-12 (2): Non-Super-Admin (hr-manager) revoking Super Admin -> 403 PERMISSION_DENIED
    const forbiddenHierarchy = await fetch(
      `${baseUrl}/users/${superAdmin.id}/sessions/revoke`,
      {
        method: 'POST',
        headers: {
          ...csrfHeaders(),
          'content-type': 'application/json',
          cookie: `${ACCESS_TOKEN_COOKIE_NAME}=${hrAccess}`,
        },
        body: JSON.stringify({ reason: 'Hierarchy test' }),
      },
    );
    assert.strictEqual(forbiddenHierarchy.status, 403);
    assert.strictEqual(
      ((await forbiddenHierarchy.json()) as ApiErrorResponse).error,
      'PERMISSION_DENIED',
    );

    // Super Admin session must remain untouched
    const superActiveCount = await prisma.userSession.count({
      where: { userId: superAdmin.id, revokedAt: null },
    });
    assert.strictEqual(superActiveCount, 1);

    // E2E-08: Super Admin revokes targetUser -> 200, ADMIN_REVOCATION, audit + security logs, admin cookies untouched
    const revokeRes = await fetch(
      `${baseUrl}/users/${targetUser.id}/sessions/revoke`,
      {
        method: 'POST',
        headers: {
          ...csrfHeaders(),
          'content-type': 'application/json',
          cookie: `${ACCESS_TOKEN_COOKIE_NAME}=${superAccess}`,
        },
        body: JSON.stringify({ reason: 'E2E security test' }),
      },
    );
    assert.strictEqual(revokeRes.status, 200);
    const revokeBody = (await revokeRes.json()) as {
      data: { targetUserId: string; revokedCount: number };
    };
    assert.deepStrictEqual(revokeBody.data, {
      targetUserId: targetUser.id,
      revokedCount: 1,
    });

    // Admin cookies must NOT be cleared
    assert.strictEqual(revokeRes.headers.getSetCookie().length, 0);

    const dbTargetSession = await prisma.userSession.findUnique({
      where: { id: targetSessionId },
    });
    assert.strictEqual(dbTargetSession?.revokeReason, 'ADMIN_REVOCATION');

    const auditLogs = await prisma.businessAuditLog.findMany({
      where: {
        actorId: superAdmin.id,
        resourceId: targetUser.id,
        action: 'USER_SESSIONS_REVOKED_BY_ADMIN',
      },
    });
    assert.strictEqual(auditLogs.length, 1);

    const secLogs = await prisma.securityEventLog.findMany({
      where: {
        userId: targetUser.id,
        eventType: 'AUTH_SESSION_REVOKED_ALL',
        severity: 'WARN',
      },
    });
    assert.strictEqual(secLogs.length, 1);
  });

  it('E2E-10: Request with cryptographically valid JWT pointing to an expired PostgreSQL session returns 401 SESSION_EXPIRED', async () => {
    const user = await createAuthUser();
    const expiredSessionId = randomUUID();
    const now = new Date();
    const createdAt = new Date(now.getTime() - 20 * 24 * 60 * 60 * 1000);
    const expiredAt = new Date(now.getTime() - 1 * 24 * 60 * 60 * 1000);
    const absoluteExpiresAt = new Date(now.getTime() + 10 * 24 * 60 * 60 * 1000);

    await prisma.userSession.create({
      data: {
        id: expiredSessionId,
        userId: user.id,
        tokenFamilyId: randomUUID(),
        refreshTokenHash: sha256(`expired-raw-${expiredSessionId}`),
        expiresAt: expiredAt,
        absoluteExpiresAt,
        revokedAt: null,
        revokeReason: null,
        lastUsedAt: createdAt,
        createdAt,
      },
    });

    const { token: validJwtForExpiredSession } =
      await tokenService.generateAccessToken({
        sub: user.id,
        sid: expiredSessionId,
        token_use: 'access',
      });

    const res = await fetch(`${baseUrl}/auth/logout`, {
      method: 'POST',
      headers: {
        ...csrfHeaders(),
        cookie: `${ACCESS_TOKEN_COOKIE_NAME}=${validJwtForExpiredSession}`,
      },
    });
    assert.strictEqual(res.status, 401);
    assert.strictEqual(
      ((await res.json()) as ApiErrorResponse).error,
      'SESSION_EXPIRED',
    );
  });

  it('E2E-11: Refresh without Origin or without X-Requested-With returns 403 CSRF_VALIDATION_FAILED without mutating session in PostgreSQL', async () => {
    const user = await createAuthUser();
    const login = await loginViaHttp(user.email, user.password);
    const s1Id = (login.body.data as { sessionId: string }).sessionId;
    const s1Refresh = login.cookies.get(REFRESH_TOKEN_COOKIE_NAME)!.value;

    // Missing Origin
    const noOriginRes = await fetch(`${baseUrl}/auth/refresh`, {
      method: 'POST',
      headers: {
        'x-requested-with': CSRF_REQUESTED_WITH_VALUE,
        cookie: `${REFRESH_TOKEN_COOKIE_NAME}=${s1Refresh}`,
      },
    });
    assert.strictEqual(noOriginRes.status, 403);
    assert.strictEqual(noOriginRes.headers.get('cache-control'), 'no-store');
    assert.strictEqual(
      ((await noOriginRes.json()) as ApiErrorResponse).error,
      'CSRF_VALIDATION_FAILED',
    );

    // Missing X-Requested-With
    const noXrwRes = await fetch(`${baseUrl}/auth/refresh`, {
      method: 'POST',
      headers: {
        origin: allowedOrigin,
        cookie: `${REFRESH_TOKEN_COOKIE_NAME}=${s1Refresh}`,
      },
    });
    assert.strictEqual(noXrwRes.status, 403);
    assert.strictEqual(
      ((await noXrwRes.json()) as ApiErrorResponse).error,
      'CSRF_VALIDATION_FAILED',
    );

    // Session & family must remain untouched in PostgreSQL
    const dbSession = await prisma.userSession.findUnique({ where: { id: s1Id } });
    assert.strictEqual(dbSession?.revokedAt, null);
    assert.strictEqual(dbSession?.revokeReason, null);
    const totalSessions = await prisma.userSession.count({
      where: { userId: user.id },
    });
    assert.strictEqual(totalSessions, 1);
  });

  it('E2E-14: Concurrent refresh with identical token allows exactly ONE 200 and ONE 401 TOKEN_REUSE_DETECTED, ending with entire token family revoked in PostgreSQL', async () => {
    const user = await createAuthUser();
    const login = await loginViaHttp(user.email, user.password);
    const s1Id = (login.body.data as { sessionId: string }).sessionId;
    const s1Refresh = login.cookies.get(REFRESH_TOKEN_COOKIE_NAME)!.value;

    const sendRefresh = () =>
      fetch(`${baseUrl}/auth/refresh`, {
        method: 'POST',
        headers: {
          ...csrfHeaders(),
          cookie: `${REFRESH_TOKEN_COOKIE_NAME}=${s1Refresh}`,
        },
      });

    const [resA, resB] = await Promise.all([sendRefresh(), sendRefresh()]);
    const statuses = [resA.status, resB.status].sort((a, b) => a - b);
    assert.deepStrictEqual(statuses, [200, 401]);

    const failedRes = resA.status === 401 ? resA : resB;
    const failedBody = (await failedRes.json()) as ApiErrorResponse;
    assert.strictEqual(failedBody.error, 'TOKEN_REUSE_DETECTED');

    // Verify PostgreSQL state: S1 is ROTATED, child S2 is REUSE_DETECTED, 0 active sessions remain, CRITICAL logged
    const allSessions = await prisma.userSession.findMany({
      where: { userId: user.id },
    });
    assert.strictEqual(allSessions.length, 2);
    const s1 = allSessions.find((s) => s.id === s1Id);
    const s2 = allSessions.find((s) => s.id !== s1Id);
    assert.strictEqual(s1?.revokeReason, 'ROTATED');
    assert.strictEqual(s2?.revokeReason, 'REUSE_DETECTED');
    assert.strictEqual(
      allSessions.filter((s) => s.revokedAt === null).length,
      0,
    );

    const criticalEvents = await prisma.securityEventLog.findMany({
      where: {
        userId: user.id,
        eventType: 'TOKEN_REUSE_DETECTED',
        severity: 'CRITICAL',
      },
    });
    assert.strictEqual(criticalEvents.length, 1);
  });
});
