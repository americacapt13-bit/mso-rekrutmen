import 'reflect-metadata';
import { describe, it } from 'node:test';
import assert from 'node:assert';
import { generateKeyPairSync } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { BadRequestException, HttpStatus } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import type { Request, Response } from 'express';
import { AppModule } from '../../src/app.module';
import {
  ActorContext,
  DuplicateResourceException,
  EntityNotFoundException,
  PaginatedResult,
} from '../../src/application/ports';
import {
  AUTHENTICATED_ONLY_KEY,
  IS_PUBLIC_KEY,
  REQUIRE_ANY_PERMISSION_KEY,
  REQUIRE_PERMISSIONS_KEY,
} from '../../src/common/http';
import { configureHttpApp } from '../../src/common/http/configure-http-app';
import { ZodValidationPipe } from '../../src/common/http/pipes';
import { ActorContextBuilderService } from '../../src/common/http/services';
import { PrismaService } from '../../src/infrastructure/database';
import {
  TOKEN_SERVICE_PORT,
  USER_REPOSITORY_PORT,
  USER_SESSION_REPOSITORY_PORT,
} from '../../src/infrastructure/di/port.tokens';
import {
  AssignUserRolesUseCase,
  CreateCustomRoleUseCase,
  DeactivateCustomRoleResult,
  DeactivateCustomRoleUseCase,
  DeleteCustomRoleResult,
  DeleteCustomRoleUseCase,
  GetRoleDetailUseCase,
  GetUserEffectivePermissionsUseCase,
  GetUserRolesUseCase,
  LastSuperAdminProtectedException,
  ListPermissionsResult,
  ListPermissionsUseCase,
  ListRolesUseCase,
  RevokeUserRoleUseCase,
  RoleDetailResult,
  RoleInUseException,
  RoleSummaryDto,
  UpdateCustomRoleUseCase,
  UpdateRolePermissionsUseCase,
  UserEffectivePermissionsResult,
  UserRolesResult,
} from '../../src/modules/access-management/application';
import {
  CannotAssignSuperAdminException,
  SystemRoleModificationException,
} from '../../src/modules/access-management/domain';
import {
  AccessManagementNoStoreMiddleware,
  AssignUserRolesRequestSchema,
  CanonicalPermissionKeySchema,
  CreateCustomRoleRequestSchema,
  DeactivateCustomRoleRequestSchema,
  GetUserRolesQuerySchema,
  ListPermissionsQuerySchema,
  ListRolesQuerySchema,
  PermissionsController,
  QueryBooleanSchema,
  RoleIdParamSchema,
  RolesController,
  RoleSlugSchema,
  UpdateCustomRoleRequestSchema,
  UpdateRolePermissionsRequestSchema,
  UserAccessController,
  UserIdParamSchema,
} from '../../src/modules/access-management/presentation';
import { AdminRevokeUserSessionsUseCase } from '../../src/modules/identity-access/application';
import { UserSuspendedException } from '../../src/modules/identity-access/domain';

const VALID_ROLE_ID = '11111111-1111-4111-8111-111111111111';
const VALID_USER_ID = '22222222-2222-4222-8222-222222222222';
const NOW = new Date('2026-11-23T08:00:00.000Z');

const SUPER_ADMIN_ACTOR: ActorContext = Object.freeze({
  userId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  sessionId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
  activeRoles: Object.freeze(['super-admin']),
  effectivePermissions: Object.freeze([
    'permissions.read',
    'roles.read',
    'roles.manage',
    'roles.assign',
    'users.read',
    'users.manage',
  ]),
});

const RECRUITER_ACTOR: ActorContext = Object.freeze({
  userId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
  sessionId: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
  activeRoles: Object.freeze(['recruiter']),
  effectivePermissions: Object.freeze(['vacancies.read']),
});

const REQUEST_META = Object.freeze({
  ipAddress: '127.0.0.1',
  userAgent: 'RMS-UnitTest/1.0',
});

const SAMPLE_ROLE_SUMMARY: RoleSummaryDto = {
  id: VALID_ROLE_ID,
  name: 'Senior Recruiter',
  slug: 'senior-recruiter',
  description: 'Custom recruiter role',
  isSystem: false,
  isActive: true,
  createdAt: NOW,
  updatedAt: NOW,
};

const SAMPLE_ROLE_DETAIL: RoleDetailResult = {
  ...SAMPLE_ROLE_SUMMARY,
  permissions: [
    {
      id: '33333333-3333-4333-8333-333333333333',
      resource: 'vacancies',
      action: 'read',
      key: 'vacancies.read',
      description: 'Read vacancies',
    },
  ],
};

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
  process.env.JWT_KEY_ID = 'stage-3c3b-unit-kid';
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

