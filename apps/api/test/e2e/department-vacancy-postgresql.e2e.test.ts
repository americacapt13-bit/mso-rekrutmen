import 'reflect-metadata';
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert';
import { generateKeyPairSync, randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { UserStatus } from '@prisma/client';
import type { ApiErrorResponse, ApiResponse, PaginatedResponse } from '@repo/shared-types';
import { AppModule } from '../../src/app.module';
import { ACCESS_TOKEN_COOKIE_NAME, CSRF_REQUESTED_WITH_VALUE } from '../../src/common/http';
import { configureHttpApp } from '../../src/common/http/configure-http-app';
import { PrismaService, resolvePrismaClient } from '../../src/infrastructure/database';
import { PASSWORD_HASHER_PORT, CLOCK_PORT } from '../../src/infrastructure/di/port.tokens';
import type { Argon2PasswordHasher } from '../../src/infrastructure/services';
import type { DepartmentDto } from '../../src/modules/vacancy/application';
import { PrismaDepartmentRepository } from '../../src/infrastructure/repositories';
import { DEPARTMENT_REPOSITORY_PORT } from '../../src/infrastructure/di/port.tokens';
import {
  createDeferred,
  createDisposablePostgresSchema,
  DisposablePostgresSchema,
  withTimeout,
  FixtureTracker,
} from '../integration/postgres-test-harness';

const ALLOWED_ORIGIN = 'http://localhost:3000';
const TEST_PASSWORD = 'E2eDeptPassword!2026';

function extractCookieValue(res: globalThis.Response, cookieName: string): string | null {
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
    `Expected Cache-Control: no-store on ${label}`
  );
  assert.strictEqual(
    res.headers.get('pragma'),
    'no-cache',
    `Expected Pragma: no-cache on ${label}`
  );
}

