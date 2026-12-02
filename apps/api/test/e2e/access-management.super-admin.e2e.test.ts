import 'reflect-metadata';
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert';
import type { ApiErrorResponse } from '@repo/shared-types';
import { PrismaService } from '../../src/infrastructure/database';
import {
  RBAC_LOCK_NAMESPACE,
  SUPER_ADMIN_MEMBERSHIP_LOCK_KEY,
} from '../../src/modules/access-management/application';
import {
  createDeferred,
  waitForAdvisoryLockContention,
} from '../integration/postgres-test-harness';
import {
  AccessManagementE2eContext,
  assertNoStoreHeaders,
  bootAccessManagementE2eContext,
  LoggedInHttpActor,
} from './access-management-e2e.harness';

describe('Stage 3C.3-C — Super Admin Protection, Idempotency & Concurrency (Real NestJS + PostgreSQL)', () => {
  let ctx: AccessManagementE2eContext;
  let soleSuperAdmin: LoggedInHttpActor;
  let hrManager: LoggedInHttpActor;

  before(async () => {
    ctx = await bootAccessManagementE2eContext();

    // Ensure clean baseline: verify no other active super-admin exists before creating soleSuperAdmin
    const existingActiveSa = await ctx.prisma.user.count({
      where: {
        status: 'ACTIVE',
        deletedAt: null,
        userRoles: { some: { role: { slug: 'super-admin', isActive: true } } },
      },
    });
    assert.strictEqual(
      existingActiveSa,
      0,
      'Expected 0 pre-existing active super-admin users in mso_recruitment for deterministic Last Super Admin test.',
    );

    const saUser = await ctx.createUser({
      roleSlugs: ['super-admin'],
      emailPrefix: 'e2e-sa-sole',
      name: 'Sole Active Super Admin',
    });
    const hrmUser = await ctx.createUser({
      roleSlugs: ['hr-manager'],
      emailPrefix: 'e2e-sa-hrm',
      name: 'Restricted HR Manager',
    });

    soleSuperAdmin = await ctx.login(saUser.email);
    hrManager = await ctx.login(hrmUser.email);
  });

  after(async () => {
    await ctx.closeAndCleanup();
  });

  it('A. Last Super Admin Protection: rejects DELETE and PUT [] with 409 LAST_SUPER_ADMIN_PROTECTED and emits zero spurious audit/security logs', async () => {
    const auditBefore = await ctx.prisma.businessAuditLog.count({
      where: { resourceId: soleSuperAdmin.userId },
    });
    const secBefore = await ctx.prisma.securityEventLog.count({
      where: {
        userId: soleSuperAdmin.userId,
        eventType: 'PRIVILEGE_ROLE_MODIFIED',
      },
    });

    // Attempt 1: DELETE /users/:id/roles/super-admin
    const delRes = await fetch(
      `${ctx.baseUrl}/users/${soleSuperAdmin.userId}/roles/super-admin`,
      {
        method: 'DELETE',
        headers: soleSuperAdmin.cookieCsrfHeaders,
      },
    );
    assert.strictEqual(delRes.status, 409);
    assertNoStoreHeaders(delRes, '409 DELETE last super-admin');
    assert.strictEqual(
      ((await delRes.json()) as ApiErrorResponse).error,
      'LAST_SUPER_ADMIN_PROTECTED',
    );

    // Attempt 2: PUT /users/:id/roles with []
    const putRes = await fetch(
      `${ctx.baseUrl}/users/${soleSuperAdmin.userId}/roles`,
      {
        method: 'PUT',
        headers: {
          ...soleSuperAdmin.cookieCsrfHeaders,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ roleSlugs: [] }),
      },
    );
    assert.strictEqual(putRes.status, 409);
    assertNoStoreHeaders(putRes, '409 PUT [] last super-admin');
    assert.strictEqual(
      ((await putRes.json()) as ApiErrorResponse).error,
      'LAST_SUPER_ADMIN_PROTECTED',
    );

    // Verify DB state intact & zero spurious logs
    const saRoleStillAssigned = await ctx.prisma.userRole.count({
      where: {
        userId: soleSuperAdmin.userId,
        role: { slug: 'super-admin' },
      },
    });
    assert.strictEqual(saRoleStillAssigned, 1);

    const auditAfter = await ctx.prisma.businessAuditLog.count({
      where: { resourceId: soleSuperAdmin.userId },
    });
    const secAfter = await ctx.prisma.securityEventLog.count({
      where: {
        userId: soleSuperAdmin.userId,
        eventType: 'PRIVILEGE_ROLE_MODIFIED',
      },
    });
    assert.strictEqual(auditAfter, auditBefore);
    assert.strictEqual(secAfter, secBefore);
  });

  it('B. Idempotent revoke: second revoke is a no-op with zero duplicate audit or security logs', async () => {
    const staff = await ctx.createUser({
      roleSlugs: ['recruiter'],
      emailPrefix: 'e2e-sa-idemp',
    });

    // First revoke -> removes assignment & creates 1 USER_ROLE_REVOKED audit log
    const firstRes = await fetch(
      `${ctx.baseUrl}/users/${staff.id}/roles/recruiter`,
      {
        method: 'DELETE',
        headers: soleSuperAdmin.bearerHeaders,
      },
    );
    assert.strictEqual(firstRes.status, 200);

    const auditsAfterFirst = await ctx.prisma.businessAuditLog.count({
      where: { resourceId: staff.id, action: 'USER_ROLE_REVOKED' },
    });
    assert.strictEqual(auditsAfterFirst, 1);

    // Second revoke -> 200 idempotent no-op, still exactly 1 audit log
    const secondRes = await fetch(
      `${ctx.baseUrl}/users/${staff.id}/roles/recruiter`,
      {
        method: 'DELETE',
        headers: soleSuperAdmin.bearerHeaders,
      },
    );
    assert.strictEqual(secondRes.status, 200);

    const auditsAfterSecond = await ctx.prisma.businessAuditLog.count({
      where: { resourceId: staff.id, action: 'USER_ROLE_REVOKED' },
    });
    assert.strictEqual(auditsAfterSecond, 1);
  });

  it('C. HR Manager restriction: cannot assign or revoke super-admin, DB remains unchanged', async () => {
    const staff = await ctx.createUser({
      roleSlugs: ['recruiter'],
      emailPrefix: 'e2e-sa-hrm-target',
    });

    // HR Manager tries to assign super-admin
    const assignRes = await fetch(`${ctx.baseUrl}/users/${staff.id}/roles`, {
      method: 'PUT',
      headers: {
        ...hrManager.bearerHeaders,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ roleSlugs: ['recruiter', 'super-admin'] }),
    });
    assert.strictEqual(assignRes.status, 403);
    assert.strictEqual(
      ((await assignRes.json()) as ApiErrorResponse).error,
      'CANNOT_ASSIGN_SUPER_ADMIN',
    );

    // HR Manager tries to revoke super-admin from soleSuperAdmin
    const revokeRes = await fetch(
      `${ctx.baseUrl}/users/${soleSuperAdmin.userId}/roles/super-admin`,
      {
        method: 'DELETE',
        headers: hrManager.bearerHeaders,
      },
    );
    assert.strictEqual(revokeRes.status, 403);
    assert.strictEqual(
      ((await revokeRes.json()) as ApiErrorResponse).error,
      'CANNOT_ASSIGN_SUPER_ADMIN',
    );

    // Verify DB unchanged for both users
    const staffRoles = await ctx.prisma.userRole.findMany({
      where: { userId: staff.id },
      include: { role: true },
    });
    assert.deepStrictEqual(
      staffRoles.map((r) => r.role.slug),
      ['recruiter'],
    );
    const saStillAssigned = await ctx.prisma.userRole.count({
      where: {
        userId: soleSuperAdmin.userId,
        role: { slug: 'super-admin' },
      },
    });
    assert.strictEqual(saStillAssigned, 1);
  });

  it('D1. Deterministic Advisory Lock Barrier (2+ independent PrismaClients): HTTP revoke waits on pg_advisory_xact_lock(1042, 1) and rejects with 409 once second SA is removed', async () => {
    const secondSa = await ctx.createUser({
      roleSlugs: ['super-admin'],
      emailPrefix: 'e2e-sa-conc-b',
    });
    const saRoleId = ctx.systemRoleIdsBySlug.get('super-admin');
    assert.ok(saRoleId);

    const independentClient2 = new PrismaService();
    const observerClient3 = new PrismaService();
    await independentClient2.$connect();
    await observerClient3.$connect();

    const lockAcquired = createDeferred<void>();
    const releaseLock = createDeferred<void>();

    try {
      // Independent PostgreSQL connection #2 acquires advisory lock (1042, 1)
      const holderTxPromise = independentClient2.$transaction(
        async (tx) => {
          await tx.$executeRaw`
            SELECT pg_advisory_xact_lock(${RBAC_LOCK_NAMESPACE}::int, ${SUPER_ADMIN_MEMBERSHIP_LOCK_KEY}::int)
          `;
          lockAcquired.resolve();
          await releaseLock.promise;

          // Revoke secondSa directly inside tx #2, leaving soleSuperAdmin as the last active SA
          await tx.userRole.delete({
            where: {
              userId_roleId: { userId: secondSa.id, roleId: saRoleId },
            },
          });
        },
        { timeout: 15000, maxWait: 10000 },
      );

      await lockAcquired.promise;

      // Launch HTTP DELETE on soleSuperAdmin via NestJS app (connection #1) while lock is held
      const httpRevokePromise = fetch(
        `${ctx.baseUrl}/users/${soleSuperAdmin.userId}/roles/super-admin`,
        {
          method: 'DELETE',
          headers: soleSuperAdmin.bearerHeaders,
        },
      );

      // Independent observer connection #3 verifies pg_locks advisory lock contention deterministically
      const contentionObserved = await waitForAdvisoryLockContention(
        observerClient3,
        RBAC_LOCK_NAMESPACE,
        SUPER_ADMIN_MEMBERSHIP_LOCK_KEY,
        60,
        25,
      );
      assert.strictEqual(
        contentionObserved,
        true,
        'Expected HTTP revoke transaction to wait on pg_advisory_xact_lock(1042, 1)',
      );

      // Release holder transaction (commits removal of secondSa)
      releaseLock.resolve();
      await holderTxPromise;

      // Now HTTP revoke acquires lock, sees only 1 active SA remaining, and rejects with 409
      const httpRes = await httpRevokePromise;
      assert.strictEqual(httpRes.status, 409);
      assert.strictEqual(
        ((await httpRes.json()) as ApiErrorResponse).error,
        'LAST_SUPER_ADMIN_PROTECTED',
      );

      // Verify PostgreSQL final state: exactly 1 active super-admin remains
      const finalActiveSa = await observerClient3.user.count({
        where: {
          status: 'ACTIVE',
          deletedAt: null,
          userRoles: { some: { role: { slug: 'super-admin', isActive: true } } },
        },
      });
      assert.strictEqual(finalActiveSa, 1);
    } finally {
      releaseLock.resolve();
      await independentClient2.$disconnect();
      await observerClient3.$disconnect();
    }
  });

  it('D2. Dual Independent NestJS HTTP Apps (2 separate PrismaClients): concurrent super-admin revocations never leave 0 active Super Admins', async () => {
    // Add a second active Super Admin so there are exactly 2
    const secondSaUser = await ctx.createUser({
      roleSlugs: ['super-admin'],
      emailPrefix: 'e2e-sa-dual-2',
    });

    // Boot a second independent NestJS app instance with its own PrismaService connection pool
    const ctx2 = await bootAccessManagementE2eContext({
      seedCanonicalPermissions: false,
    });

    try {
      const sa2OnApp2 = await ctx2.login(secondSaUser.email);

      // Fire two concurrent HTTP DELETE requests against two independent NestJS servers
      const [res1, res2] = await Promise.all([
        fetch(
          `${ctx.baseUrl}/users/${soleSuperAdmin.userId}/roles/super-admin`,
          {
            method: 'DELETE',
            headers: soleSuperAdmin.bearerHeaders,
          },
        ),
        fetch(`${ctx2.baseUrl}/users/${secondSaUser.id}/roles/super-admin`, {
          method: 'DELETE',
          headers: sa2OnApp2.bearerHeaders,
        }),
      ]);

      const statuses = [res1.status, res2.status].sort((a, b) => a - b);
      assert.deepStrictEqual(
        statuses,
        [200, 409],
        `Expected exactly one 200 and one 409 from concurrent revocations, got [${statuses.join(', ')}]`,
      );

      // Verify directly in PostgreSQL: exactly 1 active super-admin remains
      const remainingActiveSa = await ctx.prisma.user.count({
        where: {
          status: 'ACTIVE',
          deletedAt: null,
          userRoles: { some: { role: { slug: 'super-admin', isActive: true } } },
        },
      });
      assert.strictEqual(remainingActiveSa, 1);

      // Ensure soleSuperAdmin retains super-admin if res1 won (so after/cleanup is tidy)
      const saRoleId = ctx.systemRoleIdsBySlug.get('super-admin');
      assert.ok(saRoleId);
      if (res1.status === 200) {
        await ctx.prisma.userRole.create({
          data: { userId: soleSuperAdmin.userId, roleId: saRoleId },
        });
      }
    } finally {
      await ctx2.closeAndCleanup();
    }
  });
});
