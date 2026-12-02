import 'reflect-metadata';
import { describe, it } from 'node:test';
import assert from 'node:assert';
import { generateKeyPairSync } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { HttpStatus } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import type { ApiErrorResponse, ApiResponse } from '@repo/shared-types';
import type { Response } from 'express';
import { AppModule } from '../../src/app.module';
import type {
  ActorContext,
  IMenuRepository,
  IPermissionRepository,
  IRoleRepository,
  IUserRepository,
  MenuRecord,
} from '../../src/application/ports';
import {
  AUTHENTICATED_ONLY_KEY,
  IS_PUBLIC_KEY,
  REQUIRE_ANY_PERMISSION_KEY,
  REQUIRE_PERMISSIONS_KEY,
} from '../../src/common/http';
import { configureHttpApp } from '../../src/common/http/configure-http-app';
import { ActorContextBuilderService } from '../../src/common/http/services';
import { PrismaService } from '../../src/infrastructure/database';
import {
  MENU_REPOSITORY_PORT,
  PERMISSION_REPOSITORY_PORT,
  ROLE_REPOSITORY_PORT,
  TOKEN_SERVICE_PORT,
  USER_REPOSITORY_PORT,
  USER_SESSION_REPOSITORY_PORT,
} from '../../src/infrastructure/di/port.tokens';
import { filterAccessibleMenuRecords } from '../../src/infrastructure/repositories';
import { Permission, Role } from '../../src/modules/access-management/domain';
import {
  GetCurrentUserResult,
  GetCurrentUserUseCase,
  LoginUseCase,
  LogoutAllOwnSessionsUseCase,
  LogoutCurrentSessionUseCase,
  RefreshSessionTokenUseCase,
} from '../../src/modules/identity-access/application';
import {
  EmailAddress,
  SessionRevokedException,
  User,
  USER_STATUS,
} from '../../src/modules/identity-access/domain';
import {
  AuthController,
  AuthCookieHelper,
} from '../../src/modules/identity-access/presentation';

const NOW = new Date('2026-11-24T09:00:00.000Z');
const USER_ID = '11111111-1111-4111-8111-111111111111';
const SESSION_ID = '22222222-2222-4222-8222-222222222222';

function makeActiveUser(): User {
  return new User({
    id: USER_ID,
    email: EmailAddress.create('staff.me@rms.test'),
    name: 'Staff Me',
    status: USER_STATUS.ACTIVE,
    emailVerifiedAt: NOW,
    passwordChangedAt: NOW,
    lastLoginAt: NOW,
    createdAt: NOW,
    updatedAt: NOW,
    deletedAt: null,
  });
}

function makeRole(id: string, slug: string): Role {
  return new Role({
    id,
    name: slug,
    slug,
    isSystem: true,
    isActive: true,
    createdAt: NOW,
    updatedAt: NOW,
  });
}

function makePermission(key: string): Permission {
  const [resource, action] = key.split('.');
  return new Permission({
    id: `perm-${key}`,
    resource,
    action,
    description: key,
  });
}

const SAMPLE_MENUS: readonly MenuRecord[] = [
  {
    id: 'm-home',
    parentId: null,
    label: 'Home',
    routeName: 'home',
    icon: 'home',
    sortOrder: 5,
    isVisible: true,
    isActive: true,
    requiredPermissionKeys: [], // permission-free routable leaf
  },
  {
    id: 'm-admin-group',
    parentId: null,
    label: 'Pengaturan Sistem',
    routeName: null,
    icon: 'settings',
    sortOrder: 20,
    isVisible: true,
    isActive: true,
    requiredPermissionKeys: [], // container without route
  },
  {
    id: 'm-admin-roles',
    parentId: 'm-admin-group',
    label: 'Role & Permission',
    routeName: 'admin.roles',
    icon: 'shield',
    sortOrder: 10,
    isVisible: true,
    isActive: true,
    requiredPermissionKeys: ['roles.read', 'roles.assign'],
  },
  {
    id: 'm-inactive-parent',
    parentId: null,
    label: 'Inactive Parent',
    routeName: null,
    icon: null,
    sortOrder: 30,
    isVisible: true,
    isActive: false,
    requiredPermissionKeys: [],
  },
  {
    id: 'm-child-under-inactive',
    parentId: 'm-inactive-parent',
    label: 'Child Under Inactive',
    routeName: 'inactive.child',
    icon: null,
    sortOrder: 10,
    isVisible: true,
    isActive: true,
    requiredPermissionKeys: ['roles.read'],
  },
];

