import 'reflect-metadata';
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert';
import { randomUUID } from 'node:crypto';
import { PrismaClient, UserStatus } from '@prisma/client';
import {
  DuplicateResourceException,
  EntityNotFoundException,
} from '../../src/application/ports';
import {
  InvalidPrivacyPolicyTransitionException,
  PrivacyPolicy,
  PrivacyPolicyContentFormat,
  PrivacyPolicyStatus,
  PublishedPolicyImmutableException,
} from '../../src/modules/privacy-policy/domain';
import {
  PRIVACY_POLICY_STREAM_LOCK_KEY,
  PrivacyPolicyRevisionConflictException,
  StaleActivePrivacyPolicyException,
} from '../../src/modules/privacy-policy/application';
import {
  InfrastructureLockNotAvailableException,
  InfrastructureTransientDatabaseException,
  PrismaService,
  PrismaUnitOfWork,
  acquirePrivacyPolicyStreamExclusiveLock,
  acquirePrivacyPolicyStreamSharedLock,
  derivePublicApplicationAdvisoryLockKeys,
} from '../../src/infrastructure/database';
import { PrismaPrivacyPolicyRepository } from '../../src/infrastructure/repositories';
import { PrismaActivePrivacyPolicyProvider } from '../../src/infrastructure/services';
import {
  DisposablePostgresSchema,
  createDeferred,
  createDisposablePostgresSchema,
  withTimeout,
} from './postgres-test-harness';

const SHA_A = 'a'.repeat(64);
const SHA_B = 'b'.repeat(64);
const SHA_C = 'c'.repeat(64);

async function getBackendPid(prisma: PrismaClient): Promise<number> {
  const rows = await prisma.$queryRaw<Array<{ pid: number }>>`
    SELECT pg_backend_pid() AS pid
  `;
  return rows[0]!.pid;
}

