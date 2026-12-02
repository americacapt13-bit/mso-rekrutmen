import 'reflect-metadata';
import { describe, it } from 'node:test';
import assert from 'node:assert';
import { generateKeyPairSync } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { BadRequestException, HttpStatus } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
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
import { LastSuperAdminProtectedException } from '../../src/modules/access-management/application';
import {
  ActivateUserUseCase,
  AdminRevokeUserSessionsUseCase,
  CreateUserUseCase,
  DeactivateUserUseCase,
  GetUserDetailUseCase,
  ListUsersUseCase,
  SuspendUserUseCase,
  UpdateUserUseCase,
  UserDetailResult,
  UserStatusChangeResult,
  UserSummaryDto,
} from '../../src/modules/identity-access/application';
import { USER_STATUS } from '../../src/modules/identity-access/domain';
import {
  ActivateUserRequestSchema,
  CreateUserRequestSchema,
  DeactivateUserRequestSchema,
  ListUsersQuerySchema,
  SuspendUserRequestSchema,
  UpdateUserRequestSchema,
  UserIdParamSchema,
  UsersController,
} from '../../src/modules/identity-access/presentation';

const VALID_USER_ID = '22222222-2222-4222-8222-222222222222';
const NOW = new Date('2026-11-24T08:00:00.000Z');

