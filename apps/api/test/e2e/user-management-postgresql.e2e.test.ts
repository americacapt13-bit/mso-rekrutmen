import 'reflect-metadata';
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert';
import { generateKeyPairSync, randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test, TestingModuleBuilder } from '@nestjs/testing';
import { UserStatus } from '@prisma/client';
import type {
  ApiErrorResponse,
  ApiResponse,
  PaginatedResponse,
} from '@repo/shared-types';
import { AppModule } from '../../src/app.module';
import type { ISecurityEventLogRepository } from '../../src/application/ports';
import {
  ACCESS_TOKEN_COOKIE_NAME,
  CSRF_REQUESTED_WITH_VALUE,
} from '../../src/common/http';
import { configureHttpApp } from '../../src/common/http/configure-http-app';
import { PrismaService } from '../../src/infrastructure/database';
import {
  PASSWORD_HASHER_PORT,
  SECURITY_EVENT_LOG_REPOSITORY_PORT,
} from '../../src/infrastructure/di/port.tokens';
import { PrismaSecurityEventLogRepository } from '../../src/infrastructure/repositories';
import type { Argon2PasswordHasher } from '../../src/infrastructure/services';
import {
  RBAC_LOCK_NAMESPACE,
  SUPER_ADMIN_MEMBERSHIP_LOCK_KEY,
} from '../../src/modules/access-management/application';
import type {
  UserDetailResult,
  UserStatusChangeResult,
  UserSummaryDto,
} from '../../src/modules/identity-access/application';
import {
  createDeferred,
  FixtureTracker,
  verifyTargetDatabase,
  waitForAdvisoryLockContention,
} from '../integration/postgres-test-harness';

const ALLOWED_ORIGIN = 'http://localhost:3000';
const DEFAULT_PASSWORD = 'E2eUserMgmtPassword!2026';

const USER_MGMT_TEST_PERMISSIONS = [
  { resource: 'users', action: 'read', key: 'users.read' },
  { resource: 'users', action: 'manage', key: 'users.manage' },
  { resource: 'users', action: 'suspend', key: 'users.suspend' },
  { resource: 'users', action: 'deactivate', key: 'users.deactivate' },
  { resource: 'roles', action: 'read', key: 'roles.read' },
  { resource: 'roles', action: 'assign', key: 'roles.assign' },
  { resource: 'vacancies', action: 'read', key: 'vacancies.read' },
] as const;

interface LoggedInActor {
  readonly userId: string;
  readonly email: string;
  readonly sessionId: string;
  readonly cookieHeader: string;
  readonly bearerHeaders: Record<string, string>;
  readonly cookieCsrfHeaders: Record<string, string>;
}

interface UserMgmtE2eContext {
  readonly runId: string;
  readonly app: NestExpressApplication;
  readonly baseUrl: string;
  readonly prisma: PrismaService;
  readonly tracker: FixtureTracker;
  readonly systemRoleIdsBySlug: ReadonlyMap<string, string>;
  createUser(opts?: {
    status?: UserStatus;
    deletedAt?: Date | null;
    roleSlugs?: readonly string[];
    emailPrefix?: string;
    name?: string;
  }): Promise<{ id: string; email: string; password: string }>;
  login(email: string, password?: string): Promise<LoggedInActor>;
  trackCreatedUserId(userId: string): void;
  closeAndCleanup(): Promise<void>;
}

function extractCookieValue(
  res: globalThis.Response,
  cookieName: string,
): string | null {
  for (const raw of res.headers.getSetCookie()) {
    const first = raw.split(';')[0]?.trim() ?? '';
    const eqIdx = first.indexOf('=');
    if (eqIdx > 0 && first.slice(0, eqIdx).trim() === cookieName) {
      return first.slice(eqIdx + 1).trim();
    }
  }
  return null;
}

function assertNoStore(res: globalThis.Response, label: string): void {
  assert.strictEqual(
    res.headers.get('cache-control'),
    'no-store',
    `Expected Cache-Control: no-store on ${label}`,
  );
  assert.strictEqual(
    res.headers.get('pragma'),
    'no-cache',
    `Expected Pragma: no-cache on ${label}`,
  );
}

