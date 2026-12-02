import 'reflect-metadata';
import { describe, it } from 'node:test';
import assert from 'node:assert';
import { ExecutionContext, HttpStatus, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import type { ActorContext } from '../../src/application/ports';
import {
  ACCESS_TOKEN_COOKIE_NAME,
  ApiResponseHelper,
  AUTH_COOKIE_NAMES,
  AUTHENTICATED_ONLY_KEY,
  AuthenticatedOnly,
  AuthenticatedRequest,
  COOKIE_CSRF_REQUIRED_KEY,
  CSRF_HEADERS,
  CSRF_ORIGIN_HEADER,
  CSRF_REQUESTED_WITH_HEADER,
  CSRF_REQUESTED_WITH_VALUE,
  CurrentActor,
  extractCurrentActor,
  extractRequestMetadata,
  IS_PUBLIC_KEY,
  Public,
  REFRESH_TOKEN_COOKIE_NAME,
  RequestMetadata,
  REQUIRE_ANY_PERMISSION_KEY,
  REQUIRE_PERMISSIONS_KEY,
  RequireAnyPermission,
  RequireCookieCsrf,
  RequirePermissions,
} from '../../src/common/http';

function makeExecutionContext(req: Partial<AuthenticatedRequest>): ExecutionContext {
  return {
    switchToHttp: () => ({
      getRequest: () => req,
    }),
  } as unknown as ExecutionContext;
}

describe('Stage 3C.2-E.1 — HTTP Presentation Foundation Unit Tests', () => {
  describe('Constants & AuthenticatedRequest Type Compatibility', () => {
    it('should define unique non-colliding metadata keys and consistent cookie/CSRF constants', () => {
      const metadataKeys = [
        IS_PUBLIC_KEY,
        AUTHENTICATED_ONLY_KEY,
        REQUIRE_PERMISSIONS_KEY,
        REQUIRE_ANY_PERMISSION_KEY,
        COOKIE_CSRF_REQUIRED_KEY,
      ];

      assert.strictEqual(new Set(metadataKeys).size, metadataKeys.length);
      for (const key of metadataKeys) {
        assert.strictEqual(typeof key, 'string');
        assert.ok(key.trim().length > 0);
      }

      assert.strictEqual(ACCESS_TOKEN_COOKIE_NAME, 'access_token');
      assert.strictEqual(REFRESH_TOKEN_COOKIE_NAME, 'refresh_token');
      assert.strictEqual(AUTH_COOKIE_NAMES.ACCESS_TOKEN, 'access_token');
      assert.strictEqual(AUTH_COOKIE_NAMES.REFRESH_TOKEN, 'refresh_token');

      assert.strictEqual(CSRF_ORIGIN_HEADER, 'Origin');
      assert.strictEqual(CSRF_REQUESTED_WITH_HEADER, 'X-Requested-With');
      assert.strictEqual(CSRF_REQUESTED_WITH_VALUE, 'XMLHttpRequest');
      assert.strictEqual(CSRF_HEADERS.ORIGIN, 'Origin');
      assert.strictEqual(CSRF_HEADERS.REQUESTED_WITH, 'X-Requested-With');
      assert.strictEqual(CSRF_HEADERS.EXPECTED_REQUESTED_WITH_VALUE, 'XMLHttpRequest');
    });

    it('should keep AuthenticatedRequest assignable to Express Request with actor, authSource, and cookies', () => {
      const actor: ActorContext = {
        userId: 'usr-1',
        sessionId: 'sess-1',
        activeRoles: ['hr-manager'],
        effectivePermissions: ['roles.read'],
      };
      const req = {
        ip: '127.0.0.1',
        headers: { 'user-agent': 'RMS-Test/1.0' },
        cookies: { [ACCESS_TOKEN_COOKIE_NAME]: 'jwt-token' },
        actor,
        authSource: 'cookie',
      } as unknown as AuthenticatedRequest;

      const expressReq: Request = req;
      assert.strictEqual(expressReq.ip, '127.0.0.1');
      assert.strictEqual(req.actor?.userId, 'usr-1');
      assert.strictEqual(req.authSource, 'cookie');
      assert.strictEqual(req.cookies[ACCESS_TOKEN_COOKIE_NAME], 'jwt-token');
    });
  });

  describe('Access Decorators', () => {
    const reflector = new Reflector();

    it('should attach correct metadata for @Public, @AuthenticatedOnly, and @RequireCookieCsrf on class and method', () => {
      @Public()
      class PublicController {
        @RequireCookieCsrf()
        refresh(): void {}
      }

      class ProtectedController {
        @AuthenticatedOnly()
        logout(): void {}
      }

      assert.strictEqual(reflector.get(IS_PUBLIC_KEY, PublicController), true);
      assert.strictEqual(
        reflector.get(COOKIE_CSRF_REQUIRED_KEY, PublicController.prototype.refresh),
        true,
      );
      assert.strictEqual(
        reflector.get(AUTHENTICATED_ONLY_KEY, ProtectedController.prototype.logout),
        true,
      );
      assert.strictEqual(
        reflector.get(IS_PUBLIC_KEY, ProtectedController.prototype.logout),
        undefined,
      );
    });

    it('should store normalized permissions with Set deduplication semantics for @RequirePermissions and @RequireAnyPermission', () => {
      class RbacController {
        @RequirePermissions('Roles.Read', 'users.manage', 'roles.read', '  USERS.MANAGE  ')
        list(): void {}

        @RequireAnyPermission('users.manage', 'users.deactivate', 'USERS.MANAGE')
        revoke(): void {}
      }

      const allPerms = reflector.get<readonly string[]>(
        REQUIRE_PERMISSIONS_KEY,
        RbacController.prototype.list,
      );
      const anyPerms = reflector.get<readonly string[]>(
        REQUIRE_ANY_PERMISSION_KEY,
        RbacController.prototype.revoke,
      );

      assert.deepStrictEqual(allPerms, ['roles.read', 'users.manage']);
      assert.deepStrictEqual(anyPerms, ['users.manage', 'users.deactivate']);
      assert.strictEqual(Object.isFrozen(allPerms), true);
      assert.strictEqual(Object.isFrozen(anyPerms), true);
    });

    it('should reject empty or invalid permission keys in @RequirePermissions and @RequireAnyPermission', () => {
      assert.throws(() => RequirePermissions(), /requires at least one canonical permission key/);
      assert.throws(() => RequireAnyPermission(), /requires at least one canonical permission key/);
      assert.throws(() => RequirePermissions(''), /invalid permission key/);
      assert.throws(() => RequirePermissions('   '), /invalid permission key/);
      assert.throws(() => RequirePermissions('invalid_without_dot'), /invalid permission key/);
      assert.throws(() => RequireAnyPermission('roles.read.extra'), /invalid permission key/);
      assert.throws(() => RequireAnyPermission('roles.'), /invalid permission key/);
      assert.throws(() => RequirePermissions('.read'), /invalid permission key/);
    });
  });

  describe('Request Decorators', () => {
    it('should return the exact ActorContext from request without constructing or mutating it', () => {
      const actor: ActorContext = Object.freeze({
        userId: 'usr-42',
        sessionId: 'sess-99',
        activeRoles: ['super-admin'],
        effectivePermissions: ['roles.manage', 'users.manage'],
      });
      const ctx = makeExecutionContext({ actor });

      const extracted = extractCurrentActor(ctx);
      assert.strictEqual(extracted, actor);
      assert.strictEqual(typeof CurrentActor, 'function');
    });

    it('should fail closed with UnauthorizedException when actor is unavailable on request', () => {
      const ctx = makeExecutionContext({});

      assert.throws(
        () => extractCurrentActor(ctx),
        (err: unknown) =>
          err instanceof UnauthorizedException &&
          err.getStatus() === HttpStatus.UNAUTHORIZED,
      );
    });

    it('should extract IP address and User-Agent metadata cleanly and handle missing/blank values as null', () => {
      const ctxWithHeaders = makeExecutionContext({
        ip: ' 127.0.0.1 ',
        headers: { 'user-agent': ' Mozilla/5.0 RMS-Client ' },
      });
      assert.deepStrictEqual(extractRequestMetadata(ctxWithHeaders), {
        ipAddress: '127.0.0.1',
        userAgent: 'Mozilla/5.0 RMS-Client',
      });

      const ctxEmpty = makeExecutionContext({
        ip: '   ',
        headers: { 'user-agent': '   ' },
      });
      assert.deepStrictEqual(extractRequestMetadata(ctxEmpty), {
        ipAddress: null,
        userAgent: null,
      });

      const ctxMissing = makeExecutionContext({});
      assert.deepStrictEqual(extractRequestMetadata(ctxMissing), {
        ipAddress: null,
        userAgent: null,
      });
      assert.strictEqual(typeof RequestMetadata, 'function');
    });
  });

  describe('ApiResponseHelper', () => {
    const fixedDate = new Date('2026-11-20T09:00:00.000Z');

    it('should construct standard ApiResponse for ok() and created() without extra fields', () => {
      const okRes = ApiResponseHelper.ok({ id: '1' }, 'Fetched', fixedDate);
      assert.deepStrictEqual(okRes, {
        success: true,
        statusCode: 200,
        message: 'Fetched',
        data: { id: '1' },
        timestamp: '2026-11-20T09:00:00.000Z',
      });
      assert.deepStrictEqual(Object.keys(okRes).sort(), [
        'data',
        'message',
        'statusCode',
        'success',
        'timestamp',
      ]);

      const createdRes = ApiResponseHelper.created({ id: '2' }, 'Role created', fixedDate);
      assert.deepStrictEqual(createdRes, {
        success: true,
        statusCode: 201,
        message: 'Role created',
        data: { id: '2' },
        timestamp: '2026-11-20T09:00:00.000Z',
      });
    });

    it('should construct standard PaginatedResponse with accurate PaginationMeta across boundaries', () => {
      const middlePage = ApiResponseHelper.paginated({
        items: ['a', 'b'],
        page: 2,
        limit: 2,
        total: 5,
        message: 'Roles fetched',
        timestamp: fixedDate,
      });

      assert.deepStrictEqual(middlePage, {
        success: true,
        statusCode: 200,
        message: 'Roles fetched',
        data: {
          items: ['a', 'b'],
          meta: {
            page: 2,
            limit: 2,
            total: 5,
            totalPages: 3,
            hasNextPage: true,
            hasPreviousPage: true,
          },
        },
        timestamp: '2026-11-20T09:00:00.000Z',
      });

      const emptyPage = ApiResponseHelper.paginated({
        items: [],
        page: 1,
        limit: 20,
        total: 0,
        timestamp: fixedDate,
      });

      assert.deepStrictEqual(emptyPage.data.meta, {
        page: 1,
        limit: 20,
        total: 0,
        totalPages: 0,
        hasNextPage: false,
        hasPreviousPage: false,
      });
    });
  });
});
