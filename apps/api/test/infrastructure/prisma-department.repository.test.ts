import 'reflect-metadata';
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert';
import { generateKeyPairSync, randomUUID } from 'node:crypto';
import { Test } from '@nestjs/testing';
import { AppModule } from '../../src/app.module';
import {
  DepartmentRecord,
  DuplicateResourceException,
  IDepartmentRepository,
  IUnitOfWork,
} from '../../src/application/ports';
import { PrismaService } from '../../src/infrastructure/database';
import {
  DEPARTMENT_REPOSITORY_PORT,
  UNIT_OF_WORK_PORT,
} from '../../src/infrastructure/di/port.tokens';
import { PrismaDepartmentRepository } from '../../src/infrastructure/repositories';
import {
  createDeferred,
  verifyTargetDatabase,
  withTimeout,
} from '../integration/postgres-test-harness';

async function waitForRowLockContention(
  prisma: PrismaService,
  maxAttempts = 40,
  intervalMs = 20,
): Promise<boolean> {
  for (let i = 0; i < maxAttempts; i++) {
    const rows = await prisma.$queryRaw<Array<{ cnt: bigint }>>`
      SELECT COUNT(*) AS cnt
      FROM pg_stat_activity
      WHERE datname = current_database()
        AND wait_event_type = 'Lock'
        AND wait_event IN ('transactionid', 'tuple')
    `;
    if (Number(rows[0]?.cnt ?? 0) > 0) {
      return true;
    }
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  return false;
}

describe('Stage 4A.4 — PrismaDepartmentRepository PostgreSQL Integration & Concurrency Tests', () => {
  const runId = `IT4A4_${randomUUID().replace(/-/g, '').slice(0, 6).toUpperCase()}`;
  const ownedDeptIds = new Set<string>();

  const envKeys = [
    'NODE_ENV',
    'JWT_PRIVATE_KEY',
    'JWT_PUBLIC_KEY',
    'JWT_KEY_ID',
    'JWT_ISSUER',
    'JWT_AUDIENCE',
    'CORS_ORIGIN',
  ] as const;
  const prevEnv: Record<string, string | undefined> = {};

  let prisma: PrismaService;
  let uow: IUnitOfWork;
  let repo: IDepartmentRepository;
  let closeModule: () => Promise<void>;

  function makeDept(overrides: Partial<DepartmentRecord> = {}): DepartmentRecord {
    const id = overrides.id ?? randomUUID();
    const now = new Date();
    ownedDeptIds.add(id);
    return {
      id,
      name: overrides.name ?? `Dept ${runId} ${id.slice(0, 4)}`,
      code: overrides.code ?? `${runId.slice(0, 10)}_${id.slice(0, 4).toUpperCase()}`,
      description: overrides.description ?? null,
      isActive: overrides.isActive ?? true,
      createdAt: overrides.createdAt ?? now,
      updatedAt: overrides.updatedAt ?? now,
    };
  }

  before(async () => {
    for (const k of envKeys) {
      prevEnv[k] = process.env[k];
    }
    const pair = generateKeyPairSync('rsa', {
      modulusLength: 2048,
      publicKeyEncoding: { type: 'spki', format: 'pem' },
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    });
    process.env.NODE_ENV = 'test';
    process.env.JWT_PRIVATE_KEY = pair.privateKey;
    process.env.JWT_PUBLIC_KEY = pair.publicKey;
    process.env.JWT_KEY_ID = `kid-${runId}`;
    process.env.JWT_ISSUER = 'rms-api';
    process.env.JWT_AUDIENCE = 'rms-web';
    process.env.CORS_ORIGIN = 'http://localhost:3000';

    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    prisma = moduleRef.get(PrismaService);
    uow = moduleRef.get<IUnitOfWork>(UNIT_OF_WORK_PORT);
    repo = moduleRef.get<IDepartmentRepository>(DEPARTMENT_REPOSITORY_PORT);
    closeModule = async () => {
      await moduleRef.close();
    };

    // Strict target database verification BEFORE touching any data
    await verifyTargetDatabase(prisma);
    assert.strictEqual(repo instanceof PrismaDepartmentRepository, true);
  });

  after(async () => {
    try {
      const ids = Array.from(ownedDeptIds);
      if (ids.length > 0 && prisma) {
        await prisma.department.deleteMany({
          where: { id: { in: ids } },
        });
      }
    } finally {
      if (closeModule) {
        await closeModule();
      }
      for (const k of envKeys) {
        if (prevEnv[k] === undefined) {
          delete process.env[k];
        } else {
          process.env[k] = prevEnv[k];
        }
      }
    }
  });

  it('supports CRUD, code normalization, P2002 DUPLICATE_DEPARTMENT_CODE mapping, search, pagination, deterministic ordering, includeInactive, and tx rollback', async () => {
    const idPair = [randomUUID(), randomUUID()].sort();
    const [lowId, highId] = idPair;
    assert.ok(lowId && highId && lowId < highId);

    const dAlpha = makeDept({
      id: highId,
      name: `${runId} Alpha Dept`,
      code: `${runId}_A1`,
      description: 'First',
    });
    const dAlphaTie = makeDept({
      id: lowId,
      name: `${runId} Alpha Dept`,
      code: `${runId}_A2`,
      description: 'Tie break lower id',
    });
    const dInactive = makeDept({
      name: `${runId} Beta Inactive`,
      code: `${runId}_B1`,
      isActive: false,
    });

    await repo.save(dAlpha);
    await repo.save(dAlphaTie);
    await repo.save(dInactive);

    // findById & findByCode (normalized)
    const foundById = await repo.findById(dAlpha.id);
    assert.strictEqual(foundById?.code, dAlpha.code);
    const foundByCode = await repo.findByCode(`  ${dAlpha.code.toLowerCase()}  `);
    assert.strictEqual(foundByCode?.id, dAlpha.id);

    // P2002 unique code violation -> DuplicateResourceException('DUPLICATE_DEPARTMENT_CODE')
    const dupDept = makeDept({
      name: `${runId} Duplicate`,
      code: dAlpha.code,
    });
    await assert.rejects(
      () => repo.save(dupDept),
      (err: unknown) =>
        err instanceof DuplicateResourceException &&
        err.code === 'DUPLICATE_DEPARTMENT_CODE',
    );

    // Update via save
    await repo.save({ ...dAlpha, description: 'Updated desc' });
    assert.strictEqual(
      (await repo.findById(dAlpha.id))?.description,
      'Updated desc',
    );

    // Pagination + deterministic ordering (name ASC, id ASC) + includeInactive=false
    const pageActive = await repo.findPaginated({
      skip: 0,
      take: 10,
      includeInactive: false,
      search: runId.toLowerCase(),
    });
    assert.strictEqual(pageActive.totalCount, 2);
    assert.deepStrictEqual(
      pageActive.items.map((d) => d.id),
      [dAlphaTie.id, dAlpha.id],
    );

    // includeInactive=true + search by code
    const pageInactive = await repo.findPaginated({
      skip: 0,
      take: 10,
      includeInactive: true,
      search: `${runId}_b1`,
    });
    assert.strictEqual(pageInactive.totalCount, 1);
    assert.strictEqual(pageInactive.items[0]?.id, dInactive.id);

    // Transaction rollback
    const rollbackDept = makeDept({
      name: `${runId} Rollback`,
      code: `${runId}_RB`,
    });
    await assert.rejects(
      () =>
        uow.execute(async (tx) => {
          await repo.save(rollbackDept, tx);
          throw new Error('Force rollback');
        }),
      /Force rollback/,
    );
    assert.strictEqual(await repo.findById(rollbackDept.id), null);
  });

  it('Concurrency (R-02): FOR SHARE blocks concurrent FOR UPDATE until released, and FOR UPDATE blocks concurrent FOR SHARE until committed (seeing deactivated state)', async () => {
    const dept = makeDept({
      name: `${runId} Concurrency Dept`,
      code: `${runId}_LCK`,
      isActive: true,
    });
    await repo.save(dept);

    // Scenario 1: Tx A holds FOR SHARE -> Tx B (FOR UPDATE) MUST wait until Tx A commits
    const txAAcquired = createDeferred<void>();
    const releaseTxA = createDeferred<void>();
    const events1: string[] = [];

    const txAPromise = uow.execute(async (txA) => {
      const locked = await repo.findByIdForShare(dept.id, txA);
      assert.strictEqual(locked?.isActive, true);
      events1.push('txA:acquired_share');
      txAAcquired.resolve();
      await releaseTxA.promise;
      events1.push('txA:committing');
    });

    await withTimeout(txAAcquired.promise, 5000, 'TxA FOR SHARE acquire');

    const txBPromise = uow.execute(async (txB) => {
      const locked = await repo.findByIdForUpdate(dept.id, txB);
      events1.push('txB:acquired_update');
      assert.strictEqual(locked?.id, dept.id);
    });

    const contended1 = await waitForRowLockContention(prisma);
    assert.strictEqual(
      contended1,
      true,
      'TxB FOR UPDATE must wait on row lock while TxA holds FOR SHARE',
    );
    assert.deepStrictEqual(events1, ['txA:acquired_share']);

    releaseTxA.resolve();
    await withTimeout(Promise.all([txAPromise, txBPromise]), 5000, 'Scenario 1');
    assert.deepStrictEqual(events1, [
      'txA:acquired_share',
      'txA:committing',
      'txB:acquired_update',
    ]);

    // Scenario 2 (Reverse): Tx C holds FOR UPDATE and deactivates -> Tx D (FOR SHARE) waits and observes isActive === false
    const txCAcquired = createDeferred<void>();
    const releaseTxC = createDeferred<void>();
    const events2: string[] = [];

    const txCPromise = uow.execute(async (txC) => {
      const locked = await repo.findByIdForUpdate(dept.id, txC);
      assert.ok(locked);
      await repo.save({ ...locked, isActive: false, updatedAt: new Date() }, txC);
      events2.push('txC:deactivated_under_update_lock');
      txCAcquired.resolve();
      await releaseTxC.promise;
      events2.push('txC:committing');
    });

    await withTimeout(txCAcquired.promise, 5000, 'TxC FOR UPDATE acquire');

    let observedActiveByTxD: boolean | undefined;
    const txDPromise = uow.execute(async (txD) => {
      const locked = await repo.findByIdForShare(dept.id, txD);
      events2.push('txD:acquired_share');
      observedActiveByTxD = locked?.isActive;
    });

    const contended2 = await waitForRowLockContention(prisma);
    assert.strictEqual(
      contended2,
      true,
      'TxD FOR SHARE must wait on row lock while TxC holds FOR UPDATE',
    );

    releaseTxC.resolve();
    await withTimeout(Promise.all([txCPromise, txDPromise]), 5000, 'Scenario 2');
    assert.deepStrictEqual(events2, [
      'txC:deactivated_under_update_lock',
      'txC:committing',
      'txD:acquired_share',
    ]);
    assert.strictEqual(
      observedActiveByTxD,
      false,
      'TxD MUST observe isActive === false after TxC commits deactivation',
    );
  });
});