describe('Stage 3C.3-B — Access Management Zod DTO Validation Unit Tests', () => {
  it('should validate UUID params and reject malformed UUIDs', () => {
    const rolePipe = new ZodValidationPipe(RoleIdParamSchema);
    const userPipe = new ZodValidationPipe(UserIdParamSchema);

    assert.strictEqual(rolePipe.transform(VALID_ROLE_ID), VALID_ROLE_ID);
    assert.strictEqual(userPipe.transform(VALID_USER_ID), VALID_USER_ID);

    assert.throws(() => rolePipe.transform('not-a-uuid'), BadRequestException);
    assert.throws(() => userPipe.transform('12345'), BadRequestException);
    assert.throws(() => userPipe.transform(''), BadRequestException);
  });

  it('should explicitly parse query booleans ("true" | "false") and reject non-boolean literals', () => {
    const boolPipe = new ZodValidationPipe(QueryBooleanSchema);

    assert.strictEqual(boolPipe.transform('true'), true);
    assert.strictEqual(boolPipe.transform('false'), false);

    for (const invalid of ['1', '0', 'yes', 'TRUE', '', true, false]) {
      assert.throws(() => boolPipe.transform(invalid), BadRequestException);
    }
  });

  it('should validate and normalize role slugs and canonical permission keys', () => {
    const slugPipe = new ZodValidationPipe(RoleSlugSchema);
    const permPipe = new ZodValidationPipe(CanonicalPermissionKeySchema);

    assert.strictEqual(slugPipe.transform('  HR-Manager  '), 'hr-manager');
    assert.throws(() => slugPipe.transform('hr_manager'), BadRequestException);
    assert.throws(() => slugPipe.transform('-leading'), BadRequestException);
    assert.throws(() => slugPipe.transform('a'.repeat(51)), BadRequestException);

    assert.strictEqual(permPipe.transform('  Roles.Manage '), 'roles.manage');
    assert.strictEqual(
      permPipe.transform('candidates.read_pii'),
      'candidates.read_pii',
    );
    assert.throws(() => permPipe.transform('roles'), BadRequestException);
    assert.throws(() => permPipe.transform('roles.manage.extra'), BadRequestException);
    assert.throws(() => permPipe.transform(''), BadRequestException);
  });

  it('should validate ListPermissionsQuerySchema and reject unknown query params', () => {
    const pipe = new ZodValidationPipe(ListPermissionsQuerySchema);

    assert.deepStrictEqual(pipe.transform({}), {});
    assert.deepStrictEqual(pipe.transform({ resource: '  Roles ' }), {
      resource: 'roles',
    });
    assert.throws(
      () => pipe.transform({ resource: 'roles', extra: '1' }),
      BadRequestException,
    );
    assert.throws(
      () => pipe.transform({ resource: 'invalid resource!' }),
      BadRequestException,
    );
  });

  it('should validate ListRolesQuerySchema defaults, limits, booleans, and strictness', () => {
    const pipe = new ZodValidationPipe(ListRolesQuerySchema);

    assert.deepStrictEqual(pipe.transform({}), {
      page: 1,
      limit: 20,
      includeInactive: false,
    });

    assert.deepStrictEqual(
      pipe.transform({
        page: '3',
        limit: '100',
        includeInactive: 'true',
        isSystem: 'false',
        search: '  recruiter ',
      }),
      {
        page: 3,
        limit: 100,
        includeInactive: true,
        isSystem: false,
        search: 'recruiter',
      },
    );

    assert.throws(() => pipe.transform({ page: '0' }), BadRequestException);
    assert.throws(() => pipe.transform({ page: '1.5' }), BadRequestException);
    assert.throws(() => pipe.transform({ limit: '101' }), BadRequestException);
    assert.throws(() => pipe.transform({ limit: '0' }), BadRequestException);
    assert.throws(
      () => pipe.transform({ includeInactive: 'yes' }),
      BadRequestException,
    );
    assert.throws(
      () => pipe.transform({ unknownFilter: 'x' }),
      BadRequestException,
    );
  });

  it('should validate CreateCustomRoleRequestSchema, normalize description to null, allow empty/duplicate permissionKeys, and reject unknown properties', () => {
    const pipe = new ZodValidationPipe(CreateCustomRoleRequestSchema);

    // Optional description omitted -> null; empty permissionKeys allowed
    assert.deepStrictEqual(
      pipe.transform({
        name: '  Custom Reviewer ',
        slug: '  Custom-Reviewer ',
        permissionKeys: [],
      }),
      {
        name: 'Custom Reviewer',
        slug: 'custom-reviewer',
        description: null,
        permissionKeys: [],
      },
    );

    // Whitespace-only description -> null; duplicates preserved for Use Case deduplication
    assert.deepStrictEqual(
      pipe.transform({
        name: 'Reviewer',
        slug: 'reviewer',
        description: '   ',
        permissionKeys: ['roles.read', 'ROLES.READ', 'users.read'],
      }),
      {
        name: 'Reviewer',
        slug: 'reviewer',
        description: null,
        permissionKeys: ['roles.read', 'roles.read', 'users.read'],
      },
    );

    // Unknown property rejected (mass-assignment protection)
    assert.throws(
      () =>
        pipe.transform({
          name: 'Reviewer',
          slug: 'reviewer',
          permissionKeys: [],
          isSystem: true,
        }),
      BadRequestException,
    );
  });

  it('should require name on UpdateCustomRoleRequestSchema and normalize description to null', () => {
    const pipe = new ZodValidationPipe(UpdateCustomRoleRequestSchema);

    assert.deepStrictEqual(pipe.transform({ name: '  Updated Name ' }), {
      name: 'Updated Name',
      description: null,
    });

    assert.deepStrictEqual(
      pipe.transform({ name: 'Updated Name', description: null }),
      {
        name: 'Updated Name',
        description: null,
      },
    );

    assert.throws(
      () => pipe.transform({ description: 'Only description' }),
      BadRequestException,
    );
    assert.throws(
      () => pipe.transform({ name: 'Updated', slug: 'cannot-change' }),
      BadRequestException,
    );
  });

  it('should allow omitted, empty, or reason payload on DeactivateCustomRoleRequestSchema', () => {
    const pipe = new ZodValidationPipe(DeactivateCustomRoleRequestSchema);

    assert.deepStrictEqual(pipe.transform(undefined), { reason: null });
    assert.deepStrictEqual(pipe.transform({}), { reason: null });
    assert.deepStrictEqual(pipe.transform({ reason: null }), { reason: null });
    assert.deepStrictEqual(pipe.transform({ reason: '  Deprecated  ' }), {
      reason: 'Deprecated',
    });
    assert.throws(
      () => pipe.transform({ reason: 'ok', extra: true }),
      BadRequestException,
    );
  });

  it('should allow empty and duplicate arrays on UpdateRolePermissionsRequestSchema and AssignUserRolesRequestSchema', () => {
    const permPipe = new ZodValidationPipe(UpdateRolePermissionsRequestSchema);
    const assignPipe = new ZodValidationPipe(AssignUserRolesRequestSchema);

    assert.deepStrictEqual(permPipe.transform({ permissionKeys: [] }), {
      permissionKeys: [],
    });
    assert.deepStrictEqual(
      permPipe.transform({ permissionKeys: ['roles.read', 'roles.read'] }),
      { permissionKeys: ['roles.read', 'roles.read'] },
    );
    assert.throws(
      () => permPipe.transform({ permissionKeys: ['bad-key'] }),
      BadRequestException,
    );

    assert.deepStrictEqual(assignPipe.transform({ roleSlugs: [] }), {
      roleSlugs: [],
    });
    assert.deepStrictEqual(
      assignPipe.transform({ roleSlugs: ['recruiter', 'RECRUITER'] }),
      { roleSlugs: ['recruiter', 'recruiter'] },
    );
    assert.throws(
      () => assignPipe.transform({ roleSlugs: ['recruiter'], actor: {} }),
      BadRequestException,
    );
  });

  it('should preserve includeInactive=undefined on GetUserRolesQuerySchema (OD-04)', () => {
    const pipe = new ZodValidationPipe(GetUserRolesQuerySchema);

    assert.deepStrictEqual(pipe.transform({}), {});
    assert.deepStrictEqual(pipe.transform({ includeInactive: 'false' }), {
      includeInactive: false,
    });
    assert.deepStrictEqual(pipe.transform({ includeInactive: 'true' }), {
      includeInactive: true,
    });
  });
});