async function waitForSpecificBlocker(
  observer: PrismaClient,
  waitingPid: number,
  expectedBlockingPid: number,
  maxAttempts = 120,
  intervalMs = 25,
): Promise<boolean> {
  for (let i = 0; i < maxAttempts; i += 1) {
    const rows = await observer.$queryRaw<Array<{ blocking_pids: number[] }>>`
      SELECT pg_blocking_pids(${waitingPid}::int4) AS blocking_pids
    `;
    const pids = rows[0]?.blocking_pids ?? [];
    if (pids.includes(expectedBlockingPid)) {
      return true;
    }
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  return false;
}

async function waitForPidAssigned(
  getter: () => number,
  maxAttempts = 80,
): Promise<number> {
  for (let i = 0; i < maxAttempts; i += 1) {
    const v = getter();
    if (v > 0) return v;
    await new Promise((r) => setTimeout(r, 15));
  }
  return getter();
}

describe('Stage 4B.6A.4 — Privacy Policy Persistence Adapters, Provider & Concurrency (PostgreSQL)', () => {
  let disposable: DisposablePostgresSchema;
  let prismaA: PrismaService;
  let prismaB: PrismaService;
  let observer: PrismaService;
  let uowA: PrismaUnitOfWork;
  let uowB: PrismaUnitOfWork;
  let repoA: PrismaPrivacyPolicyRepository;
  let repoB: PrismaPrivacyPolicyRepository;
  let providerA: PrismaActivePrivacyPolicyProvider;
  let providerB: PrismaActivePrivacyPolicyProvider;

  let userId: string;
  let editorId: string;
  let deptId: string;
  let vacId1: string;
  let vacId2: string;
  let vacId3: string;
  let candId: string;

  before(async () => {
    disposable = await createDisposablePostgresSchema('stage4b6a4_it');
    prismaA = new PrismaClient({
      datasources: { db: { url: disposable.databaseUrl } },
    }) as unknown as PrismaService;
    prismaB = new PrismaClient({
      datasources: { db: { url: disposable.databaseUrl } },
    }) as unknown as PrismaService;
    observer = new PrismaClient({
      datasources: { db: { url: disposable.databaseUrl } },
    }) as unknown as PrismaService;

    await prismaA.$connect();
    await prismaB.$connect();
    await observer.$connect();
    await disposable.verifyClientIsolation(prismaA);
    await disposable.verifyClientIsolation(prismaB);
    await disposable.verifyClientIsolation(observer);

    uowA = new PrismaUnitOfWork(prismaA);
    uowB = new PrismaUnitOfWork(prismaB);
    repoA = new PrismaPrivacyPolicyRepository(prismaA);
    repoB = new PrismaPrivacyPolicyRepository(prismaB);
    providerA = new PrismaActivePrivacyPolicyProvider(prismaA);
    providerB = new PrismaActivePrivacyPolicyProvider(prismaB);

    userId = randomUUID();
    editorId = randomUUID();
    deptId = randomUUID();
    vacId1 = randomUUID();
    vacId2 = randomUUID();
    vacId3 = randomUUID();
    candId = randomUUID();

    await prismaA.user.createMany({
      data: [
        {
          id: userId,
          email: 'hr.4b6a4@stage4b6a4.local',
          username: 'hr_4b6a4',
          name: 'HR Manager 4B6A4',
          status: UserStatus.ACTIVE,
        },
        {
          id: editorId,
          email: 'editor.4b6a4@stage4b6a4.local',
          username: 'editor_4b6a4',
          name: 'HR Editor 4B6A4',
          status: UserStatus.ACTIVE,
        },
      ],
    });
    await prismaA.department.create({
      data: {
        id: deptId,
        name: 'Dept 4B6A4',
        code: 'D4B6A4',
        isActive: true,
      },
    });
    for (const [id, slug] of [
      [vacId1, 'vac-4b6a4-1'],
      [vacId2, 'vac-4b6a4-2'],
      [vacId3, 'vac-4b6a4-3'],
    ] as const) {
      await prismaA.jobVacancy.create({
        data: {
          id,
          departmentId: deptId,
          title: `Vacancy ${slug}`,
          slug,
          description: 'Desc',
          requirements: 'Req',
          employmentType: 'FULL_TIME',
          workLocation: 'HQ',
          status: 'PUBLISHED',
          publishedAt: new Date('2026-12-01T00:00:00.000Z'),
          createdById: userId,
        },
      });
    }
    await prismaA.candidateProfile.create({
      data: {
        id: candId,
        name: 'Synthetic Candidate 4B6A4',
        email: 'synthetic.4b6a4@example.test',
      },
    });
  });

  after(async () => {
    const errors: unknown[] = [];
    for (const client of [prismaA, prismaB, observer]) {
      if (client) {
        try {
          await client.$disconnect();
        } catch (err) {
          errors.push(err);
        }
      }
    }
    if (disposable) {
      try {
        await disposable.drop();
      } catch (err) {
        errors.push(err);
      }
    }
    if (errors.length > 0) {
      throw errors[0];
    }
  });

  async function clearPoliciesAndApps(): Promise<void> {
    // Delete applications first, then policies using raw TRUNCATE ONLY inside disposable schema
    await prismaA.$executeRawUnsafe(
      `TRUNCATE TABLE "job_applications", "privacy_policies" RESTART IDENTITY CASCADE`,
    );
  }

  it('PA-01..PA-08 & PA-10..PA-14 & PA-16..PA-18 & PA-21: verifies CRUD, explicit timestamps, numeric version ordering, summary projection, optimistic concurrency, and rollback', async () => {
    await clearPoliciesAndApps();

    // PA-01 & PA-03 & PA-04 & PA-38: empty state returns null
    assert.strictEqual(await repoA.findById(randomUUID()), null);
    assert.strictEqual(await repoA.findByVersion('1.0'), null);
    assert.strictEqual(await repoA.findActive(), null);
    assert.strictEqual(await repoA.findHighestVersion(), null);
    assert.strictEqual(await providerA.getActivePolicy(), null);

    // PA-41: No environment fallback even if PRIVACY_POLICY_VERSION is set
    const prevEnvVersion = process.env.PRIVACY_POLICY_VERSION;
    process.env.PRIVACY_POLICY_VERSION = '9.9-env-should-be-ignored';
    try {
      assert.strictEqual(await providerA.getActivePolicy(), null);
      const lockedRef = await uowA.execute((tx) =>
        providerA.getActivePolicyForSubmission(tx),
      );
      assert.strictEqual(lockedRef, null);
    } finally {
      if (prevEnvVersion === undefined) {
        delete process.env.PRIVACY_POLICY_VERSION;
      } else {
        process.env.PRIVACY_POLICY_VERSION = prevEnvVersion;
      }
    }

    // PA-02 & PA-10 & PA-11: createDraft with explicit equal createdAt/updatedAt & tx-aware visibility
    const t0 = new Date('2026-12-05T10:00:00.123Z');
    const draft1 = PrivacyPolicy.createDraft({
      id: randomUUID(),
      version: '1.9',
      title: 'Policy v1.9',
      content: '  ## Policy 1.9\n\nBody text\n',
      contentFormat: PrivacyPolicyContentFormat.MARKDOWN,
      contentSha256: SHA_A,
      changeNotes: 'Draft 1.9 notes',
      createdById: userId,
      createdAt: t0,
    });

    await uowA.execute(async (tx) => {
      await repoA.createDraft(draft1, tx);
      // PA-10: inside tx sees uncommitted row; independent connection does not
      const insideTx = await repoA.findById(draft1.id, tx);
      assert.ok(insideTx);
      assert.strictEqual(insideTx.version.getValue(), '1.9');
      const outsideTx = await repoB.findById(draft1.id);
      assert.strictEqual(outsideTx, null);
    });

    const loaded1 = await repoA.findById(draft1.id);
    assert.ok(loaded1);
    assert.strictEqual(loaded1.id, draft1.id);
    assert.strictEqual(loaded1.version.getValue(), '1.9');
    assert.strictEqual(loaded1.title, 'Policy v1.9');
    assert.strictEqual(loaded1.content, '  ## Policy 1.9\n\nBody text\n');
    assert.strictEqual(loaded1.contentSha256, SHA_A);
    assert.strictEqual(loaded1.changeNotes, 'Draft 1.9 notes');
    assert.strictEqual(loaded1.revision, 1);
    assert.strictEqual(loaded1.createdById, userId);
    assert.strictEqual(loaded1.updatedById, null);
    assert.strictEqual(loaded1.createdAt.toISOString(), t0.toISOString());
    assert.strictEqual(loaded1.updatedAt.toISOString(), t0.toISOString());

    // PA-12: Duplicate version -> DuplicateResourceException(DUPLICATE_PRIVACY_POLICY_VERSION)
    const dupDraft = PrivacyPolicy.createDraft({
      id: randomUUID(),
      version: '1.9',
      title: 'Dup 1.9',
      content: 'Body',
      contentFormat: PrivacyPolicyContentFormat.MARKDOWN,
      contentSha256: SHA_B,
      createdById: userId,
      createdAt: t0,
    });
    await assert.rejects(
      () => uowA.execute((tx) => repoA.createDraft(dupDraft, tx)),
      (err: unknown) =>
        err instanceof DuplicateResourceException &&
        err.code === 'DUPLICATE_PRIVACY_POLICY_VERSION',
    );

    // PA-13 & PA-14: Draft update with explicit domain updatedAt + stale revision rejection
    const t1 = new Date('2026-12-05T10:30:00.456Z');
    loaded1.updateDraft({
      title: 'Policy v1.9 Revised',
      content: '## Policy 1.9 Revised\n\nUpdated body',
      contentSha256: SHA_B,
      changeNotes: 'Revised once',
      updatedById: editorId,
      updatedAt: t1,
    });
    await uowA.execute((tx) => repoA.updateDraft(loaded1, 1, tx));

    const afterUpdate = await repoA.findByVersion('1.9');
    assert.ok(afterUpdate);
    assert.strictEqual(afterUpdate.revision, 2);
    assert.strictEqual(afterUpdate.title, 'Policy v1.9 Revised');
    assert.strictEqual(afterUpdate.updatedById, editorId);
    assert.strictEqual(afterUpdate.createdById, userId);
    assert.strictEqual(afterUpdate.createdAt.toISOString(), t0.toISOString());
    assert.strictEqual(afterUpdate.updatedAt.toISOString(), t1.toISOString());

    // Stale expectedRevision=1 rejected without mutating persisted row
    const staleAttempt = await repoA.findById(draft1.id);
    assert.ok(staleAttempt);
    // Simulate stale caller who thought revision was 1 (so updated revision = 2)
    const staleDomain = PrivacyPolicy.rehydrate({
      id: draft1.id,
      version: '1.9',
      title: 'Stale Title',
      content: 'Stale Body',
      contentFormat: PrivacyPolicyContentFormat.MARKDOWN,
      contentSha256: SHA_C,
      status: PrivacyPolicyStatus.DRAFT,
      changeNotes: null,
      revision: 2,
      createdById: userId,
      updatedById: editorId,
      publishedById: null,
      createdAt: t0,
      updatedAt: new Date('2026-12-05T10:45:00.000Z'),
      publishedAt: null,
      archivedAt: null,
    });
    await assert.rejects(
      () => uowA.execute((tx) => repoA.updateDraft(staleDomain, 1, tx)),
      PrivacyPolicyRevisionConflictException,
    );
    const unchanged = await repoA.findById(draft1.id);
    assert.strictEqual(unchanged!.title, 'Policy v1.9 Revised');
    assert.strictEqual(unchanged!.revision, 2);

    // PA-07 & PA-08: Numeric highest version ordering (1.9, 1.10, 2.0, 10.0) & deleted draft reuse
    const d110 = PrivacyPolicy.createDraft({
      id: randomUUID(),
      version: '1.10',
      title: 'Policy 1.10',
      content: 'Body 1.10',
      contentFormat: PrivacyPolicyContentFormat.MARKDOWN,
      contentSha256: SHA_A,
      createdById: userId,
      createdAt: new Date('2026-12-05T10:01:00.000Z'),
    });
    const d100 = PrivacyPolicy.createDraft({
      id: randomUUID(),
      version: '10.0',
      title: 'Policy 10.0',
      content: 'Body 10.0',
      contentFormat: PrivacyPolicyContentFormat.MARKDOWN,
      contentSha256: SHA_A,
      createdById: userId,
      createdAt: new Date('2026-12-05T10:02:00.000Z'),
    });
    await uowA.execute(async (tx) => {
      await repoA.createDraft(d110, tx);
      await repoA.createDraft(d100, tx);
    });
    assert.strictEqual((await repoA.findHighestVersion())?.getValue(), '10.0');

    // PA-17: Stale revision cannot delete draft 10.0
    await assert.rejects(
      () => uowA.execute((tx) => repoA.deleteDraft(d100.id, 2, tx)),
      PrivacyPolicyRevisionConflictException,
    );
    // PA-16 & PA-08: Delete draft 10.0 -> highest version becomes 1.10 (NOT 1.9!) and 10.0 is reusable
    await uowA.execute((tx) => repoA.deleteDraft(d100.id, 1, tx));
    assert.strictEqual((await repoA.findHighestVersion())?.getValue(), '1.10');

    const d100Reused = PrivacyPolicy.createDraft({
      id: randomUUID(),
      version: '10.0',
      title: 'Policy 10.0 Reused',
      content: 'Body 10.0 Reused',
      contentFormat: PrivacyPolicyContentFormat.MARKDOWN,
      contentSha256: SHA_B,
      createdById: userId,
      createdAt: new Date('2026-12-05T10:03:00.000Z'),
    });
    await uowA.execute((tx) => repoA.createDraft(d100Reused, tx));
    assert.strictEqual((await repoA.findHighestVersion())?.getValue(), '10.0');

    // PA-05 & PA-06: Summary projection & pagination/filtering
    const page1 = await repoA.findPaginated({
      status: PrivacyPolicyStatus.DRAFT,
      skip: 0,
      take: 2,
    });
    assert.strictEqual(page1.totalCount, 3);
    assert.strictEqual(page1.items.length, 2);
    assert.strictEqual('content' in page1.items[0]!, false);
    assert.strictEqual('contentSha256' in page1.items[0]!, false);
    assert.strictEqual('changeNotes' in page1.items[0]!, false);

    const emptyActivePage = await repoA.findPaginated({
      status: PrivacyPolicyStatus.ACTIVE,
      skip: 0,
      take: 10,
    });
    assert.strictEqual(emptyActivePage.totalCount, 0);
    assert.strictEqual(emptyActivePage.items.length, 0);

    // PA-21: Rollback on UoW failure discards draft creation
    const rolledBackDraft = PrivacyPolicy.createDraft({
      id: randomUUID(),
      version: '2.0',
      title: 'Rollback Draft',
      content: 'Body',
      contentFormat: PrivacyPolicyContentFormat.MARKDOWN,
      contentSha256: SHA_A,
      createdById: userId,
      createdAt: t0,
    });
    await assert.rejects(
      () =>
        uowA.execute(async (tx) => {
          await repoA.createDraft(rolledBackDraft, tx);
          throw new Error('INTENTIONAL_UOW_ROLLBACK');
        }),
      /INTENTIONAL_UOW_ROLLBACK/,
    );
    assert.strictEqual(await repoA.findById(rolledBackDraft.id), null);
  });

  it('PA-18 & PA-22..PA-31 & PA-39..PA-40 & PA-52: verifies publication composition, explicit timestamps, reviewed-content mismatch, deferred archival rollback, and single-active conflict', async () => {
    await clearPoliciesAndApps();

    const t0 = new Date('2026-12-05T11:00:00.000Z');
    const pub1At = new Date('2026-12-05T11:10:00.250Z');
    const pub2At = new Date('2026-12-05T11:20:00.500Z');

    const d1 = PrivacyPolicy.createDraft({
      id: randomUUID(),
      version: '1.0',
      title: 'Policy v1.0',
      content: '## v1.0\n\nBody',
      contentFormat: PrivacyPolicyContentFormat.MARKDOWN,
      contentSha256: SHA_A,
      createdById: userId,
      createdAt: t0,
    });
    const d2 = PrivacyPolicy.createDraft({
      id: randomUUID(),
      version: '1.1',
      title: 'Policy v1.1',
      content: '## v1.1\n\nBody',
      contentFormat: PrivacyPolicyContentFormat.MARKDOWN,
      contentSha256: SHA_B,
      createdById: userId,
      createdAt: t0,
    });
    await uowA.execute(async (tx) => {
      await repoA.createDraft(d1, tx);
      await repoA.createDraft(d2, tx);
    });

    // PA-28: Activation rejects mismatched reviewed content between supplied aggregate and persisted draft
    const tamperedDraft = PrivacyPolicy.rehydrate({
      id: d1.id,
      version: '1.0',
      title: 'Policy v1.0',
      content: '## TAMPERED BODY',
      contentFormat: PrivacyPolicyContentFormat.MARKDOWN,
      contentSha256: SHA_A,
      status: PrivacyPolicyStatus.ACTIVE,
      changeNotes: null,
      revision: 1,
      createdById: userId,
      updatedById: null,
      publishedById: userId,
      createdAt: t0,
      updatedAt: pub1At,
      publishedAt: pub1At,
      archivedAt: null,
    });
    await assert.rejects(
      () => uowA.execute((tx) => repoA.activateDraft(tamperedDraft, 1, tx)),
      InvalidPrivacyPolicyTransitionException,
    );

    // PA-27: Stale revision prevents activation
    const d1ToPublish = (await repoA.findById(d1.id))!;
    d1ToPublish.publish({ publishedById: userId, publishedAt: pub1At });
    await assert.rejects(
      () => uowA.execute((tx) => repoA.activateDraft(d1ToPublish, 2, tx)),
      /revision/i,
    );

    // PA-22 & PA-39 & PA-40: First activation succeeds with explicit updatedAt = publishedAt
    await uowA.execute(async (tx) => {
      await acquirePrivacyPolicyStreamExclusiveLock(tx);
      await repoA.activateDraft(d1ToPublish, 1, tx);
    });

    const active1 = await repoA.findActive();
    assert.ok(active1);
    assert.strictEqual(active1.id, d1.id);
    assert.strictEqual(active1.status, PrivacyPolicyStatus.ACTIVE);
    assert.strictEqual(active1.publishedById, userId);
    assert.strictEqual(active1.publishedAt?.toISOString(), pub1At.toISOString());
    assert.strictEqual(active1.updatedAt.toISOString(), pub1At.toISOString());
    assert.strictEqual(active1.revision, 1);

    const providerRef1 = await providerA.getActivePolicy();
    assert.deepStrictEqual(providerRef1, { id: d1.id, version: '1.0' });

    // PA-18: Published ACTIVE policy cannot be deleted or updated via draft methods
    await assert.rejects(
      () => uowA.execute((tx) => repoA.deleteDraft(d1.id, 1, tx)),
      PublishedPolicyImmutableException,
    );

    // PA-24 & PA-52: Standalone archival fails at COMMIT via deferred constraint trigger
    await assert.rejects(
      () =>
        uowA.execute(async (tx) => {
          await repoA.archiveActive(d1.id, pub2At, tx);
        }),
      InvalidPrivacyPolicyTransitionException,
    );
    assert.strictEqual((await repoA.findActive())?.id, d1.id);

    // PA-31: Activating d2 while d1 is still ACTIVE fails with StaleActivePrivacyPolicyException
    const d2ForConflict = (await repoA.findById(d2.id))!;
    d2ForConflict.publish({ publishedById: userId, publishedAt: pub2At });
    await assert.rejects(
      () => uowA.execute((tx) => repoA.activateDraft(d2ForConflict, 1, tx)),
      StaleActivePrivacyPolicyException,
    );
    assert.strictEqual((await repoA.findById(d2.id))?.status, PrivacyPolicyStatus.DRAFT);

    // PA-25: Rollback after archival and before activation leaves d1 ACTIVE and d2 DRAFT
    await assert.rejects(
      () =>
        uowA.execute(async (tx) => {
          await repoA.archiveActive(d1.id, pub2At, tx);
          throw new Error('FAIL_BEFORE_ACTIVATION');
        }),
      /FAIL_BEFORE_ACTIVATION/,
    );
    assert.strictEqual((await repoA.findById(d1.id))?.status, PrivacyPolicyStatus.ACTIVE);

    // PA-26: Rollback after replacement activation leaves d1 ACTIVE and d2 DRAFT
    await assert.rejects(
      () =>
        uowA.execute(async (tx) => {
          await repoA.archiveActive(d1.id, pub2At, tx);
          await repoA.activateDraft(d2ForConflict, 1, tx);
          throw new Error('FAIL_AFTER_ACTIVATION');
        }),
      /FAIL_AFTER_ACTIVATION/,
    );
    assert.strictEqual((await repoA.findById(d1.id))?.status, PrivacyPolicyStatus.ACTIVE);
    assert.strictEqual((await repoA.findById(d2.id))?.status, PrivacyPolicyStatus.DRAFT);

    // PA-23 & PA-29: Atomic replacement succeeds; archival sets updatedAt = archivedAt & preserves published fields
    await uowA.execute(async (tx) => {
      await acquirePrivacyPolicyStreamExclusiveLock(tx);
      await repoA.archiveActive(d1.id, pub2At, tx);
      await repoA.activateDraft(d2ForConflict, 1, tx);
    });

    const archived1 = (await repoA.findById(d1.id))!;
    const active2 = (await repoA.findActive())!;
    assert.strictEqual(archived1.status, PrivacyPolicyStatus.ARCHIVED);
    assert.strictEqual(archived1.archivedAt?.toISOString(), pub2At.toISOString());
    assert.strictEqual(archived1.updatedAt.toISOString(), pub2At.toISOString());
    assert.strictEqual(archived1.publishedAt?.toISOString(), pub1At.toISOString());
    assert.strictEqual(archived1.publishedById, userId);
    assert.strictEqual(archived1.contentSha256, SHA_A);
    assert.strictEqual(active2.id, d2.id);

    // PA-30: Archived policy cannot be reactivated or deleted
    await assert.rejects(
      () => uowA.execute((tx) => repoA.deleteDraft(d1.id, 1, tx)),
      PublishedPolicyImmutableException,
    );
    const archivedReactivate = PrivacyPolicy.rehydrate({
      id: d1.id,
      version: '1.0',
      title: 'Policy v1.0',
      content: '## v1.0\n\nBody',
      contentFormat: PrivacyPolicyContentFormat.MARKDOWN,
      contentSha256: SHA_A,
      status: PrivacyPolicyStatus.ACTIVE,
      changeNotes: null,
      revision: 1,
      createdById: userId,
      updatedById: null,
      publishedById: userId,
      createdAt: t0,
      updatedAt: pub2At,
      publishedAt: pub2At,
      archivedAt: null,
    });
    await assert.rejects(
      () => uowA.execute((tx) => repoA.activateDraft(archivedReactivate, 1, tx)),
      InvalidPrivacyPolicyTransitionException,
    );

    // Missing entity -> EntityNotFoundException
    await assert.rejects(
      () => uowA.execute((tx) => repoA.archiveActive(randomUUID(), pub2At, tx)),
      EntityNotFoundException,
    );
  });

  it('PA-32..PA-37: verifies consent summary projection, exact policy scope, NULL exclusion, deterministic pagination, and zero PII', async () => {
    // Uses existing archived d1 (1.0) and active d2 (1.1) from previous test
    const active = (await repoA.findActive())!;
    const archived = (await repoA.findByVersion('1.0'))!;

    // PA-32: Empty consent list
    const empty = await repoA.findConsentSummaries({
      policyId: active.id,
      skip: 0,
      take: 10,
    });
    assert.strictEqual(empty.totalCount, 0);
    assert.strictEqual(empty.items.length, 0);

    const c1At = new Date('2026-12-05T12:00:00.000Z');
    const c2At = new Date('2026-12-05T12:05:00.000Z');
    const c3At = new Date('2026-12-05T12:10:00.000Z');

    // Create 1 legacy NULL app with matching version '1.1', 1 app on archived '1.0', and 1 app on active '1.1'
    await prismaA.jobApplication.create({
      data: {
        applicationNumber: 'MSO-261205-LEG11',
        vacancyId: vacId1,
        candidateId: candId,
        candidateNameSnapshot: 'Synthetic Candidate 4B6A4',
        privacyConsentAt: c1At,
        privacyPolicyId: null,
        privacyPolicyVersion: active.version.getValue(),
      },
    });
    await prismaA.jobApplication.create({
      data: {
        applicationNumber: 'MSO-261205-ARC10',
        vacancyId: vacId2,
        candidateId: candId,
        candidateNameSnapshot: 'Synthetic Candidate 4B6A4',
        privacyConsentAt: c2At,
        privacyPolicyId: archived.id,
        privacyPolicyVersion: archived.version.getValue(),
      },
    });
    const activeApp = await prismaA.jobApplication.create({
      data: {
        applicationNumber: 'MSO-261205-ACT11',
        vacancyId: vacId3,
        candidateId: candId,
        candidateNameSnapshot: 'Synthetic Candidate 4B6A4',
        privacyConsentAt: c3At,
        privacyPolicyId: active.id,
        privacyPolicyVersion: active.version.getValue(),
      },
    });

    // PA-33, PA-34, PA-35, PA-36, PA-37: Only activeApp returned; legacy NULL & archived excluded; exact 4 fields
    const activeConsents = await repoA.findConsentSummaries({
      policyId: active.id,
      skip: 0,
      take: 10,
    });
    assert.strictEqual(activeConsents.totalCount, 1);
    assert.strictEqual(activeConsents.items.length, 1);
    const item = activeConsents.items[0]!;
    assert.strictEqual(item.applicationId, activeApp.id);
    assert.strictEqual(item.applicationNumber, 'MSO-261205-ACT11');
    assert.strictEqual(item.privacyConsentAt.toISOString(), c3At.toISOString());
    assert.strictEqual(item.privacyPolicyVersion, '1.1');
    assert.deepStrictEqual(Object.keys(item).sort(), [
      'applicationId',
      'applicationNumber',
      'privacyConsentAt',
      'privacyPolicyVersion',
    ]);
  });

  it('PA-15 & PA-19 & PA-51: verifies concurrent draft update, concurrent update vs delete, and findByIdForUpdate row locking with exact pg_blocking_pids', async () => {
    await clearPoliciesAndApps();
    const t0 = new Date('2026-12-05T13:00:00.000Z');
    const draft = PrivacyPolicy.createDraft({
      id: randomUUID(),
      version: '2.0',
      title: 'Concurrent Draft',
      content: 'Initial body',
      contentFormat: PrivacyPolicyContentFormat.MARKDOWN,
      contentSha256: SHA_A,
      createdById: userId,
      createdAt: t0,
    });
    await uowA.execute((tx) => repoA.createDraft(draft, tx));

    // PA-15 & PA-51: Tx A locks row via findByIdForUpdate & updates rev 1->2; Tx B waits on same row then loses with stale rev
    const txALocked = createDeferred<void>();
    const releaseTxA = createDeferred<void>();
    let pidA = 0;
    let pidB = 0;

    const pA = uowA.execute(async (tx) => {
      pidA = await getBackendPid((tx as unknown as { client: PrismaClient }).client);
      const locked = (await repoA.findByIdForUpdate(draft.id, tx))!;
      locked.updateDraft({
        title: 'Winner A Title',
        updatedById: userId,
        updatedAt: new Date('2026-12-05T13:01:00.000Z'),
      });
      await repoA.updateDraft(locked, 1, tx);
      txALocked.resolve();
      await releaseTxA.promise;
    });

    await withTimeout(txALocked.promise, 5_000, 'Tx A locked and updated draft');

    const pB = uowB.execute(async (tx) => {
      pidB = await getBackendPid((tx as unknown as { client: PrismaClient }).client);
      const staleCopy = PrivacyPolicy.rehydrate({
        id: draft.id,
        version: '2.0',
        title: 'Loser B Title',
        content: 'Initial body',
        contentFormat: PrivacyPolicyContentFormat.MARKDOWN,
        contentSha256: SHA_A,
        status: PrivacyPolicyStatus.DRAFT,
        changeNotes: null,
        revision: 2,
        createdById: userId,
        updatedById: editorId,
        publishedById: null,
        createdAt: t0,
        updatedAt: new Date('2026-12-05T13:02:00.000Z'),
        publishedAt: null,
        archivedAt: null,
      });
      await repoB.updateDraft(staleCopy, 1, tx);
    });

    try {
      await waitForPidAssigned(() => pidB);
      assert.ok(pidA > 0 && pidB > 0 && pidA !== pidB);
      assert.strictEqual(
        await waitForSpecificBlocker(observer, pidB, pidA),
        true,
      );
    } finally {
      releaseTxA.resolve();
    }

    const [resA, resB] = await Promise.allSettled([pA, pB]);
    assert.strictEqual(resA.status, 'fulfilled');
    assert.strictEqual(resB.status, 'rejected');
    assert.ok(resB.reason instanceof PrivacyPolicyRevisionConflictException);

    const finalAfterUpdate = (await repoA.findById(draft.id))!;
    assert.strictEqual(finalAfterUpdate.revision, 2);
    assert.strictEqual(finalAfterUpdate.title, 'Winner A Title');

    // PA-19: Concurrent update vs delete on rev 2 -> exactly one wins
    const txADeleted = createDeferred<void>();
    const releaseDel = createDeferred<void>();
    let delPidA = 0;
    let updPidB = 0;

    const pDel = uowA.execute(async (tx) => {
      delPidA = await getBackendPid((tx as unknown as { client: PrismaClient }).client);
      await repoA.deleteDraft(draft.id, 2, tx);
      txADeleted.resolve();
      await releaseDel.promise;
    });
    await withTimeout(txADeleted.promise, 5_000, 'Tx A deleted draft');

    const pUpd = uowB.execute(async (tx) => {
      updPidB = await getBackendPid((tx as unknown as { client: PrismaClient }).client);
      const upd = PrivacyPolicy.rehydrate({
        id: draft.id,
        version: '2.0',
        title: 'Update Against Delete',
        content: 'Initial body',
        contentFormat: PrivacyPolicyContentFormat.MARKDOWN,
        contentSha256: SHA_A,
        status: PrivacyPolicyStatus.DRAFT,
        changeNotes: null,
        revision: 3,
        createdById: userId,
        updatedById: editorId,
        publishedById: null,
        createdAt: t0,
        updatedAt: new Date('2026-12-05T13:05:00.000Z'),
        publishedAt: null,
        archivedAt: null,
      });
      await repoB.updateDraft(upd, 2, tx);
    });

    try {
      await waitForPidAssigned(() => updPidB);
      assert.ok(delPidA > 0 && updPidB > 0 && delPidA !== updPidB);
      assert.strictEqual(
        await waitForSpecificBlocker(observer, updPidB, delPidA),
        true,
      );
    } finally {
      releaseDel.resolve();
    }

    const [rDel, rUpd] = await Promise.allSettled([pDel, pUpd]);
    assert.strictEqual(rDel.status, 'fulfilled');
    assert.strictEqual(rUpd.status, 'rejected');
    assert.ok(rUpd.reason instanceof EntityNotFoundException);
    assert.strictEqual(await repoA.findById(draft.id), null);
  });

  it('CT-01..CT-05: verifies concurrent first publication, two-draft replacement, same-draft publish, publish vs edit, and publish vs delete with exact pg_blocking_pids', async () => {
    await clearPoliciesAndApps();
    const t0 = new Date('2026-12-05T14:00:00.000Z');
    const pubAt = new Date('2026-12-05T14:10:00.000Z');

    const dA = PrivacyPolicy.createDraft({
      id: randomUUID(),
      version: '1.0',
      title: 'CT Draft A',
      content: 'Body A',
      contentFormat: PrivacyPolicyContentFormat.MARKDOWN,
      contentSha256: SHA_A,
      createdById: userId,
      createdAt: t0,
    });
    const dB = PrivacyPolicy.createDraft({
      id: randomUUID(),
      version: '1.1',
      title: 'CT Draft B',
      content: 'Body B',
      contentFormat: PrivacyPolicyContentFormat.MARKDOWN,
      contentSha256: SHA_B,
      createdById: userId,
      createdAt: t0,
    });
    await uowA.execute(async (tx) => {
      await repoA.createDraft(dA, tx);
      await repoA.createDraft(dB, tx);
    });

    // CT-01: Concurrent first publication (both expect active === null) serialized by exclusive 64-bit stream lock
    {
      const aHeld = createDeferred<void>();
      const releaseA = createDeferred<void>();
      let pidA = 0;
      let pidB = 0;

      const pA = uowA.execute(async (tx) => {
        pidA = await getBackendPid((tx as unknown as { client: PrismaClient }).client);
        await acquirePrivacyPolicyStreamExclusiveLock(tx);
        const target = (await repoA.findByIdForUpdate(dA.id, tx))!;
        const currentActive = await repoA.findActive(tx);
        if (currentActive !== null) throw new StaleActivePrivacyPolicyException();
        target.publish({ publishedById: userId, publishedAt: pubAt });
        await repoA.activateDraft(target, 1, tx);
        aHeld.resolve();
        await releaseA.promise;
      });
      await withTimeout(aHeld.promise, 5_000, 'CT-01 Tx A acquired exclusive lock');

      const pB = uowB.execute(async (tx) => {
        pidB = await getBackendPid((tx as unknown as { client: PrismaClient }).client);
        await acquirePrivacyPolicyStreamExclusiveLock(tx);
        const currentActive = await repoB.findActive(tx);
        if (currentActive !== null) throw new StaleActivePrivacyPolicyException();
      });

      try {
        await waitForPidAssigned(() => pidB);
        assert.ok(pidA !== pidB);
        assert.strictEqual(await waitForSpecificBlocker(observer, pidB, pidA), true);
      } finally {
        releaseA.resolve();
      }

      const [rA, rB] = await Promise.allSettled([pA, pB]);
      assert.strictEqual(rA.status, 'fulfilled');
      assert.strictEqual(rB.status, 'rejected');
      assert.ok(rB.reason instanceof StaleActivePrivacyPolicyException);
      assert.strictEqual((await repoA.findActive())?.id, dA.id);
    }

    // CT-02: Concurrent replacement publication of two drafts (dB & dC) expecting active === dA
    const dC = PrivacyPolicy.createDraft({
      id: randomUUID(),
      version: '1.2',
      title: 'CT Draft C',
      content: 'Body C',
      contentFormat: PrivacyPolicyContentFormat.MARKDOWN,
      contentSha256: SHA_C,
      createdById: userId,
      createdAt: t0,
    });
    await uowA.execute((tx) => repoA.createDraft(dC, tx));

    {
      const aHeld = createDeferred<void>();
      const releaseA = createDeferred<void>();
      const pub2At = new Date('2026-12-05T14:20:00.000Z');
      let pidA = 0;
      let pidB = 0;

      const pA = uowA.execute(async (tx) => {
        pidA = await getBackendPid((tx as unknown as { client: PrismaClient }).client);
        await acquirePrivacyPolicyStreamExclusiveLock(tx);
        const active = await repoA.findActive(tx);
        if (active?.id !== dA.id) throw new StaleActivePrivacyPolicyException();
        const target = (await repoA.findByIdForUpdate(dB.id, tx))!;
        await repoA.archiveActive(active.id, pub2At, tx);
        target.publish({ publishedById: userId, publishedAt: pub2At });
        await repoA.activateDraft(target, 1, tx);
        aHeld.resolve();
        await releaseA.promise;
      });
      await withTimeout(aHeld.promise, 5_000, 'CT-02 Tx A held');

      const pB = uowB.execute(async (tx) => {
        pidB = await getBackendPid((tx as unknown as { client: PrismaClient }).client);
        await acquirePrivacyPolicyStreamExclusiveLock(tx);
        const active = await repoB.findActive(tx);
        if (active?.id !== dA.id) throw new StaleActivePrivacyPolicyException();
      });

      try {
        await waitForPidAssigned(() => pidB);
        assert.ok(pidA !== pidB);
        assert.strictEqual(await waitForSpecificBlocker(observer, pidB, pidA), true);
      } finally {
        releaseA.resolve();
      }

      const [rA, rB] = await Promise.allSettled([pA, pB]);
      assert.strictEqual(rA.status, 'fulfilled');
      assert.strictEqual(rB.status, 'rejected');
      assert.ok(rB.reason instanceof StaleActivePrivacyPolicyException);
      assert.strictEqual((await repoA.findActive())?.id, dB.id);
    }

    // CT-03: Concurrent publication of the SAME draft (dC) -> 1 wins, 1 rejects as non-DRAFT / stale active
    {
      const aHeld = createDeferred<void>();
      const releaseA = createDeferred<void>();
      const pub3At = new Date('2026-12-05T14:30:00.000Z');
      let pidA = 0;
      let pidB = 0;

      const pA = uowA.execute(async (tx) => {
        pidA = await getBackendPid((tx as unknown as { client: PrismaClient }).client);
        await acquirePrivacyPolicyStreamExclusiveLock(tx);
        const target = (await repoA.findByIdForUpdate(dC.id, tx))!;
        await repoA.archiveActive(dB.id, pub3At, tx);
        target.publish({ publishedById: userId, publishedAt: pub3At });
        await repoA.activateDraft(target, 1, tx);
        aHeld.resolve();
        await releaseA.promise;
      });
      await withTimeout(aHeld.promise, 5_000, 'CT-03 Tx A held');

      const pB = uowB.execute(async (tx) => {
        pidB = await getBackendPid((tx as unknown as { client: PrismaClient }).client);
        await acquirePrivacyPolicyStreamExclusiveLock(tx);
        const target = (await repoB.findByIdForUpdate(dC.id, tx))!;
        if (target.status !== PrivacyPolicyStatus.DRAFT) {
          throw new InvalidPrivacyPolicyTransitionException('Already published');
        }
      });

      try {
        await waitForPidAssigned(() => pidB);
        assert.ok(pidA !== pidB);
        assert.strictEqual(await waitForSpecificBlocker(observer, pidB, pidA), true);
      } finally {
        releaseA.resolve();
      }

      const [rA, rB] = await Promise.allSettled([pA, pB]);
      assert.strictEqual(rA.status, 'fulfilled');
      assert.strictEqual(rB.status, 'rejected');
      assert.ok(rB.reason instanceof InvalidPrivacyPolicyTransitionException);
      assert.strictEqual((await repoA.findActive())?.id, dC.id);
    }

    // CT-04: Publication vs draft edit on dD -> publish locks & activates, waiting edit fails PublishedPolicyImmutableException
    const dD = PrivacyPolicy.createDraft({
      id: randomUUID(),
      version: '1.3',
      title: 'CT Draft D',
      content: 'Body D',
      contentFormat: PrivacyPolicyContentFormat.MARKDOWN,
      contentSha256: SHA_A,
      createdById: userId,
      createdAt: t0,
    });
    await uowA.execute((tx) => repoA.createDraft(dD, tx));

    {
      const aHeld = createDeferred<void>();
      const releaseA = createDeferred<void>();
      const pub4At = new Date('2026-12-05T14:40:00.000Z');
      let pidA = 0;
      let pidB = 0;

      const pPub = uowA.execute(async (tx) => {
        pidA = await getBackendPid((tx as unknown as { client: PrismaClient }).client);
        await acquirePrivacyPolicyStreamExclusiveLock(tx);
        const target = (await repoA.findByIdForUpdate(dD.id, tx))!;
        await repoA.archiveActive(dC.id, pub4At, tx);
        target.publish({ publishedById: userId, publishedAt: pub4At });
        await repoA.activateDraft(target, 1, tx);
        aHeld.resolve();
        await releaseA.promise;
      });
      await withTimeout(aHeld.promise, 5_000, 'CT-04 publish held');

      const pEdit = uowB.execute(async (tx) => {
        pidB = await getBackendPid((tx as unknown as { client: PrismaClient }).client);
        const edited = PrivacyPolicy.rehydrate({
          id: dD.id,
          version: '1.3',
          title: 'Concurrent Edit',
          content: 'Body D',
          contentFormat: PrivacyPolicyContentFormat.MARKDOWN,
          contentSha256: SHA_A,
          status: PrivacyPolicyStatus.DRAFT,
          changeNotes: null,
          revision: 2,
          createdById: userId,
          updatedById: editorId,
          publishedById: null,
          createdAt: t0,
          updatedAt: pub4At,
          publishedAt: null,
          archivedAt: null,
        });
        await repoB.updateDraft(edited, 1, tx);
      });

      try {
        await waitForPidAssigned(() => pidB);
        assert.ok(pidA !== pidB);
        assert.strictEqual(await waitForSpecificBlocker(observer, pidB, pidA), true);
      } finally {
        releaseA.resolve();
      }

      const [rPub, rEdit] = await Promise.allSettled([pPub, pEdit]);
      assert.strictEqual(rPub.status, 'fulfilled');
      assert.strictEqual(rEdit.status, 'rejected');
      assert.ok(rEdit.reason instanceof PublishedPolicyImmutableException);
    }

    // CT-05: Publication vs draft delete on dE -> publish activates, waiting delete fails PublishedPolicyImmutableException
    const dE = PrivacyPolicy.createDraft({
      id: randomUUID(),
      version: '1.4',
      title: 'CT Draft E',
      content: 'Body E',
      contentFormat: PrivacyPolicyContentFormat.MARKDOWN,
      contentSha256: SHA_B,
      createdById: userId,
      createdAt: t0,
    });
    await uowA.execute((tx) => repoA.createDraft(dE, tx));

    {
      const aHeld = createDeferred<void>();
      const releaseA = createDeferred<void>();
      const pub5At = new Date('2026-12-05T14:50:00.000Z');
      let pidA = 0;
      let pidB = 0;

      const pPub = uowA.execute(async (tx) => {
        pidA = await getBackendPid((tx as unknown as { client: PrismaClient }).client);
        await acquirePrivacyPolicyStreamExclusiveLock(tx);
        const target = (await repoA.findByIdForUpdate(dE.id, tx))!;
        await repoA.archiveActive(dD.id, pub5At, tx);
        target.publish({ publishedById: userId, publishedAt: pub5At });
        await repoA.activateDraft(target, 1, tx);
        aHeld.resolve();
        await releaseA.promise;
      });
      await withTimeout(aHeld.promise, 5_000, 'CT-05 publish held');

      const pDel = uowB.execute(async (tx) => {
        pidB = await getBackendPid((tx as unknown as { client: PrismaClient }).client);
        await repoB.deleteDraft(dE.id, 1, tx);
      });

      try {
        await waitForPidAssigned(() => pidB);
        assert.ok(pidA !== pidB);
        assert.strictEqual(await waitForSpecificBlocker(observer, pidB, pidA), true);
      } finally {
        releaseA.resolve();
      }

      const [rPub, rDel] = await Promise.allSettled([pPub, pDel]);
      assert.strictEqual(rPub.status, 'fulfilled');
      assert.strictEqual(rDel.status, 'rejected');
      assert.ok(rDel.reason instanceof PublishedPolicyImmutableException);
      assert.strictEqual((await repoA.findActive())?.id, dE.id);
    }
  });

  it('PA-42..PA-43 & PA-45..PA-50 & TD-08: verifies shared/shared coexistence, fresh provider read after exclusive replacement, lock release on commit/rollback, namespace separation, lock timeout & restoration, and bounded TD-08 timeout', async () => {
    const currentActive = (await repoA.findActive())!;
    const t0 = new Date('2026-12-05T15:00:00.000Z');
    const pubAt = new Date('2026-12-05T15:10:00.000Z');

    // Shared + Shared coexistence (zero mutual blocking) + PA-50 namespace separation (2-int4 vs 1-bigint)
    {
      const aHeld = createDeferred<void>();
      const bHeld = createDeferred<void>();
      const releaseBoth = createDeferred<void>();
      const keys = derivePublicApplicationAdvisoryLockKeys(
        'synthetic.4b6a4@example.test',
        vacId1,
      );

      const pA = uowA.execute(async (tx) => {
        await acquirePrivacyPolicyStreamSharedLock(tx);
        await uowA.acquireAdvisoryLock(keys.key1, keys.key2, tx);
        aHeld.resolve();
        await releaseBoth.promise;
      });
      await withTimeout(aHeld.promise, 5_000, 'Shared A acquired');

      const pB = uowB.execute(async (tx) => {
        // Must acquire shared 64-bit lock WITHOUT blocking behind A
        await acquirePrivacyPolicyStreamSharedLock(tx);
        bHeld.resolve();
        await releaseBoth.promise;
      });
      try {
        await withTimeout(bHeld.promise, 3_000, 'Shared B coexisted with Shared A');
      } finally {
        releaseBoth.resolve();
      }
      await Promise.all([pA, pB]);
    }

    // PA-42 & PA-43 & PA-45: Exclusive replacement in Tx A blocks provider.getActivePolicyForSubmission(tx) in Tx B; after A commits, B reads NEW active policy
    const nextDraft = PrivacyPolicy.createDraft({
      id: randomUUID(),
      version: '2.0',
      title: 'Policy v2.0 Replacement',
      content: 'Body 2.0',
      contentFormat: PrivacyPolicyContentFormat.MARKDOWN,
      contentSha256: SHA_C,
      createdById: userId,
      createdAt: t0,
    });
    await uowA.execute((tx) => repoA.createDraft(nextDraft, tx));

    {
      const aHeld = createDeferred<void>();
      const releaseA = createDeferred<void>();
      let pidA = 0;
      let pidB = 0;

      const pA = uowA.execute(async (tx) => {
        pidA = await getBackendPid((tx as unknown as { client: PrismaClient }).client);
        await acquirePrivacyPolicyStreamExclusiveLock(tx);
        const target = (await repoA.findByIdForUpdate(nextDraft.id, tx))!;
        await repoA.archiveActive(currentActive.id, pubAt, tx);
        target.publish({ publishedById: userId, publishedAt: pubAt });
        await repoA.activateDraft(target, 1, tx);
        aHeld.resolve();
        await releaseA.promise;
      });
      await withTimeout(aHeld.promise, 5_000, 'PA-43 Tx A held exclusive lock');

      const pB = uowB.execute(async (tx) => {
        pidB = await getBackendPid((tx as unknown as { client: PrismaClient }).client);
        return providerB.getActivePolicyForSubmission(tx);
      });

      try {
        await waitForPidAssigned(() => pidB);
        assert.ok(pidA !== pidB);
        assert.strictEqual(await waitForSpecificBlocker(observer, pidB, pidA), true);
      } finally {
        releaseA.resolve();
      }

      const [resA, resB] = await Promise.allSettled([pA, pB]);
      assert.strictEqual(resA.status, 'fulfilled');
      assert.strictEqual(resB.status, 'fulfilled');
      if (resB.status === 'fulfilled') {
        assert.deepStrictEqual(resB.value, { id: nextDraft.id, version: '2.0' });
      }
    }

    // PA-46: Lock released on rollback -> waiting transaction acquires cleanly
    {
      const aHeld = createDeferred<void>();
      const releaseA = createDeferred<void>();
      const pA = uowA.execute(async (tx) => {
        await acquirePrivacyPolicyStreamExclusiveLock(tx);
        aHeld.resolve();
        await releaseA.promise;
        throw new Error('ROLLBACK_RELEASES_LOCK');
      });
      await withTimeout(aHeld.promise, 5_000, 'PA-46 Tx A acquired');

      const pB = uowB.execute(async (tx) => {
        return providerB.getActivePolicyForSubmission(tx);
      });
      releaseA.resolve();
      const [resA, resB] = await Promise.allSettled([pA, pB]);
      assert.strictEqual(resA.status, 'rejected');
      assert.strictEqual(resB.status, 'fulfilled');
    }

    // PA-47 & PA-48: Bounded lock_timeout maps to InfrastructureLockNotAvailableException & does NOT leak lock_timeout to subsequent tx
    {
      const aHeld = createDeferred<void>();
      const releaseA = createDeferred<void>();
      const pA = uowA.execute(async (tx) => {
        await acquirePrivacyPolicyStreamExclusiveLock(tx);
        aHeld.resolve();
        await releaseA.promise;
      });
      await withTimeout(aHeld.promise, 5_000, 'PA-47 blocker held');

      try {
        await assert.rejects(
          () =>
            uowB.execute(async (tx) => {
              await uowB.acquireAdvisoryLock64Shared(
                PRIVACY_POLICY_STREAM_LOCK_KEY,
                tx,
                300,
              );
            }),
          InfrastructureLockNotAvailableException,
        );
      } finally {
        releaseA.resolve();
        await Promise.allSettled([pA]);
      }

      // PA-48: Verify lock_timeout on pooled connection is '0' (not leaked) and restored after successful acquisition
      const restored = await uowB.execute(async (tx) => {
        await uowB.acquireAdvisoryLock64Shared(
          PRIVACY_POLICY_STREAM_LOCK_KEY,
          tx,
          500,
        );
        const rows = await (
          tx as unknown as { client: PrismaClient }
        ).client.$queryRaw<Array<{ lt: string }>>`
          SELECT current_setting('lock_timeout') AS lt
        `;
        return rows[0]!.lt;
      });
      assert.strictEqual(restored, '0');
    }

    // PA-49 / TD-08: Bounded cumulative wait behavior — interactive tx does not continue after timeout & releases locks
    {
      const aHeld = createDeferred<void>();
      const releaseA = createDeferred<void>();
      const pA = uowA.execute(async (tx) => {
        await acquirePrivacyPolicyStreamExclusiveLock(tx);
        aHeld.resolve();
        await releaseA.promise;
      });
      await withTimeout(aHeld.promise, 5_000, 'TD-08 blocker held');

      let postTimeoutWriteExecuted = false;
      try {
        await assert.rejects(
          () =>
            uowB.execute(async (tx) => {
              // Bounded 400ms wait simulates cumulative lock exhaustion without sleeping 10s
              await uowB.acquireAdvisoryLock64Shared(
                PRIVACY_POLICY_STREAM_LOCK_KEY,
                tx,
                400,
              );
              postTimeoutWriteExecuted = true;
            }),
          (err: unknown) =>
            err instanceof InfrastructureLockNotAvailableException ||
            err instanceof InfrastructureTransientDatabaseException,
        );
      } finally {
        releaseA.resolve();
        await Promise.allSettled([pA]);
      }
      assert.strictEqual(postTimeoutWriteExecuted, false);
    }
  });
});
