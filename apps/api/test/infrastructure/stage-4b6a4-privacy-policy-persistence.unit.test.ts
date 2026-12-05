import 'reflect-metadata';
import { describe, it } from 'node:test';
import assert from 'node:assert';
import { Test } from '@nestjs/testing';
import { Prisma } from '@prisma/client';
import { DuplicateResourceException } from '../../src/application/ports';
import {
  InvalidPrivacyPolicyInputException,
  InvalidPrivacyPolicyRevisionException,
  InvalidPrivacyPolicyTimestampException,
  InvalidPrivacyPolicyTransitionException,
  PrivacyPolicy,
  PrivacyPolicyContentFormat,
  PrivacyPolicyStatus,
  PublishedPolicyImmutableException,
} from '../../src/modules/privacy-policy/domain';
import { StaleActivePrivacyPolicyException } from '../../src/modules/privacy-policy/application';
import {
  InfrastructureLockNotAvailableException,
  InfrastructureTransientDatabaseException,
  InvalidTransactionContextException,
  PrismaModule,
  PrismaService,
  acquirePrivacyPolicyStreamExclusiveLock,
  acquirePrivacyPolicyStreamSharedLock,
  acquireTransactionAdvisoryLock64Shared,
} from '../../src/infrastructure/database';
import {
  ACTIVE_PRIVACY_POLICY_PROVIDER_PORT,
  PRIVACY_POLICY_PROVIDER_PORT,
  PRIVACY_POLICY_REPOSITORY_PORT,
} from '../../src/infrastructure/di/port.tokens';
import { PersistenceModule } from '../../src/infrastructure/persistence/persistence.module';
import {
  PrismaPrivacyPolicyRepository,
  mapPrivacyPolicyDatabaseError,
  toCreateDraftPersistenceData,
  toPrivacyPolicyConsentSummary,
  toPrivacyPolicyDomain,
  toPrivacyPolicySummaryRecord,
} from '../../src/infrastructure/repositories';
import {
  EnvPrivacyPolicyProvider,
  PrismaActivePrivacyPolicyProvider,
} from '../../src/infrastructure/services';

const POLICY_ID = '11111111-1111-4111-8111-111111111111';
const USER_ID = '22222222-2222-4222-8222-222222222222';
const VALID_SHA = 'a'.repeat(64);
const T0 = new Date('2026-12-05T10:00:00.000Z');
const T1 = new Date('2026-12-05T11:00:00.000Z');