function setupTestJwtEnv(): () => void {
  const keys = [
    'JWT_PRIVATE_KEY',
    'JWT_PUBLIC_KEY',
    'JWT_KEY_ID',
    'JWT_ISSUER',
    'JWT_AUDIENCE',
    'CORS_ORIGIN',
  ] as const;

  const prevEnv: Record<string, string | undefined> = {};
  for (const k of keys) {
    prevEnv[k] = process.env[k];
  }

  const pair = generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
  process.env.JWT_PRIVATE_KEY = pair.privateKey;
  process.env.JWT_PUBLIC_KEY = pair.publicKey;
  process.env.JWT_KEY_ID = 'stage-3c5c-unit-kid';
  process.env.JWT_ISSUER = 'rms-api';
  process.env.JWT_AUDIENCE = 'rms-web';
  process.env.CORS_ORIGIN = 'http://localhost:3000';

  return () => {
    for (const k of keys) {
      if (prevEnv[k] === undefined) {
        delete process.env[k];
      } else {
        process.env[k] = prevEnv[k];
      }
    }
  };
}

describe('Stage 3C.5-C — GetCurrentUserUseCase Unit & RBAC/Menu Behavior Tests', () => {
  it('handles single role, multiple roles, zero roles, dynamic RBAC changes, and menu pruning via filterAccessibleMenuRecords', async () => {
    const user = makeActiveUser();
    const roleRec = makeRole('r-rec', 'recruiter');
    const roleHrm = makeRole('r-hrm', 'hr-manager');

    let currentRoles: Role[] = [roleRec];
    const permsByRoleId: Record<string, Permission[]> = {
      'r-rec': [makePermission('vacancies.read')],
      'r-hrm': [makePermission('vacancies.read'), makePermission('roles.assign')],
    };

    const userRepo = {
      findById: async (id: string) => (id === USER_ID ? user : null),
    } as unknown as IUserRepository;
    const roleRepo = {
      findActiveRolesByUserId: async () => currentRoles,
    } as unknown as IRoleRepository;
    const permissionRepo = {
      findByRoleIds: async (roleIds: readonly string[]) =>
        roleIds.flatMap((id) => permsByRoleId[id] ?? []),
    } as unknown as IPermissionRepository;
    const menuRepo: IMenuRepository = {
      findAllActive: async () => [...SAMPLE_MENUS],
      findAccessibleMenus: async (permKeys) =>
        filterAccessibleMenuRecords(SAMPLE_MENUS, permKeys),
      saveHierarchy: async () => undefined,
    };

    const uc = new GetCurrentUserUseCase(
      userRepo,
      roleRepo,
      permissionRepo,
      menuRepo,
    );
    const actor: ActorContext = {
      userId: USER_ID,
      sessionId: SESSION_ID,
      activeRoles: [],
      effectivePermissions: [],
    };

    // 1. Single role (recruiter -> vacancies.read only): container without accessible children hidden, permission-free leaf visible
    const res1 = await uc.execute({ actor });
    assert.strictEqual(res1.user.id, USER_ID);
    assert.strictEqual(res1.user.email, 'staff.me@rms.test');
    assert.strictEqual(res1.user.status, USER_STATUS.ACTIVE);
    assert.deepStrictEqual(res1.activeRoles, ['recruiter']);
    assert.deepStrictEqual(res1.effectivePermissions, ['vacancies.read']);
    assert.deepStrictEqual(
      res1.menus.map((m) => m.id),
      ['m-home'],
    );
    assert.strictEqual('passwordHash' in res1.user, false);

    // 2. Multiple roles (recruiter + hr-manager -> adds roles.assign): admin container + roles menu appear, inactive parent & child stay pruned
    currentRoles = [roleRec, roleHrm];
    const res2 = await uc.execute({ actor });
    assert.deepStrictEqual(res2.activeRoles, ['recruiter', 'hr-manager']);
    assert.deepStrictEqual(res2.effectivePermissions, [
      'roles.assign',
      'vacancies.read',
    ]);
    assert.deepStrictEqual(
      res2.menus.map((m) => m.id),
      ['m-home', 'm-admin-roles', 'm-admin-group'],
    );

    // 3. Zero roles -> empty activeRoles & effectivePermissions, only permission-free routable leaf returned
    currentRoles = [];
    const res3 = await uc.execute({ actor });
    assert.deepStrictEqual(res3.activeRoles, []);
    assert.deepStrictEqual(res3.effectivePermissions, []);
    assert.deepStrictEqual(
      res3.menus.map((m) => m.id),
      ['m-home'],
    );
  });
});

