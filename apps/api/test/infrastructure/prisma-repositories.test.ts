import { describe, it } from 'node:test';
import assert from 'node:assert';
import { Prisma } from '@prisma/client';

import {
  DuplicateResourceException,
  ITransactionContext,
} from '../../src/application/ports';
import { Role } from '../../src/modules/access-management/domain';
import {
  EmailAddress,
  User,
  USER_STATUS,
} from '../../src/modules/identity-access/domain';
import {
  InfrastructureTransientDatabaseException,
  InvalidTransactionContextException,
  PrismaService,
  PrismaTransactionContext,
} from '../../src/infrastructure/database';
import {
  PrismaBusinessAuditLogRepository,
  PrismaPermissionRepository,
  PrismaRoleRepository,
  PrismaSecurityEventLogRepository,
  PrismaUserRepository,
} from '../../src/infrastructure/repositories';

function makeForeignTx(): ITransactionContext {
  return { transactionId: 'foreign-tx' };
}

describe('Stage 3B.3 — Prisma Repository Adapters Unit Verification', () => {
  describe('PrismaUserRepository', () => {
    it('should map Prisma user record (including nullable fields) to Domain User and support optional/valid tx', async () => {
      const now = new Date('2026-11-19T10:00:00.000Z');
      let globalCalled = 0;
      let txCalled = 0;

      const globalPrisma = {
        user: {
          findUnique: async () => {
            globalCalled += 1;
            return {
              id: 'u-1',
              email: 'staff@example.com',
              username: null,
              name: 'Staff One',
              passwordHash: null,
              status: 'ACTIVE',
              emailVerifiedAt: null,
              passwordChangedAt: null,
              lastLoginAt: null,
              createdAt: now,
              updatedAt: now,
              deletedAt: null,
            };
          },
        },
      } as unknown as PrismaService;

      const txClient = {
        user: {
          findUnique: async () => {
            txCalled += 1;
            return null;
          },
        },
      } as unknown as Prisma.TransactionClient;

      const repo = new PrismaUserRepository(globalPrisma);
      const user = await repo.findById('u-1');
      assert.ok(user instanceof User);
      assert.strictEqual(user.email.getValue(), 'staff@example.com');
      assert.strictEqual(user.emailVerifiedAt, null);
      assert.strictEqual(user.lastLoginAt, null);
      assert.strictEqual(globalCalled, 1);

      const txCtx = new PrismaTransactionContext('tx-1', txClient);
      const txEmpty = await repo.findById('u-missing', txCtx);
      assert.strictEqual(txEmpty, null);
      assert.strictEqual(txCalled, 1);
      assert.strictEqual(globalCalled, 1);

      await assert.rejects(
        () => repo.findById('u-1', makeForeignTx()),
        (err: unknown) => err instanceof InvalidTransactionContextException,
      );
    });

    it('should execute findByIdForUpdate on txClient with parameterized FOR UPDATE SQL (never global client)', async () => {
      const now = new Date('2026-11-19T10:00:00.000Z');
      let globalRawCalled = false;
      let capturedSql: Prisma.Sql | null = null;

      const globalPrisma = {
        $queryRaw: async () => {
          globalRawCalled = true;
          return [];
        },
      } as unknown as PrismaService;

      const txClient = {
        $queryRaw: async (sql: Prisma.Sql) => {
          capturedSql = sql;
          return [
            {
              id: '00000000-0000-4000-8000-000000000001',
              email: 'locked@example.com',
              username: 'locked',
              name: 'Locked User',
              passwordHash: 'hash',
              status: 'ACTIVE',
              emailVerifiedAt: now,
              passwordChangedAt: now,
              lastLoginAt: now,
              createdAt: now,
              updatedAt: now,
              deletedAt: null,
            },
          ];
        },
      } as unknown as Prisma.TransactionClient;

      const repo = new PrismaUserRepository(globalPrisma);
      const txCtx = new PrismaTransactionContext('tx-1', txClient);

      const user = await repo.findByIdForUpdate(
        '00000000-0000-4000-8000-000000000001',
        txCtx,
      );
      assert.ok(user);
      assert.strictEqual(user.email.getValue(), 'locked@example.com');
      assert.strictEqual(globalRawCalled, false);
      assert.ok(capturedSql);
      const sqlText = (capturedSql as Prisma.Sql).strings.join('?');
      assert.strictEqual(sqlText.includes('FOR UPDATE'), true);
      assert.deepStrictEqual((capturedSql as Prisma.Sql).values, [
        '00000000-0000-4000-8000-000000000001',
      ]);

      await assert.rejects(
        () => repo.findByIdForUpdate('u-1', makeForeignTx()),
        (err: unknown) => err instanceof InvalidTransactionContextException,
      );
    });

    it('should normalize email on findByEmail and support save & findPaginated', async () => {
      const now = new Date('2026-11-19T10:00:00.000Z');
      let queriedEmail: string | undefined;
      let upsertedId: string | undefined;

      const globalPrisma = {
        user: {
          findUnique: async (args: { where: { email: string } }) => {
            queriedEmail = args.where.email;
            return null;
          },
          upsert: async (args: { where: { id: string } }) => {
            upsertedId = args.where.id;
            return {};
          },
          findMany: async () => [],
          count: async () => 0,
        },
      } as unknown as PrismaService;

      const repo = new PrismaUserRepository(globalPrisma);
      assert.strictEqual(await repo.findByEmail('  ADMIN@EXAMPLE.COM '), null);
      assert.strictEqual(queriedEmail, 'admin@example.com');

      const u = new User({
        id: 'u-save-1',
        email: EmailAddress.create('save@example.com'),
        name: 'Saved User',
        status: USER_STATUS.ACTIVE,
        createdAt: now,
        updatedAt: now,
      });
      await repo.save(u);
      assert.strictEqual(upsertedId, 'u-save-1');

      const page = await repo.findPaginated({ skip: 0, take: 10, search: 'x' });
      assert.deepStrictEqual(page, { items: [], totalCount: 0 });
    });
  });

  describe('PrismaRoleRepository', () => {
    it('should execute findByIdForUpdate, findBySlugForShare, and findBySlugsForShare (ORDER BY id ASC FOR SHARE) on txClient', async () => {
      const now = new Date('2026-11-19T10:00:00.000Z');
      const queries: Array<{ sql: string; values: unknown[] }> = [];
      let globalRawCalled = false;

      const globalPrisma = {
        $queryRaw: async () => {
          globalRawCalled = true;
          return [];
        },
      } as unknown as PrismaService;

      const txClient = {
        $queryRaw: async (sql: Prisma.Sql) => {
          queries.push({
            sql: sql.strings.join('?'),
            values: [...sql.values],
          });
          return [
            {
              id: '00000000-0000-4000-8000-000000000001',
              name: 'Interviewer',
              slug: 'interviewer',
              description: null,
              isSystem: true,
              isActive: true,
              createdAt: now,
              updatedAt: now,
            },
            {
              id: '00000000-0000-4000-8000-000000000002',
              name: 'Recruiter',
              slug: 'recruiter',
              description: 'Recruits',
              isSystem: true,
              isActive: true,
              createdAt: now,
              updatedAt: now,
            },
          ];
        },
      } as unknown as Prisma.TransactionClient;

      const repo = new PrismaRoleRepository(globalPrisma);
      const txCtx = new PrismaTransactionContext('tx-role', txClient);

      const r1 = await repo.findByIdForUpdate(
        '00000000-0000-4000-8000-000000000001',
        txCtx,
      );
      assert.ok(r1 instanceof Role);
      assert.strictEqual(r1.description, null);

      const r2 = await repo.findBySlugForShare('  RECRUITER ', txCtx);
      assert.ok(r2);

      const list = await repo.findBySlugsForShare(
        ['RECRUITER', 'interviewer', 'recruiter'],
        txCtx,
      );
      assert.strictEqual(list.length, 2);

      // Empty slugs returns [] without querying DB
      assert.deepStrictEqual(await repo.findBySlugsForShare([], txCtx), []);

      assert.strictEqual(globalRawCalled, false);
      assert.strictEqual(queries.length, 3);
      assert.strictEqual(queries[0].sql.includes('FOR UPDATE'), true);
      assert.strictEqual(queries[1].sql.includes('FOR SHARE'), true);
      assert.deepStrictEqual(queries[1].values, ['recruiter']);
      assert.strictEqual(queries[2].sql.includes('ORDER BY id ASC'), true);
      assert.strictEqual(queries[2].sql.includes('FOR SHARE'), true);
      assert.deepStrictEqual(queries[2].values, ['recruiter', 'interviewer']);

      await assert.rejects(
        () => repo.findByIdForUpdate('id-1', makeForeignTx()),
        (err: unknown) => err instanceof InvalidTransactionContextException,
      );
    });

    it('should apply excludeSlugs consistently to both findMany and count in findPaginated', async () => {
      let capturedFindWhere: Record<string, unknown> | undefined;
      let capturedCountWhere: Record<string, unknown> | undefined;

      const globalPrisma = {
        role: {
          findMany: async (args: { where: Record<string, unknown> }) => {
            capturedFindWhere = args.where;
            return [];
          },
          count: async (args: { where: Record<string, unknown> }) => {
            capturedCountWhere = args.where;
            return 0;
          },
        },
      } as unknown as PrismaService;

      const repo = new PrismaRoleRepository(globalPrisma);
      const res = await repo.findPaginated({
        skip: 0,
        take: 20,
        includeInactive: false,
        isSystem: true,
        excludeSlugs: ['SUPER-ADMIN'],
        search: 'rec',
      });

      assert.deepStrictEqual(res, { items: [], totalCount: 0 });
      assert.deepStrictEqual(capturedFindWhere, capturedCountWhere);
      assert.deepStrictEqual(capturedFindWhere?.slug, {
        notIn: ['super-admin'],
      });
    });

    it('should map P2002 on roles_slug_key/slug to DuplicateResourceException and preserve unrelated P2002 errors', async () => {
      const now = new Date('2026-11-19T10:00:00.000Z');
      let nextTarget: unknown = ['slug'];

      const globalPrisma = {
        role: {
          upsert: async () => {
            throw new Prisma.PrismaClientKnownRequestError('Unique violation', {
              code: 'P2002',
              clientVersion: '6.19.3',
              meta: { target: nextTarget },
            });
          },
        },
      } as unknown as PrismaService;

      const repo = new PrismaRoleRepository(globalPrisma);
      const role = new Role({
        id: 'r-1',
        name: 'Custom',
        slug: 'custom-slug',
        isSystem: false,
        isActive: true,
        createdAt: now,
        updatedAt: now,
      });

      await assert.rejects(
        () => repo.save(role),
        (err: unknown) =>
          err instanceof DuplicateResourceException &&
          err.code === 'DUPLICATE_ROLE_SLUG',
      );

      // Unrelated P2002 must NOT be mapped to DUPLICATE_ROLE_SLUG
      nextTarget = ['other_column'];
      await assert.rejects(
        () => repo.save(role),
        (err: unknown) =>
          err instanceof Prisma.PrismaClientKnownRequestError &&
          !(err instanceof DuplicateResourceException),
      );
    });

    it('should support revokeUserRole idempotency, countUsersByRoleId, countActiveUsersByRoleSlug, and syncRolePermissions on txClient', async () => {
      let revokeCount = 1;
      let activeUserCountWhere: Record<string, unknown> | undefined;
      let deletedRoleIdForPerms: string | undefined;
      let createdPermCount = 0;

      const txClient = {
        userRole: {
          deleteMany: async () => ({ count: revokeCount }),
          count: async (args: { where: Record<string, unknown> }) => {
            activeUserCountWhere = args.where;
            return 2;
          },
        },
        rolePermission: {
          deleteMany: async (args: { where: { roleId: string } }) => {
            deletedRoleIdForPerms = args.where.roleId;
            return { count: 1 };
          },
          createMany: async (args: { data: unknown[] }) => {
            createdPermCount = args.data.length;
            return { count: args.data.length };
          },
        },
      } as unknown as Prisma.TransactionClient;

      const repo = new PrismaRoleRepository({} as PrismaService);
      const txCtx = new PrismaTransactionContext('tx-ops', txClient);

      assert.strictEqual(await repo.revokeUserRole('u-1', 'r-1', txCtx), true);
      revokeCount = 0;
      assert.strictEqual(await repo.revokeUserRole('u-1', 'r-1', txCtx), false);

      assert.strictEqual(
        await repo.countActiveUsersByRoleSlug(' SUPER-ADMIN ', txCtx),
        2,
      );
      assert.deepStrictEqual(activeUserCountWhere, {
        role: { slug: 'super-admin', isActive: true },
        user: { status: 'ACTIVE', deletedAt: null },
      });

      await repo.syncRolePermissions('r-1', ['p-1', 'p-2', 'p-1'], txCtx);
      assert.strictEqual(deletedRoleIdForPerms, 'r-1');
      assert.strictEqual(createdPermCount, 2);
    });
  });

  describe('PrismaPermissionRepository', () => {
    it('should normalize findByKeys, load findByRoleIds on txClient, and handle empty arrays', async () => {
      const now = new Date('2026-11-19T10:00:00.000Z');
      let capturedKeys: string[] | undefined;
      let capturedRoleIds: string[] | undefined;

      const txClient = {
        permission: {
          findMany: async (args: {
            where: {
              key?: { in: string[] };
              rolePermissions?: { some: { roleId: { in: string[] } } };
            };
          }) => {
            if (args.where.key) {
              capturedKeys = args.where.key.in;
            }
            if (args.where.rolePermissions) {
              capturedRoleIds = args.where.rolePermissions.some.roleId.in;
            }
            return [
              {
                id: 'p-1',
                resource: 'roles',
                action: 'read',
                key: 'roles.read',
                description: null,
                createdAt: now,
                updatedAt: now,
              },
            ];
          },
        },
      } as unknown as Prisma.TransactionClient;

      const repo = new PrismaPermissionRepository({} as PrismaService);
      const txCtx = new PrismaTransactionContext('tx-perm', txClient);

      assert.deepStrictEqual(await repo.findByKeys([], txCtx), []);
      assert.deepStrictEqual(await repo.findByRoleIds([], txCtx), []);

      const byKeys = await repo.findByKeys([' ROLES.READ ', 'roles.read'], txCtx);
      assert.strictEqual(byKeys.length, 1);
      assert.strictEqual(byKeys[0].key, 'roles.read');
      assert.deepStrictEqual(capturedKeys, ['roles.read']);

      const byRoleIds = await repo.findByRoleIds(['r-1', 'r-1'], txCtx);
      assert.strictEqual(byRoleIds.length, 1);
      assert.deepStrictEqual(capturedRoleIds, ['r-1']);

      await assert.rejects(
        () => repo.findByKeys(['roles.read'], makeForeignTx()),
        (err: unknown) => err instanceof InvalidTransactionContextException,
      );
    });
  });

  describe('PrismaBusinessAuditLogRepository & PrismaSecurityEventLogRepository (Append-Only)', () => {
    it('should persist audit and security events using txClient, preserve nullable payloads, reject foreign tx, and have no update/delete methods', async () => {
      let auditCreatedOnTx = false;
      let secCreatedOnTx = false;
      let capturedAuditData: Record<string, unknown> | undefined;

      const globalPrisma = {
        businessAuditLog: {
          create: async () => {
            throw new Error('Should not use global client when tx is passed');
          },
        },
        securityEventLog: {
          create: async () => {
            throw new Error('Should not use global client when tx is passed');
          },
        },
      } as unknown as PrismaService;

      const txClient = {
        businessAuditLog: {
          create: async (args: { data: Record<string, unknown> }) => {
            auditCreatedOnTx = true;
            capturedAuditData = args.data;
            return {};
          },
        },
        securityEventLog: {
          create: async () => {
            secCreatedOnTx = true;
            return {};
          },
        },
      } as unknown as Prisma.TransactionClient;

      const auditRepo = new PrismaBusinessAuditLogRepository(globalPrisma);
      const secRepo = new PrismaSecurityEventLogRepository(globalPrisma);
      const txCtx = new PrismaTransactionContext('tx-log', txClient);

      // Append-only contract verification: no update/delete methods exposed
      assert.strictEqual('update' in auditRepo, false);
      assert.strictEqual('delete' in auditRepo, false);
      assert.strictEqual('update' in secRepo, false);
      assert.strictEqual('delete' in secRepo, false);

      await auditRepo.append(
        {
          actorId: null,
          action: 'ROLE_CREATED',
          resourceType: 'Role',
          resourceId: 'r-1',
          payloadBefore: null,
          payloadAfter: { slug: 'custom' },
        },
        txCtx,
      );
      assert.strictEqual(auditCreatedOnTx, true);
      assert.strictEqual(capturedAuditData?.payloadBefore, Prisma.JsonNull);

      await secRepo.append(
        {
          userId: 'u-1',
          eventType: 'PRIVILEGE_ROLE_MODIFIED',
          severity: 'WARN',
          metadata: { roleSlug: 'super-admin' },
        },
        txCtx,
      );
      assert.strictEqual(secCreatedOnTx, true);

      await assert.rejects(
        () =>
          auditRepo.append(
            {
              actorId: 'a-1',
              action: 'ROLE_DELETED',
              resourceType: 'Role',
              resourceId: 'r-1',
            },
            makeForeignTx(),
          ),
        (err: unknown) => err instanceof InvalidTransactionContextException,
      );

      // Verify DB error mapping propagates (e.g. P2034 -> InfrastructureTransientDatabaseException)
      const failingPrisma = {
        securityEventLog: {
          create: async () => {
            throw new Prisma.PrismaClientKnownRequestError('Deadlock', {
              code: 'P2034',
              clientVersion: '6.19.3',
            });
          },
        },
      } as unknown as PrismaService;
      const failingSecRepo = new PrismaSecurityEventLogRepository(failingPrisma);
      await assert.rejects(
        () =>
          failingSecRepo.append({
            userId: 'u-1',
            eventType: 'PRIVILEGE_ROLE_MODIFIED',
            severity: 'WARN',
          }),
        (err: unknown) => err instanceof InfrastructureTransientDatabaseException,
      );
    });
  });
});
