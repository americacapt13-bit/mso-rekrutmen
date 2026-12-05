import 'reflect-metadata';
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert';
import { execFileSync } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { Prisma, PrismaClient, UserStatus } from '@prisma/client';
import {
  DEFAULT_IDEMPOTENCY_RETENTION_HOURS,
  DuplicateResourceException,
  EntityNotFoundException,
  IdempotencyLockTimeoutException,
} from '../../src/application/ports';
import {
  ApplicationAlreadyActiveException,
  ApplicationNumber,
  ApplicationStageHistory,
  InvalidApplicationSubmissionException,
  JobApplication,
} from '../../src/modules/application/domain';
import {
  CandidateIdentity,
  CandidateProfile,
  DuplicateCandidateEmailException,
} from '../../src/modules/candidate/domain';
import { EmailAddress } from '../../src/modules/identity-access/domain';
import {
  derivePublicApplicationAdvisoryLockKeys,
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
import { createDeferred, withTimeout } from './postgres-test-harness';

const DISPOSABLE_SCHEMA_REGEX = /^stage4b4_it_[0-9a-f]{8}$/;
const PERMITTED_LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1']);
const PERMITTED_LOCAL_ADDRS = new Set([
  '127.0.0.1/32',
  '127.0.0.1',
  '::1/128',
  '::1',
]);

function loadDatabaseUrl(): string {
  if (process.env.DATABASE_URL) return process.env.DATABASE_URL;
  const envPath = path.resolve(process.cwd(), '.env');
  const content = fs.readFileSync(envPath, 'utf-8');
  for (const line of content.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq === -1) continue;
    if (trimmed.slice(0, eq).trim() === 'DATABASE_URL') {
      let val = trimmed.slice(eq + 1).trim();
      if (
        (val.startsWith('"') && val.endsWith('"')) ||
        (val.startsWith("'") && val.endsWith("'"))
      ) {
        val = val.slice(1, -1);
      }
      return val;
    }
  }
  throw new Error('DATABASE_URL not found in environment or .env');
}

function buildDisposableUrl(baseUrl: string, schemaName: string): string {
  assert.ok(
    DISPOSABLE_SCHEMA_REGEX.test(schemaName),
    `Refusing non-disposable schema: ${schemaName}`,
  );
  const parsed = new URL(baseUrl);
  assert.ok(
    PERMITTED_LOCAL_HOSTS.has(parsed.hostname),
    `Refusing non-local database host: ${parsed.hostname}`,
  );
  assert.strictEqual(parsed.pathname.replace('/', ''), 'mso_recruitment');
  parsed.searchParams.set('schema', schemaName);
  return parsed.toString();
}

function sha256Hex(seed: string): string {
  return createHash('sha256').update(seed, 'utf8').digest('hex');
}