describe('Stage 3C.5-C — AuthController.getCurrentUser Decorator & Full NestJS HTTP Pipeline Tests', () => {
  it('declares @AuthenticatedOnly() on AuthController.getCurrentUser with zero extra admin permissions and delegates cleanly', async () => {
    const reflector = new Reflector();
    const handler = AuthController.prototype.getCurrentUser;

    assert.strictEqual(reflector.get(IS_PUBLIC_KEY, handler), undefined);
    assert.strictEqual(reflector.get(AUTHENTICATED_ONLY_KEY, handler), true);
    assert.strictEqual(reflector.get(REQUIRE_PERMISSIONS_KEY, handler), undefined);
    assert.strictEqual(
      reflector.get(REQUIRE_ANY_PERMISSION_KEY, handler),
      undefined,
    );

    const headers = new Map<string, string>();
    const res = {
      setHeader(k: string, v: string) {
        headers.set(k.toLowerCase(), v);
        return res;
      },
    } as unknown as Response;

    const expected: GetCurrentUserResult = {
      user: {
        id: USER_ID,
        email: 'staff.me@rms.test',
        name: 'Staff Me',
        status: USER_STATUS.ACTIVE,
        lastLoginAt: NOW,
      },
      activeRoles: ['recruiter'],
      effectivePermissions: ['vacancies.read'],
      menus: [SAMPLE_MENUS[0]],
    };

    const controller = new AuthController(
      {} as LoginUseCase,
      {} as RefreshSessionTokenUseCase,
      {} as LogoutCurrentSessionUseCase,
      {} as LogoutAllOwnSessionsUseCase,
      new AuthCookieHelper(false),
      { execute: async () => expected } as unknown as GetCurrentUserUseCase,
    );

    const out = await controller.getCurrentUser(
      {
        userId: USER_ID,
        sessionId: SESSION_ID,
        activeRoles: ['recruiter'],
        effectivePermissions: ['vacancies.read'],
      },
      res,
    );

    assert.strictEqual(out.success, true);
    assert.strictEqual(out.statusCode, HttpStatus.OK);
    assert.deepStrictEqual(out.data, expected);
    assert.strictEqual(headers.get('cache-control'), 'no-store');
    assert.strictEqual(headers.get('pragma'), 'no-cache');
  });

  it('serves GET /api/v1/auth/me through full NestJS AppModule DI, rejects missing/invalid/revoked tokens with 401 + no-store, reflects live RBAC updates, and never leaks credentials', async () => {
    const restoreEnv = setupTestJwtEnv();

    const user = makeActiveUser();
    const roleHrm = makeRole('r-hrm', 'hr-manager');
    let currentRoles: Role[] = [];
    let sessionRevoked = false;
    let tokenValid = true;

    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(PrismaService)
      .useValue({
        ping: async () => true,
        $connect: async () => undefined,
        $disconnect: async () => undefined,
      })
      .overrideProvider(TOKEN_SERVICE_PORT)
      .useValue({
        verifyAccessToken: async () => {
          if (!tokenValid) {
            throw new Error('INVALID_TOKEN');
          }
          return { sub: USER_ID, sid: SESSION_ID, token_use: 'access' };
        },
      })
      .overrideProvider(USER_SESSION_REPOSITORY_PORT)
      .useValue({
        findById: async (sid: string) => ({
          id: sid,
          userId: USER_ID,
          ensureValid: () => {
            if (sessionRevoked) {
              throw new SessionRevokedException('USER_LOGOUT');
            }
          },
        }),
      })
      .overrideProvider(USER_REPOSITORY_PORT)
      .useValue({
        findById: async (id: string) => (id === USER_ID ? user : null),
      })
      .overrideProvider(ROLE_REPOSITORY_PORT)
      .useValue({
        findRolesByUserId: async () => currentRoles,
        findActiveRolesByUserId: async () => currentRoles,
      })
      .overrideProvider(PERMISSION_REPOSITORY_PORT)
      .useValue({
        findByRoleIds: async (roleIds: readonly string[]) =>
          roleIds.includes('r-hrm') ? [makePermission('roles.assign')] : [],
      })
      .overrideProvider(MENU_REPOSITORY_PORT)
      .useValue({
        findAllActive: async () => [...SAMPLE_MENUS],
        findAccessibleMenus: async (permKeys: readonly string[]) =>
          filterAccessibleMenuRecords(SAMPLE_MENUS, permKeys),
        saveHierarchy: async () => undefined,
      })
      .compile();

    // Verify GetCurrentUserUseCase & ActorContextBuilderService are wired cleanly
    assert.ok(moduleRef.get(GetCurrentUserUseCase));
    assert.ok(moduleRef.get(ActorContextBuilderService));

    const app = moduleRef.createNestApplication<NestExpressApplication>();
    configureHttpApp(app, 'http://localhost:3000');
    await app.init();
    await app.listen(0, '127.0.0.1');

    const address = app.getHttpServer().address() as AddressInfo;
    const baseUrl = `http://127.0.0.1:${address.port}/api/v1`;

    try {
      // 1. Missing token -> 401 with no-store headers
      const noTokenRes = await fetch(`${baseUrl}/auth/me`);
      assert.strictEqual(noTokenRes.status, 401);
      assert.strictEqual(noTokenRes.headers.get('cache-control'), 'no-store');
      assert.strictEqual(noTokenRes.headers.get('pragma'), 'no-cache');

      // 2. Invalid token -> 401 INVALID_ACCESS_TOKEN with no-store headers
      tokenValid = false;
      const badTokenRes = await fetch(`${baseUrl}/auth/me`, {
        headers: { authorization: 'Bearer bad.jwt.token' },
      });
      assert.strictEqual(badTokenRes.status, 401);
      assert.strictEqual(badTokenRes.headers.get('cache-control'), 'no-store');
      assert.strictEqual(
        ((await badTokenRes.json()) as ApiErrorResponse).error,
        'INVALID_ACCESS_TOKEN',
      );
      tokenValid = true;

      // 3. Valid token, user with 0 roles -> 200 OK with empty activeRoles & effectivePermissions, only m-home
      const zeroRoleRes = await fetch(`${baseUrl}/auth/me`, {
        headers: { authorization: 'Bearer valid-token' },
      });
      assert.strictEqual(zeroRoleRes.status, 200);
      assert.strictEqual(zeroRoleRes.headers.get('cache-control'), 'no-store');
      assert.strictEqual(zeroRoleRes.headers.get('pragma'), 'no-cache');
      const zeroBody =
        (await zeroRoleRes.json()) as ApiResponse<GetCurrentUserResult>;
      assert.strictEqual(zeroBody.data.user.id, USER_ID);
      assert.deepStrictEqual(zeroBody.data.activeRoles, []);
      assert.deepStrictEqual(zeroBody.data.effectivePermissions, []);
      assert.deepStrictEqual(
        zeroBody.data.menus.map((m) => m.id),
        ['m-home'],
      );
      const serialized = JSON.stringify(zeroBody);
      assert.strictEqual(serialized.includes('passwordHash'), false);
      assert.strictEqual(serialized.includes('accessToken'), false);
      assert.strictEqual(serialized.includes('refreshToken'), false);

      // 4. Dynamic RBAC change (grant hr-manager) -> immediate reflection on next request
      currentRoles = [roleHrm];
      const updatedRes = await fetch(`${baseUrl}/auth/me`, {
        headers: { authorization: 'Bearer valid-token' },
      });
      assert.strictEqual(updatedRes.status, 200);
      const updatedBody =
        (await updatedRes.json()) as ApiResponse<GetCurrentUserResult>;
      assert.deepStrictEqual(updatedBody.data.activeRoles, ['hr-manager']);
      assert.deepStrictEqual(updatedBody.data.effectivePermissions, [
        'roles.assign',
      ]);
      assert.deepStrictEqual(
        updatedBody.data.menus.map((m) => m.id),
        ['m-home', 'm-admin-roles', 'm-admin-group'],
      );

      // 5. Revoked session -> 401 SESSION_REVOKED with no-store headers
      sessionRevoked = true;
      const revokedRes = await fetch(`${baseUrl}/auth/me`, {
        headers: { authorization: 'Bearer valid-token' },
      });
      assert.strictEqual(revokedRes.status, 401);
      assert.strictEqual(revokedRes.headers.get('cache-control'), 'no-store');
      assert.strictEqual(
        ((await revokedRes.json()) as ApiErrorResponse).error,
        'SESSION_REVOKED',
      );
    } finally {
      await app.close();
      restoreEnv();
    }
  });
});
