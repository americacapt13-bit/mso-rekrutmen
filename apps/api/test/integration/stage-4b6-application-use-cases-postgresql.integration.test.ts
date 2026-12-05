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
  InactivePrivacyPolicyException,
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

  it('should enforce R-01 3-application multi-department recruiter-scoped list & detail counts, plus reassignment coherence', async () => {
    const financeDeptId = randomUUID();
    await prismaA.department.create({
      data: {
        id: financeDeptId,
        name: 'Finance 4B6',
        code: 'FIN4B6',
        isActive: true,
      },
    });

    const recA = randomUUID();
    const recB = randomUUID();
    const recC = randomUUID();
    const recD = randomUUID();
    await prismaA.user.createMany({
      data: [
        { id: recA, email: 'reca@4b6.local', username: 'reca_4b6', name: 'Rec A', status: UserStatus.ACTIVE },
        { id: recB, email: 'recb@4b6.local', username: 'recb_4b6', name: 'Rec B', status: UserStatus.ACTIVE },
        { id: recC, email: 'recc@4b6.local', username: 'recc_4b6', name: 'Rec C', status: UserStatus.ACTIVE },
        { id: recD, email: 'recd@4b6.local', username: 'recd_4b6', name: 'Rec D', status: UserStatus.ACTIVE },
      ],
    });

    const itVac1 = await seedOpenVacancy({ slug: `it-vac-1-${randomUUID().slice(0, 6)}` });
    const itVac2 = await seedOpenVacancy({ slug: `it-vac-2-${randomUUID().slice(0, 6)}` });
    const finVacId = randomUUID();
    const finSlug = `fin-vac-${finVacId.slice(0, 6)}`;
    await prismaA.jobVacancy.create({
      data: {
        id: finVacId,
        departmentId: financeDeptId,
        title: 'Finance Analyst',
        slug: finSlug,
        description: 'Finance role',
        requirements: 'Accounting',
        employmentType: 'FULL_TIME',
        workLocation: 'Purwokerto',
        quota: 1,
        status: 'PUBLISHED',
        publishedAt: new Date('2026-12-01T00:00:00.000Z'),
        closingAt: new Date('2026-12-31T00:00:00.000Z'),
        createdById: creatorUserId,
      },
    });

    const multiEmail = `multi.${randomUUID().slice(0, 8)}@example.com`;
    const submit = buildSubmitUseCase(prismaA);
    const appA = await submit.execute(makeCommand(itVac1.slug, { candidateEmail: multiEmail }));
    const appB = await submit.execute(makeCommand(itVac2.slug, { candidateEmail: multiEmail }));
    const appC = await submit.execute(makeCommand(finSlug, { candidateEmail: multiEmail }));
    const cid = appA.response.candidateId;
    assert.strictEqual(appB.response.candidateId, cid);
    assert.strictEqual(appC.response.candidateId, cid);

    await prismaA.jobApplication.update({ where: { id: appA.response.applicationId }, data: { assignedRecruiterId: recA } });
    await prismaA.jobApplication.update({ where: { id: appB.response.applicationId }, data: { assignedRecruiterId: recB } });
    await prismaA.jobApplication.update({ where: { id: appC.response.applicationId }, data: { assignedRecruiterId: recC } });

    const repo = new PrismaCandidateRepository(prismaA);
    const listUc = new ListCandidatesUseCase(repo);
    const detailUc = new GetCandidateDetailUseCase(repo);

    const actorFor = (userId: string, roles: string[]): ActorContext => ({
      userId,
      sessionId: randomUUID(),
      activeRoles: roles,
      effectivePermissions: ['candidates.read', 'candidates.read_pii'],
    });

    // Centralized HR Manager sees count 3 (list & detail)
    const hrList = await listUc.execute({ actor: actorFor(creatorUserId, ['hr-manager']), search: multiEmail });
    assert.strictEqual(hrList.totalCount, 1);
    assert.strictEqual(hrList.items[0]!.applicationCount, 3);
    const hrDetail = await detailUc.execute({ actor: actorFor(creatorUserId, ['hr-manager']), candidateId: cid });
    assert.strictEqual(hrDetail.applicationCount, 3);

    // Recruiter A, B, C each see strictly 1 (shared IT department does NOT grant Rec A access to App B!)
    for (const rid of [recA, recB, recC]) {
      const rList = await listUc.execute({ actor: actorFor(rid, ['recruiter']), search: multiEmail });
      assert.strictEqual(rList.totalCount, 1);
      assert.strictEqual(rList.items[0]!.applicationCount, 1);
      const rDetail = await detailUc.execute({ actor: actorFor(rid, ['recruiter']), candidateId: cid });
      assert.strictEqual(rDetail.applicationCount, 1);
    }

    // Unassigned Recruiter D gets empty list & PermissionDeniedException on detail
    const dList = await listUc.execute({ actor: actorFor(recD, ['recruiter']), search: multiEmail });
    assert.strictEqual(dList.totalCount, 0);
    await assert.rejects(
      () => detailUc.execute({ actor: actorFor(recD, ['recruiter']), candidateId: cid }),
      PermissionDeniedException,
    );

    // Reassign App B from Rec B -> Rec A: Rec A now sees 2, Rec B loses access immediately
    await prismaA.jobApplication.update({
      where: { id: appB.response.applicationId },
      data: { assignedRecruiterId: recA },
    });
    assert.strictEqual(
      (await detailUc.execute({ actor: actorFor(recA, ['recruiter']), candidateId: cid })).applicationCount,
      2,
    );
    assert.strictEqual(
      (await listUc.execute({ actor: actorFor(recB, ['recruiter']), search: multiEmail })).totalCount,
      0,
    );
    await assert.rejects(
      () => detailUc.execute({ actor: actorFor(recB, ['recruiter']), candidateId: cid }),
      PermissionDeniedException,
    );
  });

  it('should enforce PO-4B.6-08 privacy policy rotation replay matrix on real PostgreSQL without mutating original consent', async () => {
    let activeVersion: string | null = '1.0';
    const dynamicPolicyProvider = {
      getActivePolicyVersion: () => activeVersion,
    };

    const vac1 = await seedOpenVacancy();
    const vac2 = await seedOpenVacancy();
    const email = `policy.${randomUUID().slice(0, 8)}@example.com`;
    const resumeBytes = Buffer.from('%PDF-1.7\nPolicy Matrix Resume\n%%EOF\n');
    const idemKey = `policy-key-${randomUUID()}`;

    const useCase = buildSubmitUseCase(prismaA, {
      privacyPolicyProvider: dynamicPolicyProvider,
    });

    // 1. New request with active 1.0 -> succeeds
    const cmd10 = makeCommand(vac1.slug, {
      candidateEmail: email,
      privacyPolicyVersion: '1.0',
      idempotencyKey: idemKey,
      resume: {
        content: resumeBytes,
        originalFilename: 'cv.pdf',
        declaredMimeType: 'application/pdf',
      },
    });
    const first = await useCase.execute(cmd10);
    assert.strictEqual(first.replayed, false);
    const originalApp = await prismaA.jobApplication.findUniqueOrThrow({
      where: { id: first.response.applicationId },
    });
    assert.strictEqual(originalApp.privacyPolicyVersion, '1.0');

    // 2. Identical replay while 1.0 active -> returns original response
    const replay10 = await useCase.execute(cmd10);
    assert.strictEqual(replay10.replayed, true);
    assert.deepStrictEqual(replay10.response, first.response);

    // 3. Rotate active policy to 1.1 -> identical replay with 1.0 STILL succeeds (PO-4B.6-08)!
    activeVersion = '1.1';
    const replayAfterRotation = await useCase.execute(cmd10);
    assert.strictEqual(replayAfterRotation.replayed, true);
    assert.deepStrictEqual(replayAfterRotation.response, first.response);

    // Original consent timestamp & policy version remain completely untouched
    const appAfterReplay = await prismaA.jobApplication.findUniqueOrThrow({
      where: { id: first.response.applicationId },
    });
    assert.strictEqual(appAfterReplay.privacyPolicyVersion, '1.0');
    assert.strictEqual(
      appAfterReplay.privacyConsentAt.getTime(),
      originalApp.privacyConsentAt.getTime(),
    );

    // 4. Same key with changed policy version (1.1) -> IdempotencyPayloadConflictException
    await assert.rejects(
      () => useCase.execute({ ...cmd10, privacyPolicyVersion: '1.1' }),
      IdempotencyPayloadConflictException,
    );

    // 5. New key with outdated 1.0 while 1.1 is active -> InactivePrivacyPolicyException & rolled back
    const outdatedKey = `outdated-${randomUUID()}`;
    await assert.rejects(
      () =>
        useCase.execute(
          makeCommand(vac2.slug, {
            candidateEmail: email,
            privacyPolicyVersion: '1.0',
            idempotencyKey: outdatedKey,
          }),
        ),
      InactivePrivacyPolicyException,
    );
    assert.strictEqual(
      await prismaA.idempotencyRecord.findUnique({
        where: {
          scope_idempotencyKey: {
            scope: 'public_application_submit',
            idempotencyKey: outdatedKey,
          },
        },
      }),
      null,
    );

    // 6. New key with active 1.1 -> succeeds
    const valid11 = await useCase.execute(
      makeCommand(vac2.slug, {
        candidateEmail: email,
        privacyPolicyVersion: '1.1',
      }),
    );
    assert.strictEqual(valid11.replayed, false);

    // 7. Close vac1 + active policy 1.1 -> unexpired replay of vac1 (1.0) STILL succeeds!
    await prismaA.jobVacancy.update({
      where: { id: vac1.id },
      data: {
        status: 'CLOSED',
        closedAt: new Date('2026-12-03T12:00:00.000Z'),
        closedById: creatorUserId,
      },
    });
    const replayClosedAndRotated = await useCase.execute(cmd10);
    assert.strictEqual(replayClosedAndRotated.replayed, true);
    assert.deepStrictEqual(replayClosedAndRotated.response, first.response);

    // 8. Expire idempotency record -> retry with outdated 1.0 while 1.1 active -> reclaimed & REJECTED!
    await prismaA.idempotencyRecord.update({
      where: {
        scope_idempotencyKey: {
          scope: 'public_application_submit',
          idempotencyKey: idemKey,
        },
      },
      data: {
        lockedAt: new Date('2019-12-30T00:00:00.000Z'),
        expiresAt: new Date('2020-01-01T00:00:00.000Z'),
      },
    });
    await assert.rejects(
      () => useCase.execute(cmd10),
      InactivePrivacyPolicyException,
    );

    // 9. Missing active policy configuration -> fail closed
    activeVersion = null;
    await assert.rejects(
      () => useCase.execute(cmd10),
      InactivePrivacyPolicyException,
    );
  });

  it('should verify submit-before-close lock order (pg_blocking_pids), post-lock deadline expiry, concurrent active-app prevention, concurrent idempotency, and audit/finalize rollback', async () => {
    // 1. Submit-before-close lock order (Scenario B with pg_blocking_pids)
    const vacB = await seedOpenVacancy();
    const shareHeld = createDeferred<void>();
    const releaseSubmit = createDeferred<void>();
    const realCandRepoA = new PrismaCandidateRepository(prismaA);

    const pausedSubmit = buildSubmitUseCase(prismaA, {
      candidateRepo: {
        ...realCandRepoA,
        async findOrCreateByEmail(profile, tx) {
          shareHeld.resolve();
          await withTimeout(releaseSubmit.promise, 5000, 'releaseSubmit');
          return realCandRepoA.findOrCreateByEmail(profile, tx);
        },
      } as unknown as PrismaCandidateRepository,
    });

    const submitP = pausedSubmit.execute(makeCommand(vacB.slug));
    await withTimeout(shareHeld.promise, 5000, 'shareHeld');

    const uowB = new PrismaUnitOfWork(prismaB);
    const closeP = uowB.execute(async (tx) => {
      const repoB = new PrismaJobVacancyRepository(prismaB);
      const v = await repoB.findByIdForUpdate(vacB.id, tx);
      assert.ok(v);
      v.close(creatorUserId, new Date('2026-12-03T10:02:00.000Z'));
      await repoB.save(v, tx);
    });

    const blockingB = await waitForBlockingPids(prismaA);
    assert.ok(blockingB.length > 0, 'Expected close FOR UPDATE to block behind submit FOR SHARE');
    releaseSubmit.resolve();

    const submitResB = await submitP;
    await closeP;
    assert.strictEqual(submitResB.replayed, false);
    const closedVacB = await prismaA.jobVacancy.findUniqueOrThrow({ where: { id: vacB.id } });
    assert.strictEqual(closedVacB.status, 'CLOSED');

    // 2. Deadline passes while waiting on vacancy lock -> fresh post-lock clock rejects!
    const dlTime = new Date('2026-12-03T10:10:00.000Z');
    const dlVac = await seedOpenVacancy({ closingAt: dlTime });
    let clockNow = new Date('2026-12-03T10:09:59.000Z');
    const dlLockHeld = createDeferred<void>();
    const dlRelease = createDeferred<void>();

    const dlBlocker = uowB.execute(async (tx) => {
      await new PrismaJobVacancyRepository(prismaB).findByIdForUpdate(dlVac.id, tx);
      dlLockHeld.resolve();
      await withTimeout(dlRelease.promise, 5000, 'dlRelease');
    });
    await withTimeout(dlLockHeld.promise, 5000, 'dlLockHeld');
    const dlSubmitP = buildSubmitUseCase(prismaA, {
      clock: { now: () => clockNow },
    }).execute(makeCommand(dlVac.slug));
    const dlBlocking = await waitForBlockingPids(prismaA);
    assert.ok(dlBlocking.length > 0);
    // Advance clock to exact exclusive deadline while submit is waiting on FOR SHARE
    clockNow = dlTime;
    dlRelease.resolve();
    await dlBlocker;
    await assert.rejects(() => dlSubmitP, VacancyNotOpenForApplicationException);

    // 3. Concurrent active-application prevention (same email + same vacancy + DIFFERENT idempotency keys)
    const activeVac = await seedOpenVacancy();
    const activeEmail = `race.${randomUUID().slice(0, 8)}@example.com`;
    const settledActive = await Promise.allSettled([
      buildSubmitUseCase(prismaA).execute(makeCommand(activeVac.slug, { candidateEmail: activeEmail })),
      buildSubmitUseCase(prismaB).execute(makeCommand(activeVac.slug, { candidateEmail: activeEmail })),
    ]);
    const activeWins = settledActive.filter((s) => s.status === 'fulfilled');
    const activeLosses = settledActive.filter((s) => s.status === 'rejected');
    assert.strictEqual(activeWins.length, 1);
    assert.strictEqual(activeLosses.length, 1);
    assert.ok(activeLosses[0]!.reason instanceof ApplicationAlreadyActiveException);

    // 4. Concurrent same-key same-hash idempotency on separate connections -> 1 created + 1 replay
    const idemVac = await seedOpenVacancy();
    const sharedCmd = makeCommand(idemVac.slug);
    const [idem1, idem2] = await Promise.all([
      buildSubmitUseCase(prismaA).execute(sharedCmd),
      buildSubmitUseCase(prismaB).execute(sharedCmd),
    ]);
    assert.deepStrictEqual(idem1.response, idem2.response);
    assert.strictEqual([idem1.replayed, idem2.replayed].filter(Boolean).length, 1);

    // 5. Real PostgreSQL atomic rollback on audit failure AND idempotency finalization failure
    const auditFailCmd = makeCommand(idemVac.slug);
    await assert.rejects(
      () =>
        buildSubmitUseCase(prismaA, {
          auditRepo: {
            append: async () => {
              throw new Error('PG_AUDIT_FAIL');
            },
          },
        }).execute(auditFailCmd),
      (err: unknown) => err instanceof Error && err.message === 'PG_AUDIT_FAIL',
    );
    assert.strictEqual(
      await prismaA.candidateProfile.findUnique({
        where: { email: auditFailCmd.candidateEmail.trim().toLowerCase() },
      }),
      null,
    );

    const finalizeFailCmd = makeCommand(idemVac.slug);
    const realIdemA = new PrismaIdempotencyRepository(prismaA);
    await assert.rejects(
      () =>
        buildSubmitUseCase(prismaA, {
          idempotencyRepo: {
            claimAtomic: (p, tx) => realIdemA.claimAtomic(p, tx),
            findByScopeAndKey: (s, k, tx) => realIdemA.findByScopeAndKey(s, k, tx),
            deleteExpiredRecords: (d) => realIdemA.deleteExpiredRecords(d),
            finalize: async () => {
              throw new Error('PG_FINALIZE_FAIL');
            },
          },
        }).execute(finalizeFailCmd),
      (err: unknown) => err instanceof Error && err.message === 'PG_FINALIZE_FAIL',
    );
    assert.strictEqual(
      await prismaA.candidateProfile.findUnique({
        where: { email: finalizeFailCmd.candidateEmail.trim().toLowerCase() },
      }),
      null,
    );
  });

  it('should enforce concurrent same-key different-fingerprint conflict with pg_blocking_pids and losing quarantine file cleanup (R-09 §10)', async () => {
    const vac = await seedOpenVacancy();
    const sharedKey = `idem-conflict-conc-${randomUUID()}`;
    const cmdA = makeCommand(vac.slug, {
      idempotencyKey: sharedKey,
      candidateName: 'Alice Concurrent Winner',
      candidateEmail: `alice.conc.${randomUUID().slice(0, 8)}@example.com`,
      coverLetter: 'Original payload A',
    });
    const cmdB = makeCommand(vac.slug, {
      idempotencyKey: sharedKey,
      candidateName: 'Bob Concurrent Conflict',
      candidateEmail: `bob.conc.${randomUUID().slice(0, 8)}@example.com`,
      coverLetter: 'Mutated payload B',
    });

    const claimEntered = createDeferred<void>();
    const allowCommit = createDeferred<void>();
    const realAuditA = new PrismaBusinessAuditLogRepository(prismaA);
    const savedKeysA: string[] = [];
    const savedKeysB: string[] = [];
    const realStorageA = makeStorageAdapter();
    const realStorageB = makeStorageAdapter();

    const useCaseA = buildSubmitUseCase(prismaA, {
      fileStorage: {
        saveToQuarantine: async (input) => {
          const res = await realStorageA.saveToQuarantine(input);
          savedKeysA.push(res.storageKey);
          return res;
        },
        moveToClean: (k) => realStorageA.moveToClean(k),
        deleteFile: (k) => realStorageA.deleteFile(k),
      },
      auditRepo: {
        append: async (entry, tx) => {
          await realAuditA.append(entry, tx);
          claimEntered.resolve();
          await allowCommit.promise;
        },
      },
    });

    const useCaseB = buildSubmitUseCase(prismaB, {
      fileStorage: {
        saveToQuarantine: async (input) => {
          const res = await realStorageB.saveToQuarantine(input);
          savedKeysB.push(res.storageKey);
          return res;
        },
        moveToClean: (k) => realStorageB.moveToClean(k),
        deleteFile: (k) => realStorageB.deleteFile(k),
      },
    });

    const promiseA = useCaseA.execute(cmdA);
    await withTimeout(claimEntered.promise, 5_000, 'Request A claim/audit gate');

    const promiseB = useCaseB.execute(cmdB);
    const blocking = await waitForBlockingPids(prismaA, 120, 25);
    assert.ok(
      blocking.length > 0,
      'Expected Request B to block on Request A idempotency row lock in PostgreSQL (pg_blocking_pids)',
    );

    allowCommit.resolve();
    const [resA, resB] = await Promise.allSettled([promiseA, promiseB]);
    assert.strictEqual(resA.status, 'fulfilled');
    assert.strictEqual(resA.value.replayed, false);
    assert.strictEqual(resB.status, 'rejected');
    assert.ok(
      resB.reason instanceof IdempotencyPayloadConflictException,
      `Expected IdempotencyPayloadConflictException, got: ${String(resB.reason)}`,
    );

    const appId = resA.value.response.applicationId;
    const candId = resA.value.response.candidateId;
    assert.strictEqual(
      await prismaA.jobApplication.count({ where: { vacancyId: vac.id } }),
      1,
    );
    assert.strictEqual(
      await prismaA.candidateProfile.count({
        where: {
          email: {
            in: [
              cmdA.candidateEmail.trim().toLowerCase(),
              cmdB.candidateEmail.trim().toLowerCase(),
            ],
          },
        },
      }),
      1,
    );
    assert.strictEqual(
      await prismaA.candidateDocument.count({ where: { applicationId: appId } }),
      1,
    );
    assert.strictEqual(
      await prismaA.applicationStageHistory.count({ where: { applicationId: appId } }),
      1,
    );
    assert.strictEqual(
      await prismaA.businessAuditLog.count({ where: { resourceId: appId } }),
      1,
    );
    assert.strictEqual(
      await prismaA.emailOutbox.count({
        where: { recipient: cmdA.candidateEmail.trim().toLowerCase() },
      }),
      1,
    );
    const idemRows = await prismaA.idempotencyRecord.findMany({
      where: { scope: 'public_application_submit', idempotencyKey: sharedKey },
    });
    assert.strictEqual(idemRows.length, 1);
    assert.strictEqual(idemRows[0]!.status, 'COMPLETED');
    assert.strictEqual(candId, resA.value.response.candidateId);

    // Winning file intact, losing quarantine file compensated
    assert.strictEqual(savedKeysA.length, 1);
    assert.strictEqual(savedKeysB.length, 1);
    await assert.doesNotReject(() =>
      fs.stat(path.join(tempStorageRoot, ...savedKeysA[0]!.split('/'))),
    );
    await assert.rejects(() =>
      fs.stat(path.join(tempStorageRoot, ...savedKeysB[0]!.split('/'))),
    );
  });

  it('should allow waiting same-key request to acquire new claim and succeed after first claim rolls back with full compensation (R-09 §11)', async () => {
    const vac = await seedOpenVacancy();
    const sharedKey = `idem-rollback-wait-${randomUUID()}`;
    const sharedCmd = makeCommand(vac.slug, {
      idempotencyKey: sharedKey,
      candidateEmail: `waiter.rb.${randomUUID().slice(0, 8)}@example.com`,
    });

    const claimEntered = createDeferred<void>();
    const triggerRollback = createDeferred<void>();
    const realAuditA = new PrismaBusinessAuditLogRepository(prismaA);
    const savedKeysA: string[] = [];
    const savedKeysB: string[] = [];
    const realStorageA = makeStorageAdapter();
    const realStorageB = makeStorageAdapter();

    const useCaseA = buildSubmitUseCase(prismaA, {
      fileStorage: {
        saveToQuarantine: async (input) => {
          const res = await realStorageA.saveToQuarantine(input);
          savedKeysA.push(res.storageKey);
          return res;
        },
        moveToClean: (k) => realStorageA.moveToClean(k),
        deleteFile: (k) => realStorageA.deleteFile(k),
      },
      auditRepo: {
        append: async (entry, tx) => {
          await realAuditA.append(entry, tx);
          claimEntered.resolve();
          await triggerRollback.promise;
          throw new Error('CONTROLLED_FIRST_CLAIM_FAILURE');
        },
      },
    });

    const useCaseB = buildSubmitUseCase(prismaB, {
      fileStorage: {
        saveToQuarantine: async (input) => {
          const res = await realStorageB.saveToQuarantine(input);
          savedKeysB.push(res.storageKey);
          return res;
        },
        moveToClean: (k) => realStorageB.moveToClean(k),
        deleteFile: (k) => realStorageB.deleteFile(k),
      },
    });

    const promiseA = useCaseA.execute(sharedCmd);
    await withTimeout(claimEntered.promise, 5_000, 'Request A entered tx');

    const promiseB = useCaseB.execute(sharedCmd);
    const blocking = await waitForBlockingPids(prismaA, 120, 25);
    assert.ok(
      blocking.length > 0,
      'Expected Request B to wait on Request A uncommitted idempotency claim (pg_blocking_pids)',
    );

    triggerRollback.resolve();
    const [resA, resB] = await Promise.allSettled([promiseA, promiseB]);
    assert.strictEqual(resA.status, 'rejected');
    assert.ok(
      resA.reason instanceof Error &&
        resA.reason.message === 'CONTROLLED_FIRST_CLAIM_FAILURE',
    );
    assert.strictEqual(resB.status, 'fulfilled');
    assert.strictEqual(resB.value.replayed, false);

    const appId = resB.value.response.applicationId;
    assert.strictEqual(
      await prismaA.jobApplication.count({ where: { vacancyId: vac.id } }),
      1,
    );
    assert.strictEqual(
      await prismaA.candidateDocument.count({ where: { applicationId: appId } }),
      1,
    );
    assert.strictEqual(
      await prismaA.applicationStageHistory.count({ where: { applicationId: appId } }),
      1,
    );
    assert.strictEqual(
      await prismaA.businessAuditLog.count({ where: { resourceId: appId } }),
      1,
    );
    assert.strictEqual(
      await prismaA.emailOutbox.count({
        where: { recipient: sharedCmd.candidateEmail.trim().toLowerCase() },
      }),
      1,
    );
    const idemRows = await prismaA.idempotencyRecord.findMany({
      where: { scope: 'public_application_submit', idempotencyKey: sharedKey },
    });
    assert.strictEqual(idemRows.length, 1);
    assert.strictEqual(idemRows[0]!.status, 'COMPLETED');
    assert.strictEqual(
      await prismaA.idempotencyRecord.count({
        where: { scope: 'public_application_submit', status: 'PROCESSING' },
      }),
      0,
    );

    // Request A file compensated; Request B file intact and linked to committed document
    assert.strictEqual(savedKeysA.length, 1);
    assert.strictEqual(savedKeysB.length, 1);
    await assert.rejects(() =>
      fs.stat(path.join(tempStorageRoot, ...savedKeysA[0]!.split('/'))),
    );
    await assert.doesNotReject(() =>
      fs.stat(path.join(tempStorageRoot, ...savedKeysB[0]!.split('/'))),
    );
    const doc = await prismaA.candidateDocument.findFirst({
      where: { applicationId: appId },
    });
    assert.strictEqual(doc?.storageKey, savedKeysB[0]);
  });

  it('should exhaust MAX_APPLICATION_NUMBER_ATTEMPTS=5 across fresh transactions on real PostgreSQL without retrying unrelated unique violations (R-09 §12)', async () => {
    const vac = await seedOpenVacancy();
    const realStorage = makeStorageAdapter();

    // Seed an existing committed application whose applicationNumber we will collide against
    const seedCmd = makeCommand(vac.slug, {
      candidateEmail: `seed.collision.${randomUUID().slice(0, 8)}@example.com`,
    });
    const seedResult = await buildSubmitUseCase(prismaA).execute(seedCmd);
    const existingAppNum = seedResult.response.applicationNumber;
    const seedDoc = await prismaA.candidateDocument.findFirstOrThrow({
      where: { applicationId: seedResult.response.applicationId },
    });
    await assert.doesNotReject(() =>
      fs.stat(path.join(tempStorageRoot, ...seedDoc.storageKey.split('/'))),
    );

    // Exhaust all 5 attempts with always-colliding applicationNumber
    let generateCalls = 0;
    let txCalls = 0;
    const savedExhaustKeys: string[] = [];
    const realUow = new PrismaUnitOfWork(prismaA);
    const exhaustCmd = makeCommand(vac.slug, {
      candidateEmail: `exhaust.${randomUUID().slice(0, 8)}@example.com`,
    });

    await assert.rejects(
      () =>
        buildSubmitUseCase(prismaA, {
          unitOfWork: {
            execute: async (work) => {
              txCalls += 1;
              return realUow.execute(work);
            },
            acquireAdvisoryLock: (k1, k2, tx) =>
              realUow.acquireAdvisoryLock(k1, k2, tx),
          },
          applicationNumberGenerator: {
            generate: () => {
              generateCalls += 1;
              return ApplicationNumber.create(existingAppNum);
            },
          },
          fileStorage: {
            saveToQuarantine: async (input) => {
              const res = await realStorage.saveToQuarantine(input);
              savedExhaustKeys.push(res.storageKey);
              return res;
            },
            moveToClean: (k) => realStorage.moveToClean(k),
            deleteFile: (k) => realStorage.deleteFile(k),
          },
        }).execute(exhaustCmd),
      (err: unknown) =>
        err instanceof ApplicationNumberGenerationExhaustedException,
    );

    // Exactly 5 attempts across 5 fresh transactions; no 6th attempt
    assert.strictEqual(generateCalls, 5);
    assert.strictEqual(txCalls, 5);

    // Zero new records committed; pre-existing collision record & file untouched
    assert.strictEqual(
      await prismaA.jobApplication.count({ where: { vacancyId: vac.id } }),
      1,
    );
    assert.strictEqual(
      await prismaA.candidateProfile.findUnique({
        where: { email: exhaustCmd.candidateEmail.trim().toLowerCase() },
      }),
      null,
    );
    assert.strictEqual(
      await prismaA.idempotencyRecord.findUnique({
        where: {
          scope_idempotencyKey: {
            scope: 'public_application_submit',
            idempotencyKey: exhaustCmd.idempotencyKey,
          },
        },
      }),
      null,
    );
    assert.strictEqual(savedExhaustKeys.length, 1);
    await assert.rejects(() =>
      fs.stat(path.join(tempStorageRoot, ...savedExhaustKeys[0]!.split('/'))),
    );
    await assert.doesNotReject(() =>
      fs.stat(path.join(tempStorageRoot, ...seedDoc.storageKey.split('/'))),
    );

    // Unrelated unique violation (active application for same candidate+vacancy) MUST NOT be retried
    let unrelatedTxCalls = 0;
    const dupActiveCmd = makeCommand(vac.slug, {
      candidateEmail: seedCmd.candidateEmail,
    });
    await assert.rejects(
      () =>
        buildSubmitUseCase(prismaA, {
          unitOfWork: {
            execute: async (work) => {
              unrelatedTxCalls += 1;
              return realUow.execute(work);
            },
            acquireAdvisoryLock: (k1, k2, tx) =>
              realUow.acquireAdvisoryLock(k1, k2, tx),
          },
        }).execute(dupActiveCmd),
      (err: unknown) => err instanceof ApplicationAlreadyActiveException,
    );
    assert.strictEqual(unrelatedTxCalls, 1);
  });

  it('should verify single-SQL snapshot coherence and concurrent recruiter reassignment authorization in GetCandidateDetailUseCase (R-09 §13)', async () => {
    const recAId = randomUUID();
    const recBId = randomUUID();
    const hrId = randomUUID();
    await prismaA.user.createMany({
      data: [
        {
          id: recAId,
          email: `reca.conc.${recAId.slice(0, 6)}@stage4b6.local`,
          username: `reca_${recAId.slice(0, 6)}`,
          name: 'Recruiter A Conc',
          status: UserStatus.ACTIVE,
        },
        {
          id: recBId,
          email: `recb.conc.${recBId.slice(0, 6)}@stage4b6.local`,
          username: `recb_${recBId.slice(0, 6)}`,
          name: 'Recruiter B Conc',
          status: UserStatus.ACTIVE,
        },
        {
          id: hrId,
          email: `hr.conc.${hrId.slice(0, 6)}@stage4b6.local`,
          username: `hr_${hrId.slice(0, 6)}`,
          name: 'HR Manager Conc',
          status: UserStatus.ACTIVE,
        },
      ],
    });

    const vac1 = await seedOpenVacancy();
    const vac2 = await seedOpenVacancy();
    const email = `cand.reassign.conc.${randomUUID().slice(0, 8)}@example.com`;
    const sub1 = await buildSubmitUseCase(prismaA).execute(
      makeCommand(vac1.slug, { candidateEmail: email }),
    );
    const sub2 = await buildSubmitUseCase(prismaA).execute(
      makeCommand(vac2.slug, { candidateEmail: email }),
    );
    const candidateId = sub1.response.candidateId;
    assert.strictEqual(sub2.response.candidateId, candidateId);

    // Initial state: both applications assigned to Recruiter A (Recruiter B has 0)
    await prismaA.jobApplication.updateMany({
      where: { candidateId },
      data: { assignedRecruiterId: recAId },
    });

    // Instrument a dedicated PrismaClient to verify findScopedDetailById executes as ONE single SQL statement
    const observedSql: string[] = [];
    const instrumentedPrisma = new PrismaClient({
      datasources: { db: { url: disposable.databaseUrl } },
      log: [{ emit: 'event', level: 'query' }],
    });
    instrumentedPrisma.$on('query', (event) => {
      observedSql.push(event.query);
    });
    await instrumentedPrisma.$connect();

    try {
      const repoInstrumented = new PrismaCandidateRepository(
        instrumentedPrisma as unknown as PrismaService,
      );
      const getDetail = new GetCandidateDetailUseCase(repoInstrumented);

      const recAActor: ActorContext = {
        userId: recAId,
        sessionId: randomUUID(),
        activeRoles: ['recruiter'],
        effectivePermissions: ['candidates.read', 'candidates.read_pii'],
      };
      const recBActor: ActorContext = {
        userId: recBId,
        sessionId: randomUUID(),
        activeRoles: ['recruiter'],
        effectivePermissions: ['candidates.read', 'candidates.read_pii'],
      };
      const hrActor: ActorContext = {
        userId: hrId,
        sessionId: randomUUID(),
        activeRoles: ['hr-manager'],
        effectivePermissions: ['candidates.read', 'candidates.read_pii'],
      };

      // Begin an uncommitted reassignment transaction on prismaB: move ALL apps from RecA -> RecB
      const txUpdated = createDeferred<void>();
      const allowTxCommit = createDeferred<void>();
      const reassignTx = prismaB.$transaction(async (tx) => {
        await tx.jobApplication.updateMany({
          where: { candidateId },
          data: { assignedRecruiterId: recBId },
        });
        txUpdated.resolve();
        await allowTxCommit.promise;
      });

      await withTimeout(txUpdated.promise, 5_000, 'Reassignment tx updated rows');

      // While reassignment is UNCOMMITTED:
      // - RecA must observe coherent pre-reassignment state (authorized, count=2) in ONE SQL statement
      observedSql.length = 0;
      const preRecA = await getDetail.execute({ actor: recAActor, candidateId });
      assert.strictEqual(
        observedSql.length,
        1,
        `Expected findScopedDetailById to execute as 1 SQL statement, observed ${observedSql.length}`,
      );
      assert.strictEqual(preRecA.id, candidateId);
      assert.strictEqual(preRecA.applicationCount, 2);

      // - RecB must be denied (uniform PermissionDeniedException, zero PII)
      await assert.rejects(
        () => getDetail.execute({ actor: recBActor, candidateId }),
        (err: unknown) => err instanceof PermissionDeniedException,
      );
      // - Nonexistent candidate for RecB produces identical PermissionDeniedException
      await assert.rejects(
        () => getDetail.execute({ actor: recBActor, candidateId: randomUUID() }),
        (err: unknown) => err instanceof PermissionDeniedException,
      );

      // Commit the reassignment
      allowTxCommit.resolve();
      await reassignTx;

      // After COMMIT:
      // - RecA must be denied (no longer assigned to any application)
      await assert.rejects(
        () => getDetail.execute({ actor: recAActor, candidateId }),
        (err: unknown) => err instanceof PermissionDeniedException,
      );
      // - RecB must observe coherent post-reassignment state (authorized, count=2) in ONE SQL statement
      observedSql.length = 0;
      const postRecB = await getDetail.execute({ actor: recBActor, candidateId });
      assert.strictEqual(observedSql.length, 1);
      assert.strictEqual(postRecB.id, candidateId);
      assert.strictEqual(postRecB.applicationCount, 2);
      // - HR Manager continues to see complete count (2)
      const hrDetail = await getDetail.execute({ actor: hrActor, candidateId });
      assert.strictEqual(hrDetail.applicationCount, 2);
    } finally {
      await instrumentedPrisma.$disconnect();
    }
  });
});
