import assert from 'node:assert';
import { generateKeyPairSync, randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test, TestingModuleBuilder } from '@nestjs/testing';
import { UserStatus } from '@prisma/client';
import { AppModule } from '../../src/app.module';
import {
  ACCESS_TOKEN_COOKIE_NAME,
  CSRF_REQUESTED_WITH_VALUE,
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
  DatabaseIdentity,
  FixtureTracker,
  verifyTargetDatabase,
} from '../integration/postgres-test-harness';

export const E2E_ALLOWED_ORIGIN = 'http://localhost:3000';
export const E2E_DEFAULT_PASSWORD = 'E2eAccessMgmtPassword!2026';

export const CANONICAL_TEST_PERMISSIONS: ReadonlyArray<{
  resource: string;
  action: string;
  key: string;
  description: string;
}> = [
  {
    resource: 'permissions',
    action: 'read',
    key: 'permissions.read',
    description: 'Read canonical permission catalog',
  },
  {
    resource: 'roles',
    action: 'read',
    key: 'roles.read',
    description: 'Read roles and role permission mappings',
  },
  {
    resource: 'roles',
    action: 'manage',
    key: 'roles.manage',
    description: 'Manage custom roles and role permissions',
  },
  {
    resource: 'roles',
    action: 'assign',
    key: 'roles.assign',
    description: 'Assign and revoke roles on internal users',
  },
  {
    resource: 'users',
    action: 'read',
    key: 'users.read',
    description: 'Read internal users',
  },
  {
    resource: 'vacancies',
    action: 'read',
    key: 'vacancies.read',
    description: 'Read job vacancies',
  },
  {
    resource: 'vacancies',
    action: 'create',
    key: 'vacancies.create',
    description: 'Create job vacancies',
  },
];

export interface LoggedInHttpActor {
  readonly userId: string;
  readonly email: string;
  readonly sessionId: string;
  readonly accessToken: string;
  readonly cookieHeader: string;
  readonly bearerHeaders: Record<string, string>;
  readonly cookieCsrfHeaders: Record<string, string>;
}

export interface AccessManagementE2eContext {
  readonly runId: string;
  readonly app: NestExpressApplication;
  readonly baseUrl: string;
  readonly prisma: PrismaService;
  readonly passwordHasher: Argon2PasswordHasher;
  readonly tokenService: Rs256TokenService;
  readonly tracker: FixtureTracker;
  readonly dbIdentity: DatabaseIdentity;
  readonly permissionIdsByKey: ReadonlyMap<string, string>;
  readonly systemRoleIdsBySlug: ReadonlyMap<string, string>;
  createUser(opts?: {
    status?: UserStatus;
    deletedAt?: Date | null;
    roleSlugs?: readonly string[];
    emailPrefix?: string;
    name?: string;
  }): Promise<{ id: string; email: string; password: string }>;
  login(email: string, password?: string): Promise<LoggedInHttpActor>;
  closeAndCleanup(): Promise<void>;
}

function extractCookieValue(
  res: globalThis.Response,
  cookieName: string,
): string | null {
  const rawList = res.headers.getSetCookie();
  for (const raw of rawList) {
    const firstSegment = raw.split(';')[0]?.trim() ?? '';
    const eqIdx = firstSegment.indexOf('=');
    if (eqIdx <= 0) continue;
    const name = firstSegment.slice(0, eqIdx).trim();
    if (name === cookieName) {
      return firstSegment.slice(eqIdx + 1).trim();
    }
  }
  return null;
}