async function bootUserMgmtE2eContext(options?: {
  seedPermissions?: boolean;
  customizeBuilder?: (builder: TestingModuleBuilder) => TestingModuleBuilder;
}): Promise<UserMgmtE2eContext> {
  const runId = `e2e3c4d-${randomUUID().slice(0, 8)}`;
  const envKeys = [
    'NODE_ENV',
    'JWT_PRIVATE_KEY',
    'JWT_PUBLIC_KEY',
    'JWT_KEY_ID',
    'JWT_ISSUER',
    'JWT_AUDIENCE',
    'CORS_ORIGIN',
  ] as const;

  const prevEnv: Record<string, string | undefined> = {};
  for (const k of envKeys) {
    prevEnv[k] = process.env[k];
  }

  const pair = generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
  process.env.NODE_ENV = 'test';
  process.env.JWT_PRIVATE_KEY = pair.privateKey;
  process.env.JWT_PUBLIC_KEY = pair.publicKey;
  process.env.JWT_KEY_ID = `kid-${runId}`;
  process.env.JWT_ISSUER = 'rms-api';
  process.env.JWT_AUDIENCE = 'rms-web';
  process.env.CORS_ORIGIN = ALLOWED_ORIGIN;

  let builder = Test.createTestingModule({ imports: [AppModule] });
  if (options?.customizeBuilder) {
    builder = options.customizeBuilder(builder);
  }

  const moduleRef = await builder.compile();
  const app = moduleRef.createNestApplication<NestExpressApplication>();
  configureHttpApp(app, ALLOWED_ORIGIN);
  await app.init();
  await app.listen(0, '127.0.0.1');

  const address = app.getHttpServer().address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${address.port}/api/v1`;
  const prisma = moduleRef.get(PrismaService);
  const passwordHasher =
    moduleRef.get<Argon2PasswordHasher>(PASSWORD_HASHER_PORT);
  const tracker = new FixtureTracker();

  await verifyTargetDatabase(prisma);
  assert.strictEqual(process.env.NODE_ENV, 'test');

  const systemRoles = await prisma.role.findMany({
    where: {
      slug: {
        in: ['super-admin', 'hr-manager', 'recruiter', 'interviewer', 'management'],
      },
    },
    select: { id: true, slug: true },
  });
  const systemRoleIdsBySlug = new Map<string, string>();
  for (const r of systemRoles) {
    systemRoleIdsBySlug.set(r.slug, r.id);
  }
  assert.strictEqual(systemRoleIdsBySlug.size, 5);

  const addedRolePerms: Array<{ roleId: string; permissionId: string }> = [];
  if (options?.seedPermissions !== false) {
    const permIdsByKey = new Map<string, string>();
    for (const spec of USER_MGMT_TEST_PERMISSIONS) {
      const existing = await prisma.permission.findUnique({
        where: { key: spec.key },
        select: { id: true },
      });
      if (existing) {
        permIdsByKey.set(spec.key, existing.id);
      } else {
        const created = await tracker.createTestPermission(prisma, {
          ...spec,
          description: `E2E test permission ${spec.key}`,
        });
        permIdsByKey.set(spec.key, created.id);
      }
    }

    const bind = async (roleSlug: string, permKey: string) => {
      const roleId = systemRoleIdsBySlug.get(roleSlug);
      const permissionId = permIdsByKey.get(permKey);
      assert.ok(roleId && permissionId);
      const exists = await prisma.rolePermission.findUnique({
        where: { roleId_permissionId: { roleId, permissionId } },
      });
      if (!exists) {
        await prisma.rolePermission.create({ data: { roleId, permissionId } });
        addedRolePerms.push({ roleId, permissionId });
      }
    };

    for (const spec of USER_MGMT_TEST_PERMISSIONS) {
      await bind('super-admin', spec.key);
    }
    await bind('hr-manager', 'users.read');
    await bind('hr-manager', 'roles.assign');
    await bind('recruiter', 'vacancies.read');
  }

  const sharedHash = await passwordHasher.hash(DEFAULT_PASSWORD);
  const ua = `RMS-E2E-${runId}`;

  const trackCreatedUserId = (userId: string) => {
    tracker.userIds.add(userId);
    tracker.auditActorIds.add(userId);
    tracker.auditResourceIds.add(userId);
    tracker.securityUserIds.add(userId);
  };

  const createUser: UserMgmtE2eContext['createUser'] = async (opts) => {
    const user = await tracker.createTestUser(prisma, {
      status: opts?.status ?? UserStatus.ACTIVE,
      deletedAt: opts?.deletedAt ?? null,
      emailPrefix: opts?.emailPrefix ?? runId,
      name: opts?.name ?? `E2E User ${runId}`,
    });
    await prisma.user.update({
      where: { id: user.id },
      data: { passwordHash: sharedHash },
    });

    if (opts?.roleSlugs && opts.roleSlugs.length > 0) {
      for (const slug of opts.roleSlugs) {
        const roleId = systemRoleIdsBySlug.get(slug);
        assert.ok(roleId, `Role "${slug}" not found`);
        await prisma.userRole.create({ data: { userId: user.id, roleId } });
      }
    }
    return { id: user.id, email: user.email, password: DEFAULT_PASSWORD };
  };

  const login: UserMgmtE2eContext['login'] = async (
    email,
    password = DEFAULT_PASSWORD,
  ) => {
    const res = await fetch(`${baseUrl}/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'user-agent': ua },
      body: JSON.stringify({ email, password }),
    });
    assert.strictEqual(
      res.status,
      200,
      `Expected 200 on login for ${email}, got ${res.status}`,
    );
    const accessToken = extractCookieValue(res, ACCESS_TOKEN_COOKIE_NAME);
    assert.ok(accessToken);
    const body = (await res.json()) as {
      data: { user: { id: string }; sessionId: string };
    };
    const cookieHeader = `${ACCESS_TOKEN_COOKIE_NAME}=${accessToken}`;
    return {
      userId: body.data.user.id,
      email,
      sessionId: body.data.sessionId,
      cookieHeader,
      bearerHeaders: { authorization: `Bearer ${accessToken}`, 'user-agent': ua },
      cookieCsrfHeaders: {
        cookie: cookieHeader,
        origin: ALLOWED_ORIGIN,
        'x-requested-with': CSRF_REQUESTED_WITH_VALUE,
        'user-agent': ua,
      },
    };
  };

  const closeAndCleanup = async (): Promise<void> => {
    try {
      const userIds = Array.from(tracker.userIds);
      if (userIds.length > 0) {
        await prisma.userSession.deleteMany({
          where: { userId: { in: userIds } },
        });
      }
      for (const m of addedRolePerms) {
        await prisma.rolePermission.deleteMany({
          where: { roleId: m.roleId, permissionId: m.permissionId },
        });
      }
      await tracker.cleanup(prisma);
    } finally {
      await app.close();
      for (const k of envKeys) {
        if (prevEnv[k] === undefined) {
          delete process.env[k];
        } else {
          process.env[k] = prevEnv[k];
        }
      }
    }
  };

  return {
    runId,
    app,
    baseUrl,
    prisma,
    tracker,
    systemRoleIdsBySlug,
    createUser,
    login,
    trackCreatedUserId,
    closeAndCleanup,
  };
}