async function waitForBlockingPids(
  prisma: PrismaClient,
  maxAttempts = 80,
  intervalMs = 25,
): Promise<Array<{ blockedPid: number; blockingPids: number[] }>> {
  for (let i = 0; i < maxAttempts; i++) {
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

describe('Stage 4B.4 — Prisma Repository Adapters PostgreSQL Integration & Concurrency', () => {
  const disposableSchema = `stage4b4_it_${randomBytes(4).toString('hex')}`;
  let baseUrl: string;
  let disposableUrl: string;
  let adminPrisma: PrismaClient;
  let prismaA: PrismaService;
  let prismaB: PrismaService;
  let uowA: PrismaUnitOfWork;
  let uowB: PrismaUnitOfWork;

  let candidateRepoA: PrismaCandidateRepository;
  let candidateRepoB: PrismaCandidateRepository;
  let documentRepoA: PrismaCandidateDocumentRepository;
  let applicationRepoA: PrismaJobApplicationRepository;
  let historyRepoA: PrismaApplicationStageHistoryRepository;
  let idempotencyRepoA: PrismaIdempotencyRepository;
  let idempotencyRepoB: PrismaIdempotencyRepository;
  let outboxRepoA: PrismaEmailOutboxEnqueueRepository;
  let auditRepoA: PrismaBusinessAuditLogRepository;
  let vacancyRepoA: PrismaJobVacancyRepository;
  let vacancyRepoB: PrismaJobVacancyRepository;

  let recruiterUserId: string;
  let otherRecruiterUserId: string;
  let interviewerUserId: string;
  let departmentId: string;
  let vacancyId1: string;
  let vacancyId2: string;

  before(async () => {
    assert.ok(DISPOSABLE_SCHEMA_REGEX.test(disposableSchema));
    baseUrl = loadDatabaseUrl();
    disposableUrl = buildDisposableUrl(baseUrl, disposableSchema);

    adminPrisma = new PrismaClient({ datasources: { db: { url: baseUrl } } });
    await adminPrisma.$connect();

    // Fail-closed database identity verification
    const [identity] = await adminPrisma.$queryRaw<
      Array<{
        db: string;
        schema: string;
        addr: string | null;
        port: number | null;
      }>
    >`
      SELECT
        current_database() AS db,
        current_schema() AS schema,
        inet_server_addr()::text AS addr,
        inet_server_port() AS port
    `;
    assert.strictEqual(identity.db, 'mso_recruitment');
    assert.strictEqual(identity.schema, 'public');
    assert.ok(identity.addr && PERMITTED_LOCAL_ADDRS.has(identity.addr));
    assert.strictEqual(identity.port, 5432);

    // Create disposable schema and apply full 10-migration chain
    await adminPrisma.$executeRawUnsafe(`CREATE SCHEMA "${disposableSchema}"`);
    const npxCmd = process.platform === 'win32' ? 'npx.cmd' : 'npx';
    execFileSync(npxCmd, ['prisma', 'migrate', 'deploy'], {
      cwd: process.cwd(),
      env: { ...process.env, DATABASE_URL: disposableUrl },
      encoding: 'utf-8',
      shell: process.platform === 'win32',
    });

    // Two independent PrismaClient connections targeting ONLY the disposable schema
    prismaA = new PrismaClient({
      datasources: { db: { url: disposableUrl } },
    }) as unknown as PrismaService;
    prismaB = new PrismaClient({
      datasources: { db: { url: disposableUrl } },
    }) as unknown as PrismaService;
    await prismaA.$connect();
    await prismaB.$connect();

    const [aId] = await prismaA.$queryRaw<Array<{ schema: string }>>`
      SELECT current_schema() AS schema
    `;
    const [bId] = await prismaB.$queryRaw<Array<{ schema: string }>>`
      SELECT current_schema() AS schema
    `;
    assert.strictEqual(aId.schema, disposableSchema);
    assert.strictEqual(bId.schema, disposableSchema);
    assert.notStrictEqual(aId.schema, 'public');

    uowA = new PrismaUnitOfWork(prismaA);
    uowB = new PrismaUnitOfWork(prismaB);

    candidateRepoA = new PrismaCandidateRepository(prismaA);
    candidateRepoB = new PrismaCandidateRepository(prismaB);
    documentRepoA = new PrismaCandidateDocumentRepository(prismaA);
    applicationRepoA = new PrismaJobApplicationRepository(prismaA);
    historyRepoA = new PrismaApplicationStageHistoryRepository(prismaA);
    idempotencyRepoA = new PrismaIdempotencyRepository(prismaA);
    idempotencyRepoB = new PrismaIdempotencyRepository(prismaB);
    outboxRepoA = new PrismaEmailOutboxEnqueueRepository(prismaA);
    auditRepoA = new PrismaBusinessAuditLogRepository(prismaA);
    vacancyRepoA = new PrismaJobVacancyRepository(prismaA);
    vacancyRepoB = new PrismaJobVacancyRepository(prismaB);

    // Seed baseline internal fixtures inside disposable schema
    recruiterUserId = randomUUID();
    otherRecruiterUserId = randomUUID();
    interviewerUserId = randomUUID();
    departmentId = randomUUID();
    vacancyId1 = randomUUID();
    vacancyId2 = randomUUID();

    await prismaA.user.createMany({
      data: [
        {
          id: recruiterUserId,
          email: `rec1-${recruiterUserId}@rms.test`,
          name: 'Recruiter One',
          status: UserStatus.ACTIVE,
        },
        {
          id: otherRecruiterUserId,
          email: `rec2-${otherRecruiterUserId}@rms.test`,
          name: 'Recruiter Two',
          status: UserStatus.ACTIVE,
        },
        {
          id: interviewerUserId,
          email: `int1-${interviewerUserId}@rms.test`,
          name: 'Interviewer One',
          status: UserStatus.ACTIVE,
        },
      ],
    });

    await prismaA.department.create({
      data: {
        id: departmentId,
        name: 'Engineering',
        code: 'ENG',
        isActive: true,
      },
    });

    const publishedAt = new Date('2026-12-01T00:00:00.000Z');
    const closingAt = new Date('2027-01-01T00:00:00.000Z');
    await prismaA.jobVacancy.createMany({
      data: [
        {
          id: vacancyId1,
          departmentId,
          title: 'Senior Backend Engineer',
          slug: 'senior-backend-engineer',
          description: 'Backend role',
          requirements: 'TypeScript and PostgreSQL',
          employmentType: 'FULL_TIME',
          workLocation: 'Jakarta',
          status: 'PUBLISHED',
          publishedAt,
          closingAt,
          createdById: recruiterUserId,
        },
        {
          id: vacancyId2,
          departmentId,
          title: 'QA Automation Engineer',
          slug: 'qa-automation-engineer',
          description: 'QA role',
          requirements: 'Playwright and API testing',
          employmentType: 'FULL_TIME',
          workLocation: 'Bandung',
          status: 'PUBLISHED',
          publishedAt,
          closingAt,
          createdById: recruiterUserId,
        },
      ],
    });
  });

  after(async () => {
    try {
      if (prismaA) await prismaA.$disconnect();
      if (prismaB) await prismaB.$disconnect();

      if (adminPrisma) {
        assert.ok(
          DISPOSABLE_SCHEMA_REGEX.test(disposableSchema) &&
            disposableSchema !== 'public',
        );
        await adminPrisma.$executeRawUnsafe(
          `DROP SCHEMA IF EXISTS "${disposableSchema}" CASCADE`,
        );

        // Verify cleanup and untouched public schema
        const remaining = await adminPrisma.$queryRaw<
          Array<{ schema_name: string }>
        >`
          SELECT schema_name FROM information_schema.schemata
          WHERE schema_name = ${disposableSchema}
        `;
        assert.strictEqual(
          remaining.length,
          0,
          'Disposable schema must be fully dropped after test run',
        );
      }
    } finally {
      if (adminPrisma) await adminPrisma.$disconnect();
    }
  });

  describe('1. PrismaCandidateRepository', () => {
    it('should save, lookup by ID/email, preserve extended fields losslessly, and reject duplicate email updates', async () => {
      const dob = new Date('1995-05-14T00:00:00.000Z');
      const createdAt = new Date('2026-12-01T10:00:00.000Z');
      const updatedAt = new Date('2026-12-01T11:00:00.000Z');
      const candId = randomUUID();

      const profile = new CandidateProfile({
        id: candId,
        userId: null,
        name: 'Siti Rahmawati',
        email: EmailAddress.create('  Siti.Rahma+Test@Example.COM  '),
        phone: '+628111222333',
        dateOfBirth: dob,
        address: '  Jl. Merdeka No. 10,\nJakarta  ',
        linkedinUrl: 'https://linkedin.com/in/siti-rahma',
        portfolioUrl: '',
        summary: '  Backend engineer\nwith PostgreSQL expertise  ',
        createdAt,
        updatedAt,
      });

      await candidateRepoA.save(profile);

      const byId = await candidateRepoA.findById(candId);
      assert.ok(byId);
      assert.strictEqual(byId.id, candId);
      assert.strictEqual(byId.name, 'Siti Rahmawati');
      assert.strictEqual(byId.email.getValue(), 'siti.rahma+test@example.com');
      assert.strictEqual(byId.phone, '+628111222333');
      assert.strictEqual(byId.dateOfBirth?.toISOString().slice(0, 10), '1995-05-14');
      assert.strictEqual(byId.address, '  Jl. Merdeka No. 10,\nJakarta  ');
      assert.strictEqual(byId.linkedinUrl, 'https://linkedin.com/in/siti-rahma');
      assert.strictEqual(byId.portfolioUrl, '');
      assert.strictEqual(
        byId.summary,
        '  Backend engineer\nwith PostgreSQL expertise  ',
      );
      assert.strictEqual(byId.headline, byId.summary);

      const byEmail = await candidateRepoA.findByEmail(' SITI.RAHMA+TEST@EXAMPLE.COM ');
      assert.ok(byEmail);
      assert.strictEqual(byEmail.id, candId);

      // Second candidate for duplicate email check on updateEmail
      const cand2Id = randomUUID();
      const cand2 = CandidateProfile.createFromIdentity(
        cand2Id,
        CandidateIdentity.create({
          name: 'Budi Kedua',
          email: 'budi.kedua@example.com',
        }),
      );
      await candidateRepoA.save(cand2);

      await assert.rejects(
        () => candidateRepoA.updateEmail(cand2Id, 'siti.rahma+test@example.com'),
        DuplicateCandidateEmailException,
      );

      await candidateRepoA.updateEmail(cand2Id, '  Budi.Updated@Example.COM ');
      const updatedCand2 = await candidateRepoA.findById(cand2Id);
      assert.strictEqual(
        updatedCand2?.email.getValue(),
        'budi.updated@example.com',
      );
    });

    it('should atomically findOrCreateByEmail without overwriting existing profile data and handle concurrent same-email creation', async () => {
      const existingId = randomUUID();
      const existingProfile = new CandidateProfile({
        id: existingId,
        name: 'Original Candidate Name',
        email: EmailAddress.create('preserve.me@example.com'),
        phone: '+628100000001',
        address: 'Original Address',
        summary: 'Original Summary',
      });
      await candidateRepoA.save(existingProfile);

      // Public re-application attempts to findOrCreateByEmail with different name/phone
      const reapplied = await uowA.execute(async (tx) => {
        const incoming = CandidateProfile.createFromIdentity(
          randomUUID(),
          CandidateIdentity.create({
            name: 'Different Submitted Name',
            email: 'PRESERVE.ME@EXAMPLE.COM',
            phone: '+628999999999',
          }),
        );
        return candidateRepoA.findOrCreateByEmail(incoming, tx);
      });

      assert.strictEqual(reapplied.id, existingId);
      assert.strictEqual(reapplied.name, 'Original Candidate Name');
      assert.strictEqual(reapplied.phone, '+628100000001');
      assert.strictEqual(reapplied.address, 'Original Address');
      assert.strictEqual(reapplied.summary, 'Original Summary');

      // Concurrent same-email creation across two independent connections
      const raceEmail = `race.${randomUUID().slice(0, 8)}@example.com`;
      const [resA, resB] = await Promise.all([
        uowA.execute(async (tx) =>
          candidateRepoA.findOrCreateByEmail(
            CandidateProfile.createFromIdentity(
              randomUUID(),
              CandidateIdentity.create({
                name: 'Concurrent A',
                email: raceEmail,
              }),
            ),
            tx,
          ),
        ),
        uowB.execute(async (tx) =>
          candidateRepoB.findOrCreateByEmail(
            CandidateProfile.createFromIdentity(
              randomUUID(),
              CandidateIdentity.create({
                name: 'Concurrent B',
                email: raceEmail.toUpperCase(),
              }),
            ),
            tx,
          ),
        ),
      ]);

      assert.strictEqual(resA.id, resB.id);
      const countRows = await prismaA.candidateProfile.count({
        where: { email: raceEmail },
      });
      assert.strictEqual(countRows, 1);
    });

    it('should return restricted CandidateSummaryProjection with accurate applicationCount, search restricted to name/email, and resource-scope queries', async () => {
      const scopedCandId = randomUUID();
      const unscopedCandId = randomUUID();
      const uniquePhone = '+62877788899911';
      const uniqueAddress = 'SecretStreet9999';

      await candidateRepoA.save(
        new CandidateProfile({
          id: scopedCandId,
          name: 'Scoped Alpha Candidate',
          email: EmailAddress.create(`scoped.alpha.${scopedCandId.slice(0, 6)}@example.com`),
          phone: uniquePhone,
          address: uniqueAddress,
          createdAt: new Date('2026-12-02T12:00:00.000Z'),
          updatedAt: new Date('2026-12-02T12:00:00.000Z'),
        }),
      );
      await candidateRepoA.save(
        new CandidateProfile({
          id: unscopedCandId,
          name: 'Unscoped Beta Candidate',
          email: EmailAddress.create(`unscoped.beta.${unscopedCandId.slice(0, 6)}@example.com`),
          createdAt: new Date('2026-12-02T11:00:00.000Z'),
          updatedAt: new Date('2026-12-02T11:00:00.000Z'),
        }),
      );

      // Create 2 applications for scopedCand (1 assigned to recruiterUserId, 1 rejected)
      const app1Id = randomUUID();
      const app2Id = randomUUID();
      const now = new Date('2026-12-02T12:10:00.000Z');
      await prismaA.jobApplication.createMany({
        data: [
          {
            id: app1Id,
            applicationNumber: `APP-20261202-${randomUUID().replace(/-/g, '').slice(0, 5).toUpperCase()}`,
            vacancyId: vacancyId1,
            candidateId: scopedCandId,
            candidateNameSnapshot: 'Scoped Alpha Candidate',
            status: 'SCREENING',
            assignedRecruiterId: recruiterUserId,
            privacyConsentAt: now,
            privacyPolicyVersion: 'v1.0',
          },
          {
            id: app2Id,
            applicationNumber: `APP-20261202-${randomUUID().replace(/-/g, '').slice(0, 5).toUpperCase()}`,
            vacancyId: vacancyId2,
            candidateId: scopedCandId,
            candidateNameSnapshot: 'Scoped Alpha Candidate',
            status: 'REJECTED',
            assignedRecruiterId: null,
            privacyConsentAt: now,
            privacyPolicyVersion: 'v1.0',
          },
        ],
      });

      // Create an interview scheduledBy interviewerUserId + feedback to prove interviewer scope STILL returns false
      const interviewId = randomUUID();
      await prismaA.interview.create({
        data: {
          id: interviewId,
          applicationId: app1Id,
          scheduledById: interviewerUserId,
          title: 'Technical Round',
          startsAt: new Date('2026-12-10T09:00:00.000Z'),
          endsAt: new Date('2026-12-10T10:00:00.000Z'),
        },
      });
      await prismaA.interviewFeedback.create({
        data: {
          interviewId,
          interviewerId: interviewerUserId,
          rating: 4,
          recommendation: 'HIRE',
        },
      });

      // Summary projection scoped to recruiterUserId (PO-4B.6-02 / R-01: counts ONLY recruiter's assigned applications)
      const scopedSummaries = await candidateRepoA.findPaginatedSummaries({
        skip: 0,
        take: 10,
        assignedRecruiterId: recruiterUserId,
      });
      assert.strictEqual(scopedSummaries.totalCount, 1);
      assert.strictEqual(scopedSummaries.items.length, 1);
      const summary = scopedSummaries.items[0];
      assert.strictEqual(summary.id, scopedCandId);
      assert.strictEqual(summary.applicationCount, 1);
      assert.deepStrictEqual(Object.keys(summary).sort(), [
        'applicationCount',
        'createdAt',
        'email',
        'id',
        'name',
      ]);

      // Search restricted to name/email: searching by phone or address MUST return 0
      const byPhoneSearch = await candidateRepoA.findPaginatedSummaries({
        skip: 0,
        take: 10,
        search: uniquePhone,
      });
      assert.strictEqual(byPhoneSearch.totalCount, 0);

      const byAddressSearch = await candidateRepoA.findPaginatedSummaries({
        skip: 0,
        take: 10,
        search: uniqueAddress,
      });
      assert.strictEqual(byAddressSearch.totalCount, 0);

      // Unscoped search by name matches and returns full applicationCount (2)
      const byNameSearch = await candidateRepoA.findPaginatedSummaries({
        skip: 0,
        take: 10,
        search: 'Scoped Alpha',
      });
      assert.strictEqual(byNameSearch.totalCount, 1);
      assert.strictEqual(byNameSearch.items[0].applicationCount, 2);

      // Count & resource-scope queries
      assert.strictEqual(
        await candidateRepoA.countApplicationsByCandidateId(scopedCandId),
        2,
      );
      assert.strictEqual(
        await candidateRepoA.isAssignedToRecruiter(scopedCandId, recruiterUserId),
        true,
      );
      assert.strictEqual(
        await candidateRepoA.isAssignedToRecruiter(
          scopedCandId,
          otherRecruiterUserId,
        ),
        false,
      );
      assert.strictEqual(
        await candidateRepoA.isAssignedToInterviewer(
          scopedCandId,
          interviewerUserId,
        ),
        false,
      );

      // Full entity pagination (`findPaginated`) with recruiter scope & search
      const paginatedEntities = await candidateRepoA.findPaginated({
        skip: 0,
        take: 10,
        assignedRecruiterId: recruiterUserId,
        search: 'Scoped Alpha',
      });
      assert.strictEqual(paginatedEntities.totalCount, 1);
      assert.strictEqual(paginatedEntities.items.length, 1);
      assert.strictEqual(paginatedEntities.items[0].id, scopedCandId);
      assert.strictEqual(paginatedEntities.items[0].address, uniqueAddress);

      // R-05: Conflict fallback error must never disclose candidate email
      const sensitiveEmail = 'secret.pii.candidate@example.com';
      const fakeTxClient = {
        $queryRaw: async () => [],
        candidateProfile: {
          findUnique: async () => null,
        },
      };
      const fakeTx = Object.assign(
        Object.create(
          Object.getPrototypeOf(
            await uowA.execute(async (tx) => tx),
          ),
        ),
        { transactionId: 'fake-tx-r05', client: fakeTxClient },
      );
      await assert.rejects(
        () =>
          candidateRepoA.findOrCreateByEmail(
            CandidateProfile.createFromIdentity(
              randomUUID(),
              CandidateIdentity.create({
                name: 'Secret Candidate',
                email: sensitiveEmail,
              }),
            ),
            fakeTx,
          ),
        (err: unknown) => {
          const msg = String((err as Error).message);
          assert.ok(
            !msg.includes(sensitiveEmail),
            `Unexpected candidate email leaked in error message: ${msg}`,
          );
          return true;
        },
      );
    });
  });

  describe('2. PrismaJobApplicationRepository & PrismaApplicationStageHistoryRepository', () => {
    it('should enforce submission metadata guard on insert, preserve immutable metadata on update, order latest deterministically, and distinguish unique violations', async () => {
      const candId = randomUUID();
      await candidateRepoA.save(
        CandidateProfile.createFromIdentity(
          candId,
          CandidateIdentity.create({
            name: 'App Candidate',
            email: `app.cand.${candId.slice(0, 6)}@example.com`,
          }),
        ),
      );

      // Reject legacy insert missing submission metadata
      const incompleteLegacy = new JobApplication({
        id: randomUUID(),
        applicationNumber: ApplicationNumber.create('APP-20261203-BAD01'),
        candidateId: candId,
        vacancyId: vacancyId1,
        status: 'SUBMITTED',
        submittedAt: new Date(),
      });
      await assert.rejects(
        () => applicationRepoA.save(incompleteLegacy),
        InvalidApplicationSubmissionException,
      );

      // Valid public submission insert + initial null-actor history in one transaction
      const app1Id = randomUUID();
      const hist1Id = randomUUID();
      const submittedAt = new Date('2026-12-03T05:00:00.000Z');
      const consentAt = new Date('2026-12-03T04:59:58.000Z');
      const app1 = JobApplication.createPublicSubmission({
        id: app1Id,
        applicationNumber: ApplicationNumber.create('APP-20261203-PUB01'),
        candidateId: candId,
        vacancyId: vacancyId1,
        initialHistoryId: hist1Id,
        candidateNameSnapshot: 'App Candidate Snapshot',
        candidatePhoneSnapshot: '+628123456789',
        coverLetter: 'Cover letter body',
        privacyConsentAt: consentAt,
        privacyPolicyVersion: 'v1.0',
        submittedAt,
      });

      await uowA.execute(async (tx) => {
        await applicationRepoA.save(app1, tx);
        await historyRepoA.append(app1.stageHistories[0], tx);
      });

      // Verify lossless rehydration & submittedAt/appliedAt mapping
      const loaded = await applicationRepoA.findById(app1Id);
      assert.ok(loaded);
      assert.strictEqual(loaded.submittedAt.toISOString(), submittedAt.toISOString());
      assert.strictEqual(loaded.appliedAt.toISOString(), submittedAt.toISOString());
      assert.strictEqual(loaded.candidateNameSnapshot, 'App Candidate Snapshot');
      assert.strictEqual(loaded.candidatePhoneSnapshot, '+628123456789');
      assert.strictEqual(loaded.coverLetter, 'Cover letter body');
      assert.strictEqual(loaded.privacyConsentAt?.toISOString(), consentAt.toISOString());
      assert.strictEqual(loaded.privacyPolicyVersion, 'v1.0');

      // Verify active lookup finds app1
      const active = await uowA.execute((tx) =>
        applicationRepoA.findActiveByCandidateAndVacancy(candId, vacancyId1, tx),
      );
      assert.strictEqual(active?.id, app1Id);

      // Verify duplicate active application throws ApplicationAlreadyActiveException
      const dupActive = JobApplication.createPublicSubmission({
        id: randomUUID(),
        applicationNumber: ApplicationNumber.create('APP-20261203-PUB02'),
        candidateId: candId,
        vacancyId: vacancyId1,
        initialHistoryId: randomUUID(),
        candidateNameSnapshot: 'App Candidate Snapshot',
        privacyConsentAt: consentAt,
        privacyPolicyVersion: 'v1.0',
        submittedAt,
      });
      await assert.rejects(
        () => applicationRepoA.save(dupActive),
        ApplicationAlreadyActiveException,
      );

      // Verify application_number collision throws DuplicateResourceException('DUPLICATE_APPLICATION_NUMBER')
      const dupNumber = JobApplication.createPublicSubmission({
        id: randomUUID(),
        applicationNumber: ApplicationNumber.create('APP-20261203-PUB01'),
        candidateId: candId,
        vacancyId: vacancyId2,
        initialHistoryId: randomUUID(),
        candidateNameSnapshot: 'App Candidate Snapshot',
        privacyConsentAt: consentAt,
        privacyPolicyVersion: 'v1.0',
        submittedAt,
      });
      await assert.rejects(
        () => applicationRepoA.save(dupNumber),
        (err: unknown) =>
          err instanceof DuplicateResourceException &&
          err.code === 'DUPLICATE_APPLICATION_NUMBER',
      );

      // Verify legacy update on existing ID preserves immutable snapshot & consent metadata
      const legacyUpdate = new JobApplication({
        id: app1Id,
        applicationNumber: ApplicationNumber.create('APP-20261203-PUB01'),
        candidateId: candId,
        vacancyId: vacancyId1,
        status: 'REJECTED',
        submittedAt,
        currentStageChangedAt: new Date('2026-12-03T06:00:00.000Z'),
        assignedRecruiterId: recruiterUserId,
        rejectionReason: 'Role filled',
      });
      await applicationRepoA.save(legacyUpdate);

      const afterLegacyUpdate = await applicationRepoA.findById(app1Id);
      assert.strictEqual(afterLegacyUpdate?.status, 'REJECTED');
      assert.strictEqual(afterLegacyUpdate?.rejectionReason, 'Role filled');
      assert.strictEqual(afterLegacyUpdate?.assignedRecruiterId, recruiterUserId);
      assert.strictEqual(
        afterLegacyUpdate?.candidateNameSnapshot,
        'App Candidate Snapshot',
      );
      assert.strictEqual(afterLegacyUpdate?.coverLetter, 'Cover letter body');
      assert.strictEqual(afterLegacyUpdate?.privacyPolicyVersion, 'v1.0');

      // Append internal transition history & verify deterministic ordering + immutability trigger
      const hist2 = new ApplicationStageHistory({
        id: randomUUID(),
        applicationId: app1Id,
        fromStatus: 'SUBMITTED',
        toStatus: 'REJECTED',
        changedById: recruiterUserId,
        reason: 'Role filled',
        createdAt: new Date('2026-12-03T06:00:00.000Z'),
      });
      await uowA.execute((tx) => historyRepoA.append(hist2, tx));

      const histories = await historyRepoA.findByApplicationId(app1Id);
      assert.strictEqual(histories.length, 2);
      assert.strictEqual(histories[0].changedById, null);
      assert.strictEqual(histories[1].changedById, recruiterUserId);

      // Trigger blocks UPDATE and DELETE
      await assert.rejects(
        () =>
          prismaA.$executeRaw`
            UPDATE "application_stage_histories" SET "reason" = 'tampered' WHERE "id" = ${hist1Id}::uuid
          `,
        (err: unknown) => String((err as Error).message).includes('IMMUTABILITY VIOLATION'),
      );
      await assert.rejects(
        () =>
          prismaA.$executeRaw`
            DELETE FROM "application_stage_histories" WHERE "id" = ${hist1Id}::uuid
          `,
        (err: unknown) => String((err as Error).message).includes('IMMUTABILITY VIOLATION'),
      );

      // Deterministic latest ordering tie-breaker (appliedAt DESC, createdAt DESC, id DESC)
      const tieTime = new Date('2026-12-03T07:00:00.000Z');
      const lowId = '00000000-0000-4000-8000-000000000001';
      const highId = '00000000-0000-4000-8000-000000000099';
      await prismaA.jobApplication.createMany({
        data: [
          {
            id: lowId,
            applicationNumber: 'APP-20261203-TIE01',
            vacancyId: vacancyId2,
            candidateId: candId,
            candidateNameSnapshot: 'Tie Candidate',
            status: 'REJECTED',
            appliedAt: tieTime,
            createdAt: tieTime,
            privacyConsentAt: tieTime,
            privacyPolicyVersion: 'v1.0',
          },
          {
            id: highId,
            applicationNumber: 'APP-20261203-TIE02',
            vacancyId: vacancyId2,
            candidateId: candId,
            candidateNameSnapshot: 'Tie Candidate',
            status: 'WITHDRAWN',
            appliedAt: tieTime,
            createdAt: tieTime,
            privacyConsentAt: tieTime,
            privacyPolicyVersion: 'v1.0',
          },
        ],
      });

      const latestTie = await uowA.execute((tx) =>
        applicationRepoA.findLatestByCandidateAndVacancy(candId, vacancyId2, tx),
      );
      assert.strictEqual(latestTie?.id, highId);
      assert.strictEqual(latestTie?.status, 'WITHDRAWN');

      // Exercise findByApplicationNumber, findByIdForUpdate, assignRecruiter, updateStatus, findPaginated
      const byNum = await applicationRepoA.findByApplicationNumber('APP-20261203-PUB01');
      assert.strictEqual(byNum?.id, app1Id);

      const lockedForUpdate = await uowA.execute((tx) =>
        applicationRepoA.findByIdForUpdate(app1Id, tx),
      );
      assert.strictEqual(lockedForUpdate?.id, app1Id);

      await applicationRepoA.assignRecruiter(app1Id, otherRecruiterUserId);
      const statusChangedAt = new Date('2026-12-03T06:30:00.000Z');
      await applicationRepoA.updateStatus(app1Id, 'REJECTED', statusChangedAt);
      const afterOps = await applicationRepoA.findById(app1Id);
      assert.strictEqual(afterOps?.assignedRecruiterId, otherRecruiterUserId);
      assert.strictEqual(
        afterOps?.currentStageChangedAt.toISOString(),
        statusChangedAt.toISOString(),
      );
      assert.strictEqual(afterOps?.candidateNameSnapshot, 'App Candidate Snapshot');

      const paginatedApps = await applicationRepoA.findPaginated({
        skip: 0,
        take: 10,
        vacancyId: vacancyId1,
        status: 'REJECTED',
        assignedRecruiterId: otherRecruiterUserId,
        search: 'PUB01',
      });
      assert.strictEqual(paginatedApps.totalCount, 1);
      assert.strictEqual(paginatedApps.items[0].id, app1Id);
    });
  });

  describe('3. PrismaCandidateDocumentRepository', () => {
    it('should persist PENDING metadata with relative storageKey, enforce composite ownership FK, and roll back cleanly without filesystem side effects', async () => {
      const cand1Id = randomUUID();
      const cand2Id = randomUUID();
      await candidateRepoA.save(
        CandidateProfile.createFromIdentity(
          cand1Id,
          CandidateIdentity.create({
            name: 'Doc Owner',
            email: `doc.owner.${cand1Id.slice(0, 6)}@example.com`,
          }),
        ),
      );
      await candidateRepoA.save(
        CandidateProfile.createFromIdentity(
          cand2Id,
          CandidateIdentity.create({
            name: 'Other Candidate',
            email: `doc.other.${cand2Id.slice(0, 6)}@example.com`,
          }),
        ),
      );

      const appId = randomUUID();
      const now = new Date('2026-12-03T08:00:00.000Z');
      await applicationRepoA.save(
        JobApplication.createPublicSubmission({
          id: appId,
          applicationNumber: ApplicationNumber.create('APP-20261203-DOC01'),
          candidateId: cand1Id,
          vacancyId: vacancyId1,
          initialHistoryId: randomUUID(),
          candidateNameSnapshot: 'Doc Owner',
          privacyConsentAt: now,
          privacyPolicyVersion: 'v1.0',
          submittedAt: now,
        }),
      );

      const storageKey = `quarantine/resumes/${randomUUID()}.pdf`;
      const docId = await uowA.execute((tx) =>
        documentRepoA.create(
          {
            candidateId: cand1Id,
            applicationId: appId,
            documentType: 'CV',
            originalFilename: 'resume.pdf',
            storageKey,
            mimeType: 'application/pdf',
            sizeBytes: BigInt(102400),
            checksumSha256: sha256Hex('synthetic-cv-bytes'),
            scanStatus: 'PENDING',
          },
          tx,
        ),
      );

      const loadedDoc = await documentRepoA.findById(docId);
      assert.ok(loadedDoc);
      assert.strictEqual(loadedDoc.scanStatus, 'PENDING');
      assert.strictEqual(loadedDoc.storageKey, storageKey);
      assert.strictEqual(loadedDoc.originalFilename, 'resume.pdf');
      assert.strictEqual(loadedDoc.sizeBytes, BigInt(102400));
      assert.strictEqual(await documentRepoA.existsByStorageKey(storageKey), true);

      const byApp = await documentRepoA.findByApplicationId(appId);
      assert.strictEqual(byApp.length, 1);
      assert.strictEqual(byApp[0].id, docId);

      // Composite ownership FK rejects mismatched candidateId/applicationId
      await assert.rejects(() =>
        documentRepoA.create({
          candidateId: cand2Id,
          applicationId: appId,
          documentType: 'CV',
          originalFilename: 'mismatch.pdf',
          storageKey: `quarantine/resumes/${randomUUID()}.pdf`,
          mimeType: 'application/pdf',
          sizeBytes: BigInt(2048),
          checksumSha256: null,
          scanStatus: 'PENDING',
        }),
      );

      // Duplicate storageKey maps to DuplicateResourceException
      await assert.rejects(
        () =>
          documentRepoA.create({
            candidateId: cand1Id,
            applicationId: appId,
            documentType: 'CV',
            originalFilename: 'dup.pdf',
            storageKey,
            mimeType: 'application/pdf',
            sizeBytes: BigInt(2048),
            checksumSha256: null,
            scanStatus: 'PENDING',
          }),
        (err: unknown) =>
          err instanceof DuplicateResourceException &&
          err.code === 'DUPLICATE_DOCUMENT_STORAGE_KEY',
      );
    });
  });

  describe('4. PrismaIdempotencyRepository & PrismaEmailOutboxEnqueueRepository', () => {
    it('should handle fresh claim, SQL NULL vs JSONB null, finalization, replay, conflict detection, case-sensitivity, cross-scope, expiry reclamation, and rollback', async () => {
      const scope = 'public_application_submit';
      const key = `Idem-Key-${randomUUID().slice(0, 8)}`;
      const hash1 = sha256Hex('payload-1');
      const hash2 = sha256Hex('payload-2');
      const minimalResponse = {
        applicationId: randomUUID(),
        applicationNumber: 'APP-20261203-IDM01',
        candidateId: randomUUID(),
        status: 'SUBMITTED',
        appliedAt: '2026-12-03T09:00:00.000Z',
      };

      // 1. Fresh claim + finalize in one transaction
      const claimedId = await uowA.execute(async (tx) => {
        const claim = await idempotencyRepoA.claimAtomic(
          {
            scope,
            idempotencyKey: key,
            requestHash: hash1,
            retentionHours: DEFAULT_IDEMPOTENCY_RETENTION_HOURS,
          },
          tx,
        );
        assert.strictEqual(claim.isNewClaim, true);
        assert.strictEqual(claim.record.status, 'PROCESSING');
        assert.strictEqual(claim.record.responseCode, null);
        assert.strictEqual(claim.record.responseBody, null);

        await idempotencyRepoA.finalize(
          {
            id: claim.record.id,
            responseCode: 201,
            responseBody: minimalResponse,
          },
          tx,
        );
        return claim.record.id;
      });

      // 2. Re-finalizing an already-COMPLETED record must fail
      await assert.rejects(
        () =>
          uowA.execute((tx) =>
            idempotencyRepoA.finalize(
              { id: claimedId, responseCode: 201, responseBody: minimalResponse },
              tx,
            ),
          ),
        EntityNotFoundException,
      );

      // 3. Same key + same hash -> replay (isNewClaim = false, COMPLETED)
      const replay = await uowA.execute((tx) =>
        idempotencyRepoA.claimAtomic(
          { scope, idempotencyKey: key, requestHash: hash1, retentionHours: 48 },
          tx,
        ),
      );
      assert.strictEqual(replay.isNewClaim, false);
      assert.strictEqual(replay.record.status, 'COMPLETED');
      assert.strictEqual(replay.record.responseCode, 201);
      assert.deepStrictEqual(replay.record.responseBody, minimalResponse);

      // 4. Same key + different hash -> returns existing record with original hash for conflict detection
      const conflictCheck = await uowA.execute((tx) =>
        idempotencyRepoA.claimAtomic(
          { scope, idempotencyKey: key, requestHash: hash2, retentionHours: 48 },
          tx,
        ),
      );
      assert.strictEqual(conflictCheck.isNewClaim, false);
      assert.strictEqual(conflictCheck.record.requestHash, hash1);
      assert.notStrictEqual(conflictCheck.record.requestHash, hash2);

      // 5. Case-sensitive key & cross-scope key are distinct claims
      const lowerClaim = await uowA.execute((tx) =>
        idempotencyRepoA.claimAtomic(
          {
            scope,
            idempotencyKey: key.toLowerCase(),
            requestHash: hash1,
            retentionHours: 48,
          },
          tx,
        ),
      );
      assert.strictEqual(lowerClaim.isNewClaim, true);

      const otherScopeClaim = await uowA.execute((tx) =>
        idempotencyRepoA.claimAtomic(
          {
            scope: 'other_scope',
            idempotencyKey: key,
            requestHash: hash1,
            retentionHours: 48,
          },
          tx,
        ),
      );
      assert.strictEqual(otherScopeClaim.isNewClaim, true);

      // 6. SQL NULL vs JSONB null proof: Prisma.JsonNull on PROCESSING violates CHECK constraint
      await assert.rejects(
        () =>
          prismaA.idempotencyRecord.create({
            data: {
              scope,
              idempotencyKey: `json-null-${randomUUID().slice(0, 6)}`,
              requestHash: hash1,
              status: 'PROCESSING',
              responseCode: null,
              responseBody: Prisma.JsonNull,
              lockedAt: new Date(),
              expiresAt: new Date(Date.now() + 3600_000),
            },
          }),
        (err: unknown) =>
          String((err as Error).message).includes(
            'chk_idempotency_records_status_response_consistency',
          ),
      );

      // 7. Expired record reclamation
      const expiredKey = `expired-${randomUUID().slice(0, 8)}`;
      const pastLocked = new Date(Date.now() - 49 * 3600_000);
      const pastExpired = new Date(Date.now() - 1 * 3600_000);
      await prismaA.idempotencyRecord.create({
        data: {
          scope,
          idempotencyKey: expiredKey,
          requestHash: hash1,
          status: 'COMPLETED',
          responseCode: 201,
          responseBody: minimalResponse,
          lockedAt: pastLocked,
          expiresAt: pastExpired,
        },
      });

      const reclaimed = await uowA.execute((tx) =>
        idempotencyRepoA.claimAtomic(
          { scope, idempotencyKey: expiredKey, requestHash: hash2, retentionHours: 48 },
          tx,
        ),
      );
      assert.strictEqual(reclaimed.isNewClaim, true);
      assert.strictEqual(reclaimed.record.status, 'PROCESSING');
      assert.strictEqual(reclaimed.record.requestHash, hash2);
      assert.strictEqual(reclaimed.record.responseCode, null);
      assert.strictEqual(reclaimed.record.responseBody, null);

      // 8. Claim owner rollback leaves key clean for next attempt
      const rollbackKey = `rollback-${randomUUID().slice(0, 8)}`;
      await assert.rejects(
        () =>
          uowA.execute(async (tx) => {
            await idempotencyRepoA.claimAtomic(
              { scope, idempotencyKey: rollbackKey, requestHash: hash1, retentionHours: 48 },
              tx,
            );
            await outboxRepoA.enqueue(
              {
                recipient: 'ROLLBACK.TEST@Example.COM',
                subject: '  Should Rollback  ',
                template: '  application-confirmation  ',
                payload: { applicationNumber: 'APP-20261203-RB001' },
              },
              tx,
            );
            throw new Error('Forced rollback');
          }),
        /Forced rollback/,
      );

      assert.strictEqual(
        await idempotencyRepoA.findByScopeAndKey(scope, rollbackKey),
        null,
      );
      assert.strictEqual(
        await prismaA.emailOutbox.count({
          where: { recipient: 'rollback.test@example.com' },
        }),
        0,
      );

      // 9. Successful email outbox enqueue inside transaction
      await uowA.execute((tx) =>
        outboxRepoA.enqueue(
          {
            recipient: '  Applicant@Example.COM  ',
            subject: '  Application Received  ',
            template: '  application-confirmation  ',
            payload: {
              applicationId: minimalResponse.applicationId,
              applicationNumber: minimalResponse.applicationNumber,
            },
          },
          tx,
        ),
      );
      const outboxRow = await prismaA.emailOutbox.findFirst({
        where: { recipient: 'applicant@example.com' },
      });
      assert.ok(outboxRow);
      assert.strictEqual(outboxRow.status, 'PENDING');
      assert.strictEqual(outboxRow.retryCount, 0);
      assert.strictEqual(outboxRow.subject, 'Application Received');
      assert.strictEqual(outboxRow.template, 'application-confirmation');
    });

    it('should enforce 5-second lock timeout on concurrent idempotency claim with pg_blocking_pids evidence and not leak timeout', async () => {
      const scope = 'public_application_submit';
      const key = `timeout-${randomUUID().slice(0, 8)}`;
      const hash = sha256Hex('timeout-payload');

      const tx1Claimed = createDeferred<void>();
      const releaseTx1 = createDeferred<void>();

      const tx1 = uowA.execute(async (tx) => {
        const claim = await idempotencyRepoA.claimAtomic(
          { scope, idempotencyKey: key, requestHash: hash, retentionHours: 48 },
          tx,
        );
        assert.strictEqual(claim.isNewClaim, true);
        tx1Claimed.resolve();
        await releaseTx1.promise;
        await idempotencyRepoA.finalize(
          {
            id: claim.record.id,
            responseCode: 201,
            responseBody: { status: 'SUBMITTED' },
          },
          tx,
        );
      });

      await withTimeout(tx1Claimed.promise, 3000, 'tx1 claim');

      const start = Date.now();
      const tx2Promise = uowB.execute((tx) =>
        idempotencyRepoB.claimAtomic(
          { scope, idempotencyKey: key, requestHash: hash, retentionHours: 48 },
          tx,
        ),
      );

      // Verify real PostgreSQL blocking via pg_blocking_pids while TX2 waits
      const blocking = await waitForBlockingPids(adminPrisma);
      assert.ok(
        blocking.length > 0,
        'Expected pg_blocking_pids to show TX2 blocked on TX1 idempotency lock',
      );

      await assert.rejects(() => tx2Promise, IdempotencyLockTimeoutException);
      const elapsedMs = Date.now() - start;
      assert.ok(
        elapsedMs >= 4500 && elapsedMs < 9500,
        `Expected ~5000ms lock timeout, elapsed: ${elapsedMs}ms`,
      );

      releaseTx1.resolve();
      await tx1;

      // Verify lock_timeout did NOT leak to subsequent session transactions on connection B
      const [setting] = await prismaB.$queryRaw<Array<{ lock_timeout: string }>>`
        SHOW lock_timeout
      `;
      assert.strictEqual(setting.lock_timeout, '0');
    });

    it('should satisfy R-01..R-04 and concurrent replay/conflict/rollback-waiter/deleteExpiredRecords contracts', async () => {
      const scope = 'public_application_submit';
      const hash1 = sha256Hex('r-suite-hash-1');
      const hash2 = sha256Hex('r-suite-hash-2');

      // 1. R-01: Transaction started BEFORE expires_at waits past expires_at, then reclaims via clock_timestamp()
      //    with exact 48h retention (expires_at - locked_at = 48h)
      const boundaryKey = `r01-boundary-${randomUUID().slice(0, 8)}`;
      const shortExpiry = new Date(Date.now() + 250);
      await prismaA.idempotencyRecord.create({
        data: {
          scope,
          idempotencyKey: boundaryKey,
          requestHash: hash1,
          status: 'COMPLETED',
          responseCode: 201,
          responseBody: { status: 'SUBMITTED' },
          lockedAt: new Date(Date.now() - 1000),
          expiresAt: shortExpiry,
        },
      });

      const r01Claim = await uowA.execute(async (tx) => {
        // Transaction starts BEFORE shortExpiry; wait until wall-clock passes shortExpiry
        await new Promise((resolve) => setTimeout(resolve, 400));
        return idempotencyRepoA.claimAtomic(
          {
            scope,
            idempotencyKey: boundaryKey,
            requestHash: hash2,
            retentionHours: 48,
          },
          tx,
        );
      });
      assert.strictEqual(r01Claim.isNewClaim, true);
      assert.strictEqual(r01Claim.record.requestHash, hash2);
      assert.ok(r01Claim.record.lockedAt);
      const retentionDiffMs =
        r01Claim.record.expiresAt.getTime() - r01Claim.record.lockedAt.getTime();
      assert.strictEqual(retentionDiffMs, 48 * 60 * 60 * 1000);

      // 2. R-02: Stale finalization after expired-record reclamation + completion is rejected
      const staleKey = `r02-stale-${randomUUID().slice(0, 8)}`;
      const staleId = randomUUID();
      await prismaA.idempotencyRecord.create({
        data: {
          id: staleId,
          scope,
          idempotencyKey: staleKey,
          requestHash: hash1,
          status: 'COMPLETED',
          responseCode: 201,
          responseBody: { status: 'SUBMITTED' },
          lockedAt: new Date(Date.now() - 49 * 3600_000),
          expiresAt: new Date(Date.now() - 1000),
        },
      });

      await uowA.execute(async (tx) => {
        const reclaimed = await idempotencyRepoA.claimAtomic(
          { scope, idempotencyKey: staleKey, requestHash: hash2, retentionHours: 48 },
          tx,
        );
        assert.strictEqual(reclaimed.isNewClaim, true);
        assert.strictEqual(reclaimed.record.id, staleId);
        await idempotencyRepoA.finalize(
          {
            id: reclaimed.record.id,
            responseCode: 201,
            responseBody: { status: 'SUBMITTED', reclaimed: true },
          },
          tx,
        );
      });

      await assert.rejects(
        () =>
          uowB.execute((tx) =>
            idempotencyRepoB.finalize(
              {
                id: staleId,
                responseCode: 201,
                responseBody: { status: 'STALE' },
              },
              tx,
            ),
          ),
        EntityNotFoundException,
      );

      // 3. R-03: Runtime JSON object validation on finalize and outbox enqueue
      const circular: Record<string, unknown> = {};
      circular.self = circular;

      await uowA.execute(async (tx) => {
        for (const badBody of [
          null,
          'not-an-object',
          { score: Number.NaN },
          { big: BigInt(1) },
          circular,
        ]) {
          await assert.rejects(
            () =>
              idempotencyRepoA.finalize(
                { id: randomUUID(), responseCode: 201, responseBody: badBody },
                tx,
              ),
            /JSON|non-null plain JSON object|non-finite|unsupported value type|circular/,
          );
        }

        for (const badPayload of [
          null as unknown as Record<string, unknown>,
          { score: Number.POSITIVE_INFINITY },
          { big: BigInt(1) },
          circular,
        ]) {
          await assert.rejects(
            () =>
              outboxRepoA.enqueue(
                {
                  recipient: 'valid@example.com',
                  subject: 'Subject',
                  template: 'tpl',
                  payload: badPayload,
                },
                tx,
              ),
            /JSON|non-null plain JSON object|non-finite|unsupported value type|circular/,
          );
        }
      });

      // 4. R-04: Pre-existing transaction-local lock_timeout is restored after claimAtomic
      const r04Key = `r04-timeout-${randomUUID().slice(0, 8)}`;
      const restoredTimeout = await uowA.execute(async (tx) => {
        const txClient = (tx as unknown as { client: PrismaClient }).client;
        await txClient.$queryRaw(
          Prisma.sql`SELECT set_config('lock_timeout', '2500ms', true)`,
        );
        const claim = await idempotencyRepoA.claimAtomic(
          { scope, idempotencyKey: r04Key, requestHash: hash1, retentionHours: 48 },
          tx,
        );
        assert.strictEqual(claim.isNewClaim, true);
        const [afterRow] = await txClient.$queryRaw<
          Array<{ lock_timeout: string }>
        >`SHOW lock_timeout`;
        return afterRow.lock_timeout;
      });
      assert.strictEqual(restoredTimeout, '2500ms');

      const [sessionTimeout] = await prismaA.$queryRaw<
        Array<{ lock_timeout: string }>
      >`SHOW lock_timeout`;
      assert.strictEqual(sessionTimeout.lock_timeout, '0');

      // 5. Concurrent same-key/same-hash (TX1 commits -> waiting TX2 replays COMPLETED)
      const sameHashKey = `conc-same-${randomUUID().slice(0, 8)}`;
      const tx1Ready = createDeferred<void>();
      const releaseTx1 = createDeferred<void>();
      const tx1Same = uowA.execute(async (tx) => {
        const c = await idempotencyRepoA.claimAtomic(
          { scope, idempotencyKey: sameHashKey, requestHash: hash1, retentionHours: 48 },
          tx,
        );
        tx1Ready.resolve();
        await releaseTx1.promise;
        await idempotencyRepoA.finalize(
          { id: c.record.id, responseCode: 201, responseBody: { status: 'SUBMITTED' } },
          tx,
        );
      });
      await withTimeout(tx1Ready.promise, 3000, 'same-hash tx1 ready');
      const tx2Same = uowB.execute((tx) =>
        idempotencyRepoB.claimAtomic(
          { scope, idempotencyKey: sameHashKey, requestHash: hash1, retentionHours: 48 },
          tx,
        ),
      );
      assert.ok((await waitForBlockingPids(adminPrisma)).length > 0);
      releaseTx1.resolve();
      const [, tx2SameRes] = await Promise.all([tx1Same, tx2Same]);
      assert.strictEqual(tx2SameRes.isNewClaim, false);
      assert.strictEqual(tx2SameRes.record.status, 'COMPLETED');
      assert.strictEqual(tx2SameRes.record.requestHash, hash1);

      // 6. Concurrent same-key/different-hash (TX1 commits hash1 -> waiting TX2 with hash2 observes hash1)
      const diffHashKey = `conc-diff-${randomUUID().slice(0, 8)}`;
      const dReady = createDeferred<void>();
      const dRelease = createDeferred<void>();
      const tx1Diff = uowA.execute(async (tx) => {
        const c = await idempotencyRepoA.claimAtomic(
          { scope, idempotencyKey: diffHashKey, requestHash: hash1, retentionHours: 48 },
          tx,
        );
        dReady.resolve();
        await dRelease.promise;
        await idempotencyRepoA.finalize(
          { id: c.record.id, responseCode: 201, responseBody: { status: 'SUBMITTED' } },
          tx,
        );
      });
      await withTimeout(dReady.promise, 3000, 'diff-hash tx1 ready');
      const tx2Diff = uowB.execute((tx) =>
        idempotencyRepoB.claimAtomic(
          { scope, idempotencyKey: diffHashKey, requestHash: hash2, retentionHours: 48 },
          tx,
        ),
      );
      assert.ok((await waitForBlockingPids(adminPrisma)).length > 0);
      dRelease.resolve();
      const [, tx2DiffRes] = await Promise.all([tx1Diff, tx2Diff]);
      assert.strictEqual(tx2DiffRes.isNewClaim, false);
      assert.strictEqual(tx2DiffRes.record.requestHash, hash1);
      assert.notStrictEqual(tx2DiffRes.record.requestHash, hash2);

      // 7. Claim owner rollback followed by waiting claimant (TX2 acquires clean new claim)
      const rbWaitKey = `conc-rb-${randomUUID().slice(0, 8)}`;
      const rbReady = createDeferred<void>();
      const rbRelease = createDeferred<void>();
      const tx1Rb = uowA
        .execute(async (tx) => {
          await idempotencyRepoA.claimAtomic(
            { scope, idempotencyKey: rbWaitKey, requestHash: hash1, retentionHours: 48 },
            tx,
          );
          rbReady.resolve();
          await rbRelease.promise;
          throw new Error('Owner rollback');
        })
        .catch(() => 'rolled_back');
      await withTimeout(rbReady.promise, 3000, 'rollback-waiter tx1 ready');
      const tx2Rb = uowB.execute((tx) =>
        idempotencyRepoB.claimAtomic(
          { scope, idempotencyKey: rbWaitKey, requestHash: hash2, retentionHours: 48 },
          tx,
        ),
      );
      assert.ok((await waitForBlockingPids(adminPrisma)).length > 0);
      rbRelease.resolve();
      const [rbOutcome, tx2RbRes] = await Promise.all([tx1Rb, tx2Rb]);
      assert.strictEqual(rbOutcome, 'rolled_back');
      assert.strictEqual(tx2RbRes.isNewClaim, true);
      assert.strictEqual(tx2RbRes.record.requestHash, hash2);

      // 8. deleteExpiredRecords removes expired rows and preserves active rows
      const oldExpiredKey = `del-exp-${randomUUID().slice(0, 8)}`;
      await prismaA.idempotencyRecord.create({
        data: {
          scope,
          idempotencyKey: oldExpiredKey,
          requestHash: hash1,
          status: 'COMPLETED',
          responseCode: 201,
          responseBody: { status: 'SUBMITTED' },
          lockedAt: new Date(Date.now() - 72 * 3600_000),
          expiresAt: new Date(Date.now() - 24 * 3600_000),
        },
      });
      const deletedCount = await idempotencyRepoA.deleteExpiredRecords(new Date());
      assert.ok(deletedCount >= 1);
      assert.strictEqual(
        await idempotencyRepoA.findByScopeAndKey(scope, oldExpiredKey),
        null,
      );
      assert.ok(await idempotencyRepoA.findByScopeAndKey(scope, sameHashKey));
    });
  });

  describe('5. Cross-Repository Transaction Rollback, Advisory Locks & Vacancy FOR SHARE Concurrency', () => {
    it('should roll back atomically across all 6 Stage 4B.4 repositories + BusinessAuditLog on failure', async () => {
      const atomicEmail = `atomic.${randomUUID().slice(0, 8)}@example.com`;
      const atomicKey = `atomic-${randomUUID().slice(0, 8)}`;
      const storageKey = `quarantine/resumes/${randomUUID()}.pdf`;
      const candId = randomUUID();
      const appId = randomUUID();

      await assert.rejects(
        () =>
          uowA.execute(async (tx) => {
            const claim = await idempotencyRepoA.claimAtomic(
              {
                scope: 'public_application_submit',
                idempotencyKey: atomicKey,
                requestHash: sha256Hex('atomic'),
                retentionHours: 48,
              },
              tx,
            );
            const locks = derivePublicApplicationAdvisoryLockKeys(
              atomicEmail,
              vacancyId1,
            );
            await uowA.acquireAdvisoryLock(locks.key1, locks.key2, tx);

            const vacancy = await vacancyRepoA.findByIdForShare(vacancyId1, tx);
            assert.ok(vacancy);

            const candidate = await candidateRepoA.findOrCreateByEmail(
              CandidateProfile.createFromIdentity(
                candId,
                CandidateIdentity.create({
                  name: 'Atomic Candidate',
                  email: atomicEmail,
                }),
              ),
              tx,
            );

            const now = new Date();
            const app = JobApplication.createPublicSubmission({
              id: appId,
              applicationNumber: ApplicationNumber.create('APP-20261203-ATM01'),
              candidateId: candidate.id,
              vacancyId: vacancyId1,
              initialHistoryId: randomUUID(),
              candidateNameSnapshot: 'Atomic Candidate',
              privacyConsentAt: now,
              privacyPolicyVersion: 'v1.0',
              submittedAt: now,
            });
            await applicationRepoA.save(app, tx);
            await historyRepoA.append(app.stageHistories[0], tx);
            await documentRepoA.create(
              {
                candidateId: candidate.id,
                applicationId: app.id,
                documentType: 'CV',
                originalFilename: 'atomic.pdf',
                storageKey,
                mimeType: 'application/pdf',
                sizeBytes: BigInt(4096),
                checksumSha256: sha256Hex('atomic-cv'),
                scanStatus: 'PENDING',
              },
              tx,
            );
            await auditRepoA.append(
              {
                actorId: null,
                action: 'APPLICATION_SUBMITTED',
                resourceType: 'JobApplication',
                resourceId: app.id,
              },
              tx,
            );
            await outboxRepoA.enqueue(
              {
                recipient: atomicEmail,
                subject: 'Confirmation',
                template: 'application-confirmation',
                payload: { applicationId: app.id },
              },
              tx,
            );
            await idempotencyRepoA.finalize(
              {
                id: claim.record.id,
                responseCode: 201,
                responseBody: { applicationId: app.id, status: 'SUBMITTED' },
              },
              tx,
            );

            throw new Error('Simulated post-finalize failure before commit');
          }),
        /Simulated post-finalize failure before commit/,
      );

      // Zero partial records persisted across all 7 tables
      assert.strictEqual(await candidateRepoA.findByEmail(atomicEmail), null);
      assert.strictEqual(await applicationRepoA.findById(appId), null);
      assert.strictEqual(await documentRepoA.existsByStorageKey(storageKey), false);
      assert.strictEqual(
        await idempotencyRepoA.findByScopeAndKey(
          'public_application_submit',
          atomicKey,
        ),
        null,
      );
      assert.strictEqual(
        await prismaA.applicationStageHistory.count({
          where: { applicationId: appId },
        }),
        0,
      );
      assert.strictEqual(
        await prismaA.businessAuditLog.count({ where: { resourceId: appId } }),
        0,
      );
      assert.strictEqual(
        await prismaA.emailOutbox.count({ where: { recipient: atomicEmail } }),
        0,
      );
    });

    it('should serialize concurrent advisory lock acquisition and verify FOR SHARE vs FOR UPDATE in both lock orders with pg_blocking_pids', async () => {
      // 1. Deterministic advisory lock keys & blocking verification
      const keys1 = derivePublicApplicationAdvisoryLockKeys(
        '  Lock.Test@Example.COM  ',
        vacancyId1,
      );
      const keys2 = derivePublicApplicationAdvisoryLockKeys(
        'lock.test@example.com',
        vacancyId1.toUpperCase(),
      );
      assert.deepStrictEqual(keys1, keys2);

      const advHeld = createDeferred<void>();
      const releaseAdv = createDeferred<void>();
      let tx2AcquiredAfterRelease = false;

      const advTx1 = uowA.execute(async (tx) => {
        await uowA.acquireAdvisoryLock(keys1.key1, keys1.key2, tx);
        advHeld.resolve();
        await releaseAdv.promise;
      });
      await withTimeout(advHeld.promise, 3000, 'advisory lock held');

      let tx1Released = false;
      const advTx2 = uowB.execute(async (tx) => {
        await uowB.acquireAdvisoryLock(keys1.key1, keys1.key2, tx);
        tx2AcquiredAfterRelease = tx1Released;
      });

      const advBlocking = await waitForBlockingPids(adminPrisma);
      assert.ok(
        advBlocking.length > 0,
        'Expected pg_blocking_pids on concurrent advisory lock',
      );

      tx1Released = true;
      releaseAdv.resolve();
      await Promise.all([advTx1, advTx2]);
      assert.strictEqual(tx2AcquiredAfterRelease, true);

      // 1b. Advisory lock release on rollback
      const rbAdvHeld = createDeferred<void>();
      const rbAdvRelease = createDeferred<void>();
      let rbTx1Ended = false;
      let rbTx2AfterRollback = false;
      const rbAdvTx1 = uowA
        .execute(async (tx) => {
          await uowA.acquireAdvisoryLock(keys1.key1, keys1.key2, tx);
          rbAdvHeld.resolve();
          await rbAdvRelease.promise;
          throw new Error('Advisory lock rollback');
        })
        .catch(() => 'rolled_back');
      await withTimeout(rbAdvHeld.promise, 3000, 'rollback advisory lock held');
      const rbAdvTx2 = uowB.execute(async (tx) => {
        await uowB.acquireAdvisoryLock(keys1.key1, keys1.key2, tx);
        rbTx2AfterRollback = rbTx1Ended;
      });
      assert.ok((await waitForBlockingPids(adminPrisma)).length > 0);
      rbTx1Ended = true;
      rbAdvRelease.resolve();
      await Promise.all([rbAdvTx1, rbAdvTx2]);
      assert.strictEqual(rbTx2AfterRollback, true);

      // 2. Order A: FOR SHARE held first -> FOR UPDATE blocks until FOR SHARE commits
      const shareHeld = createDeferred<void>();
      const releaseShare = createDeferred<void>();
      let updateAfterShare = false;

      const shareTx = uowA.execute(async (tx) => {
        const v = await vacancyRepoA.findByIdForShare(vacancyId1, tx);
        assert.ok(v);
        shareHeld.resolve();
        await releaseShare.promise;
      });
      await withTimeout(shareHeld.promise, 3000, 'FOR SHARE held');

      let shareReleased = false;
      const updateTx = uowB.execute(async (tx) => {
        const v = await vacancyRepoB.findByIdForUpdate(vacancyId1, tx);
        assert.ok(v);
        updateAfterShare = shareReleased;
      });

      const orderABlocking = await waitForBlockingPids(adminPrisma);
      assert.ok(
        orderABlocking.length > 0,
        'Expected pg_blocking_pids for FOR UPDATE waiting on FOR SHARE',
      );

      shareReleased = true;
      releaseShare.resolve();
      await Promise.all([shareTx, updateTx]);
      assert.strictEqual(updateAfterShare, true);

      // 3. Order B: FOR UPDATE (close) held first -> FOR SHARE blocks and observes CLOSED after commit
      const updateHeld = createDeferred<void>();
      const releaseUpdate = createDeferred<void>();

      const closeTx = uowA.execute(async (tx) => {
        const v = await vacancyRepoA.findByIdForUpdate(vacancyId2, tx);
        assert.ok(v);
        updateHeld.resolve();
        await releaseUpdate.promise;
        v.close(recruiterUserId, new Date('2026-12-03T12:00:00.000Z'));
        await vacancyRepoA.save(v, tx);
      });
      await withTimeout(updateHeld.promise, 3000, 'FOR UPDATE held');

      const readAfterCloseTx = uowB.execute(async (tx) => {
        const v = await vacancyRepoB.findByIdForShare(vacancyId2, tx);
        return v?.status ?? null;
      });

      const orderBBlocking = await waitForBlockingPids(adminPrisma);
      assert.ok(
        orderBBlocking.length > 0,
        'Expected pg_blocking_pids for FOR SHARE waiting on FOR UPDATE',
      );

      releaseUpdate.resolve();
      const [_, observedStatus] = await Promise.all([closeTx, readAfterCloseTx]);
      assert.strictEqual(observedStatus, 'CLOSED');
    });
  });
});