describe('Stage 4B.6A.4 — Privacy Policy Persistence Unit, Error Mapping & DI Verification', () => {
  it('Mapper: rehydrates losslessly, fails closed on corrupted rows, and enforces exact summary & consent projections', () => {
    const rawRow = {
      id: POLICY_ID,
      version: '1.0',
      title: 'Policy v1.0',
      content: '  ## Heading\n\nBody text\n',
      contentFormat: 'MARKDOWN',
      contentSha256: VALID_SHA,
      status: 'DRAFT',
      changeNotes: 'Initial notes',
      revision: 1,
      createdById: USER_ID,
      updatedById: null,
      publishedById: null,
      createdAt: T0,
      updatedAt: T0,
      publishedAt: null,
      archivedAt: null,
    };

    const domain = toPrivacyPolicyDomain(rawRow);
    assert.strictEqual(domain.id, POLICY_ID);
    assert.strictEqual(domain.version.getValue(), '1.0');
    assert.strictEqual(domain.content, '  ## Heading\n\nBody text\n');
    assert.strictEqual(domain.contentSha256, VALID_SHA);
    assert.strictEqual(domain.createdAt.toISOString(), T0.toISOString());
    assert.strictEqual(domain.updatedAt.toISOString(), T0.toISOString());

    // Corrupted persisted status fails closed
    assert.throws(
      () => toPrivacyPolicyDomain({ ...rawRow, status: 'UNKNOWN' }),
      InvalidPrivacyPolicyTransitionException,
    );

    // Summary projection exposes ONLY 13 approved fields (excludes content, contentSha256, changeNotes)
    const summary = toPrivacyPolicySummaryRecord(rawRow);
    assert.deepStrictEqual(Object.keys(summary).sort(), [
      'archivedAt',
      'contentFormat',
      'createdAt',
      'createdById',
      'id',
      'publishedAt',
      'publishedById',
      'revision',
      'status',
      'title',
      'updatedAt',
      'updatedById',
      'version',
    ]);
    assert.strictEqual('content' in summary, false);
    assert.strictEqual('contentSha256' in summary, false);
    assert.strictEqual('changeNotes' in summary, false);

    // Consent summary exposes ONLY 4 approved fields (zero candidate PII)
    const consent = toPrivacyPolicyConsentSummary({
      id: '33333333-3333-4333-8333-333333333333',
      applicationNumber: 'MSO-261205-AB12C',
      privacyConsentAt: T1,
      privacyPolicyVersion: '1.0',
    });
    assert.deepStrictEqual(Object.keys(consent).sort(), [
      'applicationId',
      'applicationNumber',
      'privacyConsentAt',
      'privacyPolicyVersion',
    ]);

    // toCreateDraftPersistenceData enforces DRAFT rev 1 & explicit equal timestamps
    const createData = toCreateDraftPersistenceData(domain);
    assert.strictEqual(createData.createdAt instanceof Date, true);
    assert.strictEqual(createData.updatedAt instanceof Date, true);
    assert.strictEqual(
      (createData.createdAt as Date).getTime(),
      (createData.updatedAt as Date).getTime(),
    );

    const published = PrivacyPolicy.createDraft({
      id: POLICY_ID,
      version: '1.0',
      title: 'Policy v1.0',
      content: 'Body',
      contentFormat: PrivacyPolicyContentFormat.MARKDOWN,
      contentSha256: VALID_SHA,
      createdById: USER_ID,
      createdAt: T0,
    });
    published.publish({ publishedById: USER_ID, publishedAt: T1 });
    assert.throws(
      () => toCreateDraftPersistenceData(published),
      InvalidPrivacyPolicyTransitionException,
    );
  });

  it('Error Mapping: accurately maps version conflict, single-active conflict, lock timeout, deadlock, P2028, triggers, and preserves unrelated P2002', () => {
    // Duplicate version P2002 -> DuplicateResourceException(DUPLICATE_PRIVACY_POLICY_VERSION)
    const dupVersionErr = new Prisma.PrismaClientKnownRequestError(
      'Unique constraint failed',
      {
        code: 'P2002',
        clientVersion: '6.19.3',
        meta: { target: ['version'] },
      },
    );
    const mappedDup = mapPrivacyPolicyDatabaseError(dupVersionErr, {
      version: '1.0',
    });
    assert.ok(mappedDup instanceof DuplicateResourceException);
    assert.strictEqual(mappedDup.code, 'DUPLICATE_PRIVACY_POLICY_VERSION');

    // Unrelated P2002 (e.g. id or email) MUST NOT be misclassified as duplicate version
    const unrelatedP2002 = new Prisma.PrismaClientKnownRequestError(
      'Unique constraint failed',
      {
        code: 'P2002',
        clientVersion: '6.19.3',
        meta: { target: ['id'] },
      },
    );
    assert.strictEqual(
      mapPrivacyPolicyDatabaseError(unrelatedP2002),
      unrelatedP2002,
    );

    // Single-active P2002 / raw 23505 -> StaleActivePrivacyPolicyException
    const singleActiveP2002 = new Prisma.PrismaClientKnownRequestError(
      'Unique constraint failed on (1)',
      {
        code: 'P2002',
        clientVersion: '6.19.3',
        meta: { target: ['(1)'] },
      },
    );
    assert.ok(
      mapPrivacyPolicyDatabaseError(singleActiveP2002) instanceof
        StaleActivePrivacyPolicyException,
    );

    const singleActiveRaw = new Prisma.PrismaClientKnownRequestError(
      'Raw query failed',
      {
        code: 'P2010',
        clientVersion: '6.19.3',
        meta: {
          code: '23505',
          message: 'Key ((1))=(1) already exists.',
        },
      },
    );
    assert.ok(
      mapPrivacyPolicyDatabaseError(singleActiveRaw) instanceof
        StaleActivePrivacyPolicyException,
    );

    // SQLSTATE 55P03 -> InfrastructureLockNotAvailableException
    const lockTimeoutErr = new Prisma.PrismaClientKnownRequestError(
      'Raw query failed',
      {
        code: 'P2010',
        clientVersion: '6.19.3',
        meta: { code: '55P03', message: 'canceling statement due to lock timeout' },
      },
    );
    assert.ok(
      mapPrivacyPolicyDatabaseError(lockTimeoutErr) instanceof
        InfrastructureLockNotAvailableException,
    );

    // SQLSTATE 40P01, P2034, P2028 -> InfrastructureTransientDatabaseException
    for (const err of [
      new Prisma.PrismaClientKnownRequestError('Deadlock', {
        code: 'P2010',
        clientVersion: '6.19.3',
        meta: { code: '40P01', message: 'deadlock detected' },
      }),
      new Prisma.PrismaClientKnownRequestError('Write conflict', {
        code: 'P2034',
        clientVersion: '6.19.3',
      }),
      new Prisma.PrismaClientKnownRequestError('Transaction expired', {
        code: 'P2028',
        clientVersion: '6.19.3',
      }),
    ]) {
      assert.ok(
        mapPrivacyPolicyDatabaseError(err) instanceof
          InfrastructureTransientDatabaseException,
      );
    }

    // Trigger messages -> PublishedPolicyImmutableException / InvalidPrivacyPolicyTransitionException
    const immutErr = new Prisma.PrismaClientKnownRequestError('Trigger', {
      code: 'P2010',
      clientVersion: '6.19.3',
      meta: { code: 'P0001', message: 'IMMUTABILITY VIOLATION: cannot mutate' },
    });
    assert.ok(
      mapPrivacyPolicyDatabaseError(immutErr) instanceof
        PublishedPolicyImmutableException,
    );

    const lifeErr = new Prisma.PrismaClientKnownRequestError('Trigger', {
      code: 'P2010',
      clientVersion: '6.19.3',
      meta: { code: 'P0001', message: 'LIFECYCLE VIOLATION: bad transition' },
    });
    assert.ok(
      mapPrivacyPolicyDatabaseError(lifeErr) instanceof
        InvalidPrivacyPolicyTransitionException,
    );

    // Unexpected infrastructure error passes through untouched
    const unexpected = new Error('ECONNRESET');
    assert.strictEqual(mapPrivacyPolicyDatabaseError(unexpected), unexpected);
  });

  it('PA-09 & PA-20: rejects invalid pagination bounds, foreign/invalid transaction contexts, and invalid 64-bit lock inputs fail-closed', async () => {
    const fakePrisma = {} as unknown as PrismaService;
    const repo = new PrismaPrivacyPolicyRepository(fakePrisma);
    const provider = new PrismaActivePrivacyPolicyProvider(fakePrisma);
    const foreignTx = { transactionId: 'foreign-tx-id' };

    // PA-09: pagination boundary validation before DB calls
    for (const bad of [
      { skip: -1, take: 10 },
      { skip: 0, take: 0 },
      { skip: 0, take: 101 },
      { skip: 2_147_483_648, take: 10 },
      { skip: Number.NaN, take: 10 },
    ]) {
      await assert.rejects(
        () => repo.findPaginated(bad),
        InvalidPrivacyPolicyInputException,
      );
      await assert.rejects(
        () => repo.findConsentSummaries({ policyId: POLICY_ID, ...bad }),
        InvalidPrivacyPolicyInputException,
      );
    }

    // PA-20: foreign / invalid transaction context rejected fail-closed
    const draft = PrivacyPolicy.createDraft({
      id: POLICY_ID,
      version: '1.0',
      title: 'Title',
      content: 'Body',
      contentFormat: PrivacyPolicyContentFormat.MARKDOWN,
      contentSha256: VALID_SHA,
      createdById: USER_ID,
      createdAt: T0,
    });
    await assert.rejects(
      () => repo.findById(POLICY_ID, foreignTx),
      InvalidTransactionContextException,
    );
    await assert.rejects(
      () => repo.findByIdForUpdate(POLICY_ID, foreignTx),
      InvalidTransactionContextException,
    );
    await assert.rejects(
      () => repo.createDraft(draft, foreignTx),
      InvalidTransactionContextException,
    );
    await assert.rejects(
      () => repo.deleteDraft(POLICY_ID, 1, foreignTx),
      InvalidTransactionContextException,
    );
    await assert.rejects(
      () => repo.archiveActive(POLICY_ID, T1, foreignTx),
      InvalidTransactionContextException,
    );
    await assert.rejects(
      () => provider.getActivePolicyForSubmission(foreignTx),
      InvalidTransactionContextException,
    );
    await assert.rejects(
      () => acquirePrivacyPolicyStreamSharedLock(foreignTx),
      InvalidTransactionContextException,
    );
    await assert.rejects(
      () => acquirePrivacyPolicyStreamExclusiveLock(foreignTx),
      InvalidTransactionContextException,
    );
    await assert.rejects(
      () => acquireTransactionAdvisoryLock64Shared(1n, foreignTx, 0),
      InvalidTransactionContextException,
    );
    await assert.rejects(
      () => repo.deleteDraft(POLICY_ID, 0, foreignTx),
      InvalidPrivacyPolicyRevisionException,
    );
    await assert.rejects(
      () => repo.archiveActive(POLICY_ID, new Date('invalid'), foreignTx),
      InvalidPrivacyPolicyTimestampException,
    );
  });

  it('PA-44 & DI: registers PrivacyPolicy repository & async provider in PersistenceModule while preserving EnvPrivacyPolicyProvider without cutover', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [PrismaModule, PersistenceModule],
    })
      .overrideProvider(PrismaService)
      .useValue({
        $connect: async () => undefined,
        $disconnect: async () => undefined,
      })
      .compile();

    try {
      const repo = moduleRef.get(PRIVACY_POLICY_REPOSITORY_PORT);
      const asyncProvider = moduleRef.get(ACTIVE_PRIVACY_POLICY_PROVIDER_PORT);
      const legacySyncProvider = moduleRef.get(PRIVACY_POLICY_PROVIDER_PORT);

      assert.ok(repo instanceof PrismaPrivacyPolicyRepository);
      assert.ok(asyncProvider instanceof PrismaActivePrivacyPolicyProvider);
      assert.ok(legacySyncProvider instanceof EnvPrivacyPolicyProvider);
    } finally {
      await moduleRef.close();
    }
  });
});