describe('Stage 4A.8 - Department and Vacancy PostgreSQL HTTP E2E', () => {
  const runId = `E2E4A8_${randomUUID().replace(/-/g, '').slice(0, 6).toUpperCase()}`;
  const testRunUa = `RMS-E2E-4A8-${runId}`;
  const tracker = new FixtureTracker();

  const ownedVacancyIds = new Set<string>();
  let departmentRepo: PrismaDepartmentRepository;
  let baseline: number[];
  const ownedDepartmentIds = new Set<string>();
  const ownedRolePermissionPairs: Array<{ roleId: string; permissionId: string }> = [];
  const ownedUserRolePairs: Array<{ userId: string; roleId: string }> = [];

  const envKeys = [
    'DATABASE_URL',
    'NODE_ENV',
    'JWT_PRIVATE_KEY',
    'JWT_PUBLIC_KEY',
    'JWT_KEY_ID',
    'JWT_ISSUER',
    'JWT_AUDIENCE',
    'CORS_ORIGIN',
  ] as const;
  const prevEnv: Record<string, string | undefined> = {};

  let disposableSchema: DisposablePostgresSchema | null = null;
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

  async function ensurePermission(resource: string, action: string): Promise<string> {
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

  async function createActorAndLogin(prefix: string, roleIds: readonly string[]): Promise<string> {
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
    const vacancies = await prisma.jobVacancy.findMany({
      where: { createdById: { in: [...tracker.userIds] } },
      select: { id: true },
    });
    for (const vacancy of vacancies) ownedVacancyIds.add(vacancy.id);
    await prisma.businessAuditLog.deleteMany({
      where: { resourceId: { in: [...ownedVacancyIds] } },
    });
    await prisma.jobVacancy.deleteMany({ where: { id: { in: [...ownedVacancyIds] } } });
    const departments = await prisma.businessAuditLog.findMany({
      where: { actorId: { in: [...tracker.userIds] }, action: 'DEPARTMENT_CREATED' },
      select: { resourceId: true },
    });
    for (const department of departments) ownedDepartmentIds.add(department.resourceId);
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
    if (baseline)
      assert.deepStrictEqual(
        await tableCounts(),
        baseline,
        'All table counts must return to their baseline'
      );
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
    disposableSchema = await createDisposablePostgresSchema('stage4a8_e2e');
    process.env.DATABASE_URL = disposableSchema.databaseUrl;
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

    await disposableSchema.verifyClientIsolation(prisma);
    baseline = await tableCounts();
    departmentRepo = moduleRef.get(DEPARTMENT_REPOSITORY_PORT);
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

    const vacancyPermissions = await Promise.all(
      ['read', 'create', 'update', 'publish', 'close', 'archive'].map((action) =>
        ensurePermission('vacancies', action)
      )
    );
    for (const permId of [permReadId, permManageId, ...vacancyPermissions]) {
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

    const vacancyRead = await ensurePermission('vacancies', 'read');
    await prisma.rolePermission.create({
      data: { roleId: readerRole.id, permissionId: vacancyRead },
    });
    ownedRolePermissionPairs.push({ roleId: readerRole.id, permissionId: vacancyRead });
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
      if (disposableSchema) {
        await disposableSchema.drop();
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

  async function tableCounts(): Promise<number[]> {
    return Promise.all([
      prisma.user.count(),
      prisma.userSession.count(),
      prisma.userRole.count(),
      prisma.role.count(),
      prisma.permission.count(),
      prisma.rolePermission.count(),
      prisma.department.count(),
      prisma.jobVacancy.count(),
      prisma.businessAuditLog.count(),
      prisma.securityEventLog.count(),
    ]);
  }

  interface VacancyResponse {
    id: string;
    slug: string;
    title: string;
    status: string;
    publishedAt: string | null;
    updatedAt: string;
    closedAt: string | null;
    closedById: string | null;
    departmentId: string;
    description: string;
    department?: { id: string; name: string; code: string };
  }

  async function request<T>(
    path: string,
    method = 'GET',
    body?: unknown,
    expected = 200,
    cookie = managerCookie,
    error?: string
  ): Promise<T> {
    const response = await fetch(baseUrl + path, {
      method,
      headers: csrfHeaders(cookie),
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(15000),
    });
    const payload = (await response.json()) as ApiResponse<T> & ApiErrorResponse;
    // Track successful creates before asserting so failures still clean up owned rows.
    if (method === 'POST' && response.status === 201) {
      const id = (payload.data as { id: string }).id;
      if (path === '/departments') ownedDepartmentIds.add(id);
      if (path === '/vacancies') ownedVacancyIds.add(id);
    }
    assert.strictEqual(response.status, expected, JSON.stringify(payload));
    if (!path.startsWith('/public/')) assertNoStore(response, path);
    if (error) assert.strictEqual(payload.error, error);
    return payload.data;
  }

  async function department(): Promise<DepartmentDto> {
    return request(
      '/departments',
      'POST',
      {
        name: runId + ' Department',
        code: 'T' + randomUUID().replace(/-/g, '').slice(0, 15),
      },
      201
    );
  }

  function vacancyBody(departmentId: string) {
    return {
      departmentId,
      title: runId + ' Engineer',
      slug: 'e2e-' + randomUUID(),
      description: 'Build services',
      requirements: 'TypeScript',
      workLocation: 'Jakarta',
      closingAt: new Date(Date.now() + 86400000).toISOString(),
    };
  }

  async function vacancy(departmentId: string): Promise<VacancyResponse> {
    return request('/vacancies', 'POST', vacancyBody(departmentId), 201);
  }

  it('enforces real-cookie authorization, CSRF, strict validation, unique slugs and internal pagination', async () => {
    const dept = await department();
    const body = vacancyBody(dept.id);
    await request('/vacancies', 'GET', undefined, 401, '');
    await request('/vacancies', 'GET', undefined, 403, noPermCookie);
    for (const [path, method, permissionBody] of [
      ['/vacancies', 'POST', body],
      ['/vacancies/' + randomUUID(), 'PATCH', { title: 'Blocked' }],
      ...['publish', 'close', 'archive'].map((action) => [
        '/vacancies/' + randomUUID() + '/' + action,
        'POST',
        {},
      ]),
    ] as const) {
      await request(path as string, method as string, permissionBody, 403, readerCookie);
    }
    const csrf = await fetch(baseUrl + '/vacancies', {
      method: 'POST',
      headers: {
        cookie: managerCookie,
        'content-type': 'application/json',
        'user-agent': testRunUa,
      },
      body: JSON.stringify(body),
    });
    assert.strictEqual(csrf.status, 403);
    assertNoStore(csrf, 'CSRF rejection');
    await request('/vacancies', 'POST', { ...body, status: 'PUBLISHED' }, 400);
    await request('/vacancies/not-a-uuid', 'GET', undefined, 400);
    await request('/vacancies/' + randomUUID(), 'GET', undefined, 404);
    const created = await request<VacancyResponse>('/vacancies', 'POST', body, 201);
    await request('/vacancies', 'POST', body, 409, managerCookie, 'DUPLICATE_VACANCY_SLUG');
    const detail = await request<VacancyResponse>(
      '/vacancies/' + created.id,
      'GET',
      undefined,
      200,
      readerCookie
    );
    assert.strictEqual(detail.status, 'DRAFT');
    const list = await request<PaginatedResponse<VacancyResponse>>(
      '/vacancies?departmentId=' + dept.id + '&status=DRAFT&employmentType=FULL_TIME&page=1&limit=1'
    );
    assert.strictEqual(list.items[0].id, created.id);
    assert.strictEqual(list.meta.total, 1);
    await request('/public/vacancies/' + created.slug, 'GET', undefined, 404, '');
    await request('/public/vacancies/!', 'GET', undefined, 404, '');
  });

  it('covers all twelve approved published-edit and lifecycle scenarios with persisted audit snapshots', async () => {
    const dept = await department();
    const target = await department();
    const draft = await vacancy(dept.id);
    const path = '/vacancies/' + draft.id;
    const nextSlug = 'edited-' + randomUUID();
    await request(path, 'PATCH', { title: 'Draft edited', slug: nextSlug });
    const published = await request<VacancyResponse>(path + '/publish', 'POST', {});
    const auditCount = await prisma.businessAuditLog.count({ where: { resourceId: draft.id } });
    await request(path + '/publish', 'POST', {}, 400, managerCookie, 'INVALID_VACANCY_TRANSITION');
    await request(path, 'PATCH', { status: 'DRAFT' }, 400);
    await request(
      path,
      'PATCH',
      { slug: 'changed-' + randomUUID() },
      400,
      managerCookie,
      'INVALID_VACANCY_TRANSITION'
    );
    const unchanged = await request<VacancyResponse>(path);
    assert.strictEqual(unchanged.updatedAt, published.updatedAt);
    assert.strictEqual(unchanged.slug, nextSlug);
    assert.strictEqual(
      await prisma.businessAuditLog.count({ where: { resourceId: draft.id } }),
      auditCount
    );

    const edited = await request<VacancyResponse>(path, 'PATCH', {
      title: runId + ' Senior Engineer',
      description: 'Updated public description',
      closingAt: new Date(Date.now() + 172800000).toISOString(),
    });
    assert.strictEqual(edited.publishedAt, published.publishedAt);
    assert.strictEqual(edited.status, 'PUBLISHED');
    const publicPath = '/public/vacancies/' + nextSlug;
    const publicDetail = await request<VacancyResponse>(publicPath, 'GET', undefined, 200, '');
    assert.strictEqual(publicDetail.title, edited.title);
    assert.strictEqual(publicDetail.description, 'Updated public description');
    const list = await request<PaginatedResponse<VacancyResponse>>(
      '/public/vacancies?departmentId=' + dept.id,
      'GET',
      undefined,
      200,
      ''
    );
    assert.strictEqual(list.items[0].title, edited.title);
    for (const dto of [publicDetail, list.items[0]]) {
      for (const key of [
        'status',
        'createdById',
        'closedAt',
        'closedById',
        'createdAt',
        'updatedAt',
      ]) {
        assert.strictEqual(Object.hasOwn(dto, key), false);
      }
    }
    assert.strictEqual(Object.hasOwn(publicDetail.department!, 'isActive'), false);
    const audit = await prisma.businessAuditLog.findFirstOrThrow({
      where: { resourceId: draft.id, action: 'VACANCY_UPDATED' },
      orderBy: { createdAt: 'desc' },
    });
    assert.strictEqual((audit.payloadBefore as { title: string }).title, 'Draft edited');
    assert.strictEqual((audit.payloadAfter as { title: string }).title, edited.title);
    assert.ok(tracker.userIds.has(audit.actorId!));

    await request('/departments/' + target.id + '/deactivate', 'POST', {});
    await request(
      path,
      'PATCH',
      { departmentId: target.id },
      400,
      managerCookie,
      'DEPARTMENT_INACTIVE'
    );
    await request('/departments/' + target.id + '/activate', 'POST', {});
    await request(path, 'PATCH', { departmentId: target.id });
    await request('/departments/' + target.id + '/deactivate', 'POST', {});
    await request(publicPath, 'GET', undefined, 200, '');
    const inactiveList = await request<PaginatedResponse<VacancyResponse>>(
      '/public/vacancies?departmentId=' + target.id,
      'GET',
      undefined,
      200,
      ''
    );
    assert.strictEqual(inactiveList.items[0].id, draft.id);
    await request(path, 'PATCH', { description: 'Edit with inactive department' });
    const closed = await request<VacancyResponse>(path + '/close', 'POST', { reason: 'Filled' });
    assert.ok(closed.closedAt);
    assert.ok(tracker.userIds.has(closed.closedById!));
    await request(
      path,
      'PATCH',
      { title: 'Blocked' },
      409,
      managerCookie,
      'VACANCY_ALREADY_CLOSED'
    );
    await request(publicPath, 'GET', undefined, 404, '');
    const archived = await request<VacancyResponse>(path + '/archive', 'POST', {});
    assert.strictEqual(archived.closedAt, closed.closedAt);
    assert.strictEqual(archived.closedById, closed.closedById);
    await request(
      path,
      'PATCH',
      { title: 'Blocked' },
      400,
      managerCookie,
      'INVALID_VACANCY_TRANSITION'
    );
    await request(publicPath, 'GET', undefined, 404, '');
  });

  it('rejects create and publish against inactive departments and hides scheduled or expired vacancies', async () => {
    const dept = await department();
    const draft = await vacancy(dept.id);
    await request('/departments/' + dept.id, 'PATCH', {
      name: 'Renamed department',
      code: dept.code,
    });
    await request('/departments/' + dept.id + '/deactivate', 'POST', {});
    await request(
      '/vacancies',
      'POST',
      vacancyBody(dept.id),
      400,
      managerCookie,
      'DEPARTMENT_INACTIVE'
    );
    await request(
      '/vacancies/' + draft.id + '/publish',
      'POST',
      {},
      400,
      managerCookie,
      'DEPARTMENT_INACTIVE'
    );
    await request('/departments/' + dept.id + '/activate', 'POST', {});
    const scheduledAt = new Date(Date.now() + 3600000).toISOString();
    await request('/vacancies/' + draft.id + '/publish', 'POST', { publishedAt: scheduledAt });
    await request('/public/vacancies/' + draft.slug, 'GET', undefined, 404, '');
    const expired = await vacancy(dept.id);
    await request('/vacancies/' + expired.id, 'PATCH', {
      closingAt: new Date(Date.now() - 1000).toISOString(),
    });
    await request('/vacancies/' + expired.id + '/publish', 'POST', {
      publishedAt: new Date(Date.now() - 3600000).toISOString(),
    });
    await request('/public/vacancies/' + expired.slug, 'GET', undefined, 404, '');
    const list = await request<PaginatedResponse<VacancyResponse>>(
      '/public/vacancies?departmentId=' + dept.id,
      'GET',
      undefined,
      200,
      ''
    );
    assert.deepStrictEqual(list.items, []);
  });

  it('enforces the exclusive deadline at minus one, exact and plus one millisecond through public HTTP', async () => {
    const dept = await department();
    const draft = await vacancy(dept.id);
    await request('/vacancies/' + draft.id + '/publish', 'POST', {});
    const row = await prisma.jobVacancy.findUniqueOrThrow({ where: { id: draft.id } });
    const clock = app.get<{ now(): Date }>(CLOCK_PORT);
    const original = clock.now;
    try {
      for (const offset of [-1, 0, 1]) {
        clock.now = () => new Date(row.closingAt!.getTime() + offset);
        await request(
          '/public/vacancies/' + draft.slug,
          'GET',
          undefined,
          offset < 0 ? 200 : 404,
          ''
        );
        const list = await request<PaginatedResponse<VacancyResponse>>(
          '/public/vacancies?departmentId=' + dept.id,
          'GET',
          undefined,
          200,
          ''
        );
        assert.strictEqual(list.items.length, offset < 0 ? 1 : 0);
      }
    } finally {
      clock.now = original;
    }
  });

  async function waitForBlockedTransaction(blockerPid: number): Promise<void> {
    for (let attempt = 0; attempt < 100; attempt++) {
      const rows = await prisma.$queryRaw<Array<{ blocked: boolean }>>`
        SELECT EXISTS (
          SELECT 1 FROM pg_stat_activity
          WHERE datname = current_database() AND wait_event_type = 'Lock'
          AND ${blockerPid}::integer = ANY(pg_blocking_pids(pid))
        ) AS blocked
      `;
      if (rows[0].blocked) return;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    assert.fail('Expected PostgreSQL lock contention');
  }

  for (const operation of ['create', 'publish'] as const) {
    for (const first of ['vacancy', 'deactivate'] as const) {
      it(`serializes ${operation} versus department deactivation when ${first} acquires the row lock first`, async () => {
        const dept = await department();
        const draft = operation === 'publish' ? await vacancy(dept.id) : undefined;
        const acquired = createDeferred<number>();
        const release = createDeferred();
        // Pause the real adapter immediately after its database lock is acquired.
        const method = first === 'vacancy' ? 'findByIdForShare' : 'findByIdForUpdate';
        const original = departmentRepo[method].bind(departmentRepo);
        departmentRepo[method] = async (id, tx) => {
          const result = await original(id, tx);
          if (id === dept.id) {
            const rows = await resolvePrismaClient(prisma, tx).$queryRaw<
              Array<{ pid: number }>
            >`SELECT pg_backend_pid() AS pid`;
            acquired.resolve(rows[0].pid);
            await release.promise;
          }
          return result;
        };
        const operate = () =>
          operation === 'create'
            ? request(
                '/vacancies',
                'POST',
                vacancyBody(dept.id),
                first === 'vacancy' ? 201 : 400,
                managerCookie,
                first === 'deactivate' ? 'DEPARTMENT_INACTIVE' : undefined
              )
            : request(
                '/vacancies/' + draft!.id + '/publish',
                'POST',
                {},
                first === 'vacancy' ? 200 : 400,
                managerCookie,
                first === 'deactivate' ? 'DEPARTMENT_INACTIVE' : undefined
              );
        const deactivate = () => request('/departments/' + dept.id + '/deactivate', 'POST', {});
        const pending: Promise<unknown>[] = [];
        try {
          pending.push(first === 'vacancy' ? operate() : deactivate());
          const blockerPid = await withTimeout(acquired.promise, 5000, 'first row lock');
          pending.push(first === 'vacancy' ? deactivate() : operate());
          await waitForBlockedTransaction(blockerPid);
        } finally {
          release.resolve();
          departmentRepo[method] = original;
          await Promise.all(pending);
        }
        assert.strictEqual(
          (await prisma.department.findUniqueOrThrow({ where: { id: dept.id } })).isActive,
          false
        );
        if (draft) {
          const row = await prisma.jobVacancy.findUniqueOrThrow({ where: { id: draft.id } });
          assert.strictEqual(row.status, first === 'vacancy' ? 'PUBLISHED' : 'DRAFT');
        }
      });
    }
  }

  it('blocks HTTP close behind a shared vacancy lock and persists closure after release', async () => {
    const dept = await department();
    const draft = await vacancy(dept.id);
    await request('/vacancies/' + draft.id + '/publish', 'POST', {});
    const acquired = createDeferred<number>();
    const release = createDeferred();
    const shared = prisma.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT id FROM job_vacancies WHERE id = ${draft.id}::uuid FOR SHARE`;
        const rows = await tx.$queryRaw<Array<{ pid: number }>>`SELECT pg_backend_pid() AS pid`;
        acquired.resolve(rows[0].pid);
        await release.promise;
      },
      { timeout: 15000 }
    );
    let closing: Promise<VacancyResponse> | undefined;
    try {
      const blockerPid = await withTimeout(acquired.promise, 5000, 'vacancy share lock');
      closing = request('/vacancies/' + draft.id + '/close', 'POST', {});
      await waitForBlockedTransaction(blockerPid);
      assert.strictEqual(
        (await prisma.jobVacancy.findUniqueOrThrow({ where: { id: draft.id } })).status,
        'PUBLISHED'
      );
    } finally {
      release.resolve();
      await shared;
      if (closing) await closing;
    }
    assert.strictEqual(
      (await prisma.jobVacancy.findUniqueOrThrow({ where: { id: draft.id } })).status,
      'CLOSED'
    );
  });
});
