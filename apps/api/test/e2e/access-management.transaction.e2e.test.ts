import 'reflect-metadata';
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert';
import type { ApiErrorResponse, ApiResponse } from '@repo/shared-types';
import type {
  IBusinessAuditLogRepository,
  ISecurityEventLogRepository,
} from '../../src/application/ports';
import {
  BUSINESS_AUDIT_LOG_REPOSITORY_PORT,
  SECURITY_EVENT_LOG_REPOSITORY_PORT,
} from '../../src/infrastructure/di/port.tokens';
import {
  PrismaBusinessAuditLogRepository,
  PrismaSecurityEventLogRepository,
} from '../../src/infrastructure/repositories';
import type { RoleDetailResult } from '../../src/modules/access-management/application';
import {
  AccessManagementE2eContext,
  assertNoStoreHeaders,
  bootAccessManagementE2eContext,
  LoggedInHttpActor,
} from './access-management-e2e.harness';

describe('Stage 3C.3-C — Transaction Atomicity, Audit Logs, Security Events & Rollback (Real NestJS + PostgreSQL)', () => {
  let ctx: AccessManagementE2eContext;
  let superAdmin: LoggedInHttpActor;

  before(async () => {
    ctx = await bootAccessManagementE2eContext();
    const saUser = await ctx.createUser({
      roleSlugs: ['super-admin'],
      emailPrefix: 'e2e-tx-sa',
    });
    superAdmin = await ctx.login(saUser.email);
  });

  after(async () => {
    await ctx.closeAndCleanup();
  });

  it('1. Role assignment success (including super-admin): persists user_roles, USER_ROLES_MODIFIED audit log, and PRIVILEGE_ROLE_MODIFIED security event', async () => {
    const target = await ctx.createUser({
      roleSlugs: ['recruiter'],
      emailPrefix: 'e2e-tx-assign-ok',
    });

    const res = await fetch(`${ctx.baseUrl}/users/${target.id}/roles`, {
      method: 'PUT',
      headers: {
        ...superAdmin.cookieCsrfHeaders,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ roleSlugs: ['recruiter', 'super-admin'] }),
    });
    assert.strictEqual(res.status, 200);
    assertNoStoreHeaders(res, 'PUT /users/:id/roles tx success');

    // Verify user_roles
    const roles = await ctx.prisma.userRole.findMany({
      where: { userId: target.id },
      include: { role: true },
    });
    assert.deepStrictEqual(
      roles.map((r) => r.role.slug).sort(),
      ['recruiter', 'super-admin'],
    );

    // Verify business_audit_logs
    const audits = await ctx.prisma.businessAuditLog.findMany({
      where: { resourceId: target.id, action: 'USER_ROLES_MODIFIED' },
    });
    assert.strictEqual(audits.length, 1);
    assert.strictEqual(audits[0].actorId, superAdmin.userId);
    assert.deepStrictEqual(audits[0].payloadBefore, {
      roleSlugs: ['recruiter'],
    });
    assert.deepStrictEqual(audits[0].payloadAfter, {
      roleSlugs: ['recruiter', 'super-admin'],
    });

    // Verify security_event_logs (PRIVILEGE_ROLE_MODIFIED)
    const secEvents = await ctx.prisma.securityEventLog.findMany({
      where: { userId: target.id, eventType: 'PRIVILEGE_ROLE_MODIFIED' },
    });
    assert.strictEqual(secEvents.length, 1);
    assert.strictEqual(secEvents[0].severity, 'WARN');
  });

  it('2. Role assignment failure (inactive role): leaves zero partial writes and zero spurious audit/security logs', async () => {
    const inactiveRole = await ctx.tracker.createTestRole(ctx.prisma, {
      slug: `inactive-${ctx.runId}`,
      name: 'Inactive Test Role',
      isSystem: false,
      isActive: false,
    });
    const target = await ctx.createUser({
      roleSlugs: ['recruiter'],
      emailPrefix: 'e2e-tx-assign-fail',
    });

    const res = await fetch(`${ctx.baseUrl}/users/${target.id}/roles`, {
      method: 'PUT',
      headers: {
        ...superAdmin.bearerHeaders,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ roleSlugs: ['hr-manager', inactiveRole.slug] }),
    });
    assert.strictEqual(res.status, 409);
    assert.strictEqual(
      ((await res.json()) as ApiErrorResponse).error,
      'INACTIVE_ROLE_ASSIGNMENT',
    );

    // Zero partial write (still only recruiter)
    const roles = await ctx.prisma.userRole.findMany({
      where: { userId: target.id },
      include: { role: true },
    });
    assert.deepStrictEqual(
      roles.map((r) => r.role.slug),
      ['recruiter'],
    );

    // Zero spurious audit or security logs
    const audits = await ctx.prisma.businessAuditLog.count({
      where: { resourceId: target.id },
    });
    const secEvents = await ctx.prisma.securityEventLog.count({
      where: { userId: target.id, eventType: 'PRIVILEGE_ROLE_MODIFIED' },
    });
    assert.strictEqual(audits, 0);
    assert.strictEqual(secEvents, 0);
  });

  it('3. Update custom role permissions success: persists role_permissions and ROLE_PERMISSIONS_UPDATED audit log atomically', async () => {
    const customSlug = `tx-perms-${ctx.runId}`;
    const createRes = await fetch(`${ctx.baseUrl}/roles`, {
      method: 'POST',
      headers: {
        ...superAdmin.bearerHeaders,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        name: 'TX Perms Role',
        slug: customSlug,
        permissionKeys: ['vacancies.read'],
      }),
    });
    assert.strictEqual(createRes.status, 201);
    const created = (await createRes.json()) as ApiResponse<RoleDetailResult>;
    ctx.tracker.trackRoleId(created.data.id);

    const updateRes = await fetch(
      `${ctx.baseUrl}/roles/${created.data.id}/permissions`,
      {
        method: 'PUT',
        headers: {
          ...superAdmin.bearerHeaders,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          permissionKeys: ['vacancies.read', 'vacancies.create'],
        }),
      },
    );
    assert.strictEqual(updateRes.status, 200);

    const dbPerms = await ctx.prisma.rolePermission.findMany({
      where: { roleId: created.data.id },
      include: { permission: true },
    });
    assert.deepStrictEqual(
      dbPerms.map((p) => p.permission.key).sort(),
      ['vacancies.create', 'vacancies.read'],
    );

    const audits = await ctx.prisma.businessAuditLog.findMany({
      where: { resourceId: created.data.id, action: 'ROLE_PERMISSIONS_UPDATED' },
    });
    assert.strictEqual(audits.length, 1);
    assert.deepStrictEqual(audits[0].payloadBefore, {
      permissionKeys: ['vacancies.read'],
    });
    assert.deepStrictEqual(audits[0].payloadAfter, {
      permissionKeys: ['vacancies.create', 'vacancies.read'],
    });
  });

  it('4. Revoke super-admin success (when >= 2 active SAs exist): persists removal, USER_ROLE_REVOKED audit log, and PRIVILEGE_ROLE_MODIFIED security event', async () => {
    const extraSa = await ctx.createUser({
      roleSlugs: ['super-admin', 'recruiter'],
      emailPrefix: 'e2e-tx-revoke-ok',
    });

    const res = await fetch(
      `${ctx.baseUrl}/users/${extraSa.id}/roles/super-admin`,
      {
        method: 'DELETE',
        headers: superAdmin.bearerHeaders,
      },
    );
    assert.strictEqual(res.status, 200);

    const remainingRoles = await ctx.prisma.userRole.findMany({
      where: { userId: extraSa.id },
      include: { role: true },
    });
    assert.deepStrictEqual(
      remainingRoles.map((r) => r.role.slug),
      ['recruiter'],
    );

    const audits = await ctx.prisma.businessAuditLog.findMany({
      where: { resourceId: extraSa.id, action: 'USER_ROLE_REVOKED' },
    });
    assert.strictEqual(audits.length, 1);

    const secEvents = await ctx.prisma.securityEventLog.findMany({
      where: { userId: extraSa.id, eventType: 'PRIVILEGE_ROLE_MODIFIED' },
    });
    assert.strictEqual(secEvents.length, 1);
  });

  it('5. Simulated mid-transaction failure: rolls back BOTH role/assignment DB writes AND audit/security logs atomically', async () => {
    let failBusinessAudit = false;
    let failSecurityEvent = false;

    const rollbackCtx = await bootAccessManagementE2eContext({
      seedCanonicalPermissions: false,
      customizeBuilder: (builder) =>
        builder
          .overrideProvider(BUSINESS_AUDIT_LOG_REPOSITORY_PORT)
          .useFactory({
            inject: [PrismaBusinessAuditLogRepository],
            factory: (
              realRepo: PrismaBusinessAuditLogRepository,
            ): IBusinessAuditLogRepository => ({
              append: async (entry, tx) => {
                if (failBusinessAudit) {
                  throw new Error('SIMULATED_MID_TX_AUDIT_FAILURE');
                }
                return realRepo.append(entry, tx);
              },
            }),
          })
          .overrideProvider(SECURITY_EVENT_LOG_REPOSITORY_PORT)
          .useFactory({
            inject: [PrismaSecurityEventLogRepository],
            factory: (
              realRepo: PrismaSecurityEventLogRepository,
            ): ISecurityEventLogRepository => ({
              append: async (entry, tx) => {
                if (failSecurityEvent) {
                  throw new Error('SIMULATED_MID_TX_SECURITY_EVENT_FAILURE');
                }
                return realRepo.append(entry, tx);
              },
            }),
          }),
    });

    try {
      const sa2 = await rollbackCtx.createUser({
        roleSlugs: ['super-admin'],
        emailPrefix: 'e2e-tx-rb-sa',
      });
      const sa2Actor = await rollbackCtx.login(sa2.email);

      // 5a. Rollback on PUT /roles/:roleId/permissions when audit append fails mid-tx
      const customRole = await rollbackCtx.tracker.createTestRole(
        rollbackCtx.prisma,
        {
          slug: `rb-role-${rollbackCtx.runId}`,
          name: 'Rollback Role',
          isSystem: false,
          isActive: true,
        },
      );
      const vacReadId = ctx.permissionIdsByKey.get('vacancies.read');
      assert.ok(vacReadId);
      await rollbackCtx.prisma.rolePermission.create({
        data: { roleId: customRole.id, permissionId: vacReadId },
      });

      failBusinessAudit = true;
      const permFailRes = await fetch(
        `${rollbackCtx.baseUrl}/roles/${customRole.id}/permissions`,
        {
          method: 'PUT',
          headers: {
            ...sa2Actor.bearerHeaders,
            'content-type': 'application/json',
          },
          body: JSON.stringify({
            permissionKeys: ['vacancies.read', 'vacancies.create'],
          }),
        },
      );
      failBusinessAudit = false;

      assert.strictEqual(permFailRes.status, 500);
      assertNoStoreHeaders(permFailRes, '500 rolled-back PUT role permissions');

      // Verify PostgreSQL rolled back role_permissions AND business_audit_logs
      const dbPermsAfterRb = await rollbackCtx.prisma.rolePermission.findMany({
        where: { roleId: customRole.id },
        include: { permission: true },
      });
      assert.deepStrictEqual(
        dbPermsAfterRb.map((p) => p.permission.key),
        ['vacancies.read'],
      );
      const dbAuditsAfterRb = await rollbackCtx.prisma.businessAuditLog.count({
        where: { resourceId: customRole.id },
      });
      assert.strictEqual(dbAuditsAfterRb, 0);

      // 5b. Rollback on PUT /users/:userId/roles when security event append fails AFTER user_roles & business_audit_logs were written inside the same tx
      const targetUser = await rollbackCtx.createUser({
        roleSlugs: ['recruiter'],
        emailPrefix: 'e2e-tx-rb-usr',
      });

      failSecurityEvent = true;
      const assignFailRes = await fetch(
        `${rollbackCtx.baseUrl}/users/${targetUser.id}/roles`,
        {
          method: 'PUT',
          headers: {
            ...sa2Actor.bearerHeaders,
            'content-type': 'application/json',
          },
          body: JSON.stringify({ roleSlugs: ['recruiter', 'super-admin'] }),
        },
      );
      failSecurityEvent = false;

      assert.strictEqual(assignFailRes.status, 500);
      assertNoStoreHeaders(assignFailRes, '500 rolled-back PUT user roles');

      // Verify user_roles, business_audit_logs, AND security_event_logs ALL rolled back!
      const dbRolesAfterRb = await rollbackCtx.prisma.userRole.findMany({
        where: { userId: targetUser.id },
        include: { role: true },
      });
      assert.deepStrictEqual(
        dbRolesAfterRb.map((r) => r.role.slug),
        ['recruiter'],
      );
      const dbUserAuditsAfterRb =
        await rollbackCtx.prisma.businessAuditLog.count({
          where: { resourceId: targetUser.id },
        });
      const dbUserSecAfterRb = await rollbackCtx.prisma.securityEventLog.count({
        where: {
          userId: targetUser.id,
          eventType: 'PRIVILEGE_ROLE_MODIFIED',
        },
      });
      assert.strictEqual(dbUserAuditsAfterRb, 0);
      assert.strictEqual(dbUserSecAfterRb, 0);
    } finally {
      await rollbackCtx.closeAndCleanup();
    }
  });
});