describe('Stage 3C.3-B — Access Management Controllers & Permission Decorators Unit Tests', () => {
  const reflector = new Reflector();

  it('should declare exact canonical permission decorators on all 12 handlers with zero @Public/@AuthenticatedOnly', () => {
    const expectations: Array<{
      handler: (...args: never[]) => unknown;
      all?: readonly string[];
      any?: readonly string[];
    }> = [
      {
        handler: PermissionsController.prototype.listPermissions,
        all: ['permissions.read'],
      },
      {
        handler: RolesController.prototype.listRoles,
        any: ['roles.read', 'roles.assign'],
      },
      {
        handler: RolesController.prototype.getRoleDetail,
        all: ['roles.read'],
      },
      {
        handler: RolesController.prototype.createCustomRole,
        all: ['roles.manage'],
      },
      {
        handler: RolesController.prototype.updateCustomRole,
        all: ['roles.manage'],
      },
      {
        handler: RolesController.prototype.deactivateCustomRole,
        all: ['roles.manage'],
      },
      {
        handler: RolesController.prototype.deleteCustomRole,
        all: ['roles.manage'],
      },
      {
        handler: RolesController.prototype.updateRolePermissions,
        all: ['roles.manage'],
      },
      {
        handler: UserAccessController.prototype.getUserRoles,
        any: ['roles.read', 'roles.assign', 'users.read'],
      },
      {
        handler: UserAccessController.prototype.getUserEffectivePermissions,
        any: ['roles.read', 'users.read'],
      },
      {
        handler: UserAccessController.prototype.assignUserRoles,
        all: ['roles.assign'],
      },
      {
        handler: UserAccessController.prototype.revokeUserRole,
        all: ['roles.assign'],
      },
    ];

    for (const item of expectations) {
      assert.strictEqual(reflector.get(IS_PUBLIC_KEY, item.handler), undefined);
      assert.strictEqual(
        reflector.get(AUTHENTICATED_ONLY_KEY, item.handler),
        undefined,
      );
      assert.deepStrictEqual(
        reflector.get(REQUIRE_PERMISSIONS_KEY, item.handler),
        item.all,
      );
      assert.deepStrictEqual(
        reflector.get(REQUIRE_ANY_PERMISSION_KEY, item.handler),
        item.any,
      );
    }
  });

  it('should delegate PermissionsController.listPermissions and wrap with ApiResponseHelper.ok', async () => {
    const calls: unknown[] = [];
    const expected: ListPermissionsResult = {
      items: SAMPLE_ROLE_DETAIL.permissions,
    };
    const mockUseCase = {
      execute: async (query: unknown) => {
        calls.push(query);
        return expected;
      },
    } as unknown as ListPermissionsUseCase;

    const controller = new PermissionsController(mockUseCase);
    const response = await controller.listPermissions(
      { resource: 'vacancies' },
      SUPER_ADMIN_ACTOR,
    );

    assert.deepStrictEqual(calls, [
      { actor: SUPER_ADMIN_ACTOR, resource: 'vacancies' },
    ]);
    assert.strictEqual(response.success, true);
    assert.strictEqual(response.statusCode, HttpStatus.OK);
    assert.deepStrictEqual(response.data, expected);
  });

  it('should delegate all 7 RolesController handlers with exact commands, pagination conversion, and status codes', async () => {
    const recorded: Record<string, unknown[]> = {
      list: [],
      detail: [],
      create: [],
      update: [],
      deactivate: [],
      delete: [],
      updatePermissions: [],
    };

    const paginatedResult: PaginatedResult<RoleSummaryDto> = {
      items: [SAMPLE_ROLE_SUMMARY],
      totalCount: 55,
    };
    const deactivateResult: DeactivateCustomRoleResult = {
      roleId: VALID_ROLE_ID,
      slug: 'senior-recruiter',
      isActive: false,
      updatedAt: NOW,
    };
    const deleteResult: DeleteCustomRoleResult = {
      deletedRoleId: VALID_ROLE_ID,
      slug: 'senior-recruiter',
    };

    const controller = new RolesController(
      {
        execute: async (q: unknown) => {
          recorded.list.push(q);
          return paginatedResult;
        },
      } as unknown as ListRolesUseCase,
      {
        execute: async (q: unknown) => {
          recorded.detail.push(q);
          return SAMPLE_ROLE_DETAIL;
        },
      } as unknown as GetRoleDetailUseCase,
      {
        execute: async (c: unknown) => {
          recorded.create.push(c);
          return SAMPLE_ROLE_DETAIL;
        },
      } as unknown as CreateCustomRoleUseCase,
      {
        execute: async (c: unknown) => {
          recorded.update.push(c);
          return SAMPLE_ROLE_DETAIL;
        },
      } as unknown as UpdateCustomRoleUseCase,
      {
        execute: async (c: unknown) => {
          recorded.deactivate.push(c);
          return deactivateResult;
        },
      } as unknown as DeactivateCustomRoleUseCase,
      {
        execute: async (c: unknown) => {
          recorded.delete.push(c);
          return deleteResult;
        },
      } as unknown as DeleteCustomRoleUseCase,
      {
        execute: async (c: unknown) => {
          recorded.updatePermissions.push(c);
          return SAMPLE_ROLE_DETAIL;
        },
      } as unknown as UpdateRolePermissionsUseCase,
    );

    // 1. listRoles pagination conversion: page=3, limit=20 -> skip=40, take=20
    const listRes = await controller.listRoles(
      {
        page: 3,
        limit: 20,
        includeInactive: true,
        isSystem: false,
        search: 'senior',
      },
      SUPER_ADMIN_ACTOR,
    );
    assert.deepStrictEqual(recorded.list, [
      {
        actor: SUPER_ADMIN_ACTOR,
        includeInactive: true,
        isSystem: false,
        search: 'senior',
        skip: 40,
        take: 20,
      },
    ]);
    assert.strictEqual(listRes.statusCode, HttpStatus.OK);
    assert.deepStrictEqual(listRes.data.meta, {
      page: 3,
      limit: 20,
      total: 55,
      totalPages: 3,
      hasNextPage: false,
      hasPreviousPage: true,
    });

    // 2. getRoleDetail
    const detailRes = await controller.getRoleDetail(
      VALID_ROLE_ID,
      SUPER_ADMIN_ACTOR,
    );
    assert.deepStrictEqual(recorded.detail, [
      { actor: SUPER_ADMIN_ACTOR, roleId: VALID_ROLE_ID },
    ]);
    assert.strictEqual(detailRes.statusCode, HttpStatus.OK);
    assert.deepStrictEqual(detailRes.data, SAMPLE_ROLE_DETAIL);

    // 3. createCustomRole -> 201 Created
    const createRes = await controller.createCustomRole(
      {
        name: 'Senior Recruiter',
        slug: 'senior-recruiter',
        description: null,
        permissionKeys: ['vacancies.read', 'vacancies.read'],
      },
      SUPER_ADMIN_ACTOR,
      REQUEST_META,
    );
    assert.deepStrictEqual(recorded.create, [
      {
        actor: SUPER_ADMIN_ACTOR,
        name: 'Senior Recruiter',
        slug: 'senior-recruiter',
        description: null,
        permissionKeys: ['vacancies.read', 'vacancies.read'],
        ipAddress: REQUEST_META.ipAddress,
        userAgent: REQUEST_META.userAgent,
      },
    ]);
    assert.strictEqual(createRes.statusCode, HttpStatus.CREATED);

    // 4. updateCustomRole
    const updateRes = await controller.updateCustomRole(
      VALID_ROLE_ID,
      { name: 'Lead Recruiter', description: 'Updated' },
      SUPER_ADMIN_ACTOR,
      REQUEST_META,
    );
    assert.deepStrictEqual(recorded.update, [
      {
        actor: SUPER_ADMIN_ACTOR,
        roleId: VALID_ROLE_ID,
        name: 'Lead Recruiter',
        description: 'Updated',
        ipAddress: REQUEST_META.ipAddress,
        userAgent: REQUEST_META.userAgent,
      },
    ]);
    assert.strictEqual(updateRes.statusCode, HttpStatus.OK);

    // 5. deactivateCustomRole
    const deactivateRes = await controller.deactivateCustomRole(
      VALID_ROLE_ID,
      { reason: 'No longer needed' },
      SUPER_ADMIN_ACTOR,
      REQUEST_META,
    );
    assert.deepStrictEqual(recorded.deactivate, [
      {
        actor: SUPER_ADMIN_ACTOR,
        roleId: VALID_ROLE_ID,
        reason: 'No longer needed',
        ipAddress: REQUEST_META.ipAddress,
        userAgent: REQUEST_META.userAgent,
      },
    ]);
    assert.strictEqual(deactivateRes.statusCode, HttpStatus.OK);
    assert.deepStrictEqual(deactivateRes.data, deactivateResult);

    // 6. deleteCustomRole
    const deleteRes = await controller.deleteCustomRole(
      VALID_ROLE_ID,
      SUPER_ADMIN_ACTOR,
      REQUEST_META,
    );
    assert.deepStrictEqual(recorded.delete, [
      {
        actor: SUPER_ADMIN_ACTOR,
        roleId: VALID_ROLE_ID,
        ipAddress: REQUEST_META.ipAddress,
        userAgent: REQUEST_META.userAgent,
      },
    ]);
    assert.strictEqual(deleteRes.statusCode, HttpStatus.OK);
    assert.deepStrictEqual(deleteRes.data, deleteResult);

    // 7. updateRolePermissions
    const permsRes = await controller.updateRolePermissions(
      VALID_ROLE_ID,
      { permissionKeys: [] },
      SUPER_ADMIN_ACTOR,
      REQUEST_META,
    );
    assert.deepStrictEqual(recorded.updatePermissions, [
      {
        actor: SUPER_ADMIN_ACTOR,
        roleId: VALID_ROLE_ID,
        permissionKeys: [],
        ipAddress: REQUEST_META.ipAddress,
        userAgent: REQUEST_META.userAgent,
      },
    ]);
    assert.strictEqual(permsRes.statusCode, HttpStatus.OK);
  });

  it('should delegate all 4 UserAccessController handlers with exact commands/queries', async () => {
    const recorded: Record<string, unknown[]> = {
      getRoles: [],
      getEffective: [],
      assign: [],
      revoke: [],
    };

    const userRolesResult: UserRolesResult = {
      userId: VALID_USER_ID,
      roles: [SAMPLE_ROLE_SUMMARY],
    };
    const effectiveResult: UserEffectivePermissionsResult = {
      userId: VALID_USER_ID,
      activeRoleSlugs: ['senior-recruiter'],
      effectivePermissions: ['vacancies.read'],
    };

    const controller = new UserAccessController(
      {
        execute: async (q: unknown) => {
          recorded.getRoles.push(q);
          return userRolesResult;
        },
      } as unknown as GetUserRolesUseCase,
      {
        execute: async (q: unknown) => {
          recorded.getEffective.push(q);
          return effectiveResult;
        },
      } as unknown as GetUserEffectivePermissionsUseCase,
      {
        execute: async (c: unknown) => {
          recorded.assign.push(c);
          return userRolesResult;
        },
      } as unknown as AssignUserRolesUseCase,
      {
        execute: async (c: unknown) => {
          recorded.revoke.push(c);
          return userRolesResult;
        },
      } as unknown as RevokeUserRoleUseCase,
    );

    const getRolesRes = await controller.getUserRoles(
      VALID_USER_ID,
      {},
      SUPER_ADMIN_ACTOR,
    );
    assert.deepStrictEqual(recorded.getRoles, [
      {
        actor: SUPER_ADMIN_ACTOR,
        targetUserId: VALID_USER_ID,
        includeInactive: undefined,
      },
    ]);
    assert.strictEqual(getRolesRes.statusCode, HttpStatus.OK);

    const effectiveRes = await controller.getUserEffectivePermissions(
      VALID_USER_ID,
      SUPER_ADMIN_ACTOR,
    );
    assert.deepStrictEqual(recorded.getEffective, [
      { actor: SUPER_ADMIN_ACTOR, targetUserId: VALID_USER_ID },
    ]);
    assert.strictEqual(effectiveRes.statusCode, HttpStatus.OK);
    assert.deepStrictEqual(effectiveRes.data, effectiveResult);

    const assignRes = await controller.assignUserRoles(
      VALID_USER_ID,
      { roleSlugs: ['recruiter', 'recruiter'] },
      SUPER_ADMIN_ACTOR,
      REQUEST_META,
    );
    assert.deepStrictEqual(recorded.assign, [
      {
        actor: SUPER_ADMIN_ACTOR,
        targetUserId: VALID_USER_ID,
        roleSlugs: ['recruiter', 'recruiter'],
        ipAddress: REQUEST_META.ipAddress,
        userAgent: REQUEST_META.userAgent,
      },
    ]);
    assert.strictEqual(assignRes.statusCode, HttpStatus.OK);

    const revokeRes = await controller.revokeUserRole(
      VALID_USER_ID,
      'recruiter',
      SUPER_ADMIN_ACTOR,
      REQUEST_META,
    );
    assert.deepStrictEqual(recorded.revoke, [
      {
        actor: SUPER_ADMIN_ACTOR,
        targetUserId: VALID_USER_ID,
        roleSlug: 'recruiter',
        ipAddress: REQUEST_META.ipAddress,
        userAgent: REQUEST_META.userAgent,
      },
    ]);
    assert.strictEqual(revokeRes.statusCode, HttpStatus.OK);
  });
});

