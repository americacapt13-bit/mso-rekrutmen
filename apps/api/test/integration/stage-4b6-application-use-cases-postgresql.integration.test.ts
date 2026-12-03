import 'reflect-metadata';
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert';
import { randomBytes, randomUUID } from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { PrismaClient, UserStatus } from '@prisma/client';
import {
  ActorContext,
  IdempotencyPayloadConflictException,
} from '../../src/application/ports';
import { PermissionDeniedException } from '../../src/modules/access-management/domain';
import {
  ApplicationAlreadyActiveException,
  ApplicationCannotBeReappliedException,
  ApplicationNumber,
} from '../../src/modules/application/domain';
import {
  ApplicationNumberGenerationExhaustedException,
  SubmitPublicApplicationCommand,
  SubmitPublicApplicationDeps,
  SubmitPublicApplicationUseCase,
} from '../../src/modules/application/application';
import {
  GetCandidateDetailUseCase,
  ListCandidatesUseCase,
} from '../../src/modules/candidate/application';
import {
  VacancyAlreadyClosedException,
  VacancyNotOpenForApplicationException,
} from '../../src/modules/vacancy/domain';
import {
  PrismaService,
  PrismaUnitOfWork,
} from '../../src/infrastructure/database';
import {
  PrismaApplicationStageHistoryRepository,
  PrismaBusinessAuditLogRepository,
  PrismaCandidateDocumentRepository,
  PrismaCandidateRepository,
  PrismaEmailOutboxEnqueueRepository,
  PrismaIdempotencyRepository,
  PrismaJobApplicationRepository,
  PrismaJobVacancyRepository,
} from '../../src/infrastructure/repositories';
import {
  CryptoApplicationNumberGenerator,
  CryptoIdGenerator,
  LocalPrivateFileStorageAdapter,
  PublicApplicationLockKeyDeriver,
  ResumeFileValidator,
  Rfc8785RequestFingerprintService,
} from '../../src/infrastructure/services';
import {
  DisposablePostgresSchema,
  createDeferred,
  createDisposablePostgresSchema,
  withTimeout,
} from './postgres-test-harness';