const SUPER_ADMIN_ACTOR: ActorContext = Object.freeze({
  userId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  sessionId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
  activeRoles: Object.freeze(['super-admin']),
  effectivePermissions: Object.freeze([
    'users.read',
    'users.manage',
    'users.suspend',
    'users.deactivate',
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
  userAgent: 'RMS-UserMgmt-UnitTest/1.0',
});

const SAMPLE_USER_SUMMARY: UserSummaryDto = {
  id: VALID_USER_ID,
  email: 'staff.one@rms.test',
  name: 'Staff One',
  status: USER_STATUS.ACTIVE,
  emailVerifiedAt: NOW,
  passwordChangedAt: NOW,
  lastLoginAt: null,
  createdAt: NOW,
  updatedAt: NOW,
};

const SAMPLE_USER_DETAIL: UserDetailResult = {
  ...SAMPLE_USER_SUMMARY,
  activeRoleSlugs: ['recruiter'],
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
  process.env.JWT_KEY_ID = 'stage-3c4c-unit-kid';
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

describe('Stage 3C.4-C — User Management Zod DTO Validation Unit Tests', () => {
  it('should validate UUID params and reject malformed UUIDs', () => {
    const pipe = new ZodValidationPipe(UserIdParamSchema);
    assert.strictEqual(pipe.transform(VALID_USER_ID), VALID_USER_ID);
    assert.throws(() => pipe.transform('not-a-uuid'), BadRequestException);
    assert.throws(() => pipe.transform(''), BadRequestException);
  });

  it('should validate ListUsersQuerySchema defaults, limits, status, search, and .strict()', () => {
    const pipe = new ZodValidationPipe(ListUsersQuerySchema);

    assert.deepStrictEqual(pipe.transform({}), { page: 1, limit: 20 });
    assert.deepStrictEqual(
      pipe.transform({
        page: '2',
        limit: '100',
        status: USER_STATUS.SUSPENDED,
        search: '  alice ',
      }),
      {
        page: 2,
        limit: 100,
        status: 'SUSPENDED',
        search: 'alice',
      },
    );

    assert.throws(() => pipe.transform({ page: '0' }), BadRequestException);
    assert.throws(() => pipe.transform({ page: '1.5' }), BadRequestException);
    assert.throws(() => pipe.transform({ limit: '0' }), BadRequestException);
    assert.throws(() => pipe.transform({ limit: '101' }), BadRequestException);
    assert.throws(
      () => pipe.transform({ status: 'DELETED' }),
      BadRequestException,
    );
    assert.throws(
      () => pipe.transform({ search: 'a'.repeat(101) }),
      BadRequestException,
    );
    assert.throws(
      () => pipe.transform({ unknownParam: 'x' }),
      BadRequestException,
    );
  });

  it('should validate CreateUserRequestSchema, enforce password policy WITHOUT trimming password, and reject unknown fields', () => {
    const pipe = new ZodValidationPipe(CreateUserRequestSchema);

    const passwordWithSpaces = '  StrongPass!2026  ';
    const parsed = pipe.transform({
      name: '  Jane Doe  ',
      email: '  Jane.Doe@rms.test  ',
      initialPassword: passwordWithSpaces,
      status: USER_STATUS.PENDING_VERIFICATION,
    });

    assert.deepStrictEqual(parsed, {
      name: 'Jane Doe',
      email: 'Jane.Doe@rms.test',
      initialPassword: passwordWithSpaces,
      status: 'PENDING_VERIFICATION',
    });

    // Reject weak/short/long passwords
    for (const badPwd of [
      'Short!1a',
      'A'.repeat(129) + '!a1',
      'alllowercase!123',
      'ALLUPPERCASE!123',
      'NoDigitsHere!abc',
      'NoSymbolsHere123',
    ]) {
      assert.throws(
        () =>
          pipe.transform({
            name: 'Jane',
            email: 'jane@rms.test',
            initialPassword: badPwd,
          }),
        BadRequestException,
      );
    }

    // Reject non-creatable status & unknown properties (e.g. roleSlugs, username)
    assert.throws(
      () =>
        pipe.transform({
          name: 'Jane',
          email: 'jane@rms.test',
          initialPassword: 'StrongPassword!123',
          status: USER_STATUS.SUSPENDED,
        }),
      BadRequestException,
    );
    assert.throws(
      () =>
        pipe.transform({
          name: 'Jane',
          email: 'jane@rms.test',
          initialPassword: 'StrongPassword!123',
          roleSlugs: ['super-admin'],
        }),
      BadRequestException,
    );
    assert.throws(
      () =>
        pipe.transform({
          name: '   ',
          email: 'jane@rms.test',
          initialPassword: 'StrongPassword!123',
        }),
      BadRequestException,
    );
  });

  it('should validate UpdateUserRequestSchema and reject missing/unknown fields', () => {
    const pipe = new ZodValidationPipe(UpdateUserRequestSchema);

    assert.deepStrictEqual(
      pipe.transform({ name: '  New Name ', email: '  new@rms.test ' }),
      { name: 'New Name', email: 'new@rms.test' },
    );

    assert.throws(
      () => pipe.transform({ name: 'Only Name' }),
      BadRequestException,
    );
    assert.throws(
      () =>
        pipe.transform({
          name: 'New',
          email: 'new@rms.test',
          initialPassword: 'StrongPassword!123',
        }),
      BadRequestException,
    );
  });

  it('should validate Activate, Deactivate (optional body) and Suspend (required reason 1..500)', () => {
    const actPipe = new ZodValidationPipe(ActivateUserRequestSchema);
    const deactPipe = new ZodValidationPipe(DeactivateUserRequestSchema);
    const suspPipe = new ZodValidationPipe(SuspendUserRequestSchema);

    assert.deepStrictEqual(actPipe.transform(undefined), { reason: null });
    assert.deepStrictEqual(actPipe.transform({}), { reason: null });
    assert.deepStrictEqual(actPipe.transform({ reason: '  Reinstated  ' }), {
      reason: 'Reinstated',
    });
    assert.throws(
      () => actPipe.transform({ reason: 'x'.repeat(501) }),
      BadRequestException,
    );
    assert.throws(
      () => actPipe.transform({ extra: true }),
      BadRequestException,
    );

    assert.deepStrictEqual(deactPipe.transform(undefined), { reason: null });
    assert.deepStrictEqual(deactPipe.transform({ reason: null }), {
      reason: null,
    });
    assert.throws(
      () => deactPipe.transform({ reason: 'x'.repeat(501) }),
      BadRequestException,
    );

    assert.deepStrictEqual(suspPipe.transform({ reason: '  Policy breach  ' }), {
      reason: 'Policy breach',
    });
    assert.throws(() => suspPipe.transform({}), BadRequestException);
    assert.throws(() => suspPipe.transform({ reason: '   ' }), BadRequestException);
    assert.throws(
      () => suspPipe.transform({ reason: 'x'.repeat(501) }),
      BadRequestException,
    );
    assert.throws(
      () => suspPipe.transform({ reason: 'ok', extra: 1 }),
      BadRequestException,
    );
  });
});

describe('Stage 3C.4-C — UsersController Decorators & Delegation Unit Tests', () => {
  const reflector = new Reflector();

  it('should declare exact canonical @RequirePermissions on all 7 handlers with zero @Public/@AuthenticatedOnly/@RequireAnyPermission', () => {
    const expectations: Array<{
      handler: (...args: never[]) => unknown;
      perm: string;
    }> = [
      { handler: UsersController.prototype.listUsers, perm: 'users.read' },
      { handler: UsersController.prototype.getUserDetail, perm: 'users.read' },
      { handler: UsersController.prototype.createUser, perm: 'users.manage' },
      { handler: UsersController.prototype.updateUser, perm: 'users.manage' },
      { handler: UsersController.prototype.activateUser, perm: 'users.manage' },
      { handler: UsersController.prototype.suspendUser, perm: 'users.suspend' },
      {
        handler: UsersController.prototype.deactivateUser,
        perm: 'users.deactivate',
      },
    ];

    for (const item of expectations) {
      assert.strictEqual(reflector.get(IS_PUBLIC_KEY, item.handler), undefined);
      assert.strictEqual(
        reflector.get(AUTHENTICATED_ONLY_KEY, item.handler),
        undefined,
      );
      assert.strictEqual(
        reflector.get(REQUIRE_ANY_PERMISSION_KEY, item.handler),
        undefined,
      );
      assert.deepStrictEqual(
        reflector.get(REQUIRE_PERMISSIONS_KEY, item.handler),
        [item.perm],
      );
    }
  });

  it('should delegate all 7 handlers with exact actor, params, commands, metadata, ApiResponseHelper envelope, and zero credential leakage', async () => {
    const recorded: Record<string, unknown[]> = {
      list: [],
      detail: [],
      create: [],
      update: [],
      activate: [],
      suspend: [],
      deactivate: [],
    };

    const paginated: PaginatedResult<UserSummaryDto> = {
      items: [SAMPLE_USER_SUMMARY],
      totalCount: 45,
    };
    const statusResult = (
      status: UserStatusChangeResult['status'],
      revokedSessionsCount: number,
    ): UserStatusChangeResult => ({
      userId: VALID_USER_ID,
      status,
      revokedSessionsCount,
      updatedAt: NOW,
    });

    const controller = new UsersController(
      {
        execute: async (q: unknown) => {
          recorded.list.push(q);
          return paginated;
        },
      } as unknown as ListUsersUseCase,
      {
        execute: async (q: unknown) => {
          recorded.detail.push(q);
          return SAMPLE_USER_DETAIL;
        },
      } as unknown as GetUserDetailUseCase,
      {
        execute: async (c: unknown) => {
          recorded.create.push(c);
          return SAMPLE_USER_DETAIL;
        },
      } as unknown as CreateUserUseCase,
      {
        execute: async (c: unknown) => {
          recorded.update.push(c);
          return SAMPLE_USER_DETAIL;
        },
      } as unknown as UpdateUserUseCase,
      {
        execute: async (c: unknown) => {
          recorded.activate.push(c);
          return statusResult(USER_STATUS.ACTIVE, 0);
        },
      } as unknown as ActivateUserUseCase,
      {
        execute: async (c: unknown) => {
          recorded.suspend.push(c);
          return statusResult(USER_STATUS.SUSPENDED, 2);
        },
      } as unknown as SuspendUserUseCase,
      {
        execute: async (c: unknown) => {
          recorded.deactivate.push(c);
          return statusResult(USER_STATUS.DEACTIVATED, 1);
        },
      } as unknown as DeactivateUserUseCase,
    );

    // 1. listUsers
    const listRes = await controller.listUsers(
      { page: 2, limit: 20, status: USER_STATUS.ACTIVE, search: 'staff' },
      SUPER_ADMIN_ACTOR,
    );
    assert.deepStrictEqual(recorded.list, [
      {
        actor: SUPER_ADMIN_ACTOR,
        page: 2,
        limit: 20,
        status: 'ACTIVE',
        search: 'staff',
      },
    ]);
    assert.strictEqual(listRes.statusCode, HttpStatus.OK);
    assert.deepStrictEqual(listRes.data.meta, {
      page: 2,
      limit: 20,
      total: 45,
      totalPages: 3,
      hasNextPage: true,
      hasPreviousPage: true,
    });

    // 2. getUserDetail
    const detailRes = await controller.getUserDetail(
      VALID_USER_ID,
      SUPER_ADMIN_ACTOR,
    );
    assert.deepStrictEqual(recorded.detail, [
      { actor: SUPER_ADMIN_ACTOR, targetUserId: VALID_USER_ID },
    ]);
    assert.strictEqual(detailRes.statusCode, HttpStatus.OK);
    assert.strictEqual('passwordHash' in detailRes.data, false);

    // 3. createUser -> 201 Created, untrimmed password passed through, never returned
    const rawPwd = '  StrongPass!2026  ';
    const createRes = await controller.createUser(
      {
        name: 'Staff One',
        email: 'staff.one@rms.test',
        initialPassword: rawPwd,
        status: USER_STATUS.ACTIVE,
      },
      SUPER_ADMIN_ACTOR,
      REQUEST_META,
    );
    assert.deepStrictEqual(recorded.create, [
      {
        actor: SUPER_ADMIN_ACTOR,
        name: 'Staff One',
        email: 'staff.one@rms.test',
        initialPassword: rawPwd,
        status: 'ACTIVE',
        ipAddress: REQUEST_META.ipAddress,
        userAgent: REQUEST_META.userAgent,
      },
    ]);
    assert.strictEqual(createRes.statusCode, HttpStatus.CREATED);
    assert.strictEqual(JSON.stringify(createRes).includes(rawPwd), false);

    // 4. updateUser
    const updateRes = await controller.updateUser(
      VALID_USER_ID,
      { name: 'Staff Updated', email: 'updated@rms.test' },
      SUPER_ADMIN_ACTOR,
      REQUEST_META,
    );
    assert.deepStrictEqual(recorded.update, [
      {
        actor: SUPER_ADMIN_ACTOR,
        targetUserId: VALID_USER_ID,
        name: 'Staff Updated',
        email: 'updated@rms.test',
        ipAddress: REQUEST_META.ipAddress,
        userAgent: REQUEST_META.userAgent,
      },
    ]);
    assert.strictEqual(updateRes.statusCode, HttpStatus.OK);

    // 5. activateUser
    const activateRes = await controller.activateUser(
      VALID_USER_ID,
      { reason: 'Reinstated' },
      SUPER_ADMIN_ACTOR,
      REQUEST_META,
    );
    assert.deepStrictEqual(recorded.activate, [
      {
        actor: SUPER_ADMIN_ACTOR,
        targetUserId: VALID_USER_ID,
        reason: 'Reinstated',
        ipAddress: REQUEST_META.ipAddress,
        userAgent: REQUEST_META.userAgent,
      },
    ]);
    assert.strictEqual(activateRes.statusCode, HttpStatus.OK);

    // 6. suspendUser
    const suspendRes = await controller.suspendUser(
      VALID_USER_ID,
      { reason: 'Security review' },
      SUPER_ADMIN_ACTOR,
      REQUEST_META,
    );
    assert.deepStrictEqual(recorded.suspend, [
      {
        actor: SUPER_ADMIN_ACTOR,
        targetUserId: VALID_USER_ID,
        reason: 'Security review',
        ipAddress: REQUEST_META.ipAddress,
        userAgent: REQUEST_META.userAgent,
      },
    ]);
    assert.strictEqual(suspendRes.statusCode, HttpStatus.OK);
    assert.strictEqual(suspendRes.data.revokedSessionsCount, 2);

    // 7. deactivateUser
    const deactivateRes = await controller.deactivateUser(
      VALID_USER_ID,
      { reason: null },
      SUPER_ADMIN_ACTOR,
      REQUEST_META,
    );
    assert.deepStrictEqual(recorded.deactivate, [
      {
        actor: SUPER_ADMIN_ACTOR,
        targetUserId: VALID_USER_ID,
        reason: null,
        ipAddress: REQUEST_META.ipAddress,
        userAgent: REQUEST_META.userAgent,
      },
    ]);
    assert.strictEqual(deactivateRes.statusCode, HttpStatus.OK);
  });
});

describe('Stage 3C.4-C — Full NestJS HTTP Pipeline, No-Store Middleware & Error Propagation', () => {
  it('should enforce no-store headers on all 7 User Management routes (success & error), propagate Use Case exceptions to GlobalExceptionFilter, and not affect Health or UserSessions routes', async () => {
    const restoreEnv = setupTestJwtEnv();

    let currentActor: ActorContext = SUPER_ADMIN_ACTOR;
    let nextDetailError: Error | null = null;
    let nextCreateError: Error | null = null;
    let nextSuspendError: Error | null = null;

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
        verifyAccessToken: async () => ({
          sub: currentActor.userId,
          sid: currentActor.sessionId,
          token_use: 'access',
        }),
      })
      .overrideProvider(USER_SESSION_REPOSITORY_PORT)
      .useValue({
        findById: async (sid: string) => ({
          id: sid,
          userId: currentActor.userId,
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
        build: async () => currentActor,
      })
      .overrideProvider(ListUsersUseCase)
      .useValue({
        execute: async () => ({ items: [SAMPLE_USER_SUMMARY], totalCount: 1 }),
      })
      .overrideProvider(GetUserDetailUseCase)
      .useValue({
        execute: async () => {
          if (nextDetailError) {
            const err = nextDetailError;
            nextDetailError = null;
            throw err;
          }
          return SAMPLE_USER_DETAIL;
        },
      })
      .overrideProvider(CreateUserUseCase)
      .useValue({
        execute: async () => {
          if (nextCreateError) {
            const err = nextCreateError;
            nextCreateError = null;
            throw err;
          }
          return SAMPLE_USER_DETAIL;
        },
      })
      .overrideProvider(UpdateUserUseCase)
      .useValue({
        execute: async () => SAMPLE_USER_DETAIL,
      })
      .overrideProvider(ActivateUserUseCase)
      .useValue({
        execute: async () => ({
          userId: VALID_USER_ID,
          status: USER_STATUS.ACTIVE,
          revokedSessionsCount: 0,
          updatedAt: NOW,
        }),
      })
      .overrideProvider(SuspendUserUseCase)
      .useValue({
        execute: async () => {
          if (nextSuspendError) {
            const err = nextSuspendError;
            nextSuspendError = null;
            throw err;
          }
          return {
            userId: VALID_USER_ID,
            status: USER_STATUS.SUSPENDED,
            revokedSessionsCount: 1,
            updatedAt: NOW,
          };
        },
      })
      .overrideProvider(DeactivateUserUseCase)
      .useValue({
        execute: async () => ({
          userId: VALID_USER_ID,
          status: USER_STATUS.DEACTIVATED,
          revokedSessionsCount: 1,
          updatedAt: NOW,
        }),
      })
      .overrideProvider(AdminRevokeUserSessionsUseCase)
      .useValue({
        execute: async () => ({ revokedCount: 1 }),
      })
      .compile();

    const app = moduleRef.createNestApplication<NestExpressApplication>();
    configureHttpApp(app, 'http://localhost:3000');
    await app.init();
    await app.listen(0, '127.0.0.1');

    const address = app.getHttpServer().address() as AddressInfo;
    const baseUrl = `http://127.0.0.1:${address.port}`;
    const authHeaders = { authorization: 'Bearer test-token' };

    try {
      // 1. All 7 endpoints succeed with exact HTTP status & no-store headers
      const allSevenSuccess: Array<{
        method: string;
        path: string;
        body?: unknown;
        expectedStatus: number;
      }> = [
        { method: 'GET', path: '/api/v1/users?page=1&limit=10', expectedStatus: 200 },
        { method: 'GET', path: `/api/v1/users/${VALID_USER_ID}`, expectedStatus: 200 },
        {
          method: 'POST',
          path: '/api/v1/users',
          body: {
            name: 'Staff One',
            email: 'staff.one@rms.test',
            initialPassword: 'StrongPassword!123',
          },
          expectedStatus: 201,
        },
        {
          method: 'PATCH',
          path: `/api/v1/users/${VALID_USER_ID}`,
          body: { name: 'Staff Updated', email: 'staff.updated@rms.test' },
          expectedStatus: 200,
        },
        {
          method: 'POST',
          path: `/api/v1/users/${VALID_USER_ID}/activate`,
          expectedStatus: 200,
        },
        {
          method: 'POST',
          path: `/api/v1/users/${VALID_USER_ID}/suspend`,
          body: { reason: 'Security review' },
          expectedStatus: 200,
        },
        {
          method: 'POST',
          path: `/api/v1/users/${VALID_USER_ID}/deactivate`,
          expectedStatus: 200,
        },
      ];

      for (const spec of allSevenSuccess) {
        const res = await fetch(`${baseUrl}${spec.path}`, {
          method: spec.method,
          headers:
            spec.body !== undefined
              ? { ...authHeaders, 'content-type': 'application/json' }
              : authHeaders,
          body: spec.body !== undefined ? JSON.stringify(spec.body) : undefined,
        });
        assert.strictEqual(
          res.status,
          spec.expectedStatus,
          `Unexpected status on ${spec.method} ${spec.path}`,
        );
        assert.strictEqual(res.headers.get('cache-control'), 'no-store');
        assert.strictEqual(res.headers.get('pragma'), 'no-cache');
        const json = (await res.json()) as {
          success: boolean;
          statusCode: number;
        };
        assert.strictEqual(json.success, true);
        assert.strictEqual(json.statusCode, spec.expectedStatus);
      }

      // 2. Error responses across all 7 routes retain no-store headers & exact GlobalExceptionFilter mapping
      // 2a. 401 UNAUTHORIZED on all 7 routes without token
      for (const spec of allSevenSuccess) {
        const unauthRes = await fetch(`${baseUrl}${spec.path}`, {
          method: spec.method,
        });
        assert.strictEqual(unauthRes.status, 401);
        assert.strictEqual(unauthRes.headers.get('cache-control'), 'no-store');
        assert.strictEqual(unauthRes.headers.get('pragma'), 'no-cache');
      }

      // 2b. 400 VALIDATION_ERROR
      const badUuidRes = await fetch(`${baseUrl}/api/v1/users/bad-uuid`, {
        headers: authHeaders,
      });
      assert.strictEqual(badUuidRes.status, 400);
      assert.strictEqual(badUuidRes.headers.get('cache-control'), 'no-store');
      assert.strictEqual(
        ((await badUuidRes.json()) as { error: string }).error,
        'VALIDATION_ERROR',
      );

      // 2c. 403 PERMISSION_DENIED
      currentActor = RECRUITER_ACTOR;
      const forbiddenRes = await fetch(`${baseUrl}/api/v1/users`, {
        headers: authHeaders,
      });
      assert.strictEqual(forbiddenRes.status, 403);
      assert.strictEqual(forbiddenRes.headers.get('cache-control'), 'no-store');
      assert.strictEqual(
        ((await forbiddenRes.json()) as { error: string }).error,
        'PERMISSION_DENIED',
      );
      currentActor = SUPER_ADMIN_ACTOR;

      // 2d. 404 RESOURCE_NOT_FOUND
      nextDetailError = new EntityNotFoundException('User', VALID_USER_ID);
      const notFoundRes = await fetch(`${baseUrl}/api/v1/users/${VALID_USER_ID}`, {
        headers: authHeaders,
      });
      assert.strictEqual(notFoundRes.status, 404);
      assert.strictEqual(notFoundRes.headers.get('cache-control'), 'no-store');
      assert.strictEqual(
        ((await notFoundRes.json()) as { error: string }).error,
        'RESOURCE_NOT_FOUND',
      );

      // 2e. 409 DUPLICATE_USER_EMAIL
      nextCreateError = new DuplicateResourceException(
        'DUPLICATE_USER_EMAIL',
        'Duplicate email',
      );
      const dupRes = await fetch(`${baseUrl}/api/v1/users`, {
        method: 'POST',
        headers: { ...authHeaders, 'content-type': 'application/json' },
        body: JSON.stringify({
          name: 'Dup',
          email: 'dup@rms.test',
          initialPassword: 'StrongPassword!123',
        }),
      });
      assert.strictEqual(dupRes.status, 409);
      assert.strictEqual(dupRes.headers.get('cache-control'), 'no-store');
      assert.strictEqual(
        ((await dupRes.json()) as { error: string }).error,
        'DUPLICATE_USER_EMAIL',
      );

      // 2f. 409 LAST_SUPER_ADMIN_PROTECTED
      nextSuspendError = new LastSuperAdminProtectedException();
      const lastSaRes = await fetch(
        `${baseUrl}/api/v1/users/${VALID_USER_ID}/suspend`,
        {
          method: 'POST',
          headers: { ...authHeaders, 'content-type': 'application/json' },
          body: JSON.stringify({ reason: 'Security review' }),
        },
      );
      assert.strictEqual(lastSaRes.status, 409);
      assert.strictEqual(lastSaRes.headers.get('cache-control'), 'no-store');
      assert.strictEqual(
        ((await lastSaRes.json()) as { error: string }).error,
        'LAST_SUPER_ADMIN_PROTECTED',
      );

      // 3. Health & UserSessionsController remain unaffected (no route collision, no middleware bleed)
      const healthRes = await fetch(`${baseUrl}/api/v1/health/liveness`);
      assert.strictEqual(healthRes.status, 200);
      assert.strictEqual(healthRes.headers.get('cache-control'), null);

      const sessionsRes = await fetch(
        `${baseUrl}/api/v1/users/${VALID_USER_ID}/sessions/revoke`,
        {
          method: 'POST',
          headers: { ...authHeaders, 'content-type': 'application/json' },
          body: JSON.stringify({ reason: 'Audit check' }),
        },
      );
      assert.strictEqual(sessionsRes.status, 200);
      assert.strictEqual(sessionsRes.headers.get('cache-control'), null);
    } finally {
      await app.close();
      restoreEnv();
    }
  });
});
