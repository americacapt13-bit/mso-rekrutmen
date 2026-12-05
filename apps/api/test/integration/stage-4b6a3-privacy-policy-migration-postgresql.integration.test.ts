import 'reflect-metadata';
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert';
import { execFileSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { PrismaClient, UserStatus } from '@prisma/client';
import { PrismaService } from '../../src/infrastructure/database';
import {
  DisposablePostgresSchema,
  createDeferred,
  createDisposablePostgresSchema,
  withTimeout,
} from './postgres-test-harness';

const VALID_SHA = 'a'.repeat(64);
const ALT_SHA = 'b'.repeat(64);
const PHASE_A_MIGRATION_DIR = '20261205195800_add_privacy_policy_management_phase_a';

async function getBackendPid(prisma: PrismaClient): Promise<number> {
  const rows = await prisma.$queryRaw<Array<{ pid: number }>>`SELECT pg_backend_pid() AS pid`;
  return rows[0]!.pid;
}

async function waitForSpecificBlocker(
  observer: PrismaClient,
  waitingPid: number,
  expectedBlockingPid: number,
  maxAttempts = 100,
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

function getAllMigrationSqlPaths(): Array<{ name: string; sqlPath: string }> {
  const migrationsRoot = path.resolve(process.cwd(), 'prisma/migrations');
  return fs
    .readdirSync(migrationsRoot, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => ({
      name: d.name,
      sqlPath: path.join(migrationsRoot, d.name, 'migration.sql'),
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

describe('Stage 4B.6A.3 — Privacy Policy Phase A Migration, Integrity & Concurrency (PostgreSQL)', () => {
  let disposable: DisposablePostgresSchema;
  let prismaA: PrismaService;
  let prismaB: PrismaService;
  let userId: string;
  let deptId: string;
  let vacId1: string;
  let vacId2: string;
  let vacId3: string;
  let candId: string;

  before(async () => {
    disposable = await createDisposablePostgresSchema('stage4b6a3_it');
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

    userId = randomUUID();
    deptId = randomUUID();
    vacId1 = randomUUID();
    vacId2 = randomUUID();
    vacId3 = randomUUID();
    candId = randomUUID();

    await prismaA.user.create({
      data: {
        id: userId,
        email: 'hr.4b6a3@stage4b6a3.local',
        username: 'hr_4b6a3',
        name: 'HR Manager 4B6A3',
        status: UserStatus.ACTIVE,
      },
    });
    await prismaA.department.create({
      data: { id: deptId, name: 'HR Dept 4B6A3', code: 'HR4B6A3', isActive: true },
    });
    for (const [id, slug] of [
      [vacId1, 'vac-4b6a3-1'],
      [vacId2, 'vac-4b6a3-2'],
      [vacId3, 'vac-4b6a3-3'],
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
          workLocation: 'Purwokerto',
          status: 'PUBLISHED',
          publishedAt: new Date('2026-12-01T00:00:00.000Z'),
          createdById: userId,
        },
      });
    }
    await prismaA.candidateProfile.create({
      data: {
        id: candId,
        name: 'Budi Phase A',
        email: 'budi.phasea@example.com',
      },
    });
  });

  after(async () => {
    try {
      if (prismaA) await prismaA.$disconnect();
      if (prismaB) await prismaB.$disconnect();
    } finally {
      if (disposable) await disposable.drop();
    }
  });

  it('Scenario A: verifies fresh 11-migration chain objects, constraints, indexes, triggers, and zero auto-seeded policies', async () => {
    const tables = await prismaA.$queryRaw<Array<{ table_name: string }>>`
      SELECT table_name FROM information_schema.tables
      WHERE table_schema = current_schema() AND table_name = 'privacy_policies'
    `;
    assert.strictEqual(tables.length, 1);
    assert.strictEqual(await prismaA.privacyPolicy.count(), 0);

    const indexes = await prismaA.$queryRaw<Array<{ indexname: string }>>`
      SELECT indexname FROM pg_indexes
      WHERE schemaname = current_schema()
        AND indexname IN (
          'uq_privacy_policies_single_active',
          'privacy_policies_status_order_idx',
          'job_applications_privacy_policy_id_consent_idx'
        )
    `;
    assert.strictEqual(indexes.length, 3);

    const triggers = await prismaA.$queryRaw<Array<{ tgname: string }>>`
      SELECT t.tgname
      FROM pg_trigger t
      JOIN pg_class c ON c.oid = t.tgrelid
      JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = current_schema()
        AND NOT t.tgisinternal
        AND t.tgname IN (
          'trg_protect_stage_histories_immutability',
          'trg_protect_privacy_policy_lifecycle',
          'trg_enforce_replacement_on_policy_archive',
          'trg_protect_job_application_consent_immutability',
          'trg_enforce_application_policy_published'
        )
    `;
    assert.strictEqual(triggers.length, 5);
  });

  it('DB-01..DB-07 & DB-13: enforces full lifecycle trigger, deferred replacement archival, single-active index, and deleted-draft version reuse', async () => {
    const now = new Date('2026-12-05T10:00:00.000Z');
    const pub1At = new Date('2026-12-05T11:00:00.000Z');
    const pub2At = new Date('2026-12-05T12:00:00.000Z');

    // DB-04: Direct INSERT as ACTIVE or ARCHIVED rejected
    await assert.rejects(
      () =>
        prismaA.$executeRaw`
          INSERT INTO privacy_policies (id, version, title, content, content_format, content_sha256, status, revision, created_by_id, published_by_id, published_at)
          VALUES (${randomUUID()}::uuid, '0.1', 'Direct Active', 'Body', 'MARKDOWN', ${VALID_SHA}, 'ACTIVE', 1, ${userId}::uuid, ${userId}::uuid, ${pub1At})
        `,
      /LIFECYCLE VIOLATION/,
    );
    await assert.rejects(
      () =>
        prismaA.$executeRaw`
          INSERT INTO privacy_policies (id, version, title, content, content_format, content_sha256, status, revision, created_by_id, published_by_id, published_at, archived_at)
          VALUES (${randomUUID()}::uuid, '0.2', 'Direct Archived', 'Body', 'MARKDOWN', ${VALID_SHA}, 'ARCHIVED', 1, ${userId}::uuid, ${userId}::uuid, ${pub1At}, ${pub2At})
        `,
      /LIFECYCLE VIOLATION/,
    );

    // Invalid initial revision != 1 rejected
    await assert.rejects(
      () =>
        prismaA.privacyPolicy.create({
          data: {
            version: '0.3',
            title: 'Bad Rev',
            content: 'Body',
            contentSha256: VALID_SHA,
            status: 'DRAFT',
            revision: 2,
            createdById: userId,
          },
        }),
      /LIFECYCLE VIOLATION/,
    );

    // Invalid version '0.0' or '01.0' rejected by CHECK constraint
    await assert.rejects(
      () =>
        prismaA.privacyPolicy.create({
          data: {
            version: '0.0',
            title: 'Zero Version',
            content: 'Body',
            contentSha256: VALID_SHA,
            createdById: userId,
          },
        }),
      /chk_privacy_policies_version_format/,
    );

    // Valid draft creation + update (revision 1 -> 2)
    const draft1 = await prismaA.privacyPolicy.create({
      data: {
        version: '1.0',
        title: 'Policy v1.0',
        content: '## v1.0\n\nBody',
        contentSha256: VALID_SHA,
        createdById: userId,
        createdAt: now,
        updatedAt: now,
      },
    });
    const updated1 = await prismaA.privacyPolicy.update({
      where: { id: draft1.id },
      data: {
        title: 'Policy v1.0 Revised',
        revision: 2,
        updatedById: userId,
      },
    });
    assert.strictEqual(updated1.revision, 2);

    // Invalid revision increment (2 -> 4) rejected
    await assert.rejects(
      () =>
        prismaA.privacyPolicy.update({
          where: { id: draft1.id },
          data: { title: 'Skip Rev', revision: 4 },
        }),
      /CONCURRENCY VIOLATION/,
    );

    // DB-05: DRAFT -> ARCHIVED rejected
    await assert.rejects(
      () =>
        prismaA.privacyPolicy.update({
          where: { id: draft1.id },
          data: {
            status: 'ARCHIVED',
            publishedById: userId,
            publishedAt: pub1At,
            archivedAt: pub2At,
          },
        }),
      /LIFECYCLE VIOLATION/,
    );

    // DB-05: DRAFT -> ACTIVE mutating reviewed content rejected
    await assert.rejects(
      () =>
        prismaA.privacyPolicy.update({
          where: { id: draft1.id },
          data: {
            status: 'ACTIVE',
            content: 'Tampered during publish',
            publishedById: userId,
            publishedAt: pub1At,
          },
        }),
      /LIFECYCLE VIOLATION/,
    );

    // Valid first publication (DRAFT -> ACTIVE)
    await prismaA.privacyPolicy.update({
      where: { id: draft1.id },
      data: {
        status: 'ACTIVE',
        publishedById: userId,
        publishedAt: pub1At,
        updatedAt: pub1At,
      },
    });

    // DB-06: ACTIVE content mutation & DELETE rejected
    await assert.rejects(
      () =>
        prismaA.privacyPolicy.update({
          where: { id: draft1.id },
          data: { title: 'Tampered Active' },
        }),
      /IMMUTABILITY VIOLATION/,
    );
    await assert.rejects(
      () => prismaA.privacyPolicy.delete({ where: { id: draft1.id } }),
      /IMMUTABILITY VIOLATION/,
    );

    // DB-07: Standalone archival without replacement fails at COMMIT via deferred trigger
    await assert.rejects(
      () =>
        prismaA.$transaction(async (tx) => {
          await tx.privacyPolicy.update({
            where: { id: draft1.id },
            data: { status: 'ARCHIVED', archivedAt: pub2At, updatedAt: pub2At },
          });
        }),
      /LIFECYCLE VIOLATION/,
    );
    // Verify draft1 is still ACTIVE after rollback
    const stillActive = await prismaA.privacyPolicy.findUniqueOrThrow({
      where: { id: draft1.id },
    });
    assert.strictEqual(stillActive.status, 'ACTIVE');

    // DB-13: Deleted unpublished draft version is reusable with distinct UUID; published version is NOT reusable
    const tempDraft = await prismaA.privacyPolicy.create({
      data: {
        version: '1.1',
        title: 'Temp Draft 1.1',
        content: 'Temp',
        contentSha256: ALT_SHA,
        createdById: userId,
        createdAt: now,
        updatedAt: now,
      },
    });
    await prismaA.privacyPolicy.delete({ where: { id: tempDraft.id } });
    const draft2 = await prismaA.privacyPolicy.create({
      data: {
        version: '1.1',
        title: 'Policy v1.1',
        content: '## v1.1\n\nUpdated body',
        contentSha256: ALT_SHA,
        createdById: userId,
        createdAt: now,
        updatedAt: now,
      },
    });
    assert.notStrictEqual(draft2.id, tempDraft.id);

    // Single-active index rejects activating draft2 while draft1 is still ACTIVE
    await assert.rejects(
      () =>
        prismaA.privacyPolicy.update({
          where: { id: draft2.id },
          data: {
            status: 'ACTIVE',
            publishedById: userId,
            publishedAt: pub2At,
            updatedAt: pub2At,
          },
        }),
      /uq_privacy_policies_single_active|Unique constraint failed on the fields: \(`\(1\)`\)/,
    );

    // Atomic replacement publication (archive 1.0 -> activate 1.1 in 1 tx) succeeds!
    await prismaA.$transaction(async (tx) => {
      await tx.privacyPolicy.update({
        where: { id: draft1.id },
        data: { status: 'ARCHIVED', archivedAt: pub2At, updatedAt: pub2At },
      });
      await tx.privacyPolicy.update({
        where: { id: draft2.id },
        data: {
          status: 'ACTIVE',
          publishedById: userId,
          publishedAt: pub2At,
          updatedAt: pub2At,
        },
      });
    });

    // DB-06: ARCHIVED row cannot be reactivated, edited, or deleted
    await assert.rejects(
      () =>
        prismaA.privacyPolicy.update({
          where: { id: draft1.id },
          data: { status: 'ACTIVE', archivedAt: null },
        }),
      /IMMUTABILITY VIOLATION/,
    );
    await assert.rejects(
      () => prismaA.privacyPolicy.delete({ where: { id: draft1.id } }),
      /IMMUTABILITY VIOLATION/,
    );

    // Published version '1.0' cannot be reused
    await assert.rejects(
      () =>
        prismaA.privacyPolicy.create({
          data: {
            version: '1.0',
            title: 'Reuse Published',
            content: 'Body',
            contentSha256: VALID_SHA,
            createdById: userId,
          },
        }),
      /Unique constraint failed|uq_privacy_policies_version/,
    );
  });

  it('DB-08..DB-12: enforces composite FK ID/version consistency, Phase A DRAFT rejection, legacy NULL compatibility, and consent immutability trigger', async () => {
    const activePolicy = await prismaA.privacyPolicy.findFirstOrThrow({
      where: { status: 'ACTIVE' },
    });
    const archivedPolicy = await prismaA.privacyPolicy.findFirstOrThrow({
      where: { status: 'ARCHIVED' },
    });
    const draftPolicy = await prismaA.privacyPolicy.create({
      data: {
        version: '2.0',
        title: 'Draft v2.0',
        content: 'Draft body',
        contentSha256: VALID_SHA,
        createdById: userId,
        createdAt: new Date('2026-12-05T12:30:00.000Z'),
        updatedAt: new Date('2026-12-05T12:30:00.000Z'),
      },
    });

    const consentAt = new Date('2026-12-05T13:00:00.000Z');

    // DB-08: Mismatched (privacy_policy_id, privacy_policy_version) rejected by composite FK
    await assert.rejects(
      () =>
        prismaA.jobApplication.create({
          data: {
            applicationNumber: 'MSO-261205-MIS01',
            vacancyId: vacId1,
            candidateId: candId,
            candidateNameSnapshot: 'Budi Phase A',
            privacyConsentAt: consentAt,
            privacyPolicyId: activePolicy.id,
            privacyPolicyVersion: '9.9',
          },
        }),
      /job_applications_privacy_policy_fkey|Foreign key constraint/,
    );

    // DB-09: Unknown policy ID rejected
    await assert.rejects(
      () =>
        prismaA.jobApplication.create({
          data: {
            applicationNumber: 'MSO-261205-UNK01',
            vacancyId: vacId1,
            candidateId: candId,
            candidateNameSnapshot: 'Budi Phase A',
            privacyConsentAt: consentAt,
            privacyPolicyId: randomUUID(),
            privacyPolicyVersion: '1.1',
          },
        }),
      /CONSENT INTEGRITY VIOLATION|job_applications_privacy_policy_fkey/,
    );

    // DB-10: DRAFT policy reference rejected by Phase A trigger
    await assert.rejects(
      () =>
        prismaA.jobApplication.create({
          data: {
            applicationNumber: 'MSO-261205-DRF01',
            vacancyId: vacId1,
            candidateId: candId,
            candidateNameSnapshot: 'Budi Phase A',
            privacyConsentAt: consentAt,
            privacyPolicyId: draftPolicy.id,
            privacyPolicyVersion: draftPolicy.version,
          },
        }),
      /CONSENT INTEGRITY VIOLATION/,
    );

    // Valid Phase A references: legacy NULL, ACTIVE, and ARCHIVED all accepted
    const legacyApp = await prismaA.jobApplication.create({
      data: {
        applicationNumber: 'MSO-261205-LEG01',
        vacancyId: vacId1,
        candidateId: candId,
        candidateNameSnapshot: 'Budi Phase A',
        privacyConsentAt: consentAt,
        privacyPolicyId: null,
        privacyPolicyVersion: 'v1.0-legacy',
      },
    });
    const activeApp = await prismaA.jobApplication.create({
      data: {
        applicationNumber: 'MSO-261205-ACT01',
        vacancyId: vacId2,
        candidateId: candId,
        candidateNameSnapshot: 'Budi Phase A',
        privacyConsentAt: consentAt,
        privacyPolicyId: activePolicy.id,
        privacyPolicyVersion: activePolicy.version,
      },
    });
    const archivedApp = await prismaA.jobApplication.create({
      data: {
        applicationNumber: 'MSO-261205-ARC01',
        vacancyId: vacId3,
        candidateId: candId,
        candidateNameSnapshot: 'Budi Phase A',
        privacyConsentAt: consentAt,
        privacyPolicyId: archivedPolicy.id,
        privacyPolicyVersion: archivedPolicy.version,
      },
    });

    // DB-12: Ordinary operational updates succeed on legacy NULL, ACTIVE, and ARCHIVED applications
    await prismaA.jobApplication.update({
      where: { id: legacyApp.id },
      data: { status: 'SCREENING', assignedRecruiterId: userId },
    });
    await prismaA.jobApplication.update({
      where: { id: archivedApp.id },
      data: { status: 'SCREENING' },
    });

    // DB-11: Consent evidence mutations rejected (NULL -> non-NULL, non-NULL -> NULL, version swap, timestamp swap)
    await assert.rejects(
      () =>
        prismaA.$executeRaw`
          UPDATE job_applications SET privacy_policy_id = ${activePolicy.id}::uuid WHERE id = ${legacyApp.id}::uuid
        `,
      /IMMUTABILITY VIOLATION/,
    );
    await assert.rejects(
      () =>
        prismaA.$executeRaw`
          UPDATE job_applications SET privacy_policy_id = NULL WHERE id = ${activeApp.id}::uuid
        `,
      /IMMUTABILITY VIOLATION/,
    );
    await assert.rejects(
      () =>
        prismaA.$executeRaw`
          UPDATE job_applications SET privacy_policy_version = '1.0' WHERE id = ${activeApp.id}::uuid
        `,
      /IMMUTABILITY VIOLATION/,
    );
    await assert.rejects(
      () =>
        prismaA.$executeRaw`
          UPDATE job_applications SET privacy_consent_at = NOW() WHERE id = ${activeApp.id}::uuid
        `,
      /IMMUTABILITY VIOLATION/,
    );
  });

  it('Scenario B & C: verifies historical 10-migration upgrade preservation and preflight rollback on schema collision', async () => {
    const allMigrations = getAllMigrationSqlPaths();
    assert.strictEqual(allMigrations.length, 11);
    const firstTen = allMigrations.slice(0, 10);
    const phaseA = allMigrations[10]!;
    assert.strictEqual(phaseA.name, PHASE_A_MIGRATION_DIR);

    // Create a clean empty disposable schema (raw SQL replay of 10 migrations -> seed -> apply 11th)
    const upgradeSchema = `stage4b6a3_it_${randomBytes(4).toString('hex')}`;
    const baseUrl = new URL(disposable.databaseUrl);
    baseUrl.searchParams.set('schema', upgradeSchema);
    const upgradeClient = new PrismaClient({
      datasources: { db: { url: baseUrl.toString() } },
    });
    await upgradeClient.$connect();

    const execSqlFile = (sqlPath: string): void => {
      execFileSync(
        process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm',
        ['exec', 'prisma', 'db', 'execute', '--file', sqlPath, '--schema', 'prisma/schema.prisma'],
        {
          cwd: process.cwd(),
          env: { ...process.env, DATABASE_URL: baseUrl.toString() },
          stdio: 'pipe',
          shell: process.platform === 'win32',
        },
      );
    };

    try {
      await prismaA.$executeRawUnsafe(`CREATE SCHEMA "${upgradeSchema}"`);
      for (const m of firstTen) {
        execSqlFile(m.sqlPath);
      }

      // Seed historical pre-Phase-A data
      const histUserId = randomUUID();
      const histDeptId = randomUUID();
      const histVacId = randomUUID();
      const histCandId = randomUUID();
      const histAppId = randomUUID();
      const histConsentAt = new Date('2026-12-03T08:00:00.000Z');

      await upgradeClient.$executeRaw`
        INSERT INTO users (id, email, username, name, status, updated_at)
        VALUES (${histUserId}::uuid, 'hist@local.test', 'hist_u', 'Hist User', 'ACTIVE', NOW())
      `;
      await upgradeClient.$executeRaw`
        INSERT INTO departments (id, name, code, is_active, updated_at)
        VALUES (${histDeptId}::uuid, 'Hist Dept', 'HDEPT', true, NOW())
      `;
      await upgradeClient.$executeRaw`
        INSERT INTO job_vacancies (id, department_id, title, slug, description, requirements, employment_type, work_location, status, created_by_id, updated_at)
        VALUES (${histVacId}::uuid, ${histDeptId}::uuid, 'Hist Vac', 'hist-vac', 'D', 'R', 'FULL_TIME', 'HQ', 'PUBLISHED', ${histUserId}::uuid, NOW())
      `;
      await upgradeClient.$executeRaw`
        INSERT INTO candidate_profiles (id, name, email, updated_at)
        VALUES (${histCandId}::uuid, 'Hist Cand', 'hist.cand@example.com', NOW())
      `;
      await upgradeClient.$executeRaw`
        INSERT INTO job_applications (id, application_number, vacancy_id, candidate_id, candidate_name_snapshot, status, privacy_consent_at, privacy_policy_version, updated_at)
        VALUES (${histAppId}::uuid, 'MSO-261203-HIST1', ${histVacId}::uuid, ${histCandId}::uuid, 'Hist Cand', 'SUBMITTED', ${histConsentAt}, '1.0-env', NOW())
      `;

      // Apply ONLY Phase A migration via Prisma db execute
      execSqlFile(phaseA.sqlPath);

      // Verify historical data preserved with privacy_policy_id IS NULL and 0 fabricated policies
      const histRows = await upgradeClient.$queryRaw<
        Array<{
          id: string;
          application_number: string;
          privacy_policy_id: string | null;
          privacy_policy_version: string;
          privacy_consent_at: Date;
        }>
      >`
        SELECT id, application_number, privacy_policy_id, privacy_policy_version, privacy_consent_at
        FROM job_applications WHERE id = ${histAppId}::uuid
      `;
      assert.strictEqual(histRows.length, 1);
      assert.strictEqual(histRows[0]!.application_number, 'MSO-261203-HIST1');
      assert.strictEqual(histRows[0]!.privacy_policy_id, null);
      assert.strictEqual(histRows[0]!.privacy_policy_version, '1.0-env');
      assert.strictEqual(
        histRows[0]!.privacy_consent_at.toISOString(),
        histConsentAt.toISOString(),
      );
      const policyCount = await upgradeClient.$queryRaw<Array<{ cnt: bigint }>>`
        SELECT COUNT(*)::bigint AS cnt FROM privacy_policies
      `;
      assert.strictEqual(Number(policyCount[0]!.cnt), 0);

      // Ordinary operational update still succeeds on upgraded legacy row
      await upgradeClient.$executeRaw`
        UPDATE job_applications SET status = 'SCREENING', updated_at = NOW() WHERE id = ${histAppId}::uuid
      `;

      // Scenario C: Preflight failure rolls back atomically (re-applying Phase A fails preflight cleanly)
      assert.throws(
        () => execSqlFile(phaseA.sqlPath),
        /PREFLIGHT FAILED|Command failed/,
      );
    } finally {
      await upgradeClient.$disconnect();
      await prismaA.$executeRawUnsafe(`DROP SCHEMA IF EXISTS "${upgradeSchema}" CASCADE`);
    }
  });

  it('Phase A Concurrency: verifies concurrent duplicate version blocking with exact pg_backend_pid() and pg_blocking_pids()', async () => {
    const dupVersion = '3.0';
    const txAInserted = createDeferred<void>();
    const allowTxACommit = createDeferred<void>();

    let pidA = 0;
    let pidB = 0;

    const dupCreatedAt = new Date('2026-12-05T13:30:00.000Z');
    const pA = prismaA.$transaction(async (tx) => {
      pidA = await getBackendPid(tx as unknown as PrismaClient);
      await tx.privacyPolicy.create({
        data: {
          version: dupVersion,
          title: 'Concurrent Draft A',
          content: 'Body A',
          contentSha256: VALID_SHA,
          createdById: userId,
          createdAt: dupCreatedAt,
          updatedAt: dupCreatedAt,
        },
      });
      txAInserted.resolve();
      await allowTxACommit.promise;
    });

    await withTimeout(txAInserted.promise, 5_000, 'Tx A inserted draft 3.0');

    const pB = prismaB.$transaction(async (tx) => {
      pidB = await getBackendPid(tx as unknown as PrismaClient);
      await tx.privacyPolicy.create({
        data: {
          version: dupVersion,
          title: 'Concurrent Draft B',
          content: 'Body B',
          contentSha256: ALT_SHA,
          createdById: userId,
          createdAt: dupCreatedAt,
          updatedAt: dupCreatedAt,
        },
      });
    });

    // Wait briefly for pidB to be assigned, then verify exact pidA blocks pidB in pg_blocking_pids
    for (let i = 0; i < 40 && pidB === 0; i += 1) {
      await new Promise((r) => setTimeout(r, 15));
    }
    assert.ok(pidA > 0 && pidB > 0 && pidA !== pidB);

    const observerClient = new PrismaClient({
      datasources: { db: { url: disposable.databaseUrl } },
    });
    await observerClient.$connect();
    try {
      const blockedByA = await waitForSpecificBlocker(observerClient, pidB, pidA);
      assert.strictEqual(
        blockedByA,
        true,
        `Expected backend pidA (${pidA}) to block pidB (${pidB}) on unique version insert`,
      );
    } finally {
      await observerClient.$disconnect();
    }

    allowTxACommit.resolve();
    const [resA, resB] = await Promise.allSettled([pA, pB]);
    assert.strictEqual(resA.status, 'fulfilled');
    assert.strictEqual(resB.status, 'rejected');
  });

  it('RF-R04: enforces initial draft metadata (updated_by_id/updated_at), publish/archive updated_at parity, and Unicode/ASCII whitespace rejection', async () => {
    const t0 = new Date('2026-12-05T14:00:00.000Z');
    const t1 = new Date('2026-12-05T14:05:00.000Z');
    const t2 = new Date('2026-12-05T14:10:00.000Z');

    // Initial draft with non-null updated_by_id rejected
    await assert.rejects(
      () =>
        prismaA.$executeRaw`
          INSERT INTO privacy_policies (id, version, title, content, content_format, content_sha256, status, revision, created_by_id, updated_by_id, created_at, updated_at)
          VALUES (${randomUUID()}::uuid, '4.1', 'Bad Updater', 'Body', 'MARKDOWN', ${VALID_SHA}, 'DRAFT', 1, ${userId}::uuid, ${userId}::uuid, ${t0}, ${t0})
        `,
      /LIFECYCLE VIOLATION/,
    );

    // Initial draft with updated_at <> created_at rejected
    await assert.rejects(
      () =>
        prismaA.$executeRaw`
          INSERT INTO privacy_policies (id, version, title, content, content_format, content_sha256, status, revision, created_by_id, created_at, updated_at)
          VALUES (${randomUUID()}::uuid, '4.2', 'Bad Timestamps', 'Body', 'MARKDOWN', ${VALID_SHA}, 'DRAFT', 1, ${userId}::uuid, ${t0}, ${t1})
        `,
      /LIFECYCLE VIOLATION/,
    );

    // Tab/CR/LF/NBSP/Unicode whitespace-only title & content rejected; valid multiline Markdown accepted
    for (const blank of ['\t\r\n', '\u00A0\u2003\u3000', '   \n\t  ']) {
      await assert.rejects(
        () =>
          prismaA.$executeRaw`
            INSERT INTO privacy_policies (id, version, title, content, content_format, content_sha256, status, revision, created_by_id, created_at, updated_at)
            VALUES (${randomUUID()}::uuid, '4.3', ${blank}, 'Valid Body', 'MARKDOWN', ${VALID_SHA}, 'DRAFT', 1, ${userId}::uuid, ${t0}, ${t0})
          `,
        /chk_privacy_policies_title_non_empty/,
      );
      await assert.rejects(
        () =>
          prismaA.$executeRaw`
            INSERT INTO privacy_policies (id, version, title, content, content_format, content_sha256, status, revision, created_by_id, created_at, updated_at)
            VALUES (${randomUUID()}::uuid, '4.4', 'Valid Title', ${blank}, 'MARKDOWN', ${VALID_SHA}, 'DRAFT', 1, ${userId}::uuid, ${t0}, ${t0})
          `,
        /chk_privacy_policies_content_non_empty/,
      );
    }

    const validDraftId = randomUUID();
    await prismaA.$executeRaw`
      INSERT INTO privacy_policies (id, version, title, content, content_format, content_sha256, status, revision, created_by_id, created_at, updated_at)
      VALUES (${validDraftId}::uuid, '4.5', 'Multiline Policy', E'  ## Heading\n\n  - Item 1\n', 'MARKDOWN', ${VALID_SHA}, 'DRAFT', 1, ${userId}::uuid, ${t0}, ${t0})
    `;

    // Publication with updated_at <> published_at rejected
    await assert.rejects(
      () =>
        prismaA.$executeRaw`
          UPDATE privacy_policies
          SET status = 'ACTIVE', published_by_id = ${userId}::uuid, published_at = ${t1}, updated_at = ${t2}
          WHERE id = ${validDraftId}::uuid
        `,
      /LIFECYCLE VIOLATION/,
    );

    // Archival with updated_at <> archived_at rejected
    const currentActive = await prismaA.privacyPolicy.findFirstOrThrow({
      where: { status: 'ACTIVE' },
    });
    await assert.rejects(
      () =>
        prismaA.$executeRaw`
          UPDATE privacy_policies
          SET status = 'ARCHIVED', archived_at = ${t1}, updated_at = ${t2}
          WHERE id = ${currentActive.id}::uuid
        `,
      /LIFECYCLE VIOLATION/,
    );
  });

  it('RF-R01-04 & RF-R01-05: verifies atomic rollback after partial Phase A DDL failure and clean retry on same disposable schema', async () => {
    const allMigrations = getAllMigrationSqlPaths();
    const firstTen = allMigrations.slice(0, 10);
    const phaseA = allMigrations[10]!;

    const rollbackSchema = `stage4b6a3_it_${randomBytes(4).toString('hex')}`;
    const baseUrl = new URL(disposable.databaseUrl);
    baseUrl.searchParams.set('schema', rollbackSchema);
    const rbClient = new PrismaClient({
      datasources: { db: { url: baseUrl.toString() } },
    });
    await rbClient.$connect();

    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rms-r01-fault-'));
    const faultSqlPath = path.join(tempDir, 'fault-phase-a.sql');

    const execSqlFile = (sqlPath: string): void => {
      execFileSync(
        process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm',
        ['exec', 'prisma', 'db', 'execute', '--file', sqlPath, '--schema', 'prisma/schema.prisma'],
        {
          cwd: process.cwd(),
          env: { ...process.env, DATABASE_URL: baseUrl.toString() },
          stdio: 'pipe',
          shell: process.platform === 'win32',
        },
      );
    };

    try {
      await prismaA.$executeRawUnsafe(`CREATE SCHEMA "${rollbackSchema}"`);
      for (const m of firstTen) {
        execSqlFile(m.sqlPath);
      }

      // Inject controlled fault right BEFORE COMMIT (after ALL Phase A tables, columns, FKs, indexes, triggers executed)
      const genuineSql = fs.readFileSync(phaseA.sqlPath, 'utf8');
      const commitIdx = genuineSql.lastIndexOf('COMMIT;');
      assert.ok(commitIdx > 0, 'Expected explicit COMMIT; in Phase A migration');
      const faultedSql =
        genuineSql.slice(0, commitIdx) +
        "\nDO $$ BEGIN RAISE EXCEPTION 'TEST_ONLY_PARTIAL_DDL_FAULT'; END $$;\n" +
        genuineSql.slice(commitIdx);
      fs.writeFileSync(faultSqlPath, faultedSql, 'utf8');

      // RF-R01-04: Must fail and roll back ALL partial Phase A DDL
      assert.throws(() => execSqlFile(faultSqlPath), /TEST_ONLY_PARTIAL_DDL_FAULT|Command failed/);

      const remainingTables = await rbClient.$queryRaw<Array<{ table_name: string }>>`
        SELECT table_name FROM information_schema.tables
        WHERE table_schema = current_schema() AND table_name = 'privacy_policies'
      `;
      assert.strictEqual(remainingTables.length, 0);

      const remainingCols = await rbClient.$queryRaw<Array<{ column_name: string }>>`
        SELECT column_name FROM information_schema.columns
        WHERE table_schema = current_schema()
          AND table_name = 'job_applications'
          AND column_name = 'privacy_policy_id'
      `;
      assert.strictEqual(remainingCols.length, 0);

      const remainingTriggers = await rbClient.$queryRaw<Array<{ tgname: string }>>`
        SELECT t.tgname FROM pg_trigger t
        JOIN pg_class c ON c.oid = t.tgrelid
        JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = current_schema()
          AND t.tgname IN (
            'trg_protect_privacy_policy_lifecycle',
            'trg_enforce_replacement_on_policy_archive',
            'trg_protect_job_application_consent_immutability',
            'trg_enforce_application_policy_published'
          )
      `;
      assert.strictEqual(remainingTriggers.length, 0);

      // RF-R01-05: Genuine corrected migration succeeds cleanly on the same disposable schema after rollback
      execSqlFile(phaseA.sqlPath);
      const createdTables = await rbClient.$queryRaw<Array<{ table_name: string }>>`
        SELECT table_name FROM information_schema.tables
        WHERE table_schema = current_schema() AND table_name = 'privacy_policies'
      `;
      assert.strictEqual(createdTables.length, 1);
    } finally {
      await rbClient.$disconnect();
      await prismaA.$executeRawUnsafe(`DROP SCHEMA IF EXISTS "${rollbackSchema}" CASCADE`);
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('RF-R02-02..RF-R02-07: blocks shadow-schema and pg_temp relation spoofing even under altered search_path before deferred COMMIT', async () => {
    const shadowSchema = `stage4b6a3_it_${randomBytes(4).toString('hex')}`;
    const realSchema = disposable.schemaName;
    const realActive = await prismaA.privacyPolicy.findFirstOrThrow({
      where: { status: 'ACTIVE' },
    });
    const realDraft = await prismaA.privacyPolicy.findFirstOrThrow({
      where: { status: 'DRAFT' },
    });
    const extraVacId = randomUUID();
    await prismaA.jobVacancy.create({
      data: {
        id: extraVacId,
        departmentId: deptId,
        title: 'Shadow Test Vac',
        slug: `vac-shadow-${extraVacId.slice(0, 8)}`,
        description: 'D',
        requirements: 'R',
        employmentType: 'FULL_TIME',
        workLocation: 'HQ',
        status: 'PUBLISHED',
        publishedAt: new Date('2026-12-01T00:00:00.000Z'),
        createdById: userId,
      },
    });

    await prismaA.$executeRawUnsafe(`CREATE SCHEMA "${shadowSchema}"`);
    try {
      // Create shadow privacy_policies containing forged ACTIVE rows (including same ID as real DRAFT!)
      await prismaA.$executeRawUnsafe(`
        CREATE TABLE "${shadowSchema}"."privacy_policies" (
          "id" UUID PRIMARY KEY,
          "status" VARCHAR(20) NOT NULL
        )
      `);
      await prismaA.$executeRawUnsafe(
        `INSERT INTO "${shadowSchema}"."privacy_policies" ("id", "status") VALUES ('${realDraft.id}'::uuid, 'ACTIVE'), ('${randomUUID()}'::uuid, 'ACTIVE')`,
      );

      // RF-R02-03 & RF-R02-07: Shadow ACTIVE row + altered search_path before COMMIT cannot satisfy deferred replacement trigger
      await assert.rejects(
        () =>
          prismaB.$transaction(async (tx) => {
            await tx.$executeRawUnsafe(
              `SET LOCAL search_path TO "${shadowSchema}", "${realSchema}"`,
            );
            await tx.$executeRawUnsafe(
              `UPDATE "${realSchema}"."privacy_policies" SET "status" = 'ARCHIVED', "archived_at" = '2026-12-06T15:00:00.000Z'::timestamptz, "updated_at" = '2026-12-06T15:00:00.000Z'::timestamptz WHERE "id" = '${realActive.id}'::uuid`,
            );
            await tx.$executeRawUnsafe(`SET LOCAL search_path TO "${shadowSchema}"`);
          }),
        /LIFECYCLE VIOLATION/,
      );

      // RF-R02-04: Shadow ACTIVE row with same ID as real DRAFT cannot bypass enforce_application_policy_published
      await assert.rejects(
        () =>
          prismaB.$transaction(async (tx) => {
            await tx.$executeRawUnsafe(
              `SET LOCAL search_path TO "${shadowSchema}", "${realSchema}"`,
            );
            await tx.$executeRawUnsafe(`
              INSERT INTO "${realSchema}"."job_applications"
                ("id", "application_number", "vacancy_id", "candidate_id", "candidate_name_snapshot", "status", "privacy_consent_at", "privacy_policy_id", "privacy_policy_version", "updated_at")
              VALUES
                ('${randomUUID()}'::uuid, 'MSO-261205-SHD01', '${extraVacId}'::uuid, '${candId}'::uuid, 'Budi Shadow', 'SUBMITTED', '2026-12-05T15:00:00.000Z'::timestamptz, '${realDraft.id}'::uuid, '${realDraft.version}', NOW())
            `);
          }),
        /CONSENT INTEGRITY VIOLATION/,
      );

      // RF-R02-06: TEMP TABLE in pg_temp cannot bypass either trigger
      await assert.rejects(
        () =>
          prismaB.$transaction(async (tx) => {
            await tx.$executeRawUnsafe(
              `CREATE TEMP TABLE "privacy_policies" ("id" UUID, "status" VARCHAR(20)) ON COMMIT DROP`,
            );
            await tx.$executeRawUnsafe(
              `INSERT INTO pg_temp."privacy_policies" VALUES ('${realDraft.id}'::uuid, 'ACTIVE')`,
            );
            await tx.$executeRawUnsafe(`
              INSERT INTO "${realSchema}"."job_applications"
                ("id", "application_number", "vacancy_id", "candidate_id", "candidate_name_snapshot", "status", "privacy_consent_at", "privacy_policy_id", "privacy_policy_version", "updated_at")
              VALUES
                ('${randomUUID()}'::uuid, 'MSO-261205-TMP01', '${extraVacId}'::uuid, '${candId}'::uuid, 'Budi Temp', 'SUBMITTED', '2026-12-05T15:00:00.000Z'::timestamptz, '${realDraft.id}'::uuid, '${realDraft.version}', NOW())
            `);
          }),
        /CONSENT INTEGRITY VIOLATION/,
      );

      // RF-R02-05: Valid reference to real ACTIVE policy STILL succeeds under altered search_path
      await prismaB.$transaction(async (tx) => {
        await tx.$executeRawUnsafe(
          `SET LOCAL search_path TO "${shadowSchema}", "${realSchema}"`,
        );
        await tx.$executeRawUnsafe(`
          INSERT INTO "${realSchema}"."job_applications"
            ("id", "application_number", "vacancy_id", "candidate_id", "candidate_name_snapshot", "status", "privacy_consent_at", "privacy_policy_id", "privacy_policy_version", "updated_at")
          VALUES
            ('${randomUUID()}'::uuid, 'MSO-261205-VAL01', '${extraVacId}'::uuid, '${candId}'::uuid, 'Budi Valid', 'SUBMITTED', '2026-12-05T15:00:00.000Z'::timestamptz, '${realActive.id}'::uuid, '${realActive.version}', NOW())
        `);
      });
    } finally {
      await prismaA.$executeRawUnsafe(`DROP SCHEMA IF EXISTS "${shadowSchema}" CASCADE`);
    }
  });
});