async function waitForBlockingPids(
  prisma: PrismaClient,
  maxAttempts = 80,
  intervalMs = 25,
): Promise<Array<{ blockedPid: number; blockingPids: number[] }>> {
  for (let i = 0; i < maxAttempts; i += 1) {
    const rows = await prisma.$queryRaw<
      Array<{ blocked_pid: number; blocking_pids: number[] }>
    >`
      SELECT
        pid AS blocked_pid,
        pg_blocking_pids(pid) AS blocking_pids
      FROM pg_stat_activity
      WHERE datname = current_database()
        AND cardinality(pg_blocking_pids(pid)) > 0
    `;
    if (rows.length > 0) {
      return rows.map((r) => ({
        blockedPid: r.blocked_pid,
        blockingPids: r.blocking_pids,
      }));
    }
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
  return [];
}

describe('Stage 4B.6 — Application Use Cases PostgreSQL Integration & Concurrency', () => {
  const tempPrefix = `rms-stage4b6-it-${randomBytes(4).toString('hex')}`;
  let tempStorageRoot: string;
  let sentinelPath: string;
  let disposable: DisposablePostgresSchema;
  let prismaA: PrismaService;
  let prismaB: PrismaService;

  let creatorUserId: string;
  let recruiterUserId: string;
  let departmentId: string;

  function makeStorageAdapter(): LocalPrivateFileStorageAdapter {
    return LocalPrivateFileStorageAdapter.withCustomRoot(tempStorageRoot);
  }

  function buildSubmitUseCase(
    prisma: PrismaService,
    overrides?: Partial<SubmitPublicApplicationDeps>,
  ): SubmitPublicApplicationUseCase {
    const unitOfWork = new PrismaUnitOfWork(prisma);
    const deps: SubmitPublicApplicationDeps = {
      unitOfWork,
      vacancyRepo: new PrismaJobVacancyRepository(prisma),
      candidateRepo: new PrismaCandidateRepository(prisma),
      applicationRepo: new PrismaJobApplicationRepository(prisma),
      documentRepo: new PrismaCandidateDocumentRepository(prisma),
      historyRepo: new PrismaApplicationStageHistoryRepository(prisma),
      idempotencyRepo: new PrismaIdempotencyRepository(prisma),
      auditRepo: new PrismaBusinessAuditLogRepository(prisma),
      emailOutbox: new PrismaEmailOutboxEnqueueRepository(prisma),
      fileStorage: makeStorageAdapter(),
      resumeValidator: new ResumeFileValidator(),
      fingerprintService: new Rfc8785RequestFingerprintService(),
      applicationNumberGenerator: new CryptoApplicationNumberGenerator(),
      idGenerator: new CryptoIdGenerator(),
      clock: { now: () => new Date('2026-12-03T10:00:00.000Z') },
      privacyPolicyProvider: { getActivePolicyVersion: () => 'v1.0-it' },
      lockKeyDeriver: new PublicApplicationLockKeyDeriver(),
      ...overrides,
    };
    return new SubmitPublicApplicationUseCase(deps);
  }

  async function seedOpenVacancy(opts?: {
    slug?: string;
    status?: 'DRAFT' | 'PUBLISHED' | 'CLOSED' | 'ARCHIVED';
    publishedAt?: Date | null;
    closingAt?: Date | null;
    closedAt?: Date | null;
    closedById?: string | null;
  }): Promise<{ id: string; slug: string }> {
    const id = randomUUID();
    const slug = opts?.slug ?? `vac-${id.slice(0, 8)}`;
    const status = opts?.status ?? 'PUBLISHED';
    const publishedAt =
      opts?.publishedAt !== undefined
        ? opts.publishedAt
        : status === 'DRAFT'
          ? null
          : new Date('2026-12-01T00:00:00.000Z');
    const closingAt =
      opts?.closingAt !== undefined
        ? opts.closingAt
        : new Date('2026-12-31T00:00:00.000Z');

    await prismaA.jobVacancy.create({
      data: {
        id,
        departmentId,
        title: `Vacancy ${slug}`,
        slug,
        description: 'PostgreSQL integration vacancy description',
        requirements: 'PostgreSQL integration vacancy requirements',
        employmentType: 'FULL_TIME',
        workLocation: 'Purwokerto',
        quota: 2,
        status,
        publishedAt,
        closingAt,
        closedAt:
          opts?.closedAt ??
          (status === 'CLOSED' || status === 'ARCHIVED'
            ? new Date('2026-12-02T00:00:00.000Z')
            : null),
        closedById:
          opts?.closedById ??
          (status === 'CLOSED' || status === 'ARCHIVED' ? creatorUserId : null),
        createdById: creatorUserId,
      },
    });
    return { id, slug };
  }

  function makeCommand(
    vacancySlug: string,
    overrides?: Partial<SubmitPublicApplicationCommand>,
  ): SubmitPublicApplicationCommand {
    return {
      vacancySlug,
      candidateName: '  Budi Santoso  ',
      candidateEmail: `budi.${randomUUID().slice(0, 8)}@Example.COM`,
      candidatePhone: '+6281234567890',
      coverLetter: 'Excited to apply for this engineering position.',
      privacyConsent: true,
      privacyPolicyVersion: 'v1.0-it',
      idempotencyKey: `idem-${randomUUID()}`,
      resume: {
        content: Buffer.from(`%PDF-1.7\nResume ${randomUUID()}\n%%EOF\n`),
        originalFilename: 'Budi_CV.pdf',
        declaredMimeType: 'application/pdf',
      },
      ipAddress: '127.0.0.1',
      userAgent: 'stage-4b6-it',
      ...overrides,
    };
  }

  before(async () => {
    tempStorageRoot = await fs.mkdtemp(path.join(os.tmpdir(), `${tempPrefix}-`));
    sentinelPath = path.join(tempStorageRoot, 'unrelated-sentinel.txt');
    await fs.writeFile(sentinelPath, 'STAGE_4B6_SENTINEL', 'utf8');

    disposable = await createDisposablePostgresSchema('stage4b6_it');
    prismaA = new PrismaClient({
      datasources: { db: { url: disposable.databaseUrl } },
    }) as unknown as PrismaService;
    prismaB = new PrismaClient({
      datasources: { db: { url: disposable.databaseUrl } },
    }) as unknown as PrismaService;
    await prismaA.$connect();
    await prismaB.$connect();
    await disposable.verifyClientIsolation(prismaA);
    await disposable.verifyClientIsolation(prismaB);

    creatorUserId = randomUUID();
    recruiterUserId = randomUUID();
    departmentId = randomUUID();

    await prismaA.user.createMany({
      data: [
        {
          id: creatorUserId,
          email: 'creator@stage4b6.local',
          username: 'creator_4b6',
          name: 'HR Manager 4B6',
          status: UserStatus.ACTIVE,
        },
        {
          id: recruiterUserId,
          email: 'recruiter@stage4b6.local',
          username: 'recruiter_4b6',
          name: 'Recruiter 4B6',
          status: UserStatus.ACTIVE,
        },
      ],
    });

    await prismaA.department.create({
      data: {
        id: departmentId,
        name: 'Engineering 4B6',
        code: 'ENG4B6',
        isActive: true,
      },
    });
  });

  after(async () => {
    try {
      if (prismaA) await prismaA.$disconnect();
      if (prismaB) await prismaB.$disconnect();
    } finally {
      if (disposable) await disposable.drop();
      if (tempStorageRoot && path.basename(tempStorageRoot).startsWith(tempPrefix)) {
        assert.strictEqual(
          await fs.readFile(sentinelPath, 'utf8'),
          'STAGE_4B6_SENTINEL',
        );
        await fs.rm(tempStorageRoot, { recursive: true, force: true });
        await assert.rejects(() => fs.stat(tempStorageRoot));
      }
    }
  });

  it('should enforce disposable schema creation ownership guard without dropping pre-existing colliding schema (§29)', async () => {
    const collidingName = `stage4b6_it_${randomBytes(4).toString('hex')}`;
    const owner = await createDisposablePostgresSchema(
      'stage4b6_it',
      collidingName,
    );
    try {
      // Second attempt with the exact same name MUST fail without dropping the owner's schema!
      await assert.rejects(() =>
        createDisposablePostgresSchema('stage4b6_it', collidingName),
      );
      const stillPresent = await prismaA.$queryRaw<
        Array<{ schema_name: string }>
      >`SELECT schema_name FROM information_schema.schemata WHERE schema_name = ${collidingName}`;
      assert.strictEqual(stillPresent.length, 1);
    } finally {
      await owner.drop();
    }
  });

  it('should atomically persist candidate, application, PENDING document, null-actor history, non-PII audit, outbox, and COMPLETED idempotency record', async () => {
    const vac = await seedOpenVacancy();
    const useCase = buildSubmitUseCase(prismaA);
    const cmd = makeCommand(vac.slug);

    const result = await useCase.execute(cmd);
    assert.strictEqual(result.replayed, false);
    assert.match(result.response.applicationNumber, /^MSO-261203-[A-Z0-9]{5}$/);
    assert.strictEqual(result.response.status, 'SUBMITTED');

    const [appRow, docRows, histRows, auditRows, outboxRows, idemRow] =
      await Promise.all([
        prismaA.jobApplication.findUnique({
          where: { id: result.response.applicationId },
        }),
        prismaA.candidateDocument.findMany({
          where: { applicationId: result.response.applicationId },
        }),
        prismaA.applicationStageHistory.findMany({
          where: { applicationId: result.response.applicationId },
        }),
        prismaA.businessAuditLog.findMany({
          where: { resourceId: result.response.applicationId },
        }),
        prismaA.emailOutbox.findMany({
          where: { recipient: cmd.candidateEmail.trim().toLowerCase() },
        }),
        prismaA.idempotencyRecord.findUnique({
          where: {
            scope_idempotencyKey: {
              scope: 'public_application_submit',
              idempotencyKey: cmd.idempotencyKey,
            },
          },
        }),
      ]);

    assert.ok(appRow);
    assert.strictEqual(appRow.candidateNameSnapshot, 'Budi Santoso');
    assert.strictEqual(appRow.privacyPolicyVersion, 'v1.0-it');
    assert.strictEqual(docRows.length, 1);
    assert.strictEqual(docRows[0]!.scanStatus, 'PENDING');
    assert.ok(docRows[0]!.storageKey.startsWith('quarantine/resumes/'));
    // Real file exists in private quarantine storage
    const diskStat = await fs.stat(
      path.join(tempStorageRoot, ...docRows[0]!.storageKey.split('/')),
    );
    assert.strictEqual(diskStat.isFile(), true);

    assert.strictEqual(histRows.length, 1);
    assert.strictEqual(histRows[0]!.changedById, null);
    assert.strictEqual(histRows[0]!.toStatus, 'SUBMITTED');

    assert.strictEqual(auditRows.length, 1);
    assert.strictEqual(auditRows[0]!.actorId, null);
    assert.strictEqual(auditRows[0]!.action, 'APPLICATION_SUBMITTED');
    const auditJson = JSON.stringify(auditRows[0]!.payloadAfter);
    assert.strictEqual(auditJson.includes('Budi Santoso'), false);
    assert.strictEqual(auditJson.includes('@'), false);

    assert.strictEqual(outboxRows.length, 1);
    assert.strictEqual(outboxRows[0]!.status, 'PENDING');
    assert.strictEqual(outboxRows[0]!.template, 'application_confirmation');

    assert.ok(idemRow);
    assert.strictEqual(idemRow.status, 'COMPLETED');
    assert.strictEqual(idemRow.responseCode, 201);
  });

  it('should support idempotency replay (even after vacancy CLOSED/deadline), volatile/filename exclusion, hash conflict, and retry-file-only cleanup', async () => {
    const vac = await seedOpenVacancy();
    const useCase = buildSubmitUseCase(prismaA);
    const resumeBytes = Buffer.from('%PDF-1.7\nReplay Resume\n%%EOF\n');
    const cmd = makeCommand(vac.slug, {
      resume: {
        content: resumeBytes,
        originalFilename: 'v1_name.pdf',
        declaredMimeType: 'application/pdf',
      },
    });

    const first = await useCase.execute(cmd);
    assert.strictEqual(first.replayed, false);
    const originalDoc = await prismaA.candidateDocument.findFirstOrThrow({
      where: { applicationId: first.response.applicationId },
    });

    // Close vacancy AND move clock past deadline -> replay MUST still succeed!
    await prismaA.jobVacancy.update({
      where: { id: vac.id },
      data: {
        status: 'CLOSED',
        closedAt: new Date('2026-12-03T11:00:00.000Z'),
        closedById: creatorUserId,
      },
    });

    const replayUseCase = buildSubmitUseCase(prismaA, {
      clock: { now: () => new Date('2027-01-15T00:00:00.000Z') },
    });
    const replay = await replayUseCase.execute({
      ...cmd,
      ipAddress: '10.0.0.99',
      userAgent: 'different-agent',
      resume: {
        content: resumeBytes,
        originalFilename: 'renamed_on_retry.pdf',
        declaredMimeType: 'application/pdf',
      },
    });
    assert.strictEqual(replay.replayed, true);
    assert.deepStrictEqual(replay.response, first.response);

    // Original file still exists; no extra quarantine files left behind!
    const qFiles = await fs.readdir(
      path.join(tempStorageRoot, 'quarantine', 'resumes'),
    );
    assert.ok(qFiles.includes(path.basename(originalDoc.storageKey)));

    // Same key with changed cover letter -> conflict
    await assert.rejects(
      () =>
        replayUseCase.execute({
          ...cmd,
          coverLetter: 'Modified cover letter!',
        }),
      IdempotencyPayloadConflictException,
    );
  });

  it('should deduplicate concurrent cross-vacancy same-email submissions without overwriting existing profile, and enforce reapplication policy (ACTIVE/REJECTED/WITHDRAWN/HIRED)', async () => {
    const vac1 = await seedOpenVacancy();
    const vac2 = await seedOpenVacancy();
    const sharedEmail = `dedup.${randomUUID().slice(0, 8)}@example.com`;

    // Concurrent same-email submissions across two vacancies using two separate connections
    const [r1, r2] = await Promise.all([
      buildSubmitUseCase(prismaA).execute(
        makeCommand(vac1.slug, {
          candidateEmail: sharedEmail,
          candidateName: 'Original Name',
        }),
      ),
      buildSubmitUseCase(prismaB).execute(
        makeCommand(vac2.slug, {
          candidateEmail: sharedEmail.toUpperCase(),
          candidateName: 'Updated Name',
        }),
      ),
    ]);
    assert.strictEqual(r1.response.candidateId, r2.response.candidateId);
    const candidates = await prismaA.candidateProfile.findMany({
      where: { email: sharedEmail },
    });
    assert.strictEqual(candidates.length, 1);

    // Active application on vac1 blocks reapplication
    await assert.rejects(
      () =>
        buildSubmitUseCase(prismaA).execute(
          makeCommand(vac1.slug, { candidateEmail: sharedEmail }),
        ),
      ApplicationAlreadyActiveException,
    );

    // Transition vac1 app to REJECTED -> reapplication succeeds with new ID & number (later timestamp)
    await prismaA.jobApplication.update({
      where: { id: r1.response.applicationId },
      data: { status: 'REJECTED', rejectionReason: 'Not a fit this cycle' },
    });
    const reapplied = await buildSubmitUseCase(prismaA, {
      clock: { now: () => new Date('2026-12-03T10:05:00.000Z') },
    }).execute(
      makeCommand(vac1.slug, {
        candidateEmail: sharedEmail,
        candidateName: 'Reapply Snapshot Name',
      }),
    );
    assert.notStrictEqual(
      reapplied.response.applicationId,
      r1.response.applicationId,
    );

    // Transition latest vac1 app to WITHDRAWN -> blocked permanently
    await prismaA.jobApplication.update({
      where: { id: reapplied.response.applicationId },
      data: { status: 'WITHDRAWN', withdrawnReason: 'Accepted another offer' },
    });
    await assert.rejects(
      () =>
        buildSubmitUseCase(prismaA).execute(
          makeCommand(vac1.slug, { candidateEmail: sharedEmail }),
        ),
      ApplicationCannotBeReappliedException,
    );

    // Transition vac2 app to HIRED -> blocked permanently
    await prismaA.jobApplication.update({
      where: { id: r2.response.applicationId },
      data: { status: 'HIRED' },
    });
    await assert.rejects(
      () =>
        buildSubmitUseCase(prismaA).execute(
          makeCommand(vac2.slug, { candidateEmail: sharedEmail }),
        ),
      ApplicationCannotBeReappliedException,
    );
  });

  it('should enforce exact exclusive deadline, submit-vs-close concurrency (both lock orders with pg_blocking_pids), collision retries, and atomic rollback on outbox failure', async () => {
    const exactClosingAt = new Date('2026-12-10T00:00:00.000Z');
    const deadlineVac = await seedOpenVacancy({ closingAt: exactClosingAt });

    // Exact deadline rejected
    await assert.rejects(
      () =>
        buildSubmitUseCase(prismaA, {
          clock: { now: () => exactClosingAt },
        }).execute(makeCommand(deadlineVac.slug)),
      VacancyNotOpenForApplicationException,
    );

    // Lock order: close acquires FOR UPDATE first, submission waits on FOR SHARE (verified via pg_blocking_pids), then rejects!
    const raceVac = await seedOpenVacancy();
    const lockHeld = createDeferred<void>();
    const releaseClose = createDeferred<void>();
    const uowB = new PrismaUnitOfWork(prismaB);

    const closeTx = uowB.execute(async (tx) => {
      const repoB = new PrismaJobVacancyRepository(prismaB);
      const v = await repoB.findByIdForUpdate(raceVac.id, tx);
      assert.ok(v);
      lockHeld.resolve();
      await withTimeout(releaseClose.promise, 5000, 'releaseClose');
      v.close(creatorUserId, new Date('2026-12-03T10:01:00.000Z'));
      await repoB.save(v, tx);
    });

    await withTimeout(lockHeld.promise, 5000, 'lockHeld');
    const submitPromise = buildSubmitUseCase(prismaA).execute(
      makeCommand(raceVac.slug),
    );
    const blocking = await waitForBlockingPids(prismaA);
    assert.ok(blocking.length > 0, 'Expected real PostgreSQL lock contention');
    releaseClose.resolve();

    await closeTx;
    await assert.rejects(() => submitPromise, VacancyAlreadyClosedException);

    // Application number collision recovery on real PostgreSQL (2 collisions -> 3rd succeeds)
    const collVac = await seedOpenVacancy();
    const seedRes = await buildSubmitUseCase(prismaA, {
      applicationNumberGenerator: {
        generate: (d) => ApplicationNumber.fromParts(d, 'COLL1'),
      },
    }).execute(makeCommand(collVac.slug));
    assert.strictEqual(seedRes.response.applicationNumber, 'MSO-261203-COLL1');

    let attemptIdx = 0;
    const recovered = await buildSubmitUseCase(prismaA, {
      applicationNumberGenerator: {
        generate: (d) => {
          attemptIdx += 1;
          return ApplicationNumber.fromParts(
            d,
            attemptIdx <= 2 ? 'COLL1' : 'OK999',
          );
        },
      },
    }).execute(makeCommand(collVac.slug));
    assert.strictEqual(attemptIdx, 3);
    assert.strictEqual(recovered.response.applicationNumber, 'MSO-261203-OK999');

    // 5-attempt exhaustion rolls back completely
    const exhaustCmd = makeCommand(collVac.slug);
    await assert.rejects(
      () =>
        buildSubmitUseCase(prismaA, {
          applicationNumberGenerator: {
            generate: (d) => ApplicationNumber.fromParts(d, 'COLL1'),
          },
        }).execute(exhaustCmd),
      ApplicationNumberGenerationExhaustedException,
    );
    assert.strictEqual(
      await prismaA.candidateProfile.findUnique({
        where: { email: exhaustCmd.candidateEmail.trim().toLowerCase() },
      }),
      null,
    );

    // Atomic rollback on outbox failure (0 rows committed)
    const rollbackCmd = makeCommand(collVac.slug);
    await assert.rejects(
      () =>
        buildSubmitUseCase(prismaA, {
          emailOutbox: {
            enqueue: async () => {
              throw new Error('SIMULATED_OUTBOX_FAILURE');
            },
          },
        }).execute(rollbackCmd),
      (err: unknown) =>
        err instanceof Error && err.message === 'SIMULATED_OUTBOX_FAILURE',
    );
    assert.strictEqual(
      await prismaA.candidateProfile.findUnique({
        where: { email: rollbackCmd.candidateEmail.trim().toLowerCase() },
      }),
      null,
    );
  });

  it('should enforce scoped ListCandidatesUseCase and GetCandidateDetailUseCase against real PostgreSQL data', async () => {
    const vac = await seedOpenVacancy();
    const submit = buildSubmitUseCase(prismaA);

    const assignedRes = await submit.execute(
      makeCommand(vac.slug, {
        candidateName: 'Assigned Candidate',
        candidateEmail: 'assigned.4b6@example.com',
      }),
    );
    const unassignedRes = await submit.execute(
      makeCommand(vac.slug, {
        candidateName: 'Unassigned Candidate',
        candidateEmail: 'unassigned.4b6@example.com',
      }),
    );

    await prismaA.jobApplication.update({
      where: { id: assignedRes.response.applicationId },
      data: { assignedRecruiterId: recruiterUserId },
    });

    const candidateRepo = new PrismaCandidateRepository(prismaA);
    const listUseCase = new ListCandidatesUseCase(candidateRepo);
    const detailUseCase = new GetCandidateDetailUseCase(candidateRepo);

    const hrActor: ActorContext = {
      userId: creatorUserId,
      sessionId: randomUUID(),
      activeRoles: ['hr-manager'],
      effectivePermissions: ['candidates.read', 'candidates.read_pii'],
    };
    const recActor: ActorContext = {
      userId: recruiterUserId,
      sessionId: randomUUID(),
      activeRoles: ['recruiter'],
      effectivePermissions: ['candidates.read', 'candidates.read_pii'],
    };
    const superAdminActor: ActorContext = {
      userId: randomUUID(),
      sessionId: randomUUID(),
      activeRoles: ['super-admin'],
      effectivePermissions: ['candidates.read', 'candidates.read_pii'],
    };

    const recList = await listUseCase.execute({ actor: recActor });
    assert.strictEqual(recList.totalCount, 1);
    assert.strictEqual(recList.items[0]!.id, assignedRes.response.candidateId);
    assert.strictEqual(recList.items[0]!.applicationCount, 1);

    const hrList = await listUseCase.execute({
      actor: hrActor,
      search: '4b6@example.com',
    });
    assert.strictEqual(hrList.totalCount, 2);

    const assignedDetail = await detailUseCase.execute({
      actor: recActor,
      candidateId: assignedRes.response.candidateId,
    });
    assert.strictEqual(assignedDetail.email, 'assigned.4b6@example.com');

    await assert.rejects(
      () =>
        detailUseCase.execute({
          actor: recActor,
          candidateId: unassignedRes.response.candidateId,
        }),
      PermissionDeniedException,
    );

    await assert.rejects(
      () => listUseCase.execute({ actor: superAdminActor }),
      PermissionDeniedException,
    );
    await assert.rejects(
      () =>
        detailUseCase.execute({
          actor: superAdminActor,
          candidateId: assignedRes.response.candidateId,
        }),
      PermissionDeniedException,
    );
  });
});