export function assertNoStoreHeaders(
  res: globalThis.Response,
  label: string,
): void {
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

/**
 * Boots a real NestJS AppModule connected to the verified development PostgreSQL
 * database (`mso_recruitment` on localhost:5432, schema `public`).
 * All test data is tracked per run and strictly cleaned up on close.
 */
export async function bootAccessManagementE2eContext(options?: {
  customizeBuilder?: (builder: TestingModuleBuilder) => TestingModuleBuilder;
  seedCanonicalPermissions?: boolean;
}): Promise<AccessManagementE2eContext> {
  const runId = `e2e3c3c-${randomUUID().slice(0, 8)}`;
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
  process.env.CORS_ORIGIN = E2E_ALLOWED_ORIGIN;

  let builder = Test.createTestingModule({
    imports: [AppModule],
  });
  if (options?.customizeBuilder) {
    builder = options.customizeBuilder(builder);
  }

  const moduleRef = await builder.compile();
  const app = moduleRef.createNestApplication<NestExpressApplication>();
  configureHttpApp(app, E2E_ALLOWED_ORIGIN);
  await app.init();
  await app.listen(0, '127.0.0.1');

  const address = app.getHttpServer().address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${address.port}/api/v1`;

  const prisma = moduleRef.get(PrismaService);
  const passwordHasher =
    moduleRef.get<Argon2PasswordHasher>(PASSWORD_HASHER_PORT);
  const tokenService = moduleRef.get<Rs256TokenService>(TOKEN_SERVICE_PORT);
  const tracker = new FixtureTracker();

  const dbIdentity = await verifyTargetDatabase(prisma);
  assert.strictEqual(
    process.env.NODE_ENV,
    'test',
    'NODE_ENV must be "test" during E2E execution',
  );

  // Load the 5 existing seeded system roles (read-only lookup, never deleted)
  const systemRoleRows = await prisma.role.findMany({
    where: {
      slug: {
        in: [
          'super-admin',
          'hr-manager',
          'recruiter',
          'interviewer',
          'management',
        ],
      },
    },
    select: { id: true, slug: true },
  });
  const systemRoleIdsBySlug = new Map<string, string>();
  for (const r of systemRoleRows) {
    systemRoleIdsBySlug.set(r.slug, r.id);
  }
  assert.strictEqual(
    systemRoleIdsBySlug.size,
    5,
    'All 5 seeded system roles must exist in mso_recruitment.',
  );

  // Ensure canonical permissions exist for the test run; track ONLY newly created ones
  // and track every temporary role_permissions mapping we add on existing system roles.
  const permissionIdsByKey = new Map<string, string>();
  const addedSystemRolePermissions: Array<{
    roleId: string;
    permissionId: string;
  }> = [];

  if (options?.seedCanonicalPermissions !== false) {
    for (const spec of CANONICAL_TEST_PERMISSIONS) {
      const existing = await prisma.permission.findUnique({
        where: { key: spec.key },
        select: { id: true },
      });
      if (existing) {
        permissionIdsByKey.set(spec.key, existing.id);
      } else {
        const created = await tracker.createTestPermission(prisma, spec);
        permissionIdsByKey.set(spec.key, created.id);
      }
    }

    const bindSystemRolePerm = async (roleSlug: string, permKey: string) => {
      const roleId = systemRoleIdsBySlug.get(roleSlug);
      const permissionId = permissionIdsByKey.get(permKey);
      assert.ok(roleId && permissionId);
      const exists = await prisma.rolePermission.findUnique({
        where: { roleId_permissionId: { roleId, permissionId } },
      });
      if (!exists) {
        await prisma.rolePermission.create({
          data: { roleId, permissionId },
        });
        addedSystemRolePermissions.push({ roleId, permissionId });
      }
    };

    // Super Admin receives all canonical test permissions
    for (const spec of CANONICAL_TEST_PERMISSIONS) {
      await bindSystemRolePerm('super-admin', spec.key);
    }

    // HR Manager receives canonical HRM baseline: roles.assign, users.read, vacancies.read, vacancies.create
    for (const key of [
      'roles.assign',
      'users.read',
      'vacancies.read',
      'vacancies.create',
    ]) {
      await bindSystemRolePerm('hr-manager', key);
    }

    // Recruiter receives vacancies.read, vacancies.create (no RBAC permissions)
    for (const key of ['vacancies.read', 'vacancies.create']) {
      await bindSystemRolePerm('recruiter', key);
    }
  }

  const sharedPasswordHash = await passwordHasher.hash(E2E_DEFAULT_PASSWORD);
  const testRunUa = `RMS-E2E-${runId}`;

  const createUser: AccessManagementE2eContext['createUser'] = async (opts) => {
    const user = await tracker.createTestUser(prisma, {
      status: opts?.status ?? UserStatus.ACTIVE,
      deletedAt: opts?.deletedAt ?? null,
      emailPrefix: opts?.emailPrefix ?? runId,
      name: opts?.name ?? `E2E User ${runId}`,
    });

    await prisma.user.update({
      where: { id: user.id },
      data: { passwordHash: sharedPasswordHash },
    });

    if (opts?.roleSlugs && opts.roleSlugs.length > 0) {
      const roles = await prisma.role.findMany({
        where: { slug: { in: [...opts.roleSlugs] } },
        select: { id: true, slug: true },
      });
      assert.strictEqual(
        roles.length,
        opts.roleSlugs.length,
        `Not all requested roles were found: ${opts.roleSlugs.join(', ')}`,
      );
      for (const role of roles) {
        await prisma.userRole.create({
          data: { userId: user.id, roleId: role.id },
        });
      }
    }

    return {
      id: user.id,
      email: user.email,
      password: E2E_DEFAULT_PASSWORD,
    };
  };

  const login: AccessManagementE2eContext['login'] = async (
    email,
    password = E2E_DEFAULT_PASSWORD,
  ) => {
    const res = await fetch(`${baseUrl}/auth/login`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'user-agent': testRunUa,
      },
      body: JSON.stringify({ email, password }),
    });
    assert.strictEqual(
      res.status,
      200,
      `Expected 200 on login for ${email}, got ${res.status}`,
    );

    const accessToken = extractCookieValue(res, ACCESS_TOKEN_COOKIE_NAME);
    assert.ok(accessToken, 'Expected access_token cookie on login response');

    const body = (await res.json()) as {
      data: { user: { id: string }; sessionId: string };
    };

    const cookieHeader = `${ACCESS_TOKEN_COOKIE_NAME}=${accessToken}`;
    return {
      userId: body.data.user.id,
      email,
      sessionId: body.data.sessionId,
      accessToken,
      cookieHeader,
      bearerHeaders: {
        authorization: `Bearer ${accessToken}`,
        'user-agent': testRunUa,
      },
      cookieCsrfHeaders: {
        cookie: cookieHeader,
        origin: E2E_ALLOWED_ORIGIN,
        'x-requested-with': CSRF_REQUESTED_WITH_VALUE,
        'user-agent': testRunUa,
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

      for (const mapping of addedSystemRolePermissions) {
        await prisma.rolePermission.deleteMany({
          where: {
            roleId: mapping.roleId,
            permissionId: mapping.permissionId,
          },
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
    passwordHasher,
    tokenService,
    tracker,
    dbIdentity,
    permissionIdsByKey,
    systemRoleIdsBySlug,
    createUser,
    login,
    closeAndCleanup,
  };
}
