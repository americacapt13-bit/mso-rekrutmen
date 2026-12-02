import 'reflect-metadata';
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert';
import type { ApiResponse, PaginatedResponse } from '@repo/shared-types';
import type {
  DeactivateCustomRoleResult,
  DeleteCustomRoleResult,
  ListPermissionsResult,
  RoleDetailResult,
  RoleSummaryDto,
  UserEffectivePermissionsResult,
  UserRolesResult,
} from '../../src/modules/access-management/application';
import {
  AccessManagementE2eContext,
  assertNoStoreHeaders,
  bootAccessManagementE2eContext,
  LoggedInHttpActor,
} from './access-management-e2e.harness';

describe('Stage 3C.3-C — Access Management All 12 HTTP Endpoints (Real NestJS + PostgreSQL)', () => {
  let ctx: AccessManagementE2eContext;
  let superAdmin: LoggedInHttpActor;

  before(async () => {
    ctx = await bootAccessManagementE2eContext();
    const saUser = await ctx.createUser({
      roleSlugs: ['super-admin'],
      emailPrefix: 'e2e-http-sa',
      name: 'E2E Super Admin',
    });
    superAdmin = await ctx.login(saUser.email);
  });

  after(async () => {
    await ctx.closeAndCleanup();
  });

  it('1. GET /api/v1/permissions — returns canonical catalog and supports resource filter with no-store headers', async () => {
    const res = await fetch(`${ctx.baseUrl}/permissions`, {
      headers: superAdmin.bearerHeaders,
    });
    assert.strictEqual(res.status, 200);
    assertNoStoreHeaders(res, 'GET /permissions');

    const body = (await res.json()) as ApiResponse<ListPermissionsResult>;
    assert.strictEqual(body.success, true);
    assert.strictEqual(body.statusCode, 200);
    assert.ok(body.data.items.some((p) => p.key === 'permissions.read'));
    assert.ok(body.data.items.some((p) => p.key === 'roles.manage'));

    const filteredRes = await fetch(`${ctx.baseUrl}/permissions?resource=roles`, {
      headers: superAdmin.bearerHeaders,
    });
    assert.strictEqual(filteredRes.status, 200);
    assertNoStoreHeaders(filteredRes, 'GET /permissions?resource=roles');

    const filteredBody =
      (await filteredRes.json()) as ApiResponse<ListPermissionsResult>;
    assert.ok(filteredBody.data.items.length >= 3);
    assert.ok(filteredBody.data.items.every((p) => p.resource === 'roles'));
  });

  it('2–8. Roles lifecycle (POST, GET list, GET detail, PATCH, PUT permissions, POST deactivate, DELETE) persists in PostgreSQL', async () => {
    const customSlug = `e2e-role-${ctx.runId}`;

    // 4. POST /api/v1/roles (201 Created)
    const createRes = await fetch(`${ctx.baseUrl}/roles`, {
      method: 'POST',
      headers: {
        ...superAdmin.cookieCsrfHeaders,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        name: 'E2E Custom Coordinator',
        slug: customSlug,
        description: 'Initial description',
        permissionKeys: ['vacancies.read', 'vacancies.read'],
      }),
    });
    assert.strictEqual(createRes.status, 201);
    assertNoStoreHeaders(createRes, 'POST /roles');

    const createBody = (await createRes.json()) as ApiResponse<RoleDetailResult>;
    assert.strictEqual(createBody.success, true);
    assert.strictEqual(createBody.statusCode, 201);
    assert.strictEqual(createBody.data.slug, customSlug);
    assert.strictEqual(createBody.data.isSystem, false);
    assert.strictEqual(createBody.data.isActive, true);
    assert.deepStrictEqual(
      createBody.data.permissions.map((p) => p.key),
      ['vacancies.read'],
    );
    const createdRoleId = createBody.data.id;
    ctx.tracker.trackRoleId(createdRoleId);

    // Verify DB persistence after POST
    const dbRoleAfterCreate = await ctx.prisma.role.findUnique({
      where: { id: createdRoleId },
      include: { rolePermissions: { include: { permission: true } } },
    });
    assert.ok(dbRoleAfterCreate);
    assert.strictEqual(dbRoleAfterCreate.name, 'E2E Custom Coordinator');
    assert.deepStrictEqual(
      dbRoleAfterCreate.rolePermissions.map((rp) => rp.permission.key),
      ['vacancies.read'],
    );

    // 2. GET /api/v1/roles (200 OK, paginated)
    const listRes = await fetch(
      `${ctx.baseUrl}/roles?page=1&limit=10&search=${encodeURIComponent(customSlug)}`,
      { headers: superAdmin.bearerHeaders },
    );
    assert.strictEqual(listRes.status, 200);
    assertNoStoreHeaders(listRes, 'GET /roles');

    const listBody = (await listRes.json()) as ApiResponse<
      PaginatedResponse<RoleSummaryDto>
    >;
    assert.strictEqual(listBody.success, true);
    assert.strictEqual(listBody.data.meta.page, 1);
    assert.strictEqual(listBody.data.meta.limit, 10);
    assert.strictEqual(listBody.data.meta.total, 1);
    assert.strictEqual(listBody.data.items[0]?.id, createdRoleId);

    // 3. GET /api/v1/roles/:roleId (200 OK)
    const detailRes = await fetch(`${ctx.baseUrl}/roles/${createdRoleId}`, {
      headers: superAdmin.bearerHeaders,
    });
    assert.strictEqual(detailRes.status, 200);
    assertNoStoreHeaders(detailRes, 'GET /roles/:roleId');

    const detailBody = (await detailRes.json()) as ApiResponse<RoleDetailResult>;
    assert.strictEqual(detailBody.data.id, createdRoleId);
    assert.deepStrictEqual(
      detailBody.data.permissions.map((p) => p.key),
      ['vacancies.read'],
    );

    // 5. PATCH /api/v1/roles/:roleId (200 OK)
    const patchRes = await fetch(`${ctx.baseUrl}/roles/${createdRoleId}`, {
      method: 'PATCH',
      headers: {
        ...superAdmin.cookieCsrfHeaders,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        name: 'E2E Updated Coordinator',
        description: null,
      }),
    });
    assert.strictEqual(patchRes.status, 200);
    assertNoStoreHeaders(patchRes, 'PATCH /roles/:roleId');

    const patchBody = (await patchRes.json()) as ApiResponse<RoleDetailResult>;
    assert.strictEqual(patchBody.data.name, 'E2E Updated Coordinator');
    assert.strictEqual(patchBody.data.description, null);

    const dbRoleAfterPatch = await ctx.prisma.role.findUnique({
      where: { id: createdRoleId },
    });
    assert.strictEqual(dbRoleAfterPatch?.name, 'E2E Updated Coordinator');
    assert.strictEqual(dbRoleAfterPatch?.description, null);

    // 8. PUT /api/v1/roles/:roleId/permissions (200 OK)
    const putPermsRes = await fetch(
      `${ctx.baseUrl}/roles/${createdRoleId}/permissions`,
      {
        method: 'PUT',
        headers: {
          ...superAdmin.cookieCsrfHeaders,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          permissionKeys: ['vacancies.read', 'vacancies.create'],
        }),
      },
    );
    assert.strictEqual(putPermsRes.status, 200);
    assertNoStoreHeaders(putPermsRes, 'PUT /roles/:roleId/permissions');

    const putPermsBody =
      (await putPermsRes.json()) as ApiResponse<RoleDetailResult>;
    assert.deepStrictEqual(
      putPermsBody.data.permissions.map((p) => p.key),
      ['vacancies.create', 'vacancies.read'],
    );

    const dbRolePerms = await ctx.prisma.rolePermission.findMany({
      where: { roleId: createdRoleId },
      include: { permission: true },
    });
    assert.deepStrictEqual(
      dbRolePerms.map((rp) => rp.permission.key).sort(),
      ['vacancies.create', 'vacancies.read'],
    );

    // 6. POST /api/v1/roles/:roleId/deactivate (200 OK)
    const deactivateRes = await fetch(
      `${ctx.baseUrl}/roles/${createdRoleId}/deactivate`,
      {
        method: 'POST',
        headers: {
          ...superAdmin.cookieCsrfHeaders,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ reason: 'E2E lifecycle check' }),
      },
    );
    assert.strictEqual(deactivateRes.status, 200);
    assertNoStoreHeaders(deactivateRes, 'POST /roles/:roleId/deactivate');

    const deactivateBody =
      (await deactivateRes.json()) as ApiResponse<DeactivateCustomRoleResult>;
    assert.strictEqual(deactivateBody.data.roleId, createdRoleId);
    assert.strictEqual(deactivateBody.data.isActive, false);

    const dbRoleAfterDeactivate = await ctx.prisma.role.findUnique({
      where: { id: createdRoleId },
    });
    assert.strictEqual(dbRoleAfterDeactivate?.isActive, false);

    // 7. DELETE /api/v1/roles/:roleId (200 OK)
    const deleteRes = await fetch(`${ctx.baseUrl}/roles/${createdRoleId}`, {
      method: 'DELETE',
      headers: superAdmin.cookieCsrfHeaders,
    });
    assert.strictEqual(deleteRes.status, 200);
    assertNoStoreHeaders(deleteRes, 'DELETE /roles/:roleId');

    const deleteBody =
      (await deleteRes.json()) as ApiResponse<DeleteCustomRoleResult>;
    assert.strictEqual(deleteBody.data.deletedRoleId, createdRoleId);
    assert.strictEqual(deleteBody.data.slug, customSlug);

    const dbRoleAfterDelete = await ctx.prisma.role.findUnique({
      where: { id: createdRoleId },
    });
    assert.strictEqual(dbRoleAfterDelete, null);
  });

  it('9–12. User access lifecycle (PUT roles, GET roles, GET effective-permissions, DELETE role) persists in PostgreSQL', async () => {
    const targetUser = await ctx.createUser({
      emailPrefix: 'e2e-http-target',
      name: 'Target Staff User',
    });

    // 11. PUT /api/v1/users/:userId/roles (200 OK)
    const assignRes = await fetch(
      `${ctx.baseUrl}/users/${targetUser.id}/roles`,
      {
        method: 'PUT',
        headers: {
          ...superAdmin.cookieCsrfHeaders,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ roleSlugs: ['recruiter', 'hr-manager'] }),
      },
    );
    assert.strictEqual(assignRes.status, 200);
    assertNoStoreHeaders(assignRes, 'PUT /users/:userId/roles');

    const assignBody = (await assignRes.json()) as ApiResponse<UserRolesResult>;
    assert.strictEqual(assignBody.data.userId, targetUser.id);
    assert.deepStrictEqual(
      assignBody.data.roles.map((r) => r.slug),
      ['hr-manager', 'recruiter'],
    );

    const dbUserRolesAfterAssign = await ctx.prisma.userRole.findMany({
      where: { userId: targetUser.id },
      include: { role: true },
    });
    assert.deepStrictEqual(
      dbUserRolesAfterAssign.map((ur) => ur.role.slug).sort(),
      ['hr-manager', 'recruiter'],
    );

    // 9. GET /api/v1/users/:userId/roles (200 OK)
    const getRolesRes = await fetch(
      `${ctx.baseUrl}/users/${targetUser.id}/roles`,
      { headers: superAdmin.bearerHeaders },
    );
    assert.strictEqual(getRolesRes.status, 200);
    assertNoStoreHeaders(getRolesRes, 'GET /users/:userId/roles');

    const getRolesBody =
      (await getRolesRes.json()) as ApiResponse<UserRolesResult>;
    assert.deepStrictEqual(
      getRolesBody.data.roles.map((r) => r.slug),
      ['hr-manager', 'recruiter'],
    );

    // 10. GET /api/v1/users/:userId/effective-permissions (200 OK)
    const effRes = await fetch(
      `${ctx.baseUrl}/users/${targetUser.id}/effective-permissions`,
      { headers: superAdmin.bearerHeaders },
    );
    assert.strictEqual(effRes.status, 200);
    assertNoStoreHeaders(effRes, 'GET /users/:userId/effective-permissions');

    const effBody =
      (await effRes.json()) as ApiResponse<UserEffectivePermissionsResult>;
    assert.deepStrictEqual(effBody.data.activeRoleSlugs, [
      'hr-manager',
      'recruiter',
    ]);
    assert.deepStrictEqual(effBody.data.effectivePermissions, [
      'roles.assign',
      'users.read',
      'vacancies.create',
      'vacancies.read',
    ]);

    // 12. DELETE /api/v1/users/:userId/roles/:roleSlug (200 OK)
    const revokeRes = await fetch(
      `${ctx.baseUrl}/users/${targetUser.id}/roles/hr-manager`,
      {
        method: 'DELETE',
        headers: superAdmin.cookieCsrfHeaders,
      },
    );
    assert.strictEqual(revokeRes.status, 200);
    assertNoStoreHeaders(revokeRes, 'DELETE /users/:userId/roles/:roleSlug');

    const revokeBody = (await revokeRes.json()) as ApiResponse<UserRolesResult>;
    assert.deepStrictEqual(
      revokeBody.data.roles.map((r) => r.slug),
      ['recruiter'],
    );

    const dbUserRolesAfterRevoke = await ctx.prisma.userRole.findMany({
      where: { userId: targetUser.id },
      include: { role: true },
    });
    assert.deepStrictEqual(
      dbUserRolesAfterRevoke.map((ur) => ur.role.slug),
      ['recruiter'],
    );
  });
});
