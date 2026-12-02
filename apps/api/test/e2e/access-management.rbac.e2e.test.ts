import 'reflect-metadata';
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert';
import type {
  ApiErrorResponse,
  ApiResponse,
  PaginatedResponse,
} from '@repo/shared-types';
import type {
  RoleDetailResult,
  RoleSummaryDto,
  UserEffectivePermissionsResult,
} from '../../src/modules/access-management/application';
import {
  AccessManagementE2eContext,
  assertNoStoreHeaders,
  bootAccessManagementE2eContext,
  LoggedInHttpActor,
} from './access-management-e2e.harness';

describe('Stage 3C.3-C — Access Management RBAC, Authorization & OD-01 (Real NestJS + PostgreSQL)', () => {
  let ctx: AccessManagementE2eContext;
  let superAdmin: LoggedInHttpActor;
  let hrManager: LoggedInHttpActor;
  let hrManagerWithManage: LoggedInHttpActor;
  let recruiter: LoggedInHttpActor;
  let targetStaffUserId: string;

  before(async () => {
    ctx = await bootAccessManagementE2eContext();

    // Custom role granting roles.manage to verify scenario: HR Manager with roles.manage
    const manageAddonRole = await ctx.tracker.createTestRole(ctx.prisma, {
      slug: `hrm-manage-addon-${ctx.runId}`,
      name: 'HRM Manage Addon',
      isSystem: false,
      isActive: true,
    });
    const rolesManagePermId = ctx.permissionIdsByKey.get('roles.manage');
    assert.ok(rolesManagePermId);
    await ctx.prisma.rolePermission.create({
      data: { roleId: manageAddonRole.id, permissionId: rolesManagePermId },
    });

    const saUser = await ctx.createUser({
      roleSlugs: ['super-admin'],
      emailPrefix: 'e2e-rbac-sa',
    });
    const hrmUser = await ctx.createUser({
      roleSlugs: ['hr-manager'],
      emailPrefix: 'e2e-rbac-hrm',
    });
    const hrmManageUser = await ctx.createUser({
      roleSlugs: ['hr-manager', manageAddonRole.slug],
      emailPrefix: 'e2e-rbac-hrm-mgr',
    });
    const recUser = await ctx.createUser({
      roleSlugs: ['recruiter'],
      emailPrefix: 'e2e-rbac-rec',
    });
    const targetUser = await ctx.createUser({
      roleSlugs: ['interviewer'],
      emailPrefix: 'e2e-rbac-target',
    });
    targetStaffUserId = targetUser.id;

    superAdmin = await ctx.login(saUser.email);
    hrManager = await ctx.login(hrmUser.email);
    hrManagerWithManage = await ctx.login(hrmManageUser.email);
    recruiter = await ctx.login(recUser.email);
  });

  after(async () => {
    await ctx.closeAndCleanup();
  });

  it('OD-01: HR Manager (only roles.assign, without roles.read) never sees super-admin in GET /roles items OR meta.total', async () => {
    // Super Admin sees super-admin and full total
    const saRes = await fetch(`${ctx.baseUrl}/roles?page=1&limit=100`, {
      headers: superAdmin.bearerHeaders,
    });
    assert.strictEqual(saRes.status, 200);
    const saBody = (await saRes.json()) as ApiResponse<
      PaginatedResponse<RoleSummaryDto>
    >;
    assert.ok(
      saBody.data.items.some((r) => r.slug === 'super-admin'),
      'Super Admin must see super-admin role',
    );

    // HR Manager does NOT see super-admin in items AND total is strictly less by 1
    const hrmRes = await fetch(`${ctx.baseUrl}/roles?page=1&limit=100`, {
      headers: hrManager.bearerHeaders,
    });
    assert.strictEqual(hrmRes.status, 200);
    assertNoStoreHeaders(hrmRes, 'GET /roles as HR Manager');
    const hrmBody = (await hrmRes.json()) as ApiResponse<
      PaginatedResponse<RoleSummaryDto>
    >;

    assert.strictEqual(
      hrmBody.data.items.some((r) => r.slug === 'super-admin'),
      false,
      'OD-01 violation: super-admin appeared in HR Manager items',
    );
    assert.strictEqual(
      hrmBody.data.meta.total,
      saBody.data.meta.total - 1,
      'OD-01 violation: meta.total must exclude super-admin for HR Manager',
    );

    // Explicit search for "super-admin" by HR Manager must return 0 items and total 0
    const searchRes = await fetch(
      `${ctx.baseUrl}/roles?page=1&limit=10&search=super-admin`,
      { headers: hrManager.bearerHeaders },
    );
    assert.strictEqual(searchRes.status, 200);
    const searchBody = (await searchRes.json()) as ApiResponse<
      PaginatedResponse<RoleSummaryDto>
    >;
    assert.strictEqual(searchBody.data.items.length, 0);
    assert.strictEqual(searchBody.data.meta.total, 0);
  });

  it('HR Manager with roles.manage can manage custom roles, but CANNOT modify or read/alter super-admin', async () => {
    const customSlug = `hrm-custom-${ctx.runId}`;
    const superAdminRoleId = ctx.systemRoleIdsBySlug.get('super-admin');
    assert.ok(superAdminRoleId);

    // Create custom role succeeds
    const createRes = await fetch(`${ctx.baseUrl}/roles`, {
      method: 'POST',
      headers: {
        ...hrManagerWithManage.bearerHeaders,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        name: 'HRM Managed Role',
        slug: customSlug,
        permissionKeys: ['vacancies.read'],
      }),
    });
    assert.strictEqual(createRes.status, 201);
    const created = (await createRes.json()) as ApiResponse<RoleDetailResult>;
    ctx.tracker.trackRoleId(created.data.id);

    // Update custom role succeeds
    const patchRes = await fetch(`${ctx.baseUrl}/roles/${created.data.id}`, {
      method: 'PATCH',
      headers: {
        ...hrManagerWithManage.bearerHeaders,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        name: 'HRM Managed Role Updated',
        description: 'Updated by HRM',
      }),
    });
    assert.strictEqual(patchRes.status, 200);

    // Cannot read super-admin role detail (lacks roles.read) -> 403
    const detailSaRes = await fetch(`${ctx.baseUrl}/roles/${superAdminRoleId}`, {
      headers: hrManagerWithManage.bearerHeaders,
    });
    assert.strictEqual(detailSaRes.status, 403);

    // Cannot modify super-admin permissions -> 403 SYSTEM_ROLE_MODIFICATION_FORBIDDEN
    const modSaPermsRes = await fetch(
      `${ctx.baseUrl}/roles/${superAdminRoleId}/permissions`,
      {
        method: 'PUT',
        headers: {
          ...hrManagerWithManage.bearerHeaders,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ permissionKeys: ['vacancies.read'] }),
      },
    );
    assert.strictEqual(modSaPermsRes.status, 403);
    const modSaBody = (await modSaPermsRes.json()) as ApiErrorResponse;
    assert.strictEqual(modSaBody.error, 'SYSTEM_ROLE_MODIFICATION_FORBIDDEN');

    // Cannot assign super-admin -> 403 CANNOT_ASSIGN_SUPER_ADMIN
    const assignSaRes = await fetch(
      `${ctx.baseUrl}/users/${targetStaffUserId}/roles`,
      {
        method: 'PUT',
        headers: {
          ...hrManagerWithManage.bearerHeaders,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ roleSlugs: ['super-admin'] }),
      },
    );
    assert.strictEqual(assignSaRes.status, 403);
    assert.strictEqual(
      ((await assignSaRes.json()) as ApiErrorResponse).error,
      'CANNOT_ASSIGN_SUPER_ADMIN',
    );
  });

  it('HR Manager with roles.assign can assign non-super-admin staff roles, while Recruiter gets 403 and unauthenticated gets 401', async () => {
    // HR Manager assigns recruiter role to target user -> 200
    const assignRes = await fetch(
      `${ctx.baseUrl}/users/${targetStaffUserId}/roles`,
      {
        method: 'PUT',
        headers: {
          ...hrManager.bearerHeaders,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ roleSlugs: ['recruiter'] }),
      },
    );
    assert.strictEqual(assignRes.status, 200);

    // Default HR Manager lacks roles.manage -> POST /roles returns 403
    const hrmCreateDenied = await fetch(`${ctx.baseUrl}/roles`, {
      method: 'POST',
      headers: {
        ...hrManager.bearerHeaders,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        name: 'Forbidden',
        slug: `forbidden-${ctx.runId}`,
        permissionKeys: [],
      }),
    });
    assert.strictEqual(hrmCreateDenied.status, 403);
    assert.strictEqual(
      ((await hrmCreateDenied.json()) as ApiErrorResponse).error,
      'PERMISSION_DENIED',
    );

    // Recruiter (no RBAC permissions) gets 403 on all protected access-management endpoints
    for (const path of [
      '/permissions',
      '/roles',
      `/users/${targetStaffUserId}/roles`,
      `/users/${targetStaffUserId}/effective-permissions`,
    ]) {
      const res = await fetch(`${ctx.baseUrl}${path}`, {
        headers: recruiter.bearerHeaders,
      });
      assert.strictEqual(res.status, 403, `Recruiter should get 403 on ${path}`);
      assertNoStoreHeaders(res, `403 on ${path}`);
    }

    // Unauthenticated gets 401
    const unauthRes = await fetch(`${ctx.baseUrl}/permissions`);
    assert.strictEqual(unauthRes.status, 401);
    assertNoStoreHeaders(unauthRes, '401 GET /permissions');
  });

  it('Live DB evaluation: updating a role permissions immediately changes user effective permissions and live API access', async () => {
    const dynSlug = `live-perm-${ctx.runId}`;
    const createRes = await fetch(`${ctx.baseUrl}/roles`, {
      method: 'POST',
      headers: {
        ...superAdmin.bearerHeaders,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        name: 'Live Eval Role',
        slug: dynSlug,
        permissionKeys: ['vacancies.read'],
      }),
    });
    assert.strictEqual(createRes.status, 201);
    const createdRole = (await createRes.json()) as ApiResponse<RoleDetailResult>;
    ctx.tracker.trackRoleId(createdRole.data.id);

    const liveUser = await ctx.createUser({
      roleSlugs: [dynSlug],
      emailPrefix: 'e2e-rbac-live',
    });
    const liveActor = await ctx.login(liveUser.email);

    // Before granting permissions.read -> 403
    const beforeRes = await fetch(`${ctx.baseUrl}/permissions`, {
      headers: liveActor.bearerHeaders,
    });
    assert.strictEqual(beforeRes.status, 403);

    // Super Admin grants permissions.read to dynSlug
    const grantRes = await fetch(
      `${ctx.baseUrl}/roles/${createdRole.data.id}/permissions`,
      {
        method: 'PUT',
        headers: {
          ...superAdmin.bearerHeaders,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          permissionKeys: ['vacancies.read', 'permissions.read'],
        }),
      },
    );
    assert.strictEqual(grantRes.status, 200);

    // Effective permissions endpoint reflects updated DB permissions
    const effRes = await fetch(
      `${ctx.baseUrl}/users/${liveUser.id}/effective-permissions`,
      { headers: superAdmin.bearerHeaders },
    );
    assert.strictEqual(effRes.status, 200);
    const effBody =
      (await effRes.json()) as ApiResponse<UserEffectivePermissionsResult>;
    assert.deepStrictEqual(effBody.data.effectivePermissions, [
      'permissions.read',
      'vacancies.read',
    ]);

    // Same existing access token now succeeds on GET /permissions (OD-03 live evaluation)
    const afterRes = await fetch(`${ctx.baseUrl}/permissions`, {
      headers: liveActor.bearerHeaders,
    });
    assert.strictEqual(afterRes.status, 200);
  });
});
