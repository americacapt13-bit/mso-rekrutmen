import { describe, it } from 'node:test';
import assert from 'node:assert';
import { Prisma } from '@prisma/client';

import {
  EntityNotFoundException,
  ITransactionContext,
} from '../../src/application/ports';
import {
  RBAC_LOCK_NAMESPACE,
  SUPER_ADMIN_MEMBERSHIP_LOCK_KEY,
} from '../../src/modules/access-management/application';
import { SystemRoleModificationException } from '../../src/modules/access-management/domain';
import {
  InfrastructureLockNotAvailableException,
  InfrastructureTransientDatabaseException,
  InvalidTransactionContextException,
  mapPrismaDatabaseError,
  PRISMA_TX_MAX_WAIT_MS,
  PRISMA_TX_TIMEOUT_MS,
  PrismaService,
  PrismaTransactionContext,
  PrismaUnitOfWork,
  resolvePrismaClient,
} from '../../src/infrastructure/database';

describe('Stage 3B.2 — Prisma Transaction Foundation (Unit & PostgreSQL Verification)', () => {
  it('should wrap Prisma.TransactionClient in PrismaTransactionContext and resolve without silent fallback', () => {
    const fakePrisma = { kind: 'global-prisma' } as unknown as PrismaService;
    const fakeTxClient = {
      kind: 'tx-client',
    } as unknown as Prisma.TransactionClient;

    const txCtx = new PrismaTransactionContext('tx-uuid-1', fakeTxClient);
    assert.strictEqual(txCtx.transactionId, 'tx-uuid-1');
    assert.strictEqual(txCtx.client, fakeTxClient);

    // Without tx -> global PrismaService
    assert.strictEqual(resolvePrismaClient(fakePrisma), fakePrisma);
    // With valid PrismaTransactionContext -> tx.client
    assert.strictEqual(resolvePrismaClient(fakePrisma, txCtx), fakeTxClient);

    // With foreign/invalid ITransactionContext -> MUST throw, never fall back to global PrismaService
    const foreignTx: ITransactionContext = { transactionId: 'foreign-tx' };
    assert.throws(
      () => resolvePrismaClient(fakePrisma, foreignTx),
      (err: unknown) => err instanceof InvalidTransactionContextException,
    );
  });

  it('should configure PrismaUnitOfWork.execute() with maxWait 5000ms and timeout 10000ms and propagate one context', async () => {
    let capturedOptions: { maxWait?: number; timeout?: number } | undefined;
    const fakeTxClient = {
      $queryRaw: async () => [{ pg_advisory_xact_lock: '' }],
    } as unknown as Prisma.TransactionClient;

    const fakePrisma = {
      $transaction: async <T>(
        fn: (tx: Prisma.TransactionClient) => Promise<T>,
        options?: { maxWait?: number; timeout?: number },
      ): Promise<T> => {
        capturedOptions = options;
        return fn(fakeTxClient);
      },
    } as unknown as PrismaService;

    const uow = new PrismaUnitOfWork(fakePrisma);
    let capturedCtx: ITransactionContext | null = null;

    const output = await uow.execute(async (tx) => {
      capturedCtx = tx;
      assert.strictEqual(tx instanceof PrismaTransactionContext, true);
      assert.strictEqual(
        resolvePrismaClient(fakePrisma, tx),
        fakeTxClient,
      );
      return 'ok';
    });

    assert.strictEqual(output, 'ok');
    assert.ok(capturedCtx);
    assert.strictEqual(PRISMA_TX_MAX_WAIT_MS, 5000);
    assert.strictEqual(PRISMA_TX_TIMEOUT_MS, 10000);
    assert.deepStrictEqual(capturedOptions, {
      maxWait: 5000,
      timeout: 10000,
    });
  });

  it('should execute acquireAdvisoryLock via active tx.client.$queryRaw with parameterized SQL (never global client or $executeRaw)', async () => {
    let globalQueryCalled = false;
    let txExecuteRawCalled = false;
    let capturedSql: Prisma.Sql | null = null;

    const fakeTxClient = {
      $queryRaw: async (sql: Prisma.Sql) => {
        capturedSql = sql;
        return [{ pg_advisory_xact_lock: '' }];
      },
      $executeRaw: async () => {
        txExecuteRawCalled = true;
        return 0;
      },
    } as unknown as Prisma.TransactionClient;

    const fakePrisma = {
      $queryRaw: async () => {
        globalQueryCalled = true;
        return [];
      },
      $transaction: async <T>(
        fn: (tx: Prisma.TransactionClient) => Promise<T>,
      ): Promise<T> => fn(fakeTxClient),
    } as unknown as PrismaService;

    const uow = new PrismaUnitOfWork(fakePrisma);

    await uow.execute(async (tx) => {
      await uow.acquireAdvisoryLock(
        RBAC_LOCK_NAMESPACE,
        SUPER_ADMIN_MEMBERSHIP_LOCK_KEY,
        tx,
      );
    });

    assert.strictEqual(globalQueryCalled, false);
    assert.strictEqual(txExecuteRawCalled, false);
    assert.ok(capturedSql);
    const sqlObj = capturedSql as Prisma.Sql;
    assert.strictEqual(
      sqlObj.strings.join('?').includes('pg_advisory_xact_lock'),
      true,
    );
    assert.deepStrictEqual(sqlObj.values, [
      RBAC_LOCK_NAMESPACE,
      SUPER_ADMIN_MEMBERSHIP_LOCK_KEY,
    ]);

    // Foreign tx context must be rejected
    await assert.rejects(
      () =>
        uow.acquireAdvisoryLock(
          RBAC_LOCK_NAMESPACE,
          SUPER_ADMIN_MEMBERSHIP_LOCK_KEY,
          { transactionId: 'foreign' },
        ),
      (err: unknown) => err instanceof InvalidTransactionContextException,
    );
  });

  it('should distinguish Prisma P2034, PostgreSQL 40P01, and PostgreSQL 55P03 without retrying and preserve Domain/Application exceptions', async () => {
    // 1. Prisma P2034 -> InfrastructureTransientDatabaseException with sourceCode 'P2034' and sqlState null
    const p2034 = new Prisma.PrismaClientKnownRequestError('Write conflict', {
      code: 'P2034',
      clientVersion: '6.19.3',
    });
    const mappedP2034 = mapPrismaDatabaseError(p2034);
    assert.strictEqual(
      mappedP2034 instanceof InfrastructureTransientDatabaseException,
      true,
    );
    assert.strictEqual(
      (mappedP2034 as InfrastructureTransientDatabaseException).sqlState,
      null,
    );
    assert.strictEqual(
      (mappedP2034 as InfrastructureTransientDatabaseException).sourceCode,
      'P2034',
    );
    assert.strictEqual(
      (mappedP2034 as InfrastructureTransientDatabaseException).cause,
      p2034,
    );

    // 2. PostgreSQL 40P01 -> InfrastructureTransientDatabaseException with sqlState '40P01' and sourceCode '40P01'
    const pg40p01 = new Prisma.PrismaClientKnownRequestError('Deadlock', {
      code: 'P2010',
      clientVersion: '6.19.3',
      meta: { code: '40P01' },
    });
    const mapped40p01 = mapPrismaDatabaseError(pg40p01);
    assert.strictEqual(
      mapped40p01 instanceof InfrastructureTransientDatabaseException,
      true,
    );
    assert.strictEqual(
      (mapped40p01 as InfrastructureTransientDatabaseException).sqlState,
      '40P01',
    );
    assert.strictEqual(
      (mapped40p01 as InfrastructureTransientDatabaseException).sourceCode,
      '40P01',
    );
    assert.strictEqual(
      (mapped40p01 as InfrastructureTransientDatabaseException).cause,
      pg40p01,
    );

    // 3. PostgreSQL 55P03 -> InfrastructureLockNotAvailableException
    const p2010Lock = new Prisma.PrismaClientKnownRequestError(
      'Lock not available',
      {
        code: 'P2010',
        clientVersion: '6.19.3',
        meta: { code: '55P03' },
      },
    );
    const mapped55p03 = mapPrismaDatabaseError(p2010Lock);
    assert.strictEqual(
      mapped55p03 instanceof InfrastructureLockNotAvailableException,
      true,
    );
    assert.strictEqual(
      (mapped55p03 as InfrastructureLockNotAvailableException).sqlState,
      '55P03',
    );
    assert.strictEqual(
      (mapped55p03 as InfrastructureLockNotAvailableException).cause,
      p2010Lock,
    );

    // 4. Domain & Application exceptions must NOT be converted
    const domainErr = new SystemRoleModificationException('super-admin', 'edited');
    const appErr = new EntityNotFoundException('Role', 'r-1');
    assert.strictEqual(mapPrismaDatabaseError(domainErr), domainErr);
    assert.strictEqual(mapPrismaDatabaseError(appErr), appErr);

    // 5. Verify NO automatic retry on PrismaUnitOfWork.execute()
    let transactionAttempts = 0;
    const fakePrismaDeadlock = {
      $transaction: async () => {
        transactionAttempts += 1;
        throw p2034;
      },
    } as unknown as PrismaService;

    const uow = new PrismaUnitOfWork(fakePrismaDeadlock);
    await assert.rejects(
      () => uow.execute(async () => 'never'),
      (err: unknown) => err instanceof InfrastructureTransientDatabaseException,
    );
    assert.strictEqual(transactionAttempts, 1);
  });

  it('should validate signed 32-bit integer range for acquireAdvisoryLock before executing SQL', async () => {
    let queryCallCount = 0;
    const fakeTxClient = {
      $queryRaw: async () => {
        queryCallCount += 1;
        return [{ lock_acquired: '' }];
      },
    } as unknown as Prisma.TransactionClient;

    const fakePrisma = {
      $transaction: async <T>(
        fn: (tx: Prisma.TransactionClient) => Promise<T>,
      ): Promise<T> => fn(fakeTxClient),
    } as unknown as PrismaService;

    const uow = new PrismaUnitOfWork(fakePrisma);

    await uow.execute(async (tx) => {
      // Valid boundary values: INT32_MIN (-2147483648) and INT32_MAX (2147483647)
      await uow.acquireAdvisoryLock(-2147483648, 2147483647, tx);
      assert.strictEqual(queryCallCount, 1);

      const invalidKeys: Array<[number, number]> = [
        [-2147483649, 1], // below minimum
        [1, 2147483648], // above maximum
        [1.5, 1], // fractional
        [NaN, 1], // NaN
        [Infinity, 1], // +Infinity
        [1, -Infinity], // -Infinity
      ];

      for (const [k1, k2] of invalidKeys) {
        await assert.rejects(
          () => uow.acquireAdvisoryLock(k1, k2, tx),
          (err: unknown) => err instanceof InvalidTransactionContextException,
        );
      }

      // No database query must have been executed for any invalid key
      assert.strictEqual(queryCallCount, 1);
    });
  });

  it('should execute interactive transaction, pg_advisory_xact_lock, and rollback cleanly against local PostgreSQL', async () => {
    const prisma = new PrismaService();
    await prisma.$connect();
    const uow = new PrismaUnitOfWork(prisma);
    const testSlug = `stage3b2-tx-test-${Date.now()}`;

    try {
      // 1. Advisory lock + shared PostgreSQL txid_current() inside one transaction
      const txIds = await uow.execute(async (tx) => {
        await uow.acquireAdvisoryLock(
          RBAC_LOCK_NAMESPACE,
          SUPER_ADMIN_MEMBERSHIP_LOCK_KEY,
          tx,
        );
        const client = resolvePrismaClient(prisma, tx);
        const r1 = await client.$queryRaw<Array<{ txid: string }>>`
          SELECT txid_current()::text AS txid
        `;
        const r2 = await client.$queryRaw<Array<{ txid: string }>>`
          SELECT txid_current()::text AS txid
        `;
        return [r1[0].txid, r2[0].txid];
      });
      assert.strictEqual(txIds[0], txIds[1]);

      // 2. Rollback verification: insert role inside tx then throw -> must not exist after rollback
      await assert.rejects(
        () =>
          uow.execute(async (tx) => {
            const client = resolvePrismaClient(prisma, tx);
            await client.role.create({
              data: {
                name: 'Stage 3B.2 Rollback Test',
                slug: testSlug,
                isSystem: false,
                isActive: true,
              },
            });
            throw new EntityNotFoundException('SimulatedRollback', testSlug);
          }),
        (err: unknown) => err instanceof EntityNotFoundException,
      );

      const persistedAfterRollback = await prisma.role.findUnique({
        where: { slug: testSlug },
      });
      assert.strictEqual(persistedAfterRollback, null);
    } finally {
      await prisma.role.deleteMany({ where: { slug: testSlug } });
      await prisma.$disconnect();
    }
  });
});