describe('Stage 3C.3-B — AccessManagementNoStoreMiddleware & Full NestJS HTTP Pipeline Unit Tests', () => {
  it('should set Cache-Control: no-store and Pragma: no-cache directly in middleware', () => {
    const middleware = new AccessManagementNoStoreMiddleware();
    const headers = new Map<string, string>();
    let nextCalled = false;

    const res = {
      setHeader(name: string, value: string) {
        headers.set(name.toLowerCase(), value);
        return res;
      },
    } as unknown as Response;

    middleware.use({} as Request, res, () => {
      nextCalled = true;
    });

    assert.strictEqual(nextCalled, true);
    assert.strictEqual(headers.get('cache-control'), 'no-store');
    assert.strictEqual(headers.get('pragma'), 'no-cache');
  });

  it('should apply no-store headers on all 12 Access Management routes (success & error), propagate Use Case errors to GlobalExceptionFilter, and not affect Health or UserSessions routes', async () => {
    const restoreEnv = setupTestJwtEnv();

    let currentActor: ActorContext | null = SUPER_ADMIN_ACTOR;
    let nextAssignError: Error | null = null;
    let nextDeleteError: Error | null = null;
    let nextCreateError: Error | null = null;
    let nextUpdateError: Error | null = null;
    let nextRevokeError: Error | null = null;
    let nextDetailError: Error | null = null;

    const stubPrismaService = {
      ping: async () => true,
      $connect: async () => undefined,
      $disconnect: async () => undefined,
    };

    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(PrismaService)
      .useValue(stubPrismaService)
      .overrideProvider(TOKEN_SERVICE_PORT)
      .useValue({
        verifyAccessToken: async () => ({
          sub: currentActor?.userId ?? SUPER_ADMIN_ACTOR.userId,
          sid: currentActor?.sessionId ?? SUPER_ADMIN_ACTOR.sessionId,
          token_use: 'access',
        }),
      })
      .overrideProvider(USER_SESSION_REPOSITORY_PORT)
      .useValue({
        findById: async (sid: string) => ({
          id: sid,
          userId: currentActor?.userId ?? SUPER_ADMIN_ACTOR.userId,
          ensureValid: () => undefined,
        }),
      })
      .overrideProvider(USER_REPOSITORY_PORT)
      .useValue({
        findById: async (id: string) => ({
          id,
          ensureCanAuthenticate: () => undefined,
        }),
      })
      .overrideProvider(ActorContextBuilderService)
      .useValue({
        build: async () => currentActor ?? SUPER_ADMIN_ACTOR,
      })
      .overrideProvider(ListPermissionsUseCase)
      .useValue({
        execute: async () => ({ items: SAMPLE_ROLE_DETAIL.permissions }),
      })
      .overrideProvider(ListRolesUseCase)
      .useValue({
        execute: async () => ({ items: [SAMPLE_ROLE_SUMMARY], totalCount: 1 }),
      })
      .overrideProvider(GetRoleDetailUseCase)
      .useValue({
        execute: async () => {
          if (nextDetailError) {
            const err = nextDetailError;
            nextDetailError = null;
            throw err;
          }
          return SAMPLE_ROLE_DETAIL;
        },
      })
      .overrideProvider(CreateCustomRoleUseCase)
      .useValue({
        execute: async () => {
          if (nextCreateError) {
            const err = nextCreateError;
            nextCreateError = null;
            throw err;
          }
          return SAMPLE_ROLE_DETAIL;
        },
      })
      .overrideProvider(UpdateCustomRoleUseCase)
      .useValue({
        execute: async () => {
          if (nextUpdateError) {
            const err = nextUpdateError;
            nextUpdateError = null;
            throw err;
          }
          return SAMPLE_ROLE_DETAIL;
        },
      })
      .overrideProvider(DeactivateCustomRoleUseCase)
      .useValue({
        execute: async () => ({
          roleId: VALID_ROLE_ID,
          slug: 'senior-recruiter',
          isActive: false,
          updatedAt: NOW,
        }),
      })
      .overrideProvider(DeleteCustomRoleUseCase)
      .useValue({
        execute: async () => {
          if (nextDeleteError) {
            const err = nextDeleteError;
            nextDeleteError = null;
            throw err;
          }
          return { deletedRoleId: VALID_ROLE_ID, slug: 'senior-recruiter' };
        },
      })
      .overrideProvider(UpdateRolePermissionsUseCase)
      .useValue({
        execute: async () => SAMPLE_ROLE_DETAIL,
      })
      .overrideProvider(GetUserRolesUseCase)
      .useValue({
        execute: async () => ({
          userId: VALID_USER_ID,
          roles: [SAMPLE_ROLE_SUMMARY],
        }),
      })
      .overrideProvider(GetUserEffectivePermissionsUseCase)
      .useValue({
        execute: async () => ({
          userId: VALID_USER_ID,
          activeRoleSlugs: ['senior-recruiter'],
          effectivePermissions: ['vacancies.read'],
        }),
      })
      .overrideProvider(AssignUserRolesUseCase)
      .useValue({
        execute: async () => {
          if (nextAssignError) {
            const err = nextAssignError;
            nextAssignError = null;
            throw err;
          }
          return { userId: VALID_USER_ID, roles: [SAMPLE_ROLE_SUMMARY] };
        },
      })
      .overrideProvider(RevokeUserRoleUseCase)
      .useValue({
        execute: async () => {
          if (nextRevokeError) {
            const err = nextRevokeError;
            nextRevokeError = null;
            throw err;
          }
          return { userId: VALID_USER_ID, roles: [] };
        },
      })
      .overrideProvider(AdminRevokeUserSessionsUseCase)
      .useValue({
        execute: async () => ({ revokedCount: 2 }),
      })
      .compile();

    const app = moduleRef.createNestApplication<NestExpressApplication>();
    configureHttpApp(app, 'http://localhost:3000');
    await app.init();
    await app.listen(0, '127.0.0.1');

    const address = app.getHttpServer().address() as AddressInfo;
    const baseUrl = `http://127.0.0.1:${address.port}`;

    try {
      // 1. Verify all 12 Access Management endpoints succeed with exact HTTP status & no-store headers
      const allTwelveSuccessRequests: Array<{
        method: string;
        path: string;
        body?: unknown;
        expectedStatus: number;
      }> = [
        { method: 'GET', path: '/api/v1/permissions', expectedStatus: 200 },
        { method: 'GET', path: '/api/v1/roles?page=1&limit=10', expectedStatus: 200 },
        { method: 'GET', path: `/api/v1/roles/${VALID_ROLE_ID}`, expectedStatus: 200 },
        {
          method: 'POST',
          path: '/api/v1/roles',
          body: {
            name: 'Senior Recruiter',
            slug: 'senior-recruiter',
            permissionKeys: ['vacancies.read'],
          },
          expectedStatus: 201,
        },
        {
          method: 'PATCH',
          path: `/api/v1/roles/${VALID_ROLE_ID}`,
          body: { name: 'Senior Recruiter v2' },
          expectedStatus: 200,
        },
        {
          method: 'POST',
          path: `/api/v1/roles/${VALID_ROLE_ID}/deactivate`,
          expectedStatus: 200,
        },
        {
          method: 'DELETE',
          path: `/api/v1/roles/${VALID_ROLE_ID}`,
          expectedStatus: 200,
        },
        {
          method: 'PUT',
          path: `/api/v1/roles/${VALID_ROLE_ID}/permissions`,
          body: { permissionKeys: [] },
          expectedStatus: 200,
        },
        {
          method: 'GET',
          path: `/api/v1/users/${VALID_USER_ID}/roles`,
          expectedStatus: 200,
        },
        {
          method: 'GET',
          path: `/api/v1/users/${VALID_USER_ID}/effective-permissions`,
          expectedStatus: 200,
        },
        {
          method: 'PUT',
          path: `/api/v1/users/${VALID_USER_ID}/roles`,
          body: { roleSlugs: ['recruiter'] },
          expectedStatus: 200,
        },
        {
          method: 'DELETE',
          path: `/api/v1/users/${VALID_USER_ID}/roles/recruiter`,
          expectedStatus: 200,
        },
      ];

      const authHeaders = { authorization: 'Bearer test-access-token' };

      for (const reqSpec of allTwelveSuccessRequests) {
        const res = await fetch(`${baseUrl}${reqSpec.path}`, {
          method: reqSpec.method,
          headers:
            reqSpec.body !== undefined
              ? { ...authHeaders, 'content-type': 'application/json' }
              : authHeaders,
          body:
            reqSpec.body !== undefined ? JSON.stringify(reqSpec.body) : undefined,
        });

        assert.strictEqual(
          res.status,
          reqSpec.expectedStatus,
          `Unexpected status for ${reqSpec.method} ${reqSpec.path}`,
        );
        assert.strictEqual(res.headers.get('cache-control'), 'no-store');
        assert.strictEqual(res.headers.get('pragma'), 'no-cache');

        const json = (await res.json()) as {
          success: boolean;
          statusCode: number;
        };
        assert.strictEqual(json.success, true);
        assert.strictEqual(json.statusCode, reqSpec.expectedStatus);
      }

      // 2. Verify error responses through GlobalExceptionFilter retain no-store headers
      // 2a-0. 401 UNAUTHORIZED from real AccessTokenAuthGuard (no token) retains no-store headers
      const unauthRes = await fetch(`${baseUrl}/api/v1/roles`);
      assert.strictEqual(unauthRes.status, 401);
      assert.strictEqual(unauthRes.headers.get('cache-control'), 'no-store');
      assert.strictEqual(unauthRes.headers.get('pragma'), 'no-cache');

      // 2a. 400 VALIDATION_ERROR
      const badUuidRes = await fetch(`${baseUrl}/api/v1/roles/not-a-uuid`, {
        headers: authHeaders,
      });
      assert.strictEqual(badUuidRes.status, 400);
      assert.strictEqual(badUuidRes.headers.get('cache-control'), 'no-store');
      assert.strictEqual(badUuidRes.headers.get('pragma'), 'no-cache');
      const badUuidJson = (await badUuidRes.json()) as { error: string };
      assert.strictEqual(badUuidJson.error, 'VALIDATION_ERROR');

      // 2b. 403 PERMISSION_DENIED from PermissionsGuard
      currentActor = RECRUITER_ACTOR;
      const forbiddenRes = await fetch(`${baseUrl}/api/v1/permissions`, {
        headers: authHeaders,
      });
      assert.strictEqual(forbiddenRes.status, 403);
      assert.strictEqual(forbiddenRes.headers.get('cache-control'), 'no-store');
      assert.strictEqual(forbiddenRes.headers.get('pragma'), 'no-cache');
      const forbiddenJson = (await forbiddenRes.json()) as { error: string };
      assert.strictEqual(forbiddenJson.error, 'PERMISSION_DENIED');
      currentActor = SUPER_ADMIN_ACTOR;

      // 2c. 404 RESOURCE_NOT_FOUND
      nextDetailError = new EntityNotFoundException('Role', VALID_ROLE_ID);
      const notFoundRes = await fetch(`${baseUrl}/api/v1/roles/${VALID_ROLE_ID}`, {
        headers: authHeaders,
      });
      assert.strictEqual(notFoundRes.status, 404);
      assert.strictEqual(notFoundRes.headers.get('cache-control'), 'no-store');
      assert.strictEqual(
        ((await notFoundRes.json()) as { error: string }).error,
        'RESOURCE_NOT_FOUND',
      );

      // 2d. 409 DUPLICATE_ROLE_SLUG
      nextCreateError = new DuplicateResourceException(
        'DUPLICATE_ROLE_SLUG',
        'Role slug already exists',
      );
      const dupRes = await fetch(`${baseUrl}/api/v1/roles`, {
        method: 'POST',
        headers: { ...authHeaders, 'content-type': 'application/json' },
        body: JSON.stringify({
          name: 'Dup',
          slug: 'dup',
          permissionKeys: [],
        }),
      });
      assert.strictEqual(dupRes.status, 409);
      assert.strictEqual(dupRes.headers.get('cache-control'), 'no-store');
      assert.strictEqual(
        ((await dupRes.json()) as { error: string }).error,
        'DUPLICATE_ROLE_SLUG',
      );

      // 2e. 403 SYSTEM_ROLE_MODIFICATION_FORBIDDEN
      nextUpdateError = new SystemRoleModificationException(
        'super-admin',
        'renamed or updated',
      );
      const sysRes = await fetch(`${baseUrl}/api/v1/roles/${VALID_ROLE_ID}`, {
        method: 'PATCH',
        headers: { ...authHeaders, 'content-type': 'application/json' },
        body: JSON.stringify({ name: 'Hacked' }),
      });
      assert.strictEqual(sysRes.status, 403);
      assert.strictEqual(sysRes.headers.get('cache-control'), 'no-store');
      assert.strictEqual(
        ((await sysRes.json()) as { error: string }).error,
        'SYSTEM_ROLE_MODIFICATION_FORBIDDEN',
      );

      // 2f. 409 ROLE_IN_USE
      nextDeleteError = new RoleInUseException('senior-recruiter', 3);
      const inUseRes = await fetch(`${baseUrl}/api/v1/roles/${VALID_ROLE_ID}`, {
        method: 'DELETE',
        headers: authHeaders,
      });
      assert.strictEqual(inUseRes.status, 409);
      assert.strictEqual(inUseRes.headers.get('cache-control'), 'no-store');
      assert.strictEqual(
        ((await inUseRes.json()) as { error: string }).error,
        'ROLE_IN_USE',
      );

      // 2g. 403 CANNOT_ASSIGN_SUPER_ADMIN & 409 LAST_SUPER_ADMIN_PROTECTED
      nextAssignError = new CannotAssignSuperAdminException();
      const cannotAssignRes = await fetch(
        `${baseUrl}/api/v1/users/${VALID_USER_ID}/roles`,
        {
          method: 'PUT',
          headers: { ...authHeaders, 'content-type': 'application/json' },
          body: JSON.stringify({ roleSlugs: ['super-admin'] }),
        },
      );
      assert.strictEqual(cannotAssignRes.status, 403);
      assert.strictEqual(cannotAssignRes.headers.get('cache-control'), 'no-store');
      assert.strictEqual(
        ((await cannotAssignRes.json()) as { error: string }).error,
        'CANNOT_ASSIGN_SUPER_ADMIN',
      );

      nextRevokeError = new LastSuperAdminProtectedException();
      const lastSaRes = await fetch(
        `${baseUrl}/api/v1/users/${VALID_USER_ID}/roles/super-admin`,
        { method: 'DELETE', headers: authHeaders },
      );
      assert.strictEqual(lastSaRes.status, 409);
      assert.strictEqual(lastSaRes.headers.get('cache-control'), 'no-store');
      assert.strictEqual(
        ((await lastSaRes.json()) as { error: string }).error,
        'LAST_SUPER_ADMIN_PROTECTED',
      );

      // 2h. OQ-3C3-01 Option A: frozen GlobalExceptionFilter preserves 401 ACCOUNT_UNAVAILABLE for non-active target user
      nextAssignError = new UserSuspendedException(VALID_USER_ID);
      const suspendedTargetRes = await fetch(
        `${baseUrl}/api/v1/users/${VALID_USER_ID}/roles`,
        {
          method: 'PUT',
          headers: { ...authHeaders, 'content-type': 'application/json' },
          body: JSON.stringify({ roleSlugs: ['recruiter'] }),
        },
      );
      assert.strictEqual(suspendedTargetRes.status, 401);
      assert.strictEqual(
        suspendedTargetRes.headers.get('cache-control'),
        'no-store',
      );
      assert.strictEqual(
        ((await suspendedTargetRes.json()) as { error: string }).error,
        'ACCOUNT_UNAVAILABLE',
      );

      // 3. Verify middleware does NOT affect Health or UserSessions routes
      const healthRes = await fetch(`${baseUrl}/api/v1/health/liveness`);
      assert.strictEqual(healthRes.status, 200);
      assert.strictEqual(healthRes.headers.get('cache-control'), null);
      assert.strictEqual(healthRes.headers.get('pragma'), null);

      const userSessionsRes = await fetch(
        `${baseUrl}/api/v1/users/${VALID_USER_ID}/sessions/revoke`,
        {
          method: 'POST',
          headers: { ...authHeaders, 'content-type': 'application/json' },
          body: JSON.stringify({ reason: 'Security review' }),
        },
      );
      assert.strictEqual(userSessionsRes.status, 200);
      assert.strictEqual(userSessionsRes.headers.get('cache-control'), null);
      assert.strictEqual(userSessionsRes.headers.get('pragma'), null);
    } finally {
      await app.close();
      restoreEnv();
    }
  });
});
