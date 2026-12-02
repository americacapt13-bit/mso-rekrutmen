import 'reflect-metadata';
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert';
import { randomUUID } from 'node:crypto';
import { UserStatus } from '@prisma/client';
import type { ApiErrorResponse } from '@repo/shared-types';
import {
  AccessManagementE2eContext,
  assertNoStoreHeaders,
  bootAccessManagementE2eContext,
  LoggedInHttpActor,
} from './access-management-e2e.harness';

describe('Stage 3C.3-C — HTTP Security Integration (Auth, Session, CSRF, Validation, Error Mapping, No-Store)', () => {
  let ctx: AccessManagementE2eContext;
  let superAdmin: LoggedInHttpActor;
  let recruiter: LoggedInHttpActor;

  before(async () => {
    ctx = await bootAccessManagementE2eContext();
    const saUser = await ctx.createUser({
      roleSlugs: ['super-admin'],
      emailPrefix: 'e2e-sec-sa',
    });
    const recUser = await ctx.createUser({
      roleSlugs: ['recruiter'],
      emailPrefix: 'e2e-sec-rec',
    });
    superAdmin = await ctx.login(saUser.email);
    recruiter = await ctx.login(recUser.email);
  });

  after(async () => {
    await ctx.closeAndCleanup();
  });

  it('Authentication & Session: invalid token, expired token, and revoked session all fail with 401 and distinct codes', async () => {
    // 1. Malformed / invalid access token -> 401 INVALID_ACCESS_TOKEN
    const invalidRes = await fetch(`${ctx.baseUrl}/permissions`, {
      headers: { authorization: 'Bearer invalid.jwt.token' },
    });
    assert.strictEqual(invalidRes.status, 401);
    assertNoStoreHeaders(invalidRes, '401 invalid token');
    assert.strictEqual(
      ((await invalidRes.json()) as ApiErrorResponse).error,
      'INVALID_ACCESS_TOKEN',
    );

    // 2. Revoked session -> 401 SESSION_REVOKED
    const tempSa = await ctx.createUser({
      roleSlugs: ['super-admin'],
      emailPrefix: 'e2e-sec-revoked',
    });
    const tempActor = await ctx.login(tempSa.email);

    // Confirm valid before logout
    const beforeLogout = await fetch(`${ctx.baseUrl}/permissions`, {
      headers: tempActor.bearerHeaders,
    });
    assert.strictEqual(beforeLogout.status, 200);

    // Logout current session
    const logoutRes = await fetch(`${ctx.baseUrl}/auth/logout`, {
      method: 'POST',
      headers: tempActor.bearerHeaders,
    });
    assert.strictEqual(logoutRes.status, 200);

    // Reuse same access token -> 401 SESSION_REVOKED
    const afterLogout = await fetch(`${ctx.baseUrl}/permissions`, {
      headers: tempActor.bearerHeaders,
    });
    assert.strictEqual(afterLogout.status, 401);
    assertNoStoreHeaders(afterLogout, '401 revoked session');
    assert.strictEqual(
      ((await afterLogout.json()) as ApiErrorResponse).error,
      'SESSION_REVOKED',
    );

    // 3. Expired session in DB -> 401 SESSION_EXPIRED
    const expSa = await ctx.createUser({
      roleSlugs: ['super-admin'],
      emailPrefix: 'e2e-sec-expired',
    });
    const expActor = await ctx.login(expSa.email);
    await ctx.prisma.userSession.update({
      where: { id: expActor.sessionId },
      data: { expiresAt: new Date(Date.now() - 60_000) },
    });

    const expiredRes = await fetch(`${ctx.baseUrl}/permissions`, {
      headers: expActor.bearerHeaders,
    });
    assert.strictEqual(expiredRes.status, 401);
    assertNoStoreHeaders(expiredRes, '401 expired session');
    assert.strictEqual(
      ((await expiredRes.json()) as ApiErrorResponse).error,
      'SESSION_EXPIRED',
    );
  });

  it('CSRF Protection: cookie mutation without CSRF fails 403 CSRF_VALIDATION_FAILED; cookie with CSRF succeeds; Bearer mutation is CSRF-exempt', async () => {
    const slugA = `csrf-a-${ctx.runId}`;
    const slugB = `csrf-b-${ctx.runId}`;

    // Cookie-authenticated POST without Origin / X-Requested-With -> 403 CSRF_VALIDATION_FAILED
    const noCsrfRes = await fetch(`${ctx.baseUrl}/roles`, {
      method: 'POST',
      headers: {
        cookie: superAdmin.cookieHeader,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        name: 'No CSRF Role',
        slug: slugA,
        permissionKeys: [],
      }),
    });
    assert.strictEqual(noCsrfRes.status, 403);
    assertNoStoreHeaders(noCsrfRes, '403 CSRF missing');
    assert.strictEqual(
      ((await noCsrfRes.json()) as ApiErrorResponse).error,
      'CSRF_VALIDATION_FAILED',
    );

    // Cookie-authenticated POST with valid Origin + X-Requested-With -> 201 Created
    const withCsrfRes = await fetch(`${ctx.baseUrl}/roles`, {
      method: 'POST',
      headers: {
        ...superAdmin.cookieCsrfHeaders,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        name: 'With CSRF Role',
        slug: slugA,
        permissionKeys: [],
      }),
    });
    assert.strictEqual(withCsrfRes.status, 201);
    const createdA = (await withCsrfRes.json()) as { data: { id: string } };
    ctx.tracker.trackRoleId(createdA.data.id);

    // Bearer-authenticated POST without Origin / X-Requested-With -> 201 Created (CSRF-exempt)
    const bearerRes = await fetch(`${ctx.baseUrl}/roles`, {
      method: 'POST',
      headers: {
        ...superAdmin.bearerHeaders,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        name: 'Bearer Exempt Role',
        slug: slugB,
        permissionKeys: [],
      }),
    });
    assert.strictEqual(bearerRes.status, 201);
    const createdB = (await bearerRes.json()) as { data: { id: string } };
    ctx.tracker.trackRoleId(createdB.data.id);
  });

  it('DTO Validation, Error Mapping (400, 401, 403, 404, 409) & ACCOUNT_UNAVAILABLE distinction', async () => {
    const missingId = randomUUID();

    // 400: Invalid UUID
    const badUuidRes = await fetch(`${ctx.baseUrl}/roles/invalid-uuid`, {
      headers: superAdmin.bearerHeaders,
    });
    assert.strictEqual(badUuidRes.status, 400);
    assertNoStoreHeaders(badUuidRes, '400 invalid UUID');
    assert.strictEqual(
      ((await badUuidRes.json()) as ApiErrorResponse).error,
      'VALIDATION_ERROR',
    );

    // 400: Invalid pagination (limit > 100)
    const badPageRes = await fetch(`${ctx.baseUrl}/roles?page=0&limit=101`, {
      headers: superAdmin.bearerHeaders,
    });
    assert.strictEqual(badPageRes.status, 400);
    assertNoStoreHeaders(badPageRes, '400 invalid pagination');
    assert.strictEqual(
      ((await badPageRes.json()) as ApiErrorResponse).error,
      'VALIDATION_ERROR',
    );

    // 400: Unknown body field (.strict())
    const unknownFieldRes = await fetch(`${ctx.baseUrl}/roles`, {
      method: 'POST',
      headers: {
        ...superAdmin.bearerHeaders,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        name: 'Strict Check',
        slug: `strict-${ctx.runId}`,
        permissionKeys: [],
        isSystem: true,
      }),
    });
    assert.strictEqual(unknownFieldRes.status, 400);
    assertNoStoreHeaders(unknownFieldRes, '400 unknown body property');

    // 403: Insufficient permission
    const forbiddenRes = await fetch(`${ctx.baseUrl}/roles`, {
      headers: recruiter.bearerHeaders,
    });
    assert.strictEqual(forbiddenRes.status, 403);
    assertNoStoreHeaders(forbiddenRes, '403 insufficient permission');
    assert.strictEqual(
      ((await forbiddenRes.json()) as ApiErrorResponse).error,
      'PERMISSION_DENIED',
    );

    // 404: Non-existent role
    const notFoundRes = await fetch(`${ctx.baseUrl}/roles/${missingId}`, {
      headers: superAdmin.bearerHeaders,
    });
    assert.strictEqual(notFoundRes.status, 404);
    assertNoStoreHeaders(notFoundRes, '404 missing role');
    assert.strictEqual(
      ((await notFoundRes.json()) as ApiErrorResponse).error,
      'RESOURCE_NOT_FOUND',
    );

    // 409: Duplicate role slug
    const dupSlug = `dup-${ctx.runId}`;
    const firstRole = await ctx.tracker.createTestRole(ctx.prisma, {
      slug: dupSlug,
      name: 'First Dup Role',
    });
    assert.ok(firstRole.id);
    const dupRes = await fetch(`${ctx.baseUrl}/roles`, {
      method: 'POST',
      headers: {
        ...superAdmin.bearerHeaders,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        name: 'Second Dup Role',
        slug: dupSlug,
        permissionKeys: [],
      }),
    });
    assert.strictEqual(dupRes.status, 409);
    assertNoStoreHeaders(dupRes, '409 duplicate slug');
    assert.strictEqual(
      ((await dupRes.json()) as ApiErrorResponse).error,
      'DUPLICATE_ROLE_SLUG',
    );

    // 401 ACCOUNT_UNAVAILABLE (OQ-3C3-01 Option A) distinguished from SESSION_REVOKED / INVALID_ACCESS_TOKEN
    const suspendedTarget = await ctx.createUser({
      status: UserStatus.SUSPENDED,
      emailPrefix: 'e2e-sec-susp',
    });
    const suspAssignRes = await fetch(
      `${ctx.baseUrl}/users/${suspendedTarget.id}/roles`,
      {
        method: 'PUT',
        headers: {
          ...superAdmin.bearerHeaders,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ roleSlugs: ['recruiter'] }),
      },
    );
    assert.strictEqual(suspAssignRes.status, 401);
    assertNoStoreHeaders(suspAssignRes, '401 ACCOUNT_UNAVAILABLE suspended target');
    assert.strictEqual(
      ((await suspAssignRes.json()) as ApiErrorResponse).error,
      'ACCOUNT_UNAVAILABLE',
    );
  });

  it('No-Store headers are present on error responses across ALL 12 Access Management endpoints', async () => {
    const fakeId = randomUUID();
    const allTwelveErrorCalls: Array<{
      method: string;
      path: string;
      body?: unknown;
    }> = [
      { method: 'GET', path: '/permissions' },
      { method: 'GET', path: '/roles' },
      { method: 'GET', path: `/roles/${fakeId}` },
      { method: 'POST', path: '/roles', body: {} },
      { method: 'PATCH', path: `/roles/${fakeId}`, body: {} },
      { method: 'POST', path: `/roles/${fakeId}/deactivate`, body: {} },
      { method: 'DELETE', path: `/roles/${fakeId}` },
      { method: 'PUT', path: `/roles/${fakeId}/permissions`, body: {} },
      { method: 'GET', path: `/users/${fakeId}/roles` },
      { method: 'GET', path: `/users/${fakeId}/effective-permissions` },
      { method: 'PUT', path: `/users/${fakeId}/roles`, body: {} },
      { method: 'DELETE', path: `/users/${fakeId}/roles/recruiter` },
    ];

    // Send unauthenticated requests (401) to all 12 endpoints and assert no-store headers on every single one
    for (const spec of allTwelveErrorCalls) {
      const res = await fetch(`${ctx.baseUrl}${spec.path}`, {
        method: spec.method,
        headers:
          spec.body !== undefined
            ? { 'content-type': 'application/json' }
            : undefined,
        body: spec.body !== undefined ? JSON.stringify(spec.body) : undefined,
      });
      assert.strictEqual(
        res.status,
        401,
        `Expected 401 on unauthenticated ${spec.method} ${spec.path}`,
      );
      assertNoStoreHeaders(res, `401 ${spec.method} ${spec.path}`);
    }
  });
});
