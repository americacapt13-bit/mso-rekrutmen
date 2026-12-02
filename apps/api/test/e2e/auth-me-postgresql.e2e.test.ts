import 'reflect-metadata';
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert';
import { generateKeyPairSync, randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { UserStatus } from '@prisma/client';
import type { ApiErrorResponse, ApiResponse } from '@repo/shared-types';
import { AppModule } from '../../src/app.module';
import type { MenuRecord } from '../../src/application/ports';
import {
  ACCESS_TOKEN_COOKIE_NAME,
  CSRF_REQUESTED_WITH_VALUE,
} from '../../src/common/http';
import { configureHttpApp } from '../../src/common/http/configure-http-app';
import { PrismaService } from '../../src/infrastructure/database';
import { PASSWORD_HASHER_PORT } from '../../src/infrastructure/di/port.tokens';
import type { Argon2PasswordHasher } from '../../src/infrastructure/services';
import type { GetCurrentUserResult } from '../../src/modules/identity-access/application';
import {
  FixtureTracker,
  verifyTargetDatabase,
} from '../integration/postgres-test-harness';

const ALLOWED_ORIGIN = 'http://localhost:3000';
const TEST_PASSWORD = 'E2eAuthMePassword!2026';

interface LoggedInSession {
  readonly accessToken: string;
  readonly cookieHeader: string;
  readonly sessionId: string;
}

interface OwnedMenuSpec {
  readonly id?: string;
  readonly parentId?: string | null;
  readonly label: string;
  readonly routeName: string | null;
  readonly icon?: string | null;
  readonly sortOrder: number;
  readonly isVisible?: boolean;
  readonly isActive?: boolean;
  readonly permissionIds?: readonly string[];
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

function assertNoStoreHeaders(res: globalThis.Response, label: string): void {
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

function assertZeroCredentialLeakage(
  rawBody: string,
  forbiddenSecrets: readonly string[],
  label: string,
): void {
  const lower = rawBody.toLowerCase();
  const forbiddenKeys = [
    'passwordhash',
    'password_hash',
    'refreshtoken',
    'refresh_token',
    'tokenhash',
    'token_hash',
    'accesstoken',
    'access_token',
    'argon2',
  ];
  for (const key of forbiddenKeys) {
    assert.strictEqual(
      lower.includes(key),
      false,
      `Response for ${label} must not contain sensitive key "${key}"`,
    );
  }
  for (const secret of forbiddenSecrets) {
    if (secret.length > 0) {
      assert.strictEqual(
        rawBody.includes(secret),
        false,
        `Response for ${label} must not leak secret value`,
      );
    }
  }
}

function collectMenuIds(nodes: readonly MenuRecord[]): string[] {
  return nodes.map((node) => node.id);
}

function getChildrenByParentId(
  nodes: readonly MenuRecord[],
  parentId: string,
): MenuRecord[] {
  return nodes.filter((node) => node.parentId === parentId);
}

describe('Stage 3C.5-D — PostgreSQL-Backed HTTP E2E: GET /api/v1/auth/me', () => {
  const runId = `e2e3c5d-${randomUUID().slice(0, 8)}`;
  const testRunUa = `RMS-E2E-3C5D-${runId}`;
  const tracker = new FixtureTracker();

  // Explicit ownership tracking for menu, menu_permissions, role_permissions, and user_roles
  const ownedMenuIds = new Set<string>();
  const ownedMenuPermissionPairs: Array<{
    menuId: string;
    permissionId: string;
  }> = [];
  const ownedRolePermissionPairs: Array<{
    roleId: string;
    permissionId: string;
  }> = [];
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
  let passwordHasher: Argon2PasswordHasher;
  let sharedPasswordHash: string;

  // Test-owned permissions (never mutating canonical/existing permissions)
  let permAlpha: { id: string; key: string };
  let permBeta: { id: string; key: string };
  let permGamma: { id: string; key: string };
  let permDelta: { id: string; key: string };
  let permInactiveOnly: { id: string; key: string };

  // Test-owned roles (never mutating existing system roles)
  let roleA: { id: string; slug: string; name: string };
  let roleB: { id: string; slug: string; name: string };
  let roleInactive: { id: string; slug: string; name: string };

  // Test-owned menu IDs populated in before()
  const menuIds = {
    publicLeaf: '',
    emptyPublicContainer: '',
    alphaLeaf: '',
    gammaLeaf: '',
    deltaLeaf: '',
    inactiveRoleLeaf: '',
    orPermLeaf: '',
    containerWithChildren: '',
    containerChildAlpha: '',
    containerChildDelta: '',
    containerEmptyGated: '',
    containerEmptyGatedChild: '',
    inactiveParent: '',
    inactiveParentChild: '',
    inactiveParentGrandchild: '',
    hiddenParent: '',
    hiddenParentChild: '',
    orderTieLabelA: '',
    orderTieLabelB: '',
    orderTieIdLow: '',
    orderTieIdHigh: '',
  };

  async function createOwnedMenu(spec: OwnedMenuSpec): Promise<string> {
    const id = spec.id ?? randomUUID();
    await prisma.menu.create({
      data: {
        id,
        parentId: spec.parentId ?? null,
        label: spec.label,
        routeName: spec.routeName,
        icon: spec.icon ?? null,
        sortOrder: spec.sortOrder,
        isVisible: spec.isVisible ?? true,
        isActive: spec.isActive ?? true,
      },
    });
    ownedMenuIds.add(id);

    if (spec.permissionIds && spec.permissionIds.length > 0) {
      for (const permissionId of spec.permissionIds) {
        await prisma.menuPermission.create({
          data: { menuId: id, permissionId },
        });
        ownedMenuPermissionPairs.push({ menuId: id, permissionId });
      }
    }
    return id;
  }

  async function bindOwnedRolePermission(
    roleId: string,
    permissionId: string,
  ): Promise<void> {
    await prisma.rolePermission.create({
      data: { roleId, permissionId },
    });
    ownedRolePermissionPairs.push({ roleId, permissionId });
  }

  async function unbindOwnedRolePermission(
    roleId: string,
    permissionId: string,
  ): Promise<void> {
    await prisma.rolePermission.delete({
      where: { roleId_permissionId: { roleId, permissionId } },
    });
  }

  async function createOwnedUser(opts?: {
    status?: UserStatus;
    roleIds?: readonly string[];
    emailPrefix?: string;
    name?: string;
  }): Promise<{ id: string; email: string; name: string }> {
    const created = await tracker.createTestUser(prisma, {
      status: opts?.status ?? UserStatus.ACTIVE,
      emailPrefix: opts?.emailPrefix ?? runId,
      name: opts?.name ?? `E2E AuthMe ${runId}`,
    });
    await prisma.user.update({
      where: { id: created.id },
      data: { passwordHash: sharedPasswordHash },
    });

    if (opts?.roleIds && opts.roleIds.length > 0) {
      for (const roleId of opts.roleIds) {
        await prisma.userRole.create({
          data: { userId: created.id, roleId },
        });
        ownedUserRolePairs.push({ userId: created.id, roleId });
      }
    }

    return { id: created.id, email: created.email, name: created.name };
  }

  async function loginViaHttp(email: string): Promise<LoggedInSession> {
    const res = await fetch(`${baseUrl}/auth/login`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'user-agent': testRunUa,
      },
      body: JSON.stringify({ email, password: TEST_PASSWORD }),
    });
    assert.strictEqual(
      res.status,
      200,
      `Expected login 200 for ${email}, got ${res.status}`,
    );

    const accessToken = extractCookieValue(res, ACCESS_TOKEN_COOKIE_NAME);
    assert.ok(accessToken, 'Login must set access_token HttpOnly cookie');

    const latestSession = await prisma.userSession.findFirst({
      where: { user: { email } },
      orderBy: { createdAt: 'desc' },
      select: { id: true },
    });
    assert.ok(latestSession, 'Login must persist a user_sessions row');

    return {
      accessToken,
      cookieHeader: `${ACCESS_TOKEN_COOKIE_NAME}=${accessToken}`,
      sessionId: latestSession.id,
    };
  }

  async function getMe(headers: Record<string, string> = {}) {
    const res = await fetch(`${baseUrl}/auth/me`, {
      method: 'GET',
      headers: {
        'user-agent': testRunUa,
        ...headers,
      },
    });
    const rawBody = await res.text();
    const json = JSON.parse(rawBody) as
      | ApiResponse<GetCurrentUserResult>
      | ApiErrorResponse;
    return { res, rawBody, json };
  }

  async function cleanupOwnedFixtures(): Promise<void> {
    if (!prisma) {
      return;
    }

    // 1. Delete owned menu_permissions by explicit pairs
    for (const pair of ownedMenuPermissionPairs) {
      await prisma.menuPermission.deleteMany({
        where: {
          menuId: pair.menuId,
          permissionId: pair.permissionId,
        },
      });
    }

    // 2. Break parent links on owned menus only, then delete owned menus only
    const menuIdList = Array.from(ownedMenuIds);
    if (menuIdList.length > 0) {
      await prisma.menu.updateMany({
        where: { id: { in: menuIdList } },
        data: { parentId: null },
      });
      await prisma.menu.deleteMany({
        where: { id: { in: menuIdList } },
      });
    }

    // 3. Delete sessions belonging strictly to owned test users
    const userIdList = Array.from(tracker.userIds);
    if (userIdList.length > 0) {
      await prisma.userSession.deleteMany({
        where: { userId: { in: userIdList } },
      });
    }

    // 4. Delete security_event_logs created strictly by owned test users or this test run's unique User-Agent
    await prisma.securityEventLog.deleteMany({
      where: {
        OR: [
          ...(userIdList.length > 0 ? [{ userId: { in: userIdList } }] : []),
          { userAgent: testRunUa },
        ],
      },
    });

    // 5. Delete owned user_roles by explicit pairs
    for (const pair of ownedUserRolePairs) {
      await prisma.userRole.deleteMany({
        where: { userId: pair.userId, roleId: pair.roleId },
      });
    }

    // 6. Delete owned role_permissions by explicit pairs
    for (const pair of ownedRolePermissionPairs) {
      await prisma.rolePermission.deleteMany({
        where: { roleId: pair.roleId, permissionId: pair.permissionId },
      });
    }

    // 7. Delete owned roles, permissions, users, and any audit logs via FixtureTracker
    await tracker.cleanup(prisma);
  }

  before(async () => {
    for (const key of envKeys) {
      prevEnv[key] = process.env[key];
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
    passwordHasher =
      moduleRef.get<Argon2PasswordHasher>(PASSWORD_HASHER_PORT);

    // Explicit target database verification BEFORE creating any fixtures
    const dbIdentity = await verifyTargetDatabase(prisma);
    assert.strictEqual(dbIdentity.db, 'mso_recruitment');
    assert.strictEqual(dbIdentity.schema, 'public');

    try {
      sharedPasswordHash = await passwordHasher.hash(TEST_PASSWORD);

      // Create test-owned permissions (unique per runId)
      const resPrefix = runId.replace(/-/g, '_');
      permAlpha = await tracker.createTestPermission(prisma, {
        resource: `${resPrefix}_alpha`,
        action: 'read',
        key: `${resPrefix}_alpha.read`,
      });
      permBeta = await tracker.createTestPermission(prisma, {
        resource: `${resPrefix}_beta`,
        action: 'read',
        key: `${resPrefix}_beta.read`,
      });
      permGamma = await tracker.createTestPermission(prisma, {
        resource: `${resPrefix}_gamma`,
        action: 'read',
        key: `${resPrefix}_gamma.read`,
      });
      permDelta = await tracker.createTestPermission(prisma, {
        resource: `${resPrefix}_delta`,
        action: 'read',
        key: `${resPrefix}_delta.read`,
      });
      permInactiveOnly = await tracker.createTestPermission(prisma, {
        resource: `${resPrefix}_inactive`,
        action: 'read',
        key: `${resPrefix}_inactive.read`,
      });

      // Create test-owned roles (never touching existing system roles)
      roleA = await tracker.createTestRole(prisma, {
        slug: `${runId}-role-a`,
        name: `Role A (${runId})`,
        isSystem: false,
        isActive: true,
      });
      roleB = await tracker.createTestRole(prisma, {
        slug: `${runId}-role-b`,
        name: `Role B (${runId})`,
        isSystem: false,
        isActive: true,
      });
      roleInactive = await tracker.createTestRole(prisma, {
        slug: `${runId}-role-inactive`,
        name: `Role Inactive (${runId})`,
        isSystem: false,
        isActive: false,
      });

      // Bind role permissions:
      // roleA -> permAlpha, permBeta
      // roleB -> permBeta (overlap), permGamma
      // roleInactive -> permInactiveOnly
      await bindOwnedRolePermission(roleA.id, permAlpha.id);
      await bindOwnedRolePermission(roleA.id, permBeta.id);
      await bindOwnedRolePermission(roleB.id, permBeta.id);
      await bindOwnedRolePermission(roleB.id, permGamma.id);
      await bindOwnedRolePermission(roleInactive.id, permInactiveOnly.id);

      // Create test-owned menu hierarchy in PostgreSQL
      // 1. Permission-free routable leaf (sortOrder 1)
      menuIds.publicLeaf = await createOwnedMenu({
        label: 'Public Home',
        routeName: `${runId}.home`,
        icon: 'home',
        sortOrder: 1,
      });

      // 2. Permission-free container with NO children -> must be pruned
      menuIds.emptyPublicContainer = await createOwnedMenu({
        label: 'Empty Public Container',
        routeName: null,
        sortOrder: 2,
      });

      // 3. Permission-gated leaves
      menuIds.alphaLeaf = await createOwnedMenu({
        label: 'Alpha Workspace',
        routeName: `${runId}.alpha`,
        icon: 'briefcase',
        sortOrder: 10,
        permissionIds: [permAlpha.id],
      });
      menuIds.gammaLeaf = await createOwnedMenu({
        label: 'Gamma Workspace',
        routeName: `${runId}.gamma`,
        sortOrder: 11,
        permissionIds: [permGamma.id],
      });
      menuIds.deltaLeaf = await createOwnedMenu({
        label: 'Delta Workspace',
        routeName: `${runId}.delta`,
        sortOrder: 12,
        permissionIds: [permDelta.id],
      });
      menuIds.inactiveRoleLeaf = await createOwnedMenu({
        label: 'Inactive Role Leaf',
        routeName: `${runId}.inactive-role`,
        sortOrder: 13,
        permissionIds: [permInactiveOnly.id],
      });

      // 4. Multi-permission OR semantics menu (permAlpha OR permDelta)
      menuIds.orPermLeaf = await createOwnedMenu({
        label: 'OR Semantics Menu',
        routeName: `${runId}.or-menu`,
        sortOrder: 14,
        permissionIds: [permAlpha.id, permDelta.id],
      });

      // 5. Active container with mixed accessible/inaccessible children
      menuIds.containerWithChildren = await createOwnedMenu({
        label: 'Operations Container',
        routeName: null,
        icon: 'folder',
        sortOrder: 20,
      });
      menuIds.containerChildDelta = await createOwnedMenu({
        parentId: menuIds.containerWithChildren,
        label: 'Child Delta',
        routeName: `${runId}.ops.delta`,
        sortOrder: 2,
        permissionIds: [permDelta.id],
      });
      menuIds.containerChildAlpha = await createOwnedMenu({
        parentId: menuIds.containerWithChildren,
        label: 'Child Alpha',
        routeName: `${runId}.ops.alpha`,
        sortOrder: 1,
        permissionIds: [permAlpha.id],
      });

      // 6. Container whose only child requires ungranted permInactiveOnly -> pruned
      menuIds.containerEmptyGated = await createOwnedMenu({
        label: 'Gated Empty Container',
        routeName: null,
        sortOrder: 21,
      });
      menuIds.containerEmptyGatedChild = await createOwnedMenu({
        parentId: menuIds.containerEmptyGated,
        label: 'Unreachable Child',
        routeName: `${runId}.unreachable`,
        sortOrder: 1,
        permissionIds: [permInactiveOnly.id],
      });

      // 7. Inactive parent with active/visible/permitted child & grandchild -> entire subtree pruned
      menuIds.inactiveParent = await createOwnedMenu({
        label: 'Inactive Parent',
        routeName: null,
        sortOrder: 30,
        isActive: false,
        isVisible: true,
      });
      menuIds.inactiveParentChild = await createOwnedMenu({
        parentId: menuIds.inactiveParent,
        label: 'Active Child Under Inactive Parent',
        routeName: `${runId}.inactive-child`,
        sortOrder: 1,
        isActive: true,
        isVisible: true,
        permissionIds: [permAlpha.id],
      });
      menuIds.inactiveParentGrandchild = await createOwnedMenu({
        parentId: menuIds.inactiveParentChild,
        label: 'Active Grandchild Under Inactive Parent',
        routeName: `${runId}.inactive-grandchild`,
        sortOrder: 1,
        isActive: true,
        isVisible: true,
        permissionIds: [permAlpha.id],
      });

      // 8. Hidden parent with active/visible/permitted child -> entire subtree pruned
      menuIds.hiddenParent = await createOwnedMenu({
        label: 'Hidden Parent',
        routeName: null,
        sortOrder: 31,
        isActive: true,
        isVisible: false,
      });
      menuIds.hiddenParentChild = await createOwnedMenu({
        parentId: menuIds.hiddenParent,
        label: 'Visible Child Under Hidden Parent',
        routeName: `${runId}.hidden-child`,
        sortOrder: 1,
        isActive: true,
        isVisible: true,
        permissionIds: [permAlpha.id],
      });

      // 9. Deterministic tie-break ordering menus:
      // Same sortOrder (40), different label -> label ASC
      menuIds.orderTieLabelB = await createOwnedMenu({
        label: 'Zeta Order Label',
        routeName: `${runId}.order-zeta`,
        sortOrder: 40,
        permissionIds: [permAlpha.id],
      });
      menuIds.orderTieLabelA = await createOwnedMenu({
        label: 'Alpha Order Label',
        routeName: `${runId}.order-alpha`,
        sortOrder: 40,
        permissionIds: [permAlpha.id],
      });

      // Same sortOrder (41), same label -> id ASC
      const pairIds = [randomUUID(), randomUUID()].sort();
      const [lowId, highId] = pairIds;
      assert.ok(lowId && highId && lowId < highId);
      menuIds.orderTieIdHigh = await createOwnedMenu({
        id: highId,
        label: 'Same Tie Label',
        routeName: `${runId}.order-id-high`,
        sortOrder: 41,
        permissionIds: [permAlpha.id],
      });
      menuIds.orderTieIdLow = await createOwnedMenu({
        id: lowId,
        label: 'Same Tie Label',
        routeName: `${runId}.order-id-low`,
        sortOrder: 41,
        permissionIds: [permAlpha.id],
      });
    } catch (setupError) {
      await cleanupOwnedFixtures();
      await app.close();
      for (const key of envKeys) {
        if (prevEnv[key] === undefined) {
          delete process.env[key];
        } else {
          process.env[key] = prevEnv[key];
        }
      }
      throw setupError;
    }
  });

  after(async () => {
    try {
      await cleanupOwnedFixtures();
    } finally {
      if (app) {
        await app.close();
      }
      for (const key of envKeys) {
        if (prevEnv[key] === undefined) {
          delete process.env[key];
        } else {
          process.env[key] = prevEnv[key];
        }
      }
    }
  });

  it('A & F: enforces authentication (missing, invalid, revoked session, suspended/deactivated/deleted user) and always sets no-store headers without requiring CSRF on GET', async () => {
    // 1. Missing token -> 401 + no-store
    const noToken = await getMe();
    assert.strictEqual(noToken.res.status, 401);
    assertNoStoreHeaders(noToken.res, 'missing token');

    // 2. Invalid Cookie token -> 401 + no-store
    const invalidCookie = await getMe({
      cookie: `${ACCESS_TOKEN_COOKIE_NAME}=not-a-valid-jwt`,
    });
    assert.strictEqual(invalidCookie.res.status, 401);
    assertNoStoreHeaders(invalidCookie.res, 'invalid cookie token');
    assert.strictEqual(
      (invalidCookie.json as ApiErrorResponse).error,
      'INVALID_ACCESS_TOKEN',
    );

    // 3. Invalid Bearer token -> 401 + no-store
    const invalidBearer = await getMe({
      authorization: 'Bearer invalid.jwt.token',
    });
    assert.strictEqual(invalidBearer.res.status, 401);
    assertNoStoreHeaders(invalidBearer.res, 'invalid bearer token');
    assert.strictEqual(
      (invalidBearer.json as ApiErrorResponse).error,
      'INVALID_ACCESS_TOKEN',
    );

    // 4. Valid login -> Cookie auth (without CSRF headers) AND Bearer auth both succeed with 200 + no-store
    const user = await createOwnedUser({
      emailPrefix: `${runId}-auth`,
      name: 'Auth Flow User',
    });
    const session = await loginViaHttp(user.email);

    const cookieRes = await getMe({ cookie: session.cookieHeader });
    assert.strictEqual(cookieRes.res.status, 200);
    assertNoStoreHeaders(cookieRes.res, 'valid cookie auth');
    assertZeroCredentialLeakage(
      cookieRes.rawBody,
      [TEST_PASSWORD, sharedPasswordHash, session.accessToken],
      'valid cookie auth',
    );

    const bearerRes = await getMe({
      authorization: `Bearer ${session.accessToken}`,
    });
    assert.strictEqual(bearerRes.res.status, 200);
    assertNoStoreHeaders(bearerRes.res, 'valid bearer auth');

    // 5. Revoked session via real HTTP POST /api/v1/auth/logout -> 401 SESSION_REVOKED + no-store
    const logoutRes = await fetch(`${baseUrl}/auth/logout`, {
      method: 'POST',
      headers: {
        cookie: session.cookieHeader,
        origin: ALLOWED_ORIGIN,
        'x-requested-with': CSRF_REQUESTED_WITH_VALUE,
        'user-agent': testRunUa,
      },
    });
    assert.strictEqual(logoutRes.status, 200);

    const dbSession = await prisma.userSession.findUnique({
      where: { id: session.sessionId },
      select: { revokedAt: true },
    });
    assert.ok(dbSession?.revokedAt, 'Session must be revoked in PostgreSQL');

    const revokedRes = await getMe({ cookie: session.cookieHeader });
    assert.strictEqual(revokedRes.res.status, 401);
    assertNoStoreHeaders(revokedRes.res, 'revoked session');
    assert.strictEqual(
      (revokedRes.json as ApiErrorResponse).error,
      'SESSION_REVOKED',
    );

    // 6. Non-authenticable user statuses (SUSPENDED, DEACTIVATED, soft-deleted) rejected with 401 ACCOUNT_UNAVAILABLE + no-store
    const statusUser = await createOwnedUser({
      emailPrefix: `${runId}-status`,
      name: 'Status Transition User',
    });
    const statusSession = await loginViaHttp(statusUser.email);

    // Verify active works first
    const activeCheck = await getMe({ cookie: statusSession.cookieHeader });
    assert.strictEqual(activeCheck.res.status, 200);

    // SUSPENDED
    await prisma.user.update({
      where: { id: statusUser.id },
      data: { status: UserStatus.SUSPENDED },
    });
    const suspendedRes = await getMe({ cookie: statusSession.cookieHeader });
    assert.strictEqual(suspendedRes.res.status, 401);
    assertNoStoreHeaders(suspendedRes.res, 'suspended user');
    assert.strictEqual(
      (suspendedRes.json as ApiErrorResponse).error,
      'ACCOUNT_UNAVAILABLE',
    );

    // DEACTIVATED
    await prisma.user.update({
      where: { id: statusUser.id },
      data: { status: UserStatus.DEACTIVATED },
    });
    const deactivatedRes = await getMe({ cookie: statusSession.cookieHeader });
    assert.strictEqual(deactivatedRes.res.status, 401);
    assertNoStoreHeaders(deactivatedRes.res, 'deactivated user');
    assert.strictEqual(
      (deactivatedRes.json as ApiErrorResponse).error,
      'ACCOUNT_UNAVAILABLE',
    );

    // Soft-deleted (ACTIVE + deletedAt != null)
    await prisma.user.update({
      where: { id: statusUser.id },
      data: { status: UserStatus.ACTIVE, deletedAt: new Date() },
    });
    const deletedRes = await getMe({ cookie: statusSession.cookieHeader });
    assert.strictEqual(deletedRes.res.status, 401);
    assertNoStoreHeaders(deletedRes.res, 'soft-deleted user');
    assert.strictEqual(
      (deletedRes.json as ApiErrorResponse).error,
      'ACCOUNT_UNAVAILABLE',
    );
  });

  it('B: returns 200 for active user with zero roles, empty activeRoles & effectivePermissions, only permission-free routable leaf menus, and zero credential leakage', async () => {
    const zeroRoleUser = await createOwnedUser({
      emailPrefix: `${runId}-norole`,
      name: 'Zero Role User',
    });
    const session = await loginViaHttp(zeroRoleUser.email);

    const { res, rawBody, json } = await getMe({
      cookie: session.cookieHeader,
    });
    assert.strictEqual(res.status, 200);
    assertNoStoreHeaders(res, 'zero role user');
    assertZeroCredentialLeakage(
      rawBody,
      [TEST_PASSWORD, sharedPasswordHash, session.accessToken],
      'zero role user',
    );

    const envelope = json as ApiResponse<GetCurrentUserResult>;
    assert.strictEqual(envelope.success, true);
    assert.strictEqual(envelope.message, 'Current user retrieved');
    assert.strictEqual(envelope.data.user.id, zeroRoleUser.id);
    assert.strictEqual(envelope.data.user.email, zeroRoleUser.email);
    assert.strictEqual(envelope.data.user.name, zeroRoleUser.name);
    assert.strictEqual(envelope.data.user.status, 'ACTIVE');
    assert.ok(envelope.data.user.lastLoginAt);

    assert.deepStrictEqual(envelope.data.activeRoles, []);
    assert.deepStrictEqual(envelope.data.effectivePermissions, []);

    const returnedOwnedIds = collectMenuIds(envelope.data.menus).filter((id) =>
      ownedMenuIds.has(id),
    );
    assert.deepStrictEqual(returnedOwnedIds, [menuIds.publicLeaf]);
  });

  it('C & E: resolves single-role and multi-role permissions from PostgreSQL and enforces full menu hierarchy, pruning, OR semantics, and deterministic ordering', async () => {
    // 1. Single active role (roleA) + 1 inactive role (roleInactive) -> inactive role & its permissions excluded
    const singleRoleUser = await createOwnedUser({
      emailPrefix: `${runId}-single`,
      name: 'Single Role User',
      roleIds: [roleA.id, roleInactive.id],
    });
    const singleSession = await loginViaHttp(singleRoleUser.email);
    const singleResp = await getMe({ cookie: singleSession.cookieHeader });

    assert.strictEqual(singleResp.res.status, 200);
    assertNoStoreHeaders(singleResp.res, 'single role user');
    assertZeroCredentialLeakage(
      singleResp.rawBody,
      [TEST_PASSWORD, sharedPasswordHash, singleSession.accessToken],
      'single role user',
    );

    const singleData = (singleResp.json as ApiResponse<GetCurrentUserResult>)
      .data;
    assert.deepStrictEqual(singleData.activeRoles, [roleA.slug]);
    assert.deepStrictEqual(
      [...singleData.effectivePermissions].sort(),
      [permAlpha.key, permBeta.key].sort(),
    );

    const singleRunMenus = singleData.menus.filter((m) =>
      ownedMenuIds.has(m.id),
    );
    const singleAllIds = collectMenuIds(singleRunMenus);

    // Included: publicLeaf, alphaLeaf, orPermLeaf (OR semantics: has permAlpha without permDelta),
    // containerWithChildren -> [containerChildAlpha], and deterministic tie-break menus
    assert.ok(singleAllIds.includes(menuIds.publicLeaf));
    assert.ok(singleAllIds.includes(menuIds.alphaLeaf));
    assert.ok(singleAllIds.includes(menuIds.orPermLeaf));
    assert.ok(singleAllIds.includes(menuIds.containerWithChildren));
    assert.ok(singleAllIds.includes(menuIds.containerChildAlpha));

    // Excluded: ungranted gamma/delta/inactiveRole, empty containers, inactive parent subtree, hidden parent subtree
    assert.strictEqual(singleAllIds.includes(menuIds.gammaLeaf), false);
    assert.strictEqual(singleAllIds.includes(menuIds.deltaLeaf), false);
    assert.strictEqual(singleAllIds.includes(menuIds.inactiveRoleLeaf), false);
    assert.strictEqual(
      singleAllIds.includes(menuIds.containerChildDelta),
      false,
    );
    assert.strictEqual(
      singleAllIds.includes(menuIds.emptyPublicContainer),
      false,
    );
    assert.strictEqual(
      singleAllIds.includes(menuIds.containerEmptyGated),
      false,
    );
    assert.strictEqual(
      singleAllIds.includes(menuIds.containerEmptyGatedChild),
      false,
    );
    assert.strictEqual(singleAllIds.includes(menuIds.inactiveParent), false);
    assert.strictEqual(
      singleAllIds.includes(menuIds.inactiveParentChild),
      false,
    );
    assert.strictEqual(
      singleAllIds.includes(menuIds.inactiveParentGrandchild),
      false,
    );
    assert.strictEqual(singleAllIds.includes(menuIds.hiddenParent), false);
    assert.strictEqual(
      singleAllIds.includes(menuIds.hiddenParentChild),
      false,
    );

    // Deterministic ordering across flat MenuRecord list: sortOrder ASC, label ASC, id ASC
    // Note: containerChildAlpha has sortOrder 1 & label 'Child Alpha' (before 'Public Home' with sortOrder 1 & label 'Public Home')
    const orderedRunIds = singleRunMenus.map((m) => m.id);
    assert.deepStrictEqual(orderedRunIds, [
      menuIds.containerChildAlpha, // sortOrder 1, label 'Child Alpha'
      menuIds.publicLeaf, // sortOrder 1, label 'Public Home'
      menuIds.alphaLeaf, // sortOrder 10
      menuIds.orPermLeaf, // sortOrder 14
      menuIds.containerWithChildren, // sortOrder 20
      menuIds.orderTieLabelA, // sortOrder 40, label 'Alpha Order Label'
      menuIds.orderTieLabelB, // sortOrder 40, label 'Zeta Order Label'
      menuIds.orderTieIdLow, // sortOrder 41, label 'Same Tie Label', lower UUID
      menuIds.orderTieIdHigh, // sortOrder 41, label 'Same Tie Label', higher UUID
    ]);

    // Container children check via parentId
    const containerChildren = getChildrenByParentId(
      singleRunMenus,
      menuIds.containerWithChildren,
    );
    assert.deepStrictEqual(
      containerChildren.map((c) => c.id),
      [menuIds.containerChildAlpha],
    );

    // 2. Multiple active roles (roleA + roleB) -> deduplicated union of permissions + gammaLeaf visible
    const multiRoleUser = await createOwnedUser({
      emailPrefix: `${runId}-multi`,
      name: 'Multi Role User',
      roleIds: [roleA.id, roleB.id],
    });
    const multiSession = await loginViaHttp(multiRoleUser.email);
    const multiResp = await getMe({ cookie: multiSession.cookieHeader });

    assert.strictEqual(multiResp.res.status, 200);
    assertNoStoreHeaders(multiResp.res, 'multi role user');

    const multiData = (multiResp.json as ApiResponse<GetCurrentUserResult>)
      .data;
    assert.deepStrictEqual(
      [...multiData.activeRoles].sort(),
      [roleA.slug, roleB.slug].sort(),
    );
    assert.deepStrictEqual(
      [...multiData.effectivePermissions].sort(),
      [permAlpha.key, permBeta.key, permGamma.key].sort(),
    );

    const multiIds = collectMenuIds(
      multiData.menus.filter((m) => ownedMenuIds.has(m.id)),
    );
    assert.ok(multiIds.includes(menuIds.alphaLeaf));
    assert.ok(multiIds.includes(menuIds.gammaLeaf));
    assert.strictEqual(multiIds.includes(menuIds.deltaLeaf), false);
  });

  it('D: reflects live PostgreSQL role-permission grants and revocations on the next HTTP request without re-login', async () => {
    const dynamicUser = await createOwnedUser({
      emailPrefix: `${runId}-dynamic`,
      name: 'Dynamic RBAC User',
      roleIds: [roleA.id],
    });
    const session = await loginViaHttp(dynamicUser.email);

    // Before grant: permDelta NOT present, deltaLeaf & containerChildDelta NOT visible
    const beforeGrant = await getMe({ cookie: session.cookieHeader });
    assert.strictEqual(beforeGrant.res.status, 200);
    const beforeData = (beforeGrant.json as ApiResponse<GetCurrentUserResult>)
      .data;
    assert.strictEqual(
      beforeData.effectivePermissions.includes(permDelta.key),
      false,
    );
    assert.strictEqual(
      collectMenuIds(beforeData.menus).includes(menuIds.deltaLeaf),
      false,
    );

    // Grant permDelta to roleA directly in PostgreSQL (no re-login!)
    await bindOwnedRolePermission(roleA.id, permDelta.id);

    try {
      const afterGrant = await getMe({ cookie: session.cookieHeader });
      assert.strictEqual(afterGrant.res.status, 200);
      assertNoStoreHeaders(afterGrant.res, 'dynamic RBAC after grant');
      const afterGrantData = (
        afterGrant.json as ApiResponse<GetCurrentUserResult>
      ).data;

      assert.strictEqual(
        afterGrantData.effectivePermissions.includes(permDelta.key),
        true,
        'Newly granted permission must appear immediately without re-login',
      );
      const afterGrantIds = collectMenuIds(afterGrantData.menus);
      assert.ok(afterGrantIds.includes(menuIds.deltaLeaf));
      assert.ok(afterGrantIds.includes(menuIds.containerChildDelta));

      // Verify child ordering inside container via parentId: Child Alpha (sortOrder 1) before Child Delta (sortOrder 2)
      const containerChildren = getChildrenByParentId(
        afterGrantData.menus,
        menuIds.containerWithChildren,
      );
      assert.deepStrictEqual(
        containerChildren.map((c) => c.id),
        [menuIds.containerChildAlpha, menuIds.containerChildDelta],
      );
    } finally {
      // Revoke permDelta from roleA in PostgreSQL (still no re-login!)
      await unbindOwnedRolePermission(roleA.id, permDelta.id);
    }

    const afterRevoke = await getMe({ cookie: session.cookieHeader });
    assert.strictEqual(afterRevoke.res.status, 200);
    assertNoStoreHeaders(afterRevoke.res, 'dynamic RBAC after revoke');
    const afterRevokeData = (
      afterRevoke.json as ApiResponse<GetCurrentUserResult>
    ).data;

    assert.strictEqual(
      afterRevokeData.effectivePermissions.includes(permDelta.key),
      false,
      'Revoked permission must disappear immediately without re-login',
    );
    const afterRevokeIds = collectMenuIds(afterRevokeData.menus);
    assert.strictEqual(afterRevokeIds.includes(menuIds.deltaLeaf), false);
    assert.strictEqual(
      afterRevokeIds.includes(menuIds.containerChildDelta),
      false,
    );
  });
});
