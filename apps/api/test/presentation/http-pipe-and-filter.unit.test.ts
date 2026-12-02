import 'reflect-metadata';
import { describe, it } from 'node:test';
import assert from 'node:assert';
import {
  ArgumentsHost,
  BadRequestException,
  ForbiddenException,
  HttpStatus,
  InternalServerErrorException,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import type { ApiErrorResponse } from '@repo/shared-types';
import { z, ZodError } from 'zod';
import {
  DuplicateResourceException,
  EntityNotFoundException,
  IdempotencyPayloadConflictException,
  InvalidCredentialsException,
  TokenReuseDetectedException,
} from '../../src/application/ports';
import { GlobalExceptionFilter } from '../../src/common/http/filters';
import { formatZodIssues, ZodValidationPipe } from '../../src/common/http/pipes';
import {
  InfrastructureLockNotAvailableException,
  InfrastructureTransientDatabaseException,
  InvalidTransactionContextException,
} from '../../src/infrastructure/database';
import { InvalidAccessTokenException } from '../../src/infrastructure/services';
import {
  InvalidRoleInputException,
  LastSuperAdminProtectedException,
  RoleInUseException,
} from '../../src/modules/access-management/application';
import {
  PermissionDeniedException,
  SystemRoleModificationException,
} from '../../src/modules/access-management/domain';
import {
  InvalidEmailException,
  SessionExpiredException,
  SessionRevokedException,
  UserDeactivatedException,
  UserDeletedException,
  UserPendingVerificationException,
  UserSuspendedException,
} from '../../src/modules/identity-access/domain';

function createMockHost(url = '/api/v1/test') {
  let capturedStatus: number | null = null;
  let capturedBody: ApiErrorResponse | null = null;

  const response = {
    status(code: number) {
      capturedStatus = code;
      return response;
    },
    json(body: ApiErrorResponse) {
      capturedBody = body;
      return response;
    },
  };

  const host = {
    switchToHttp: () => ({
      getResponse: () => response,
      getRequest: () => ({ url }),
    }),
  } as unknown as ArgumentsHost;

  return {
    host,
    getResult: () => ({ status: capturedStatus, body: capturedBody }),
  };
}

describe('Stage 3C.2-E.3 — ZodValidationPipe Unit Tests', () => {
  const sampleSchema = z
    .object({
      email: z.string().trim().email('Invalid email format'),
      page: z.coerce.number().int().min(1, 'Page must be >= 1').default(1),
      name: z.string().min(2, 'Name too short'),
    })
    .strict();

  const pipe = new ZodValidationPipe(sampleSchema);

  it('should accept valid input and return Zod-transformed/coerced output', () => {
    const output = pipe.transform({
      email: '  hr@rms.test  ',
      page: '3',
      name: 'HR Manager',
    });

    assert.deepStrictEqual(output, {
      email: 'hr@rms.test',
      page: 3,
      name: 'HR Manager',
    });
  });

  it('should reject invalid input with HTTP 400, VALIDATION_ERROR code, field-level details, and zero stack traces', () => {
    let caught: unknown;
    try {
      pipe.transform({
        email: 'not-an-email',
        page: '0',
        name: 'A',
        extraForbiddenField: 'attack',
      });
    } catch (error) {
      caught = error;
    }

    assert.ok(caught instanceof BadRequestException);
    assert.strictEqual(caught.getStatus(), HttpStatus.BAD_REQUEST);

    const payload = caught.getResponse() as {
      code: string;
      message: string;
      errors: Record<string, string[]>;
    };
    assert.strictEqual(payload.code, 'VALIDATION_ERROR');
    assert.strictEqual(payload.message, 'Request validation failed.');
    assert.ok(Array.isArray(payload.errors.email) && payload.errors.email.length >= 1);
    assert.ok(Array.isArray(payload.errors.page) && payload.errors.page.length >= 1);
    assert.ok(Array.isArray(payload.errors.name) && payload.errors.name.length >= 1);
    assert.ok(Array.isArray(payload.errors._root) && payload.errors._root.length >= 1);
    assert.strictEqual('stack' in payload, false);
  });

  it('should aggregate multiple validation issues on the same field', () => {
    const multiIssueSchema = z.object({
      password: z
        .string()
        .min(8, 'Must be at least 8 characters')
        .regex(/[A-Z]/, 'Must contain uppercase letter'),
    });
    const multiPipe = new ZodValidationPipe(multiIssueSchema);

    let caught: unknown;
    try {
      multiPipe.transform({ password: 'abc' });
    } catch (error) {
      caught = error;
    }

    assert.ok(caught instanceof BadRequestException);
    const payload = caught.getResponse() as { errors: Record<string, string[]> };
    assert.deepStrictEqual(payload.errors.password, [
      'Must be at least 8 characters',
      'Must contain uppercase letter',
    ]);
  });

  it('should safely format special property names (__proto__, constructor, prototype) without TypeError or prototype mutation', () => {
    const prototypeKeysBefore = Reflect.ownKeys(Object.prototype);

    const specialError = new ZodError([
      {
        code: 'custom',
        path: ['__proto__'],
        message: 'Invalid __proto__ value 1',
      },
      {
        code: 'custom',
        path: ['__proto__'],
        message: 'Invalid __proto__ value 2',
      },
      {
        code: 'custom',
        path: ['constructor'],
        message: 'Invalid constructor value 1',
      },
      {
        code: 'custom',
        path: ['constructor'],
        message: 'Invalid constructor value 2',
      },
      {
        code: 'custom',
        path: ['prototype'],
        message: 'Invalid prototype value',
      },
    ]);

    const formatted = formatZodIssues(specialError);

    assert.strictEqual(Object.getPrototypeOf(formatted), null);
    assert.strictEqual(Object.prototype.hasOwnProperty.call(formatted, '__proto__'), true);
    assert.strictEqual(Object.prototype.hasOwnProperty.call(formatted, 'constructor'), true);
    assert.strictEqual(Object.prototype.hasOwnProperty.call(formatted, 'prototype'), true);
    assert.deepStrictEqual(formatted['__proto__'], [
      'Invalid __proto__ value 1',
      'Invalid __proto__ value 2',
    ]);
    assert.deepStrictEqual(formatted['constructor'], [
      'Invalid constructor value 1',
      'Invalid constructor value 2',
    ]);
    assert.deepStrictEqual(formatted['prototype'], ['Invalid prototype value']);

    // Verify Object.prototype own keys are strictly unchanged and JSON serialization works cleanly
    assert.deepStrictEqual(Reflect.ownKeys(Object.prototype), prototypeKeysBefore);
    const serialized = JSON.stringify(formatted);
    assert.ok(serialized.includes('"__proto__"'));
    assert.ok(serialized.includes('"constructor"'));
    assert.ok(serialized.includes('"prototype"'));
  });
});

describe('Stage 3C.2-E.3 — GlobalExceptionFilter Unit Tests', () => {
  const fixedNow = new Date('2026-11-23T03:00:00.000Z');
  const filter = new GlobalExceptionFilter({ now: () => fixedNow });

  it('should map authentication exceptions to HTTP 401 including E3 ACCOUNT_UNAVAILABLE and sanitized session revocation', () => {
    const authCases: Array<{
      label: string;
      err: unknown;
      expectedCode: string;
    }> = [
      { label: 'InvalidAccessToken', err: new InvalidAccessTokenException('jwt secret detail'), expectedCode: 'INVALID_ACCESS_TOKEN' },
      { label: 'InvalidCredentials', err: new InvalidCredentialsException(), expectedCode: 'INVALID_CREDENTIALS' },
      { label: 'TokenReuseDetected', err: new TokenReuseDetectedException(), expectedCode: 'TOKEN_REUSE_DETECTED' },
      { label: 'SessionRevoked', err: new SessionRevokedException('ADMIN_REVOCATION'), expectedCode: 'SESSION_REVOKED' },
      { label: 'SessionExpired', err: new SessionExpiredException('ABSOLUTE'), expectedCode: 'SESSION_EXPIRED' },
      { label: 'UserSuspended', err: new UserSuspendedException('internal policy reason'), expectedCode: 'ACCOUNT_UNAVAILABLE' },
      { label: 'UserDeactivated', err: new UserDeactivatedException(), expectedCode: 'ACCOUNT_UNAVAILABLE' },
      { label: 'UserPending', err: new UserPendingVerificationException(), expectedCode: 'ACCOUNT_UNAVAILABLE' },
      { label: 'UserDeleted', err: new UserDeletedException(), expectedCode: 'ACCOUNT_UNAVAILABLE' },
    ];

    for (const c of authCases) {
      const mock = createMockHost('/api/v1/auth/test');
      filter.catch(c.err, mock.host);
      const { status, body } = mock.getResult();

      assert.strictEqual(status, HttpStatus.UNAUTHORIZED, `Failed status for ${c.label}`);
      assert.strictEqual(body?.success, false);
      assert.strictEqual(body?.statusCode, 401);
      assert.strictEqual(body?.error, c.expectedCode);
      assert.strictEqual(body?.timestamp, fixedNow.toISOString());
      assert.strictEqual(body?.path, '/api/v1/auth/test');
      assert.strictEqual(body?.message.includes('internal policy reason'), false);
      assert.strictEqual(body?.message.includes('ADMIN_REVOCATION'), false);
    }
  });

  it('should map authorization exceptions (including PO-05 SystemRoleModificationException) to HTTP 403', () => {
    const cases = [
      { err: new PermissionDeniedException('roles.manage'), code: 'PERMISSION_DENIED' },
      { err: new SystemRoleModificationException('super-admin', 'modified'), code: 'SYSTEM_ROLE_MODIFICATION_FORBIDDEN' },
    ];

    for (const c of cases) {
      const mock = createMockHost('/api/v1/roles/1');
      filter.catch(c.err, mock.host);
      const { status, body } = mock.getResult();
      assert.strictEqual(status, HttpStatus.FORBIDDEN);
      assert.strictEqual(body?.error, c.code);
    }
  });

  it('should map not-found (404), conflict (409), and validation domain/app exceptions (400) consistently', () => {
    // 404
    const notFoundMock = createMockHost('/api/v1/roles/missing');
    filter.catch(new EntityNotFoundException('Role', 'missing'), notFoundMock.host);
    assert.strictEqual(notFoundMock.getResult().status, HttpStatus.NOT_FOUND);
    assert.strictEqual(notFoundMock.getResult().body?.error, 'RESOURCE_NOT_FOUND');

    // 409 conflicts
    const conflictErrors = [
      new DuplicateResourceException('DUPLICATE_ROLE_SLUG', 'Duplicate slug'),
      new RoleInUseException('custom-hr', 3),
      new LastSuperAdminProtectedException(),
      new IdempotencyPayloadConflictException(),
      new InfrastructureLockNotAvailableException('SQLSTATE 55P03 on table user_sessions', '55P03'),
    ];
    for (const err of conflictErrors) {
      const mock = createMockHost('/api/v1/roles');
      filter.catch(err, mock.host);
      const { status, body } = mock.getResult();
      assert.strictEqual(status, HttpStatus.CONFLICT);
      assert.strictEqual(body?.message.includes('SQLSTATE'), false);
    }

    // 400 domain & app input errors
    for (const err of [
      new InvalidEmailException('bad-email'),
      new InvalidRoleInputException('Invalid slug'),
    ]) {
      const mock = createMockHost('/api/v1/roles');
      filter.catch(err, mock.host);
      assert.strictEqual(mock.getResult().status, HttpStatus.BAD_REQUEST);
    }
  });

  it('should handle NestJS HttpException (from ZodValidationPipe & Guards) and raw ZodError consistently', () => {
    // From ZodValidationPipe BadRequestException
    const pipe = new ZodValidationPipe(z.object({ email: z.string().email() }));
    let pipeErr: unknown;
    try {
      pipe.transform({ email: 'bad' });
    } catch (e) {
      pipeErr = e;
    }

    const pipeMock = createMockHost('/api/v1/auth/login');
    filter.catch(pipeErr, pipeMock.host);
    assert.strictEqual(pipeMock.getResult().status, HttpStatus.BAD_REQUEST);
    assert.strictEqual(pipeMock.getResult().body?.error, 'VALIDATION_ERROR');
    assert.ok(pipeMock.getResult().body?.errors?.email);

    // From CsrfOriginGuard / AccessTokenAuthGuard
    const csrfMock = createMockHost('/api/v1/auth/logout');
    filter.catch(
      new ForbiddenException({ code: 'CSRF_VALIDATION_FAILED', message: 'CSRF blocked' }),
      csrfMock.host,
    );
    assert.strictEqual(csrfMock.getResult().status, HttpStatus.FORBIDDEN);
    assert.strictEqual(csrfMock.getResult().body?.error, 'CSRF_VALIDATION_FAILED');

    const authMock = createMockHost('/api/v1/roles');
    filter.catch(
      new UnauthorizedException({ code: 'ACCOUNT_UNAVAILABLE', message: 'Unavailable' }),
      authMock.host,
    );
    assert.strictEqual(authMock.getResult().status, HttpStatus.UNAUTHORIZED);
    assert.strictEqual(authMock.getResult().body?.error, 'ACCOUNT_UNAVAILABLE');

    // Raw ZodError thrown outside pipe
    const zodResult = z.object({ limit: z.number().max(100) }).safeParse({ limit: 500 });
    assert.strictEqual(zodResult.success, false);
    const zodMock = createMockHost('/api/v1/roles');
    filter.catch(zodResult.error, zodMock.host);
    assert.strictEqual(zodMock.getResult().status, HttpStatus.BAD_REQUEST);
    assert.strictEqual(zodMock.getResult().body?.error, 'VALIDATION_ERROR');
    assert.ok(zodMock.getResult().body?.errors?.limit);
  });

  it('should sanitize transient DB (503), unknown Error (500), 500 HttpException, and non-Error thrown values with zero sensitive leakage', () => {
    // 503 transient DB
    const transientMock = createMockHost('/api/v1/roles');
    filter.catch(
      new InfrastructureTransientDatabaseException(
        'PostgreSQL deadlock on SELECT * FROM user_sessions WHERE password_hash=...',
        '40P01',
      ),
      transientMock.host,
    );
    assert.strictEqual(transientMock.getResult().status, HttpStatus.SERVICE_UNAVAILABLE);
    assert.strictEqual(transientMock.getResult().body?.error, 'SERVICE_UNAVAILABLE');
    assert.strictEqual(transientMock.getResult().body?.message.includes('SELECT'), false);
    assert.strictEqual(transientMock.getResult().body?.message.includes('40P01'), false);

    // 503 ServiceUnavailableException with sensitive DB URL, credentials, SQL, and token/secret
    const svcUnavailableMock = createMockHost('/api/v1/health/readiness');
    filter.catch(
      new ServiceUnavailableException(
        'DB failed: postgresql://rms_admin:SuperSecretPass!@db.internal:5432/mso_recruitment | SQL: SELECT * FROM users | Bearer eyJhbGciOiJSUzI1NiJ9.secret_token',
      ),
      svcUnavailableMock.host,
    );
    const svcRes = svcUnavailableMock.getResult();
    assert.strictEqual(svcRes.status, HttpStatus.SERVICE_UNAVAILABLE);
    assert.deepStrictEqual(svcRes.body, {
      success: false,
      statusCode: 503,
      message: 'Service temporarily unavailable. Please retry shortly.',
      error: 'SERVICE_UNAVAILABLE',
      timestamp: fixedNow.toISOString(),
      path: '/api/v1/health/readiness',
    });
    const serialized503 = JSON.stringify(svcRes.body);
    assert.strictEqual(serialized503.includes('postgresql://'), false);
    assert.strictEqual(serialized503.includes('rms_admin'), false);
    assert.strictEqual(serialized503.includes('SuperSecretPass!'), false);
    assert.strictEqual(serialized503.includes('SELECT * FROM users'), false);
    assert.strictEqual(serialized503.includes('eyJhbGci'), false);
    assert.strictEqual(serialized503.includes('secret_token'), false);

    // 500 cases: unknown Error with sensitive info, InvalidTransactionContextException, InternalServerErrorException, non-Error values
    const sensitiveErrors: unknown[] = [
      new Error('SELECT * FROM users WHERE password_hash=$argon2id$secret; JWT=eyJhbGci; token=abc'),
      new InvalidTransactionContextException(),
      new InternalServerErrorException('raw postgres connection string postgresql://user:pass@localhost'),
      'raw string error with secret token',
      { unexpected: 'object', password: 'leaked' },
      null,
      undefined,
    ];

    for (const err of sensitiveErrors) {
      const mock = createMockHost('/api/v1/internal');
      filter.catch(err, mock.host);
      const { status, body } = mock.getResult();
      assert.strictEqual(status, HttpStatus.INTERNAL_SERVER_ERROR);
      assert.deepStrictEqual(body, {
        success: false,
        statusCode: 500,
        message: 'An unexpected internal error occurred.',
        error: 'INTERNAL_SERVER_ERROR',
        timestamp: fixedNow.toISOString(),
        path: '/api/v1/internal',
      });
    }
  });
});
