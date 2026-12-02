import { after, before, describe, it } from 'node:test';
import assert from 'node:assert';
import { randomUUID } from 'node:crypto';
import { Prisma, UserStatus } from '@prisma/client';
import {
  DuplicateResourceException,
  ITransactionContext,
  IUnitOfWork,
} from '../../src/application/ports';
import {
  InfrastructureLockNotAvailableException,
  InvalidTransactionContextException,
} from '../../src/infrastructure/database';
import {
  RBAC_LOCK_NAMESPACE,
  RevokeUserRoleUseCase,
  SUPER_ADMIN_MEMBERSHIP_LOCK_KEY,
  InactiveRoleAssignmentException,
  LastSuperAdminProtectedException,
} from '../../src/modules/access-management/application';
import {
  Role,
  SystemRoleModificationException,
} from '../../src/modules/access-management/domain';
import { EmailAddress, User } from '../../src/modules/identity-access/domain';
import {
  createDeferred,
  createIndependentAdapterContext,
  FixtureTracker,
  IndependentAdapterContext,
  verifyTargetDatabase,
  waitForAdvisoryLockContention,
  withTimeout,
} from './postgres-test-harness';

describe('Stage 3B.5 — PostgreSQL Integration Tests (mso_recruitment)', () => {
  let ctxA: IndependentAdapterContext;
  let ctxB: IndependentAdapterContext;
  let superAdminRoleId: string;

  before(async () => {
    ctxA = await createIndependentAdapterContext();
    ctxB = await createIndependentAdapterContext();

    const dbInfo = await verifyTargetDatabase(ctxA.prisma);
    assert.strictEqual(dbInfo.db, 'mso_recruitment');
    assert.strictEqual(dbInfo.schema, 'public');
    assert.ok(dbInfo.addr);
    assert.strictEqual(dbInfo.port, 5432);

    const superAdminRole = await ctxA.prisma.role.findUnique({
      where: { slug: Role.SUPER_ADMIN_SLUG },
    });
    assert.ok(
      superAdminRole,
      `Expected seeded "${Role.SUPER_ADMIN_SLUG}" role to exist in mso_recruitment.`,
    );
    superAdminRoleId = superAdminRole.id;

    const preExistingSuperAdmins = await ctxA.prisma.userRole.count({
      where: {
        roleId: superAdminRoleId,
        user: { status: UserStatus.ACTIVE, deletedAt: null },
      },
    });
    assert.strictEqual(
      preExistingSuperAdmins,
      0,
      'Expected 0 pre-existing active Super Admins in dev DB before isolated integration suite.',
    );
  });

  after(async () => {
    if (ctxA) {
      await ctxA.disconnect();
    }
    if (ctxB) {
      await ctxB.disconnect();
    }
  });

  // =========================================================================
  // A. Transaction Foundation
  // =========================================================================
  describe('A. Transaction Foundation', () => {
    it('A1/A3: should commit transaction and persist repository changes visible on independent connection', async () => {
      const tracker = new FixtureTracker();
      const roleId = randomUUID();
      const roleSlug = `it-commit-${roleId.slice(0, 8)}`;
      tracker.trackRoleId(roleId);

      try {
        const now = new Date();
        const domainRole = new Role({
          id: roleId,
          name: 'IT Commit Role',
          slug: roleSlug,
          description: 'Committed inside UoW',
          isSystem: false,
          isActive: true,
          createdAt: now,
          updatedAt: now,
        });

        await ctxA.unitOfWork.execute(async (tx) => {
          await ctxA.roleRepo.save(domainRole, tx);

          // Same transaction sees uncommitted write
          const insideTx = await ctxA.roleRepo.findById(roleId, tx);
          assert.ok(insideTx);
          assert.strictEqual(insideTx.slug, roleSlug);

          // Independent connection does NOT see uncommitted write before commit
          const outsideBeforeCommit = await ctxB.roleRepo.findById(roleId);
          assert.strictEqual(outsideBeforeCommit, null);
        });

        // After commit, independent connection sees persisted row
        const persisted = await ctxB.roleRepo.findById(roleId);
        assert.ok(persisted);
        assert.strictEqual(persisted.id, roleId);
        assert.strictEqual(persisted.slug, roleSlug);
      } finally {
        await tracker.cleanup(ctxA.prisma);
      }
    });

    it('A2/A4: should rollback transaction and discard repository changes on error', async () => {
      const tracker = new FixtureTracker();
      const roleId = randomUUID();
      const roleSlug = `it-rollback-${roleId.slice(0, 8)}`;
      tracker.trackRoleId(roleId);

      try {
        const now = new Date();
        const domainRole = new Role({
          id: roleId,
          name: 'IT Rollback Role',
          slug: roleSlug,
          description: 'Should roll back',
          isSystem: false,
          isActive: true,
          createdAt: now,
          updatedAt: now,
        });

        await assert.rejects(
          () =>
            ctxA.unitOfWork.execute(async (tx) => {
              await ctxA.roleRepo.save(domainRole, tx);
              const insideTx = await ctxA.roleRepo.findById(roleId, tx);
              assert.ok(insideTx, 'Role should exist inside uncommitted tx');
              throw new Error('Forced rollback');
            }),
          /Forced rollback/,
        );

        const afterRollback = await ctxB.roleRepo.findById(roleId);
        assert.strictEqual(
          afterRollback,
          null,
          'Rolled-back role must not exist in PostgreSQL',
        );
      } finally {
        await tracker.cleanup(ctxA.prisma);
      }
    });

    it('A5/A6: should reject foreign ITransactionContext without silent fallback to global client', async () => {
      const tracker = new FixtureTracker();
      const roleId = randomUUID();
      const roleSlug = `it-foreign-tx-${roleId.slice(0, 8)}`;
      tracker.trackRoleId(roleId);

      try {
        const foreignTx: ITransactionContext = { transactionId: 'foreign-tx' };
        const now = new Date();
        const domainRole = new Role({
          id: roleId,
          name: 'IT Foreign Tx Role',
          slug: roleSlug,
          description: null,
          isSystem: false,
          isActive: true,
          createdAt: now,
          updatedAt: now,
        });

        await assert.rejects(
          () => ctxA.roleRepo.save(domainRole, foreignTx),
          (err: unknown) => err instanceof InvalidTransactionContextException,
        );

        await assert.rejects(
          () =>
            ctxA.unitOfWork.acquireAdvisoryLock(
              RBAC_LOCK_NAMESPACE,
              SUPER_ADMIN_MEMBERSHIP_LOCK_KEY,
              foreignTx,
            ),
          (err: unknown) => err instanceof InvalidTransactionContextException,
        );

        const rowInDb = await ctxB.prisma.role.findUnique({
          where: { id: roleId },
        });
        assert.strictEqual(
          rowInDb,
          null,
          'Invalid transaction context must never fall back to global client',
        );
      } finally {
        await tracker.cleanup(ctxA.prisma);
      }
    });
  });

  // =========================================================================
  // B. Transaction Client Propagation (All 5 Repositories)
  // =========================================================================
  describe('B. Transaction Client Propagation', () => {
    it('B1: should propagate one Prisma.TransactionClient across all 5 repositories (commit & rollback)', async () => {
      const tracker = new FixtureTracker();
      const userId = randomUUID();
      const roleId = randomUUID();
      const permId = randomUUID();
      const permKey = `it_prop_${permId.slice(0, 8)}.read`;
      const roleSlug = `it-prop-role-${roleId.slice(0, 8)}`;

      tracker.userIds.add(userId);
      tracker.trackRoleId(roleId);
      tracker.permissionIds.add(permId);
      tracker.auditActorIds.add(userId);
      tracker.securityUserIds.add(userId);

      try {
        await ctxA.prisma.permission.create({
          data: {
            id: permId,
            resource: `it_prop_${permId.slice(0, 8)}`,
            action: 'read',
            key: permKey,
            description: 'Propagation test permission',
          },
        });

        const now = new Date();
        const domainUser = new User({
          id: userId,
          email: EmailAddress.create(`it-prop-${userId.slice(0, 8)}@mso-test.local`),
          username: `it_prop_${userId.replace(/-/g, '').slice(0, 16)}`,
          name: 'Propagation User',
          passwordHash: null,
          status: UserStatus.ACTIVE,
          emailVerifiedAt: null,
          passwordChangedAt: null,
          lastLoginAt: null,
          createdAt: now,
          updatedAt: now,
          deletedAt: null,
        });
        const domainRole = new Role({
          id: roleId,
          name: 'Propagation Role',
          slug: roleSlug,
          description: 'Propagation test',
          isSystem: false,
          isActive: true,
          createdAt: now,
          updatedAt: now,
        });

        // 1) Rollback case: all 5 repositories run inside tx, then tx throws
        await assert.rejects(
          () =>
            ctxA.unitOfWork.execute(async (tx) => {
              await ctxA.userRepo.save(domainUser, tx);
              await ctxA.roleRepo.save(domainRole, tx);
              const perms = await ctxA.permissionRepo.findByKeys([permKey], tx);
              assert.strictEqual(perms.length, 1);

              await ctxA.roleRepo.syncRolePermissions(roleId, [permId], tx);
              await ctxA.roleRepo.assignUserRoles(userId, [roleId], tx);

              const rolePermsInsideTx =
                await ctxA.permissionRepo.findByRoleIds([roleId], tx);
              assert.strictEqual(rolePermsInsideTx.length, 1);

              await ctxA.businessAuditRepo.append(
                {
                  actorId: userId,
                  action: 'IT_PROPAGATION_TEST',
                  resourceType: 'ROLE',
                  resourceId: roleId,
                  payloadBefore: null,
                  payloadAfter: { roleSlug },
                  ipAddress: '127.0.0.1',
                  userAgent: 'integration-test',
                },
                tx,
              );

              await ctxA.securityEventRepo.append(
                {
                  userId,
                  eventType: 'IT_PROPAGATION_EVENT',
                  severity: 'INFO',
                  ipAddress: '127.0.0.1',
                  userAgent: 'integration-test',
                  metadata: { roleId },
                },
                tx,
              );

              // Independent connection must see none of these uncommitted writes
              assert.strictEqual(await ctxB.userRepo.findById(userId), null);
              assert.strictEqual(await ctxB.roleRepo.findById(roleId), null);
              assert.strictEqual(
                await ctxB.prisma.businessAuditLog.count({
                  where: { resourceId: roleId },
                }),
                0,
              );
              assert.strictEqual(
                await ctxB.prisma.securityEventLog.count({
                  where: { userId },
                }),
                0,
              );

              throw new Error('Abort atomic propagation');
            }),
          /Abort atomic propagation/,
        );

        // Verify nothing leaked to PostgreSQL
        assert.strictEqual(await ctxB.userRepo.findById(userId), null);
        assert.strictEqual(await ctxB.roleRepo.findById(roleId), null);
        assert.strictEqual(
          await ctxB.prisma.businessAuditLog.count({
            where: { resourceId: roleId },
          }),
          0,
        );
        assert.strictEqual(
          await ctxB.prisma.securityEventLog.count({
            where: { userId },
          }),
          0,
        );

        // 2) Commit case: all 5 repositories run inside tx and commit together
        await ctxA.unitOfWork.execute(async (tx) => {
          await ctxA.userRepo.save(domainUser, tx);
          await ctxA.roleRepo.save(domainRole, tx);
          await ctxA.roleRepo.syncRolePermissions(roleId, [permId], tx);
          await ctxA.roleRepo.assignUserRoles(userId, [roleId], tx);
          await ctxA.businessAuditRepo.append(
            {
              actorId: userId,
              action: 'IT_PROPAGATION_COMMIT',
              resourceType: 'ROLE',
              resourceId: roleId,
              payloadBefore: null,
              payloadAfter: { roleSlug },
            },
            tx,
          );
          await ctxA.securityEventRepo.append(
            {
              userId,
              eventType: 'IT_PROPAGATION_COMMIT_EVENT',
              severity: 'INFO',
              metadata: { roleId },
            },
            tx,
          );
        });

        assert.ok(await ctxB.userRepo.findById(userId));
        assert.ok(await ctxB.roleRepo.findById(roleId));
        assert.strictEqual(
          (await ctxB.permissionRepo.findByRoleIds([roleId])).length,
          1,
        );
        assert.strictEqual(
          await ctxB.prisma.businessAuditLog.count({
            where: { resourceId: roleId, action: 'IT_PROPAGATION_COMMIT' },
          }),
          1,
        );
        assert.strictEqual(
          await ctxB.prisma.securityEventLog.count({
            where: { userId, eventType: 'IT_PROPAGATION_COMMIT_EVENT' },
          }),
          1,
        );
      } finally {
        await tracker.cleanup(ctxA.prisma);
      }
    });
  });

  // =========================================================================
  // C. Advisory Lock
  // =========================================================================
  describe('C. Advisory Lock', () => {
    it('C1/C2/C3/C5: should block second connection on identical advisory lock until first commits or rolls back', async () => {
      const lockNs = 9101;
      const lockKey = 7001;
      const events: string[] = [];

      const tx1Locked = createDeferred();
      const releaseTx1 = createDeferred();
      const tx2Started = createDeferred();

      const tx1Promise = ctxA.unitOfWork.execute(async (tx) => {
        await ctxA.unitOfWork.acquireAdvisoryLock(lockNs, lockKey, tx);
        events.push('tx1:acquired');
        tx1Locked.resolve();
        await releaseTx1.promise;
        events.push('tx1:committing');
      });

      let tx2Promise: Promise<void> | undefined;
      try {
        await withTimeout(tx1Locked.promise, 4000, 'tx1 advisory lock acquire');

        tx2Promise = ctxB.unitOfWork.execute(async (tx) => {
          tx2Started.resolve();
          await ctxB.unitOfWork.acquireAdvisoryLock(lockNs, lockKey, tx);
          events.push('tx2:acquired');
        });

        await withTimeout(tx2Started.promise, 4000, 'tx2 start');

        const waitingAdvisory = await waitForAdvisoryLockContention(
          ctxA.prisma,
          lockNs,
          lockKey,
        );
        assert.strictEqual(
          waitingAdvisory,
          true,
          'Expected pg_locks to show ctxB waiting on ungranted advisory lock',
        );
        assert.deepStrictEqual(events, ['tx1:acquired']);

        releaseTx1.resolve();
        await withTimeout(
          Promise.all([tx1Promise, tx2Promise]),
          5000,
          'tx1+tx2 completion',
        );

        assert.deepStrictEqual(events, [
          'tx1:acquired',
          'tx1:committing',
          'tx2:acquired',
        ]);

        const remainingLocks = await ctxA.prisma.$queryRaw<
          Array<{ cnt: bigint }>
        >`
          SELECT COUNT(*) AS cnt
          FROM pg_locks
          WHERE locktype = 'advisory'
            AND classid = ${lockNs}
            AND objid = ${lockKey}
        `;
        assert.strictEqual(Number(remainingLocks[0]?.cnt ?? 0), 0);
      } finally {
        releaseTx1.resolve();
        await Promise.allSettled([tx1Promise, ...(tx2Promise ? [tx2Promise] : [])]);
      }
    });

    it('C3-rollback: should release advisory lock automatically when first transaction rolls back', async () => {
      const lockNs = 9101;
      const lockKey = 7002;
      const events: string[] = [];

      const tx1Locked = createDeferred();
      const abortTx1 = createDeferred();

      const tx1Promise = ctxA.unitOfWork
        .execute(async (tx) => {
          await ctxA.unitOfWork.acquireAdvisoryLock(lockNs, lockKey, tx);
          events.push('tx1:acquired');
          tx1Locked.resolve();
          await abortTx1.promise;
          events.push('tx1:aborting');
          throw new Error('Trigger advisory rollback');
        })
        .catch(() => 'rolled_back');

      let tx2Promise: Promise<void> | undefined;
      try {
        await withTimeout(tx1Locked.promise, 4000, 'tx1 lock');

        tx2Promise = ctxB.unitOfWork.execute(async (tx) => {
          await ctxB.unitOfWork.acquireAdvisoryLock(lockNs, lockKey, tx);
          events.push('tx2:acquired');
        });

        const waitingAdvisory = await waitForAdvisoryLockContention(
          ctxA.prisma,
          lockNs,
          lockKey,
        );
        assert.strictEqual(
          waitingAdvisory,
          true,
          'Expected pg_locks to show ctxB waiting on ungranted advisory lock before rollback',
        );

        abortTx1.resolve();
        const [res1] = await withTimeout(
          Promise.all([tx1Promise, tx2Promise]),
          5000,
          'rollback release',
        );
        assert.strictEqual(res1, 'rolled_back');
        assert.deepStrictEqual(events, [
          'tx1:acquired',
          'tx1:aborting',
          'tx2:acquired',
        ]);
      } finally {
        abortTx1.resolve();
        await Promise.allSettled([tx1Promise, ...(tx2Promise ? [tx2Promise] : [])]);
      }
    });

    it('C4: should allow different advisory lock keys to proceed concurrently without blocking', async () => {
      const lockNs = 9102;
      const keyA = 1;
      const keyB = 2;

      const tx1Locked = createDeferred();
      const tx2Locked = createDeferred();
      const releaseBoth = createDeferred();

      const tx1 = ctxA.unitOfWork.execute(async (tx) => {
        await ctxA.unitOfWork.acquireAdvisoryLock(lockNs, keyA, tx);
        tx1Locked.resolve();
        await releaseBoth.promise;
      });

      const tx2 = ctxB.unitOfWork.execute(async (tx) => {
        await ctxB.unitOfWork.acquireAdvisoryLock(lockNs, keyB, tx);
        tx2Locked.resolve();
        await releaseBoth.promise;
      });

      try {
        await withTimeout(
          Promise.all([tx1Locked.promise, tx2Locked.promise]),
          4000,
          'both distinct advisory locks acquired concurrently',
        );
        releaseBoth.resolve();
        await withTimeout(Promise.all([tx1, tx2]), 4000, 'both tx finish');
      } finally {
        releaseBoth.resolve();
        await Promise.allSettled([tx1, tx2]);
      }
    });

    it('C6: should reject advisory lock keys outside signed 32-bit integer range', async () => {
      await ctxA.unitOfWork.execute(async (tx) => {
        await assert.rejects(
          () => ctxA.unitOfWork.acquireAdvisoryLock(2147483648, 1, tx),
          (err: unknown) => err instanceof InvalidTransactionContextException,
        );
        await assert.rejects(
          () => ctxA.unitOfWork.acquireAdvisoryLock(1, -2147483649, tx),
          (err: unknown) => err instanceof InvalidTransactionContextException,
        );
        await assert.rejects(
          () => ctxA.unitOfWork.acquireAdvisoryLock(1.5, 1, tx),
          (err: unknown) => err instanceof InvalidTransactionContextException,
        );
      });
    });
  });

  // =========================================================================
  // D. Row Locking (FOR UPDATE / FOR SHARE / ORDER BY id ASC)
  // =========================================================================
  describe('D. Row Locking', () => {
    it('D1: findByIdForUpdate on User should hold exclusive row lock and block conflicting FOR UPDATE (55P03 on lock_timeout)', async () => {
      const tracker = new FixtureTracker();
      try {
        const user = await tracker.createTestUser(ctxA.prisma);
        const lockHeld = createDeferred();
        const releaseLock = createDeferred();

        const tx1 = ctxA.unitOfWork.execute(async (tx) => {
          const locked = await ctxA.userRepo.findByIdForUpdate(user.id, tx);
          assert.ok(locked);
          assert.strictEqual(locked.id, user.id);
          lockHeld.resolve();
          await releaseLock.promise;
        });

        try {
          await withTimeout(lockHeld.promise, 4000, 'user FOR UPDATE lock');

          await assert.rejects(
            () =>
              ctxB.unitOfWork.execute(async (tx) => {
                await (tx as { client: Prisma.TransactionClient }).client.$executeRawUnsafe(
                  "SET LOCAL lock_timeout = '120ms'",
                );
                await ctxB.userRepo.findByIdForUpdate(user.id, tx);
              }),
            (err: unknown) =>
              err instanceof InfrastructureLockNotAvailableException &&
              err.sqlState === '55P03',
          );

          releaseLock.resolve();
          await withTimeout(tx1, 4000, 'user FOR UPDATE tx1 release');

          const acquiredAfterRelease = await ctxB.unitOfWork.execute((tx) =>
            ctxB.userRepo.findByIdForUpdate(user.id, tx),
          );
          assert.ok(acquiredAfterRelease);
          assert.strictEqual(acquiredAfterRelease.id, user.id);
        } finally {
          releaseLock.resolve();
          await Promise.allSettled([tx1]);
        }
      } finally {
        await tracker.cleanup(ctxA.prisma);
      }
    });

    it('D2: findByIdForUpdate on Role should hold exclusive row lock and block conflicting FOR UPDATE', async () => {
      const tracker = new FixtureTracker();
      try {
        const role = await tracker.createTestRole(ctxA.prisma);
        const lockHeld = createDeferred();
        const releaseLock = createDeferred();

        const tx1 = ctxA.unitOfWork.execute(async (tx) => {
          const locked = await ctxA.roleRepo.findByIdForUpdate(role.id, tx);
          assert.ok(locked);
          lockHeld.resolve();
          await releaseLock.promise;
        });

        try {
          await withTimeout(lockHeld.promise, 4000, 'role FOR UPDATE lock');

          await assert.rejects(
            () =>
              ctxB.unitOfWork.execute(async (tx) => {
                await (tx as { client: Prisma.TransactionClient }).client.$executeRawUnsafe(
                  "SET LOCAL lock_timeout = '120ms'",
                );
                await ctxB.roleRepo.findByIdForUpdate(role.id, tx);
              }),
            (err: unknown) =>
              err instanceof InfrastructureLockNotAvailableException &&
              err.sqlState === '55P03',
          );

          releaseLock.resolve();
          await withTimeout(tx1, 4000, 'role FOR UPDATE tx1 release');
        } finally {
          releaseLock.resolve();
          await Promise.allSettled([tx1]);
        }
      } finally {
        await tracker.cleanup(ctxA.prisma);
      }
    });

    it('D3: findBySlugForShare should allow concurrent FOR SHARE across connections while blocking FOR UPDATE', async () => {
      const tracker = new FixtureTracker();
      try {
        const role = await tracker.createTestRole(ctxA.prisma);
        const tx1Shared = createDeferred();
        const tx2Shared = createDeferred();
        const releaseShares = createDeferred();

        const tx1 = ctxA.unitOfWork.execute(async (tx) => {
          const found = await ctxA.roleRepo.findBySlugForShare(role.slug, tx);
          assert.ok(found);
          tx1Shared.resolve();
          await releaseShares.promise;
        });

        let tx2: Promise<void> | undefined;
        try {
          await withTimeout(tx1Shared.promise, 4000, 'tx1 FOR SHARE');

          tx2 = ctxB.unitOfWork.execute(async (tx) => {
            const found = await ctxB.roleRepo.findBySlugForShare(role.slug, tx);
            assert.ok(found);
            tx2Shared.resolve();
            await releaseShares.promise;
          });

          await withTimeout(tx2Shared.promise, 4000, 'tx2 FOR SHARE concurrent');

          const ctxC = await createIndependentAdapterContext();
          try {
            await assert.rejects(
              () =>
                ctxC.unitOfWork.execute(async (tx) => {
                  await (tx as { client: Prisma.TransactionClient }).client.$executeRawUnsafe(
                    "SET LOCAL lock_timeout = '120ms'",
                  );
                  await ctxC.roleRepo.findByIdForUpdate(role.id, tx);
                }),
              (err: unknown) =>
                err instanceof InfrastructureLockNotAvailableException &&
                err.sqlState === '55P03',
            );
          } finally {
            await ctxC.disconnect();
          }

          releaseShares.resolve();
          await withTimeout(Promise.all([tx1, tx2]), 4000, 'release shared locks');
        } finally {
          releaseShares.resolve();
          await Promise.allSettled([tx1, ...(tx2 ? [tx2] : [])]);
        }
      } finally {
        await tracker.cleanup(ctxA.prisma);
      }
    });

    it('D4: findBySlugsForShare should lock multiple roles in deterministic ORDER BY id ASC', async () => {
      const tracker = new FixtureTracker();
      try {
        let u1 = randomUUID();
        let u2 = randomUUID();
        while (u1 === u2) {
          u2 = randomUUID();
        }
        const [id1, id2] = [u1, u2].sort();
        const roleA = await tracker.createTestRole(ctxA.prisma, {
          id: id1,
          slug: `it-z-role-${randomUUID().slice(0, 6)}`,
        });
        const roleB = await tracker.createTestRole(ctxA.prisma, {
          id: id2,
          slug: `it-a-role-${randomUUID().slice(0, 6)}`,
        });

        const locked = await ctxA.unitOfWork.execute((tx) =>
          ctxA.roleRepo.findBySlugsForShare([roleB.slug, roleA.slug], tx),
        );

        assert.strictEqual(locked.length, 2);
        assert.strictEqual(locked[0].id, id1);
        assert.strictEqual(locked[1].id, id2);
      } finally {
        await tracker.cleanup(ctxA.prisma);
      }
    });
  });

  // =========================================================================
  // E. Last Active Super Admin Protection (via frozen Stage 2.2 Use Cases)
  // =========================================================================
  describe('E. Last Active Super Admin Protection', () => {
    it('E1/E2/E4: should protect sole active Super Admin against revoke and replace-all even when inactive Super Admin exists', async () => {
      const tracker = new FixtureTracker();
      try {
        const activeSuperAdmin = await tracker.createTestUser(ctxA.prisma, {
          status: UserStatus.ACTIVE,
        });
        const suspendedSuperAdmin = await tracker.createTestUser(ctxA.prisma, {
          status: UserStatus.SUSPENDED,
        });
        const actor = await tracker.createTestUser(ctxA.prisma, {
          status: UserStatus.ACTIVE,
        });

        await ctxA.prisma.userRole.createMany({
          data: [
            { userId: activeSuperAdmin.id, roleId: superAdminRoleId },
            { userId: suspendedSuperAdmin.id, roleId: superAdminRoleId },
          ],
        });

        const actorCtx = {
          userId: actor.id,
          activeRoles: [Role.SUPER_ADMIN_SLUG],
          effectivePermissions: ['roles.assign'],
          ipAddress: '127.0.0.1',
          userAgent: 'integration-test',
        };

        // E1: Revoke sole active super-admin -> MUST throw LastSuperAdminProtectedException
        await assert.rejects(
          () =>
            ctxA.useCases.revokeUserRole.execute({
              actor: actorCtx,
              targetUserId: activeSuperAdmin.id,
              roleSlug: Role.SUPER_ADMIN_SLUG,
            }),
          (err: unknown) => err instanceof LastSuperAdminProtectedException,
        );

        // E2: Replace-all via AssignUserRolesUseCase removing super-admin -> MUST throw
        await assert.rejects(
          () =>
            ctxA.useCases.assignUserRoles.execute({
              actor: actorCtx,
              targetUserId: activeSuperAdmin.id,
              roleSlugs: ['recruiter'],
            }),
          (err: unknown) => err instanceof LastSuperAdminProtectedException,
        );

        // Verify DB still has super-admin on activeSuperAdmin
        const remaining = await ctxB.prisma.userRole.findUnique({
          where: {
            userId_roleId: {
              userId: activeSuperAdmin.id,
              roleId: superAdminRoleId,
            },
          },
        });
        assert.ok(remaining, 'Sole active Super Admin assignment must remain in DB');
      } finally {
        await tracker.cleanup(ctxA.prisma);
      }
    });

    it('E5/E6: should allow revoking Super Admin when another active Super Admin exists, and keep non-destructive assignment succeeding', async () => {
      const tracker = new FixtureTracker();
      try {
        const user1 = await tracker.createTestUser(ctxA.prisma, {
          status: UserStatus.ACTIVE,
        });
        const user2 = await tracker.createTestUser(ctxA.prisma, {
          status: UserStatus.ACTIVE,
        });

        await ctxA.prisma.userRole.createMany({
          data: [
            { userId: user1.id, roleId: superAdminRoleId },
            { userId: user2.id, roleId: superAdminRoleId },
          ],
        });

        const actorCtx = {
          userId: user2.id,
          activeRoles: [Role.SUPER_ADMIN_SLUG],
          effectivePermissions: ['roles.assign'],
        };

        // Non-destructive assignment keeping super-admin + adding recruiter succeeds
        const assigned = await ctxA.useCases.assignUserRoles.execute({
          actor: actorCtx,
          targetUserId: user1.id,
          roleSlugs: [Role.SUPER_ADMIN_SLUG, 'recruiter'],
        });
        assert.strictEqual(assigned.roles.length, 2);

        // Revoke super-admin from user1 succeeds because user2 is still active super-admin
        const afterRevoke = await ctxA.useCases.revokeUserRole.execute({
          actor: actorCtx,
          targetUserId: user1.id,
          roleSlug: Role.SUPER_ADMIN_SLUG,
        });
        assert.deepStrictEqual(
          afterRevoke.roles.map((r) => r.slug),
          ['recruiter'],
        );

        const user1SuperAdmin = await ctxB.prisma.userRole.findUnique({
          where: {
            userId_roleId: { userId: user1.id, roleId: superAdminRoleId },
          },
        });
        assert.strictEqual(user1SuperAdmin, null);
      } finally {
        await tracker.cleanup(ctxA.prisma);
      }
    });

    it('E3/E7: concurrent revocations of the last two active Super Admins across two connections must allow only ONE to succeed', async () => {
      const tracker = new FixtureTracker();
      try {
        const user1 = await tracker.createTestUser(ctxA.prisma, {
          status: UserStatus.ACTIVE,
        });
        const user2 = await tracker.createTestUser(ctxA.prisma, {
          status: UserStatus.ACTIVE,
        });
        const actor = await tracker.createTestUser(ctxA.prisma, {
          status: UserStatus.ACTIVE,
        });

        await ctxA.prisma.userRole.createMany({
          data: [
            { userId: user1.id, roleId: superAdminRoleId },
            { userId: user2.id, roleId: superAdminRoleId },
          ],
        });

        const actorCtx = {
          userId: actor.id,
          activeRoles: [Role.SUPER_ADMIN_SLUG],
          effectivePermissions: ['roles.assign'],
          ipAddress: '127.0.0.1',
          userAgent: 'concurrency-test',
        };

        const lockAcquired = createDeferred();
        const releaseFirstTx = createDeferred();

        const gatedUowA: IUnitOfWork = {
          execute: (work) => ctxA.unitOfWork.execute(work),
          acquireAdvisoryLock: async (key1, key2, tx) => {
            await ctxA.unitOfWork.acquireAdvisoryLock(key1, key2, tx);
            if (
              key1 === RBAC_LOCK_NAMESPACE &&
              key2 === SUPER_ADMIN_MEMBERSHIP_LOCK_KEY
            ) {
              lockAcquired.resolve();
              await releaseFirstTx.promise;
            }
          },
        };

        const gatedRevokeA = new RevokeUserRoleUseCase(
          gatedUowA,
          ctxA.userRepo,
          ctxA.roleRepo,
          ctxA.businessAuditRepo,
          ctxA.securityEventRepo,
        );

        const revokeAPromise = gatedRevokeA.execute({
          actor: actorCtx,
          targetUserId: user1.id,
          roleSlug: Role.SUPER_ADMIN_SLUG,
        });

        let revokeBPromise: Promise<unknown> | undefined;
        try {
          await withTimeout(
            lockAcquired.promise,
            4000,
            'ctxA acquire SUPER_ADMIN_MEMBERSHIP_LOCK_KEY',
          );

          revokeBPromise = ctxB.useCases.revokeUserRole.execute({
            actor: actorCtx,
            targetUserId: user2.id,
            roleSlug: Role.SUPER_ADMIN_SLUG,
          });

          const contentionObserved = await waitForAdvisoryLockContention(
            ctxA.prisma,
            RBAC_LOCK_NAMESPACE,
            SUPER_ADMIN_MEMBERSHIP_LOCK_KEY,
          );
          assert.strictEqual(
            contentionObserved,
            true,
            'Expected pg_locks to show ctxB waiting on SUPER_ADMIN_MEMBERSHIP_LOCK_KEY',
          );

          releaseFirstTx.resolve();
          const [res1, res2] = await withTimeout(
            Promise.allSettled([revokeAPromise, revokeBPromise]),
            8000,
            'concurrent last-super-admin revoke race',
          );

          assert.strictEqual(
            res1.status,
            'fulfilled',
            'First Super Admin revocation holding the advisory lock must succeed',
          );
          assert.strictEqual(
            res2.status,
            'rejected',
            'Second concurrent Super Admin revocation must be rejected after lock release',
          );
          assert.ok(
            res2.reason instanceof LastSuperAdminProtectedException,
            `Expected LastSuperAdminProtectedException, got ${String(res2.reason)}`,
          );

          const remainingSuperAdmins = await ctxA.prisma.userRole.count({
            where: {
              roleId: superAdminRoleId,
              userId: { in: [user1.id, user2.id] },
            },
          });
          assert.strictEqual(
            remainingSuperAdmins,
            1,
            'Database must retain exactly 1 active Super Admin after concurrent race',
          );
        } finally {
          releaseFirstTx.resolve();
          await Promise.allSettled([
            revokeAPromise,
            ...(revokeBPromise ? [revokeBPromise] : []),
          ]);
        }
      } finally {
        await tracker.cleanup(ctxA.prisma);
      }
    });
  });

  // =========================================================================
  // F. Atomicity Audit & Security Event
  // =========================================================================
  describe('F. Atomicity of Business Audit Log & Security Event Log', () => {
    it('F1/F2: role creation persists business audit log atomically, and failed role modification leaves zero audit logs', async () => {
      const tracker = new FixtureTracker();
      try {
        const actor = await tracker.createTestUser(ctxA.prisma);
        const perm = await tracker.createTestPermission(ctxA.prisma);
        const customSlug = `it-audit-role-${randomUUID().slice(0, 8)}`;

        const actorCtx = {
          userId: actor.id,
          activeRoles: [Role.SUPER_ADMIN_SLUG],
          effectivePermissions: ['roles.manage'],
          ipAddress: '127.0.0.1',
          userAgent: 'integration-test',
        };

        const created = await ctxA.useCases.createCustomRole.execute({
          actor: actorCtx,
          name: 'IT Audit Role',
          slug: customSlug,
          description: 'Audit atomicity test',
          permissionKeys: [perm.key],
        });
        tracker.trackRoleId(created.id);

        const createAudits = await ctxB.prisma.businessAuditLog.findMany({
          where: { resourceId: created.id },
        });
        assert.strictEqual(createAudits.length, 1);
        assert.strictEqual(createAudits[0].actorId, actor.id);
        assert.strictEqual(createAudits[0].action, 'ROLE_CREATED');

        // F2: Attempt to modify a system role -> throws SystemRoleModificationException, zero audit rows added
        await assert.rejects(
          () =>
            ctxA.useCases.updateCustomRole.execute({
              actor: actorCtx,
              roleId: superAdminRoleId,
              name: 'Tampered System Role',
              description: null,
            }),
          (err: unknown) => err instanceof SystemRoleModificationException,
        );

        const systemRoleAudits = await ctxB.prisma.businessAuditLog.count({
          where: { resourceId: superAdminRoleId, actorId: actor.id },
        });
        assert.strictEqual(systemRoleAudits, 0);
      } finally {
        await tracker.cleanup(ctxA.prisma);
      }
    });

    it('F3/F4/F5/F6: user role assign/revoke atomically write or rollback audit+security logs, and idempotent revoke writes zero duplicates', async () => {
      const tracker = new FixtureTracker();
      try {
        const actor = await tracker.createTestUser(ctxA.prisma);
        const target = await tracker.createTestUser(ctxA.prisma);
        const inactiveRole = await tracker.createTestRole(ctxA.prisma, {
          isActive: false,
        });

        // Seed actor as an active super-admin so target's super-admin can be granted & revoked
        await ctxA.prisma.userRole.create({
          data: { userId: actor.id, roleId: superAdminRoleId },
        });

        const actorCtx = {
          userId: actor.id,
          activeRoles: [Role.SUPER_ADMIN_SLUG],
          effectivePermissions: ['roles.assign'],
          ipAddress: '10.0.0.5',
          userAgent: 'audit-agent',
        };

        // F3: Successful privileged assign (grants super-admin + recruiter) -> writes audit + security event atomically
        await ctxA.useCases.assignUserRoles.execute({
          actor: actorCtx,
          targetUserId: target.id,
          roleSlugs: [Role.SUPER_ADMIN_SLUG, 'recruiter'],
        });

        assert.strictEqual(
          await ctxB.prisma.businessAuditLog.count({
            where: { resourceId: target.id, actorId: actor.id },
          }),
          1,
        );
        assert.strictEqual(
          await ctxB.prisma.securityEventLog.count({
            where: { userId: target.id, eventType: 'PRIVILEGE_ROLE_MODIFIED' },
          }),
          1,
        );

        // F4: Failed assign (inactive role) -> zero additional audit/security rows
        await assert.rejects(
          () =>
            ctxA.useCases.assignUserRoles.execute({
              actor: actorCtx,
              targetUserId: target.id,
              roleSlugs: [inactiveRole.slug],
            }),
          (err: unknown) => err instanceof InactiveRoleAssignmentException,
        );

        assert.strictEqual(
          await ctxB.prisma.businessAuditLog.count({
            where: { resourceId: target.id, actorId: actor.id },
          }),
          1,
        );
        assert.strictEqual(
          await ctxB.prisma.securityEventLog.count({
            where: { userId: target.id, eventType: 'PRIVILEGE_ROLE_MODIFIED' },
          }),
          1,
        );

        // F5: Successful privileged revoke (revokes super-admin) -> writes audit + security event atomically
        await ctxA.useCases.revokeUserRole.execute({
          actor: actorCtx,
          targetUserId: target.id,
          roleSlug: Role.SUPER_ADMIN_SLUG,
        });

        assert.strictEqual(
          await ctxB.prisma.businessAuditLog.count({
            where: { resourceId: target.id, actorId: actor.id },
          }),
          2,
        );
        assert.strictEqual(
          await ctxB.prisma.securityEventLog.count({
            where: { userId: target.id, eventType: 'PRIVILEGE_ROLE_MODIFIED' },
          }),
          2,
        );

        // F6: Idempotent revoke (role already absent) -> no duplicate logs
        await ctxA.useCases.revokeUserRole.execute({
          actor: actorCtx,
          targetUserId: target.id,
          roleSlug: Role.SUPER_ADMIN_SLUG,
        });

        assert.strictEqual(
          await ctxB.prisma.businessAuditLog.count({
            where: { resourceId: target.id, actorId: actor.id },
          }),
          2,
        );
        assert.strictEqual(
          await ctxB.prisma.securityEventLog.count({
            where: { userId: target.id, eventType: 'PRIVILEGE_ROLE_MODIFIED' },
          }),
          2,
        );
      } finally {
        await tracker.cleanup(ctxA.prisma);
      }
    });

    it('F7/F8: should store JSONB objects, JSON null, and SQL NULL accurately', async () => {
      const tracker = new FixtureTracker();
      try {
        const user = await tracker.createTestUser(ctxA.prisma);
        const resourceA = randomUUID();
        const resourceB = randomUUID();
        tracker.trackAuditResourceId(resourceA);
        tracker.trackAuditResourceId(resourceB);

        await ctxA.businessAuditRepo.append({
          actorId: user.id,
          action: 'IT_JSON_CHECK',
          resourceType: 'TEST',
          resourceId: resourceA,
          payloadBefore: null,
          payloadAfter: { nested: { ok: true, count: 2 }, tags: ['a', 'b'] },
        });

        await ctxA.businessAuditRepo.append({
          actorId: user.id,
          action: 'IT_SQL_NULL_CHECK',
          resourceType: 'TEST',
          resourceId: resourceB,
          payloadBefore: undefined,
          payloadAfter: undefined,
        });

        await ctxA.securityEventRepo.append({
          userId: user.id,
          eventType: 'IT_META_CHECK',
          severity: 'WARN',
          metadata: { source: 'test', attempt: 1 },
        });

        const rawRows = await ctxB.prisma.$queryRaw<
          Array<{
            resource_id: string;
            before_is_sql_null: boolean;
            before_type: string | null;
            payload_after: unknown;
          }>
        >`
          SELECT
            resource_id::text AS resource_id,
            (payload_before IS NULL) AS before_is_sql_null,
            jsonb_typeof(payload_before) AS before_type,
            payload_after
          FROM business_audit_logs
          WHERE resource_id IN (${resourceA}::uuid, ${resourceB}::uuid)
        `;

        const rowA = rawRows.find((r) => r.resource_id === resourceA);
        const rowB = rawRows.find((r) => r.resource_id === resourceB);
        assert.ok(rowA);
        assert.ok(rowB);
        assert.strictEqual(rowA.before_is_sql_null, false);
        assert.strictEqual(rowA.before_type, 'null');
        assert.deepStrictEqual(rowA.payload_after, {
          nested: { ok: true, count: 2 },
          tags: ['a', 'b'],
        });
        assert.strictEqual(rowB.before_is_sql_null, true);
        assert.strictEqual(rowB.before_type, null);
      } finally {
        await tracker.cleanup(ctxA.prisma);
      }
    });
  });

  // =========================================================================
  // G. Database Constraints
  // =========================================================================
  describe('G. Database Constraints', () => {
    it('G1-G6: should enforce FK, CHECK severity, UUID resource_id, and unique role slug constraints in PostgreSQL', async () => {
      const tracker = new FixtureTracker();
      try {
        const user = await tracker.createTestUser(ctxA.prisma);
        const missingUserId = randomUUID();
        const missingRoleId = randomUUID();
        const validResourceId = randomUUID();

        // G1: FK business_audit_logs.actor_id -> users.id
        await assert.rejects(
          () =>
            ctxA.businessAuditRepo.append({
              actorId: missingUserId,
              action: 'FK_TEST',
              resourceType: 'ROLE',
              resourceId: validResourceId,
            }),
          (err: unknown) =>
            err instanceof Prisma.PrismaClientKnownRequestError &&
            err.code === 'P2003',
        );

        // G2: FK security_event_logs.user_id -> users.id
        await assert.rejects(
          () =>
            ctxA.securityEventRepo.append({
              userId: missingUserId,
              eventType: 'FK_TEST',
              severity: 'INFO',
            }),
          (err: unknown) =>
            err instanceof Prisma.PrismaClientKnownRequestError &&
            err.code === 'P2003',
        );

        // G3: CHECK constraint on security_event_logs.severity
        await assert.rejects(
          () =>
            ctxA.securityEventRepo.append({
              userId: user.id,
              eventType: 'CHECK_TEST',
              severity: 'NOT_A_VALID_SEVERITY',
            }),
          (err: unknown) =>
            err instanceof Error &&
            err.message.includes('23514') &&
            err.message.includes('chk_security_event_logs_severity'),
        );

        // G4: UUID constraint on business_audit_logs.resource_id
        await assert.rejects(
          () =>
            ctxA.businessAuditRepo.append({
              actorId: user.id,
              action: 'UUID_TEST',
              resourceType: 'ROLE',
              resourceId: 'not-a-valid-uuid',
            }),
          (err: unknown) =>
            err instanceof Error &&
            /Error creating UUID|invalid input syntax for type uuid/i.test(
              err.message,
            ),
        );

        // G5: Unique role slug constraint -> mapped to DuplicateResourceException
        const dupSlug = `it-dup-${randomUUID().slice(0, 8)}`;
        const r1 = await tracker.createTestRole(ctxA.prisma, { slug: dupSlug });
        assert.ok(r1);
        const now = new Date();
        const r2Id = randomUUID();
        tracker.trackRoleId(r2Id);
        await assert.rejects(
          () =>
            ctxA.roleRepo.save(
              new Role({
                id: r2Id,
                name: 'Duplicate Slug Role',
                slug: dupSlug,
                description: null,
                isSystem: false,
                isActive: true,
                createdAt: now,
                updatedAt: now,
              }),
            ),
          (err: unknown) => err instanceof DuplicateResourceException,
        );

        // G6: FK constraint on user_roles
        await assert.rejects(
          () =>
            ctxA.prisma.userRole.create({
              data: { userId: user.id, roleId: missingRoleId },
            }),
          (err: unknown) =>
            err instanceof Prisma.PrismaClientKnownRequestError &&
            err.code === 'P2003',
        );
      } finally {
        await tracker.cleanup(ctxA.prisma);
      }
    });
  });
});