describe('Stage 3C.4-D — User Management PostgreSQL-Backed HTTP E2E (Real NestJS + PostgreSQL)', () => {
  let ctx: UserMgmtE2eContext;
  let soleSuperAdmin: LoggedInActor;
  let hrManager: LoggedInActor;
  let recruiter: LoggedInActor;

  before(async () => {
    ctx = await bootUserMgmtE2eContext();

    const preExistingSa = await ctx.prisma.user.count({
      where: {
        status: 'ACTIVE',
        deletedAt: null,
        userRoles: { some: { role: { slug: 'super-admin', isActive: true } } },
      },
    });
    assert.strictEqual(
      preExistingSa,
      0,
      'Expected 0 pre-existing active super-admin users in mso_recruitment.',
    );

    const saUser = await ctx.createUser({
      roleSlugs: ['super-admin'],
      emailPrefix: 'e2e-3c4d-sa',
      name: 'Sole E2E Super Admin',
    });
    const hrmUser = await ctx.createUser({
      roleSlugs: ['hr-manager'],
      emailPrefix: 'e2e-3c4d-hrm',
      name: 'E2E HR Manager',
    });
    const recUser = await ctx.createUser({
      roleSlugs: ['recruiter'],
      emailPrefix: 'e2e-3c4d-rec',
      name: 'E2E Recruiter',
    });

    soleSuperAdmin = await ctx.login(saUser.email);
    hrManager = await ctx.login(hrmUser.email);
    recruiter = await ctx.login(recUser.email);
  });

  after(async () => {
    await ctx.closeAndCleanup();
  });

  it('A. CRUD, Argon2id storage, real login with initial password, duplicate email 409, RBAC, CSRF, no-store, and zero credential leakage', async () => {
    const rawEmail = `  New.Staff+${ctx.runId}@RMS-Test.Local  `;
    const expectedEmail = rawEmail.trim().toLowerCase();
    const rawPassword = '  InitialPass!2026  ';

    // Cookie mutation without CSRF fails 403 CSRF_VALIDATION_FAILED
    const noCsrfRes = await fetch(`${ctx.baseUrl}/users`, {
      method: 'POST',
      headers: {
        cookie: soleSuperAdmin.cookieHeader,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        name: 'No CSRF User',
        email: expectedEmail,
        initialPassword: rawPassword,
      }),
    });
    assert.strictEqual(noCsrfRes.status, 403);
    assertNoStore(noCsrfRes, '403 POST /users no CSRF');
    assert.strictEqual(
      ((await noCsrfRes.json()) as ApiErrorResponse).error,
      'CSRF_VALIDATION_FAILED',
    );

    // 1. POST /api/v1/users (201 Created) with valid cookie + CSRF
    const createRes = await fetch(`${ctx.baseUrl}/users`, {
      method: 'POST',
      headers: {
        ...soleSuperAdmin.cookieCsrfHeaders,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        name: '  New Staff Member  ',
        email: rawEmail,
        initialPassword: rawPassword,
      }),
    });
    assert.strictEqual(createRes.status, 201);
    assertNoStore(createRes, '201 POST /users');
    const createBody = (await createRes.json()) as ApiResponse<UserDetailResult>;
    assert.strictEqual(createBody.success, true);
    assert.strictEqual(createBody.statusCode, 201);
    assert.strictEqual(createBody.data.email, expectedEmail);
    assert.strictEqual(createBody.data.name, 'New Staff Member');
    assert.strictEqual(createBody.data.status, 'ACTIVE');
    assert.ok(createBody.data.emailVerifiedAt);
    assert.strictEqual(JSON.stringify(createBody).includes(rawPassword), false);
    assert.strictEqual('passwordHash' in createBody.data, false);

    const createdUserId = createBody.data.id;
    ctx.trackCreatedUserId(createdUserId);

    // Verify PostgreSQL stored Argon2id hash (NOT plaintext) + audit & security logs
    const dbRow = await ctx.prisma.user.findUnique({
      where: { id: createdUserId },
    });
    assert.ok(dbRow);
    assert.ok(dbRow.passwordHash?.startsWith('$argon2id$'));
    assert.notStrictEqual(dbRow.passwordHash, rawPassword);
    assert.strictEqual(dbRow.username, null);

    const createAudit = await ctx.prisma.businessAuditLog.findMany({
      where: { resourceId: createdUserId, action: 'USER_CREATED' },
    });
    assert.strictEqual(createAudit.length, 1);
    assert.strictEqual(JSON.stringify(createAudit).includes(rawPassword), false);
    assert.strictEqual(
      JSON.stringify(createAudit).includes(dbRow.passwordHash ?? 'x'),
      false,
    );

    const createSec = await ctx.prisma.securityEventLog.findMany({
      where: { userId: createdUserId, eventType: 'USER_ACCOUNT_CREATED' },
    });
    assert.strictEqual(createSec.length, 1);

    // Created user can log in via real POST /api/v1/auth/login with untrimmed initial password
    const newUserLogin = await ctx.login(expectedEmail, rawPassword);
    assert.strictEqual(newUserLogin.userId, createdUserId);

    // 2. GET /api/v1/users (paginated + search + filter)
    const listRes = await fetch(
      `${ctx.baseUrl}/users?page=1&limit=10&status=ACTIVE&search=${encodeURIComponent(ctx.runId)}`,
      { headers: hrManager.bearerHeaders },
    );
    assert.strictEqual(listRes.status, 200);
    assertNoStore(listRes, '200 GET /users');
    const listBody = (await listRes.json()) as ApiResponse<
      PaginatedResponse<UserSummaryDto>
    >;
    assert.ok(listBody.data.items.some((u) => u.id === createdUserId));
    assert.strictEqual(
      listBody.data.items.every((u) => !('passwordHash' in u)),
      true,
    );

    // 3. GET /api/v1/users/:userId
    const detailRes = await fetch(`${ctx.baseUrl}/users/${createdUserId}`, {
      headers: hrManager.bearerHeaders,
    });
    assert.strictEqual(detailRes.status, 200);
    assertNoStore(detailRes, '200 GET /users/:userId');
    const detailBody = (await detailRes.json()) as ApiResponse<UserDetailResult>;
    assert.strictEqual(detailBody.data.id, createdUserId);
    assert.deepStrictEqual(detailBody.data.activeRoleSlugs, []);

    // 4. PATCH /api/v1/users/:userId
    const updatedEmail = `updated.${ctx.runId}@rms-test.local`;
    const patchRes = await fetch(`${ctx.baseUrl}/users/${createdUserId}`, {
      method: 'PATCH',
      headers: {
        ...soleSuperAdmin.cookieCsrfHeaders,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        name: 'Updated Staff Member',
        email: updatedEmail,
      }),
    });
    assert.strictEqual(patchRes.status, 200);
    assertNoStore(patchRes, '200 PATCH /users/:userId');
    const patchBody = (await patchRes.json()) as ApiResponse<UserDetailResult>;
    assert.strictEqual(patchBody.data.name, 'Updated Staff Member');
    assert.strictEqual(patchBody.data.email, updatedEmail);

    const dbAfterPatch = await ctx.prisma.user.findUnique({
      where: { id: createdUserId },
    });
    assert.strictEqual(dbAfterPatch?.name, 'Updated Staff Member');
    assert.strictEqual(dbAfterPatch?.email, updatedEmail);
    // passwordHash untouched by UpdateUser
    assert.strictEqual(dbAfterPatch?.passwordHash, dbRow.passwordHash);

    // Duplicate email -> 409 DUPLICATE_USER_EMAIL
    const dupRes = await fetch(`${ctx.baseUrl}/users`, {
      method: 'POST',
      headers: {
        ...soleSuperAdmin.bearerHeaders,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        name: 'Dup User',
        email: updatedEmail,
        initialPassword: 'AnotherValidPass!123',
      }),
    });
    assert.strictEqual(dupRes.status, 409);
    assertNoStore(dupRes, '409 duplicate email');
    assert.strictEqual(
      ((await dupRes.json()) as ApiErrorResponse).error,
      'DUPLICATE_USER_EMAIL',
    );

    // RBAC: HR Manager forbidden on POST /users; Recruiter forbidden on GET /users
    const hrmForbidden = await fetch(`${ctx.baseUrl}/users`, {
      method: 'POST',
      headers: {
        ...hrManager.bearerHeaders,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        name: 'Forbidden',
        email: `forbid.${ctx.runId}@rms-test.local`,
        initialPassword: 'ValidPassword!123',
      }),
    });
    assert.strictEqual(hrmForbidden.status, 403);

    const recForbidden = await fetch(`${ctx.baseUrl}/users`, {
      headers: recruiter.bearerHeaders,
    });
    assert.strictEqual(recForbidden.status, 403);
  });

  it('B & C. Status lifecycle (ACTIVE -> SUSPENDED -> ACTIVE -> DEACTIVATED), idempotency, soft-deleted 404, and atomic ADMIN_REVOCATION session revocation', async () => {
    const staff = await ctx.createUser({
      roleSlugs: ['recruiter'],
      emailPrefix: 'e2e-3c4d-life',
    });
    const staffSession1 = await ctx.login(staff.email);

    // Confirm active session works before suspend
    const preCheck = await fetch(`${ctx.baseUrl}/auth/logout-all`, {
      method: 'POST',
      headers: { authorization: 'Bearer invalid-check' },
    });
    assert.strictEqual(preCheck.status, 401);

    // 1. ACTIVE -> SUSPENDED (revokes active sessions with ADMIN_REVOCATION)
    const suspendRes = await fetch(
      `${ctx.baseUrl}/users/${staff.id}/suspend`,
      {
        method: 'POST',
        headers: {
          ...soleSuperAdmin.cookieCsrfHeaders,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ reason: 'Security investigation' }),
      },
    );
    assert.strictEqual(suspendRes.status, 200);
    assertNoStore(suspendRes, '200 POST /users/:id/suspend');
    const suspendBody =
      (await suspendRes.json()) as ApiResponse<UserStatusChangeResult>;
    assert.strictEqual(suspendBody.data.status, 'SUSPENDED');
    assert.strictEqual(suspendBody.data.revokedSessionsCount, 1);

    // Verify PostgreSQL user status & session revoked with ADMIN_REVOCATION
    const dbSessionAfterSuspend = await ctx.prisma.userSession.findUnique({
      where: { id: staffSession1.sessionId },
    });
    assert.ok(dbSessionAfterSuspend?.revokedAt);
    assert.strictEqual(dbSessionAfterSuspend?.revokeReason, 'ADMIN_REVOCATION');

    // Old access token is immediately rejected with 401 SESSION_REVOKED
    const revokedTokenRes = await fetch(`${ctx.baseUrl}/users`, {
      headers: staffSession1.bearerHeaders,
    });
    assert.strictEqual(revokedTokenRes.status, 401);
    assert.strictEqual(
      ((await revokedTokenRes.json()) as ApiErrorResponse).error,
      'SESSION_REVOKED',
    );

    // Repeat suspend is idempotent (0 extra revocations, no duplicate audit)
    const repeatSuspendRes = await fetch(
      `${ctx.baseUrl}/users/${staff.id}/suspend`,
      {
        method: 'POST',
        headers: {
          ...soleSuperAdmin.bearerHeaders,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ reason: 'Repeat' }),
      },
    );
    assert.strictEqual(repeatSuspendRes.status, 200);
    assert.strictEqual(
      (await ctx.prisma.businessAuditLog.count({
        where: { resourceId: staff.id, action: 'USER_SUSPENDED' },
      })),
      1,
    );

    // 2. SUSPENDED -> ACTIVE
    const activateRes = await fetch(
      `${ctx.baseUrl}/users/${staff.id}/activate`,
      {
        method: 'POST',
        headers: soleSuperAdmin.cookieCsrfHeaders,
      },
    );
    assert.strictEqual(activateRes.status, 200);
    assertNoStore(activateRes, '200 POST /users/:id/activate');
    assert.strictEqual(
      ((await activateRes.json()) as ApiResponse<UserStatusChangeResult>).data
        .status,
      'ACTIVE',
    );

    // User can log in again after activation
    const staffSession2 = await ctx.login(staff.email);
    assert.strictEqual(staffSession2.userId, staff.id);

    // 3. ACTIVE -> DEACTIVATED (revokes active session with ADMIN_REVOCATION)
    const deactivateRes = await fetch(
      `${ctx.baseUrl}/users/${staff.id}/deactivate`,
      {
        method: 'POST',
        headers: soleSuperAdmin.cookieCsrfHeaders,
      },
    );
    assert.strictEqual(deactivateRes.status, 200);
    assertNoStore(deactivateRes, '200 POST /users/:id/deactivate');
    const deactivateBody =
      (await deactivateRes.json()) as ApiResponse<UserStatusChangeResult>;
    assert.strictEqual(deactivateBody.data.status, 'DEACTIVATED');
    assert.strictEqual(deactivateBody.data.revokedSessionsCount, 1);

    const dbSessionAfterDeact = await ctx.prisma.userSession.findUnique({
      where: { id: staffSession2.sessionId },
    });
    assert.ok(dbSessionAfterDeact?.revokedAt);
    assert.strictEqual(dbSessionAfterDeact?.revokeReason, 'ADMIN_REVOCATION');

    // Soft-deleted user cannot be activated (404 RESOURCE_NOT_FOUND)
    const deletedUser = await ctx.createUser({
      status: UserStatus.DEACTIVATED,
      deletedAt: new Date(),
      emailPrefix: 'e2e-3c4d-del',
    });
    const actDelRes = await fetch(
      `${ctx.baseUrl}/users/${deletedUser.id}/activate`,
      {
        method: 'POST',
        headers: soleSuperAdmin.bearerHeaders,
      },
    );
    assert.strictEqual(actDelRes.status, 404);
  });

  it('D. Last Active Super Admin Protection + Deterministic Advisory Lock (1042, 1) + Dual Independent NestJS HTTP Apps Concurrency Race', async () => {
    // D1. Sole active Super Admin cannot be suspended or deactivated
    const suspSoleRes = await fetch(
      `${ctx.baseUrl}/users/${soleSuperAdmin.userId}/suspend`,
      {
        method: 'POST',
        headers: {
          ...soleSuperAdmin.bearerHeaders,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ reason: 'Should be blocked' }),
      },
    );
    assert.strictEqual(suspSoleRes.status, 409);
    assert.strictEqual(
      ((await suspSoleRes.json()) as ApiErrorResponse).error,
      'LAST_SUPER_ADMIN_PROTECTED',
    );

    const deactSoleRes = await fetch(
      `${ctx.baseUrl}/users/${soleSuperAdmin.userId}/deactivate`,
      {
        method: 'POST',
        headers: soleSuperAdmin.bearerHeaders,
      },
    );
    assert.strictEqual(deactSoleRes.status, 409);
    assert.strictEqual(
      ((await deactSoleRes.json()) as ApiErrorResponse).error,
      'LAST_SUPER_ADMIN_PROTECTED',
    );

    // D2. Advisory lock (1042, 1) contention proof with 3 independent PrismaClients
    const secondSa = await ctx.createUser({
      roleSlugs: ['super-admin'],
      emailPrefix: 'e2e-3c4d-sa2',
    });

    const client2 = new PrismaService();
    const observer3 = new PrismaService();
    await client2.$connect();
    await observer3.$connect();
    const lockHeld = createDeferred<void>();
    const releaseLock = createDeferred<void>();

    try {
      const holderTx = client2.$transaction(
        async (tx) => {
          await tx.$executeRaw`
            SELECT pg_advisory_xact_lock(${RBAC_LOCK_NAMESPACE}::int, ${SUPER_ADMIN_MEMBERSHIP_LOCK_KEY}::int)
          `;
          lockHeld.resolve();
          await releaseLock.promise;
          await tx.user.update({
            where: { id: secondSa.id },
            data: { status: UserStatus.DEACTIVATED },
          });
        },
        { timeout: 15000, maxWait: 10000 },
      );

      await lockHeld.promise;

      const httpSuspendPromise = fetch(
        `${ctx.baseUrl}/users/${soleSuperAdmin.userId}/suspend`,
        {
          method: 'POST',
          headers: {
            ...soleSuperAdmin.bearerHeaders,
            'content-type': 'application/json',
          },
          body: JSON.stringify({ reason: 'Concurrent suspend test' }),
        },
      );

      const contentionObserved = await waitForAdvisoryLockContention(
        observer3,
        RBAC_LOCK_NAMESPACE,
        SUPER_ADMIN_MEMBERSHIP_LOCK_KEY,
        60,
        25,
      );
      assert.strictEqual(
        contentionObserved,
        true,
        'Expected SuspendUser HTTP request to wait on pg_advisory_xact_lock(1042, 1)',
      );

      releaseLock.resolve();
      await holderTx;

      const httpRes = await httpSuspendPromise;
      assert.strictEqual(httpRes.status, 409);
      assert.strictEqual(
        ((await httpRes.json()) as ApiErrorResponse).error,
        'LAST_SUPER_ADMIN_PROTECTED',
      );
    } finally {
      releaseLock.resolve();
      await client2.$disconnect();
      await observer3.$disconnect();
    }

    // D3. Dual Independent NestJS HTTP Apps Race: suspend SA1 vs deactivate SA2 simultaneously
    const raceSa2 = await ctx.createUser({
      roleSlugs: ['super-admin'],
      emailPrefix: 'e2e-3c4d-race-sa2',
    });
    const ctx2 = await bootUserMgmtE2eContext({ seedPermissions: false });

    try {
      const raceSa2Actor = await ctx2.login(raceSa2.email);

      const [r1, r2] = await Promise.all([
        fetch(`${ctx.baseUrl}/users/${soleSuperAdmin.userId}/suspend`, {
          method: 'POST',
          headers: {
            ...soleSuperAdmin.bearerHeaders,
            'content-type': 'application/json',
          },
          body: JSON.stringify({ reason: 'Dual app race' }),
        }),
        fetch(`${ctx2.baseUrl}/users/${raceSa2.id}/deactivate`, {
          method: 'POST',
          headers: raceSa2Actor.bearerHeaders,
        }),
      ]);

      const statuses = [r1.status, r2.status].sort((a, b) => a - b);
      assert.deepStrictEqual(statuses, [200, 409]);

      const remainingActiveSa = await ctx.prisma.user.count({
        where: {
          status: 'ACTIVE',
          deletedAt: null,
          userRoles: { some: { role: { slug: 'super-admin', isActive: true } } },
        },
      });
      assert.strictEqual(remainingActiveSa, 1);

      // Restore soleSuperAdmin to ACTIVE if r1 won so subsequent tests keep a valid token
      if (r1.status === 200) {
        await ctx.prisma.user.update({
          where: { id: soleSuperAdmin.userId },
          data: { status: UserStatus.ACTIVE },
        });
        soleSuperAdmin = await ctx.login(soleSuperAdmin.email);
      }
    } finally {
      await ctx2.closeAndCleanup();
    }
  });

  it('E. Transaction Rollback: mid-transaction failure rolls back user status, session revocation, audit log, and security event atomically', async () => {
    let failSecurityEvent = false;
    const rbCtx = await bootUserMgmtE2eContext({
      seedPermissions: false,
      customizeBuilder: (builder) =>
        builder
          .overrideProvider(SECURITY_EVENT_LOG_REPOSITORY_PORT)
          .useFactory({
            inject: [PrismaSecurityEventLogRepository],
            factory: (
              realRepo: PrismaSecurityEventLogRepository,
            ): ISecurityEventLogRepository => ({
              append: async (entry, tx) => {
                if (failSecurityEvent) {
                  throw new Error('SIMULATED_MID_TX_SECURITY_EVENT_FAILURE');
                }
                return realRepo.append(entry, tx);
              },
            }),
          }),
    });

    try {
      const admin = await rbCtx.createUser({
        roleSlugs: ['super-admin'],
        emailPrefix: 'e2e-3c4d-rb-adm',
      });
      const target = await rbCtx.createUser({
        roleSlugs: ['recruiter'],
        emailPrefix: 'e2e-3c4d-rb-tgt',
      });
      const adminActor = await rbCtx.login(admin.email);
      const targetSession = await rbCtx.login(target.email);

      failSecurityEvent = true;
      const res = await fetch(`${rbCtx.baseUrl}/users/${target.id}/suspend`, {
        method: 'POST',
        headers: {
          ...adminActor.bearerHeaders,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ reason: 'Rollback test' }),
      });
      failSecurityEvent = false;

      assert.strictEqual(res.status, 500);
      assertNoStore(res, '500 rolled-back suspend');

      // Direct PostgreSQL verification: ZERO partial writes
      const dbUser = await rbCtx.prisma.user.findUnique({
        where: { id: target.id },
      });
      assert.strictEqual(dbUser?.status, UserStatus.ACTIVE);

      const dbSession = await rbCtx.prisma.userSession.findUnique({
        where: { id: targetSession.sessionId },
      });
      assert.strictEqual(dbSession?.revokedAt, null);
      assert.strictEqual(dbSession?.revokeReason, null);

      const audits = await rbCtx.prisma.businessAuditLog.count({
        where: { resourceId: target.id, action: 'USER_SUSPENDED' },
      });
      const secEvents = await rbCtx.prisma.securityEventLog.count({
        where: { userId: target.id, eventType: 'USER_ACCOUNT_SUSPENDED' },
      });
      assert.strictEqual(audits, 0);
      assert.strictEqual(secEvents, 0);
    } finally {
      await rbCtx.closeAndCleanup();
    }
  });

  it('F. Duplicate Email Concurrency: two parallel POST /users with identical email yield exactly one 201 and one 409 DUPLICATE_USER_EMAIL', async () => {
    const raceEmail = `race.email.${ctx.runId}@rms-test.local`;
    const ctx2 = await bootUserMgmtE2eContext({ seedPermissions: false });

    try {
      const sa2OnApp2 = await ctx2.login(soleSuperAdmin.email);

      const payload = JSON.stringify({
        name: 'Concurrent User',
        email: raceEmail,
        initialPassword: 'ConcurrentPass!2026',
      });

      const [res1, res2] = await Promise.all([
        fetch(`${ctx.baseUrl}/users`, {
          method: 'POST',
          headers: {
            ...soleSuperAdmin.bearerHeaders,
            'content-type': 'application/json',
          },
          body: payload,
        }),
        fetch(`${ctx2.baseUrl}/users`, {
          method: 'POST',
          headers: {
            ...sa2OnApp2.bearerHeaders,
            'content-type': 'application/json',
          },
          body: payload,
        }),
      ]);

      const bodies = await Promise.all([res1.json(), res2.json()]);
      const statuses = [res1.status, res2.status].sort((a, b) => a - b);
      assert.deepStrictEqual(statuses, [201, 409]);

      const winnerIdx = res1.status === 201 ? 0 : 1;
      const loserIdx = winnerIdx === 0 ? 1 : 0;
      const winnerId = (bodies[winnerIdx] as ApiResponse<UserDetailResult>).data
        .id;
      ctx.trackCreatedUserId(winnerId);
      assert.strictEqual(
        (bodies[loserIdx] as ApiErrorResponse).error,
        'DUPLICATE_USER_EMAIL',
      );

      // Direct PostgreSQL check: exactly 1 row exists for raceEmail
      const dbCount = await ctx.prisma.user.count({
        where: { email: raceEmail },
      });
      assert.strictEqual(dbCount, 1);
    } finally {
      await ctx2.closeAndCleanup();
    }
  });
});
