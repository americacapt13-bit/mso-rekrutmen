import 'reflect-metadata';
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert';
import { generateKeyPairSync, randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { UserStatus } from '@prisma/client';
import type {
  ApiErrorResponse,
  ApiResponse,
  PaginatedResponse,
} from '@repo/shared-types';
import { AppModule } from '../../src/app.module';
import {
  ACCESS_TOKEN_COOKIE_NAME,
  CSRF_REQUESTED_WITH_VALUE,
} from '../../src/common/http';
import { configureHttpApp } from '../../src/common/http/configure-http-app';
import { PrismaService } from '../../src/infrastructure/database';
import { PASSWORD_HASHER_PORT } from '../../src/infrastructure/di/port.tokens';
import type { Argon2PasswordHasher } from '../../src/infrastructure/services';
import type { DepartmentDto } from '../../src/modules/vacancy/application';
import {
  FixtureTracker,
  verifyTargetDatabase,
} from '../integration/postgres-test-harness';

const ALLOWED_ORIGIN = 'http://localhost:3000';
const TEST_PASSWORD = 'E2eDeptPassword!2026';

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

describe('Stage 4A.4 — PostgreSQL-Backed HTTP E2E: Department Management (6 Endpoints)', () => {
  const runId = `E2E4A4_${randomUUID().replace(/-/g, '').slice(0, 6).toUpperCase()}`;
  const testRunUa = `RMS-E2E-4A4-${runId}`;
  const tracker = new FixtureTracker();

  const ownedDepartmentIds = new Set<string>();
  const ownedRolePermissionPairs: Array<{ roleId: string; permissionId: string }> =
    [];
  const ownedUserRolePairs: Array<{ userId: string; roleId: string }> = [];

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

  let app: NestExpressApplication;
  let baseUrl: string;
  let prisma: PrismaService;
  let sharedPasswordHash: string;

  let managerCookie = '';
  let readerCookie = '';
  let noPermCookie = '';

  function csrfHeaders(cookie: string): Record<string, string> {
    return {
      cookie,
      origin: ALLOWED_ORIGIN,
      'x-requested-with': CSRF_REQUESTED_WITH_VALUE,
      'user-agent': testRunUa,
      'content-type': 'application/json',
    };
  }

  async function ensurePermission(
    resource: string,
    action: string,
  ): Promise<string> {
    const key = `${resource}.${action}`;
    const existing = await prisma.permission.findUnique({
      where: { key },
      select: { id: true },
    });
    if (existing) {
      return existing.id;
    }
    const created = await tracker.createTestPermission(prisma, {
      resource,
      action,
      key,
      description: `E2E test permission ${key}`,
    });
    return created.id;
  }

  async function createActorAndLogin(
    prefix: string,
    roleIds: readonly string[],
  ): Promise<string> {
    const user = await tracker.createTestUser(prisma, {
      status: UserStatus.ACTIVE,
      emailPrefix: prefix,
      name: `E2E ${prefix}`,
    });
    await prisma.user.update({
      where: { id: user.id },
      data: { passwordHash: sharedPasswordHash },
    });
    for (const roleId of roleIds) {
      await prisma.userRole.create({ data: { userId: user.id, roleId } });
      ownedUserRolePairs.push({ userId: user.id, roleId });
    }

    const loginRes = await fetch(`${baseUrl}/auth/login`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'user-agent': testRunUa,
      },
      body: JSON.stringify({ email: user.email, password: TEST_PASSWORD }),
    });
    assert.strictEqual(loginRes.status, 200);
    const token = extractCookieValue(loginRes, ACCESS_TOKEN_COOKIE_NAME);
    assert.ok(token);
    return `${ACCESS_TOKEN_COOKIE_NAME}=${token}`;
  }

  async function cleanup(): Promise<void> {
    if (!prisma) {
      return;
    }
    const deptIds = Array.from(ownedDepartmentIds);
    const userIds = Array.from(tracker.userIds);

    if (deptIds.length > 0) {
      await prisma.businessAuditLog.deleteMany({
        where: { resourceId: { in: deptIds } },
      });
      await prisma.department.deleteMany({
        where: { id: { in: deptIds } },
      });
    }
    if (userIds.length > 0) {
      await prisma.userSession.deleteMany({
        where: { userId: { in: userIds } },
      });
    }
    await prisma.securityEventLog.deleteMany({
      where: {
        OR: [
          ...(userIds.length > 0 ? [{ userId: { in: userIds } }] : []),
          { userAgent: testRunUa },
        ],
      },
    });
    for (const pair of ownedUserRolePairs) {
      await prisma.userRole.deleteMany({
        where: { userId: pair.userId, roleId: pair.roleId },
      });
    }
    for (const pair of ownedRolePermissionPairs) {
      await prisma.rolePermission.deleteMany({
        where: { roleId: pair.roleId, permissionId: pair.permissionId },
      });
    }
    await tracker.cleanup(prisma);
  }

  before(async () => {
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

    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleRef.createNestApplication<NestExpressApplication>();
    configureHttpApp(app, ALLOWED_ORIGIN);
    await app.init();
    await app.listen(0, '127.0.0.1');

    const address = app.getHttpServer().address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${address.port}/api/v1`;
    prisma = moduleRef.get(PrismaService);
    const hasher = moduleRef.get<Argon2PasswordHasher>(PASSWORD_HASHER_PORT);

    await verifyTargetDatabase(prisma);
    sharedPasswordHash = await hasher.hash(TEST_PASSWORD);

    // Create test-owned roles & bind departments.read / departments.manage (never touching system roles)
    const permReadId = await ensurePermission('departments', 'read');
    const permManageId = await ensurePermission('departments', 'manage');

    const managerRole = await tracker.createTestRole(prisma, {
      slug: `${runId.toLowerCase()}-dept-mgr`,
      name: `Dept Manager ${runId}`,
    });
    const readerRole = await tracker.createTestRole(prisma, {
      slug: `${runId.toLowerCase()}-dept-rdr`,
      name: `Dept Reader ${runId}`,
    });

    for (const permId of [permReadId, permManageId]) {
      await prisma.rolePermission.create({
        data: { roleId: managerRole.id, permissionId: permId },
      });
      ownedRolePermissionPairs.push({
        roleId: managerRole.id,
        permissionId: permId,
      });
    }
    await prisma.rolePermission.create({
      data: { roleId: readerRole.id, permissionId: permReadId },
    });
    ownedRolePermissionPairs.push({
      roleId: readerRole.id,
      permissionId: permReadId,
    });

    managerCookie = await createActorAndLogin('dept-mgr', [managerRole.id]);
    readerCookie = await createActorAndLogin('dept-rdr', [readerRole.id]);
    noPermCookie = await createActorAndLogin('dept-none', []);
  });

  after(async () => {
    try {
      await cleanup();
    } finally {
      if (app) {
        await app.close();
      }
      for (const k of envKeys) {
        if (prevEnv[k] === undefined) {
          delete process.env[k];
        } else {
          process.env[k] = prevEnv[k];
        }
      }
    }
  });

  it('enforces authentication, RBAC, Zod .strict() validation, full 6-endpoint lifecycle, duplicate 409, 404, audit logs, and no-store headers', async () => {
    // 1. Unauthenticated -> 401 + no-store
    const unauth = await fetch(`${baseUrl}/departments`, {
      headers: { 'user-agent': testRunUa },
    });
    assert.strictEqual(unauth.status, 401);
    assertNoStore(unauth, 'unauthenticated list');

    // 2. Permission denied: noPerm on GET -> 403, reader on POST -> 403
    const noPermGet = await fetch(`${baseUrl}/departments`, {
      headers: { cookie: noPermCookie, 'user-agent': testRunUa },
    });
    assert.strictEqual(noPermGet.status, 403);
    assertNoStore(noPermGet, 'forbidden list');

    const readerCreate = await fetch(`${baseUrl}/departments`, {
      method: 'POST',
      headers: csrfHeaders(readerCookie),
      body: JSON.stringify({ name: 'Blocked', code: `${runId}_X1` }),
    });
    assert.strictEqual(readerCreate.status, 403);
    assertNoStore(readerCreate, 'forbidden create');

    // 3. Zod .strict() unknown field & invalid UUID & invalid DepartmentCode -> 400 + no-store
    const unknownField = await fetch(`${baseUrl}/departments`, {
      method: 'POST',
      headers: csrfHeaders(managerCookie),
      body: JSON.stringify({
        name: 'Strict Fail',
        code: `${runId}_S1`,
        extraField: true,
      }),
    });
    assert.strictEqual(unknownField.status, 400);
    assertNoStore(unknownField, 'strict schema reject');
    assert.strictEqual(
      ((await unknownField.json()) as ApiErrorResponse).error,
      'VALIDATION_ERROR',
    );

    const badCode = await fetch(`${baseUrl}/departments`, {
      method: 'POST',
      headers: csrfHeaders(managerCookie),
      body: JSON.stringify({ name: 'Bad Code', code: '--BAD--' }),
    });
    assert.strictEqual(badCode.status, 400);
    assert.strictEqual(
      ((await badCode.json()) as ApiErrorResponse).error,
      'INVALID_DEPARTMENT_CODE',
    );

    // Malformed UUID & non-v4 UUIDs (v1, v7) rejected with 400 VALIDATION_ERROR + no-store
    const badUuid = await fetch(`${baseUrl}/departments/not-a-uuid`, {
      headers: { cookie: readerCookie, 'user-agent': testRunUa },
    });
    assert.strictEqual(badUuid.status, 400);
    assertNoStore(badUuid, 'bad uuid');
    assert.strictEqual(
      ((await badUuid.json()) as ApiErrorResponse).error,
      'VALIDATION_ERROR',
    );

    const uuidV1 = await fetch(
      `${baseUrl}/departments/550e8400-e29b-11d4-a716-446655440000`,
      { headers: { cookie: readerCookie, 'user-agent': testRunUa } },
    );
    assert.strictEqual(uuidV1.status, 400);
    assertNoStore(uuidV1, 'uuid v1 rejected');
    assert.strictEqual(
      ((await uuidV1.json()) as ApiErrorResponse).error,
      'VALIDATION_ERROR',
    );

    const uuidV7 = await fetch(
      `${baseUrl}/departments/0190a4c0-7a10-7000-8000-000000000000`,
      { headers: { cookie: readerCookie, 'user-agent': testRunUa } },
    );
    assert.strictEqual(uuidV7.status, 400);
    assertNoStore(uuidV7, 'uuid v7 rejected');
    assert.strictEqual(
      ((await uuidV7.json()) as ApiErrorResponse).error,
      'VALIDATION_ERROR',
    );

    // Valid UUID v4 not found -> 404
    const notFound = await fetch(`${baseUrl}/departments/${randomUUID()}`, {
      headers: { cookie: readerCookie, 'user-agent': testRunUa },
    });
    assert.strictEqual(notFound.status, 404);
    assertNoStore(notFound, 'not found');

    // 4. POST /api/v1/departments -> 201 Created + code normalized + audit log
    const createRes = await fetch(`${baseUrl}/departments`, {
      method: 'POST',
      headers: csrfHeaders(managerCookie),
      body: JSON.stringify({
        name: `${runId} Engineering`,
        code: `  ${runId.toLowerCase()}_e1  `,
        description: 'Engineering org',
      }),
    });
    assert.strictEqual(createRes.status, 201);
    assertNoStore(createRes, 'create department');
    const createdBody = (await createRes.json()) as ApiResponse<DepartmentDto>;
    assert.strictEqual(createdBody.success, true);
    assert.strictEqual(createdBody.message, 'Department created');
    assert.strictEqual(createdBody.data.code, `${runId}_E1`);
    assert.strictEqual(createdBody.data.isActive, true);
    const deptId = createdBody.data.id;
    ownedDepartmentIds.add(deptId);

    // Duplicate code -> 409 DUPLICATE_DEPARTMENT_CODE
    const dupRes = await fetch(`${baseUrl}/departments`, {
      method: 'POST',
      headers: csrfHeaders(managerCookie),
      body: JSON.stringify({
        name: `${runId} Duplicate`,
        code: `${runId}_E1`,
      }),
    });
    assert.strictEqual(dupRes.status, 409);
    assertNoStore(dupRes, 'duplicate department');
    assert.strictEqual(
      ((await dupRes.json()) as ApiErrorResponse).error,
      'DUPLICATE_DEPARTMENT_CODE',
    );

    // 5. GET /api/v1/departments/:id -> 200 OK (reader allowed)
    const detailRes = await fetch(`${baseUrl}/departments/${deptId}`, {
      headers: { cookie: readerCookie, 'user-agent': testRunUa },
    });
    assert.strictEqual(detailRes.status, 200);
    assertNoStore(detailRes, 'get detail');
    const detailBody = (await detailRes.json()) as ApiResponse<DepartmentDto>;
    assert.strictEqual(detailBody.data.id, deptId);

    // 6a. PATCH with omitted description -> preserves existing description ('Engineering org')
    const patchOmittedRes = await fetch(`${baseUrl}/departments/${deptId}`, {
      method: 'PATCH',
      headers: csrfHeaders(managerCookie),
      body: JSON.stringify({
        name: `${runId} Platform Eng`,
        code: `${runId}_P1`,
      }),
    });
    assert.strictEqual(patchOmittedRes.status, 200);
    assertNoStore(patchOmittedRes, 'patch omitted description');
    const patchOmittedBody =
      (await patchOmittedRes.json()) as ApiResponse<DepartmentDto>;
    assert.strictEqual(patchOmittedBody.data.name, `${runId} Platform Eng`);
    assert.strictEqual(patchOmittedBody.data.code, `${runId}_P1`);
    assert.strictEqual(patchOmittedBody.data.description, 'Engineering org');

    // 6b. PATCH no-op with omitted description -> 200 OK, zero extra audit log
    const patchNoopRes = await fetch(`${baseUrl}/departments/${deptId}`, {
      method: 'PATCH',
      headers: csrfHeaders(managerCookie),
      body: JSON.stringify({
        name: `${runId} Platform Eng`,
        code: `${runId}_P1`,
      }),
    });
    assert.strictEqual(patchNoopRes.status, 200);
    assert.strictEqual(
      ((await patchNoopRes.json()) as ApiResponse<DepartmentDto>).data
        .description,
      'Engineering org',
    );

    // 6c. PATCH with explicit string description -> updates description
    const patchStrRes = await fetch(`${baseUrl}/departments/${deptId}`, {
      method: 'PATCH',
      headers: csrfHeaders(managerCookie),
      body: JSON.stringify({
        name: `${runId} Platform Eng`,
        code: `${runId}_P1`,
        description: 'Updated description',
      }),
    });
    assert.strictEqual(patchStrRes.status, 200);
    assertNoStore(patchStrRes, 'patch string description');
    assert.strictEqual(
      ((await patchStrRes.json()) as ApiResponse<DepartmentDto>).data
        .description,
      'Updated description',
    );

    // 6d. PATCH with explicit null description -> clears description to null
    const patchNullRes = await fetch(`${baseUrl}/departments/${deptId}`, {
      method: 'PATCH',
      headers: csrfHeaders(managerCookie),
      body: JSON.stringify({
        name: `${runId} Platform Eng`,
        code: `${runId}_P1`,
        description: null,
      }),
    });
    assert.strictEqual(patchNullRes.status, 200);
    assertNoStore(patchNullRes, 'patch null description');
    assert.strictEqual(
      ((await patchNullRes.json()) as ApiResponse<DepartmentDto>).data
        .description,
      null,
    );

    // 7. POST /api/v1/departments/:id/deactivate -> 200 OK
    const deactRes = await fetch(
      `${baseUrl}/departments/${deptId}/deactivate`,
      {
        method: 'POST',
        headers: csrfHeaders(managerCookie),
        body: JSON.stringify({ reason: 'Restructure' }),
      },
    );
    assert.strictEqual(deactRes.status, 200);
    assertNoStore(deactRes, 'deactivate department');
    const deactBody = (await deactRes.json()) as ApiResponse<DepartmentDto>;
    assert.strictEqual(deactBody.data.isActive, false);

    // 8. GET /api/v1/departments with includeInactive=false vs true
    const listActiveRes = await fetch(
      `${baseUrl}/departments?page=1&limit=10&search=${encodeURIComponent(runId)}`,
      { headers: { cookie: readerCookie, 'user-agent': testRunUa } },
    );
    assert.strictEqual(listActiveRes.status, 200);
    assertNoStore(listActiveRes, 'list active');
    const listActiveBody =
      (await listActiveRes.json()) as ApiResponse<PaginatedResponse<DepartmentDto>>;
    assert.strictEqual(listActiveBody.data.items.length, 0);

    const listAllRes = await fetch(
      `${baseUrl}/departments?page=1&limit=10&includeInactive=true&search=${encodeURIComponent(runId)}`,
      { headers: { cookie: readerCookie, 'user-agent': testRunUa } },
    );
    assert.strictEqual(listAllRes.status, 200);
    assertNoStore(listAllRes, 'list includeInactive');
    const listAllBody =
      (await listAllRes.json()) as ApiResponse<PaginatedResponse<DepartmentDto>>;
    assert.strictEqual(listAllBody.data.items.length, 1);
    assert.strictEqual(listAllBody.data.items[0]?.id, deptId);

    // 9. POST /api/v1/departments/:id/activate -> 200 OK
    const actRes = await fetch(`${baseUrl}/departments/${deptId}/activate`, {
      method: 'POST',
      headers: csrfHeaders(managerCookie),
      body: JSON.stringify({}),
    });
    assert.strictEqual(actRes.status, 200);
    assertNoStore(actRes, 'activate department');
    const actBody = (await actRes.json()) as ApiResponse<DepartmentDto>;
    assert.strictEqual(actBody.data.isActive, true);

    // 10. Verify all 6 real audit log entries persisted in PostgreSQL (no-op skipped)
    const audits = await prisma.businessAuditLog.findMany({
      where: { resourceId: deptId },
      orderBy: { createdAt: 'asc' },
      select: { action: true },
    });
    assert.deepStrictEqual(
      audits.map((a) => a.action),
      [
        'DEPARTMENT_CREATED',
        'DEPARTMENT_UPDATED', // 6a omitted description (name/code updated)
        'DEPARTMENT_UPDATED', // 6c string description
        'DEPARTMENT_UPDATED', // 6d explicit null description
        'DEPARTMENT_DEACTIVATED',
        'DEPARTMENT_ACTIVATED',
      ],
    );
  });
});
