import 'reflect-metadata';
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert';
import { execFileSync } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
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
const EXPECTED_PHASE_A_SHA256 =
  '4707402e67e86427153a6e9ae8a04d22a4fda99cd4e85926857ebb5b29e36cf1';
const STAGE_4B6A3_AUX_SCHEMA_REGEX = /^stage4b6a3_it_[0-9a-f]{8}$/;

function assertSafeDisposableSchemaName(schemaName: string): void {
  if (
    !schemaName ||
    schemaName === 'public' ||
    !STAGE_4B6A3_AUX_SCHEMA_REGEX.test(schemaName)
  ) {
    throw new Error(
      `UNSAFE_DISPOSABLE_SCHEMA_NAME: refusing auxiliary schema "${schemaName}"`,
    );
  }
}

interface OwnedDisposableRawSchemaContext {
  readonly schemaName: string;
  readonly databaseUrl: string;
  readonly client: PrismaClient;
}

/**
 * R07 Ownership-Guarded Disposable Raw Schema Helper.
 * - Validates schema name against an explicit allowlist BEFORE any SQL runs.
 * - Executes `CREATE SCHEMA "<name>"` (never `IF NOT EXISTS`).
 * - Tracks `schemaCreatedByThisOperation` and ONLY drops if THIS call created the schema.
 * - Never drops a pre-existing schema on collision and never masks a primary error during cleanup.
 */
async function withOwnedDisposableRawSchema<T>(
  adminClient: PrismaClient,
  baseDatabaseUrl: string,
  fn: (ctx: OwnedDisposableRawSchemaContext) => Promise<T>,
  options?: { schemaNameOverride?: string },
): Promise<T> {
  const schemaName =
    options?.schemaNameOverride ?? `stage4b6a3_it_${randomBytes(4).toString('hex')}`;
  assertSafeDisposableSchemaName(schemaName);

  const schemaUrl = new URL(baseDatabaseUrl);
  schemaUrl.searchParams.set('schema', schemaName);
  const databaseUrl = schemaUrl.toString();

  let schemaCreatedByThisOperation = false;
  let client: PrismaClient | undefined;
  let primaryError: unknown;
  let hasPrimaryError = false;

  try {
    await adminClient.$executeRawUnsafe(`CREATE SCHEMA "${schemaName}"`);
    schemaCreatedByThisOperation = true;

    client = new PrismaClient({
      datasources: { db: { url: databaseUrl } },
    });
    await client.$connect();

    return await fn({ schemaName, databaseUrl, client });
  } catch (err) {
    primaryError = err;
    hasPrimaryError = true;
    throw err;
  } finally {
    let cleanupError: unknown;
    if (client) {
      try {
        await client.$disconnect();
      } catch (err) {
        cleanupError = cleanupError ?? err;
      }
    }
    if (schemaCreatedByThisOperation) {
      try {
        assertSafeDisposableSchemaName(schemaName);
        await adminClient.$executeRawUnsafe(
          `DROP SCHEMA IF EXISTS "${schemaName}" CASCADE`,
        );
      } catch (err) {
        cleanupError = cleanupError ?? err;
      }
    }
    if (!hasPrimaryError && cleanupError !== undefined) {
      throw cleanupError;
    }
    void primaryError;
  }
}

interface CommandFailureDetails {
  readonly status: number | null;
  readonly stderr: string;
  readonly stdout: string;
}

function extractCommandFailure(err: unknown): CommandFailureDetails {
  const rec = (err ?? {}) as {
    status?: unknown;
    stderr?: unknown;
    stdout?: unknown;
  };
  const status = typeof rec.status === 'number' ? rec.status : null;
  const stderr =
    Buffer.isBuffer(rec.stderr)
      ? rec.stderr.toString('utf8')
      : typeof rec.stderr === 'string'
        ? rec.stderr
        : '';
  const stdout =
    Buffer.isBuffer(rec.stdout)
      ? rec.stdout.toString('utf8')
      : typeof rec.stdout === 'string'
        ? rec.stdout
        : '';
  return { status, stderr, stdout };
}

/**
 * R08 Strict Controlled Migration Failure Verifier.
 * Requires nonzero exit status AND captured stderr containing the exact expected marker.
 * Rejects generic "Command failed" messages or unrelated failures.
 */
function assertControlledMigrationFault(
  err: unknown,
  expectedMarker: string,
): CommandFailureDetails {
  const details = extractCommandFailure(err);
  assert.ok(
    details.status !== null && details.status !== 0,
    `Expected nonzero exit status for controlled fault "${expectedMarker}", got ${String(details.status)}`,
  );
  assert.ok(
    !details.stderr.includes('TEST_ONLY_MISSING_DDL_BEFORE_FAULT'),
    `Expected Phase A DDL objects to exist before fault injection, but stderr reported missing DDL: ${details.stderr}`,
  );
  assert.ok(
    details.stderr.includes(expectedMarker),
    `Expected captured stderr to include exact marker "${expectedMarker}", got stderr: ${details.stderr.slice(0, 500)}`,
  );
  return details;
}

function execPrismaSqlFile(sqlPath: string, targetDatabaseUrl: string): void {
  execFileSync(
    process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm',
    [
      'exec',
      'prisma',
      'db',
      'execute',
      '--file',
      sqlPath,
      '--schema',
      'prisma/schema.prisma',
    ],
    {
      cwd: process.cwd(),
      env: { ...process.env, DATABASE_URL: targetDatabaseUrl },
      stdio: 'pipe',
      shell: process.platform === 'win32',
    },
  );
}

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

    await withOwnedDisposableRawSchema(
      prismaA,
      disposable.databaseUrl,
      async ({ databaseUrl, client: upgradeClient }) => {
        for (const m of firstTen) {
          execPrismaSqlFile(m.sqlPath, databaseUrl);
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
        execPrismaSqlFile(phaseA.sqlPath, databaseUrl);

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

        // Scenario C: Preflight failure rolls back atomically (strict stderr marker check)
        let preflightErr: unknown;
        try {
          execPrismaSqlFile(phaseA.sqlPath, databaseUrl);
        } catch (err) {
          preflightErr = err;
        }
        assert.ok(preflightErr, 'Expected re-applying Phase A migration to fail preflight');
        assertControlledMigrationFault(preflightErr, 'PREFLIGHT FAILED');
      },
    );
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

  it('FTC-R08-02: strict migration fault verifier rejects generic Command failed or unrelated errors without exact marker', () => {
    // Rejects generic "Command failed" error whose stderr lacks the exact fault marker
    assert.throws(
      () =>
        assertControlledMigrationFault(
          Object.assign(new Error('Command failed: pnpm exec prisma db execute'), {
            status: 1,
            stderr: Buffer.from('Error: P1001: Can not reach database server', 'utf8'),
          }),
          'TEST_ONLY_PARTIAL_DDL_FAULT',
        ),
      /Expected captured stderr to include exact marker "TEST_ONLY_PARTIAL_DDL_FAULT"/,
    );

    // Rejects zero exit status even if stderr happens to contain the marker
    assert.throws(
      () =>
        assertControlledMigrationFault(
          {
            status: 0,
            stderr: 'TEST_ONLY_PARTIAL_DDL_FAULT',
          },
          'TEST_ONLY_PARTIAL_DDL_FAULT',
        ),
      /Expected nonzero exit status/,
    );

    // Rejects missing-DDL marker raised before fault injection
    assert.throws(
      () =>
        assertControlledMigrationFault(
          {
            status: 1,
            stderr: 'ERROR: TEST_ONLY_MISSING_DDL_BEFORE_FAULT',
          },
          'TEST_ONLY_PARTIAL_DDL_FAULT',
        ),
      /Expected Phase A DDL objects to exist before fault injection/,
    );

    // Accepts genuine nonzero exit status + captured stderr containing exact marker
    const ok = assertControlledMigrationFault(
      {
        status: 1,
        stderr: Buffer.from('ERROR: TEST_ONLY_PARTIAL_DDL_FAULT\n', 'utf8'),
      },
      'TEST_ONLY_PARTIAL_DDL_FAULT',
    );
    assert.strictEqual(ok.status, 1);
  });

  it('RF-R01-04, RF-R01-05 & FTC-R08-01..07: verifies strict controlled partial-DDL fault rollback across full catalog inventory, historical data preservation, clean retry, and unchanged SHA-256', async () => {
    const allMigrations = getAllMigrationSqlPaths();
    const firstTen = allMigrations.slice(0, 10);
    const phaseA = allMigrations[10]!;
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rms-r01-fault-'));
    const faultSqlPath = path.join(tempDir, 'fault-phase-a.sql');

    try {
      await withOwnedDisposableRawSchema(
        prismaA,
        disposable.databaseUrl,
        async ({ databaseUrl, client: rbClient }) => {
          for (const m of firstTen) {
            execPrismaSqlFile(m.sqlPath, databaseUrl);
          }

          // FTC-R08-05: Seed full pre-Phase-A historical fixtures (including stage history) before faulted migration
          const histUserId = randomUUID();
          const histDeptId = randomUUID();
          const histVacId = randomUUID();
          const histCandId = randomUUID();
          const histAppId = randomUUID();
          const histStageId = randomUUID();
          const histConsentAt = new Date('2026-12-04T09:00:00.000Z');

          await rbClient.$executeRaw`
            INSERT INTO users (id, email, username, name, status, updated_at)
            VALUES (${histUserId}::uuid, 'rb.hist@local.test', 'rb_hist_u', 'Rollback Hist User', 'ACTIVE', NOW())
          `;
          await rbClient.$executeRaw`
            INSERT INTO departments (id, name, code, is_active, updated_at)
            VALUES (${histDeptId}::uuid, 'Rollback Hist Dept', 'RBHD', true, NOW())
          `;
          await rbClient.$executeRaw`
            INSERT INTO job_vacancies (id, department_id, title, slug, description, requirements, employment_type, work_location, status, created_by_id, updated_at)
            VALUES (${histVacId}::uuid, ${histDeptId}::uuid, 'Rollback Hist Vac', 'rb-hist-vac', 'D', 'R', 'FULL_TIME', 'HQ', 'PUBLISHED', ${histUserId}::uuid, NOW())
          `;
          await rbClient.$executeRaw`
            INSERT INTO candidate_profiles (id, name, email, updated_at)
            VALUES (${histCandId}::uuid, 'Rollback Hist Cand', 'rb.hist.cand@example.com', NOW())
          `;
          await rbClient.$executeRaw`
            INSERT INTO job_applications (id, application_number, vacancy_id, candidate_id, candidate_name_snapshot, status, privacy_consent_at, privacy_policy_version, updated_at)
            VALUES (${histAppId}::uuid, 'MSO-261204-RB001', ${histVacId}::uuid, ${histCandId}::uuid, 'Rollback Hist Cand', 'SUBMITTED', ${histConsentAt}, '1.0-env', NOW())
          `;
          await rbClient.$executeRaw`
            INSERT INTO application_stage_histories (id, application_id, from_status, to_status, changed_by_id, reason)
            VALUES (${histStageId}::uuid, ${histAppId}::uuid, NULL, 'SUBMITTED', NULL, 'Historical initial stage')
          `;

          // FTC-R08-03: Inject pre-fault existence assertion + controlled fault right BEFORE COMMIT
          const genuineSql = fs.readFileSync(phaseA.sqlPath, 'utf8');
          const commitIdx = genuineSql.lastIndexOf('COMMIT;');
          assert.ok(commitIdx > 0, 'Expected explicit COMMIT; in Phase A migration');
          const faultBlock = `
DO $$
DECLARE
  v_table_cnt INT;
  v_col_cnt INT;
  v_fn_cnt INT;
  v_trg_cnt INT;
BEGIN
  SELECT COUNT(*) INTO v_table_cnt
  FROM pg_catalog.pg_class c
  JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = current_schema() AND c.relname = 'privacy_policies' AND c.relkind = 'r';

  SELECT COUNT(*) INTO v_col_cnt
  FROM pg_catalog.pg_attribute a
  JOIN pg_catalog.pg_class c ON c.oid = a.attrelid
  JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = current_schema() AND c.relname = 'job_applications' AND a.attname = 'privacy_policy_id' AND NOT a.attisdropped;

  SELECT COUNT(*) INTO v_fn_cnt
  FROM pg_catalog.pg_proc p
  JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = current_schema()
    AND p.proname IN (
      'protect_privacy_policy_lifecycle',
      'enforce_replacement_on_policy_archive',
      'protect_job_application_consent_immutability',
      'enforce_application_policy_published'
    );

  SELECT COUNT(*) INTO v_trg_cnt
  FROM pg_catalog.pg_trigger t
  JOIN pg_catalog.pg_class c ON c.oid = t.tgrelid
  JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = current_schema()
    AND NOT t.tgisinternal
    AND t.tgname IN (
      'trg_protect_privacy_policy_lifecycle',
      'trg_enforce_replacement_on_policy_archive',
      'trg_protect_job_application_consent_immutability',
      'trg_enforce_application_policy_published'
    );

  IF v_table_cnt <> 1 OR v_col_cnt <> 1 OR v_fn_cnt <> 4 OR v_trg_cnt <> 4 THEN
    RAISE EXCEPTION 'TEST_ONLY_MISSING_DDL_BEFORE_FAULT (table=%, col=%, fn=%, trg=%)', v_table_cnt, v_col_cnt, v_fn_cnt, v_trg_cnt;
  END IF;

  RAISE EXCEPTION 'TEST_ONLY_PARTIAL_DDL_FAULT';
END $$;
`;
          const faultedSql =
            genuineSql.slice(0, commitIdx) + faultBlock + genuineSql.slice(commitIdx);
          fs.writeFileSync(faultSqlPath, faultedSql, 'utf8');

          // FTC-R08-01 & RF-R01-04: Must fail with nonzero status and exact TEST_ONLY_PARTIAL_DDL_FAULT in stderr
          let faultErr: unknown;
          try {
            execPrismaSqlFile(faultSqlPath, databaseUrl);
          } catch (err) {
            faultErr = err;
          }
          assert.ok(faultErr, 'Expected fault-injected migration to fail');
          assertControlledMigrationFault(faultErr, 'TEST_ONLY_PARTIAL_DDL_FAULT');

          // FTC-R08-04: Verify COMPLETE rollback across pg_class, pg_attribute, pg_constraint, pg_index, pg_proc, pg_trigger
          const remainingClasses = await rbClient.$queryRaw<Array<{ relname: string }>>`
            SELECT c.relname FROM pg_catalog.pg_class c
            JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
            WHERE n.nspname = current_schema() AND c.relname = 'privacy_policies'
          `;
          assert.strictEqual(remainingClasses.length, 0);

          const remainingAttrs = await rbClient.$queryRaw<Array<{ attname: string }>>`
            SELECT a.attname FROM pg_catalog.pg_attribute a
            JOIN pg_catalog.pg_class c ON c.oid = a.attrelid
            JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
            WHERE n.nspname = current_schema()
              AND c.relname = 'job_applications'
              AND a.attname = 'privacy_policy_id'
              AND NOT a.attisdropped
          `;
          assert.strictEqual(remainingAttrs.length, 0);

          const remainingConstraints = await rbClient.$queryRaw<Array<{ conname: string }>>`
            SELECT con.conname FROM pg_catalog.pg_constraint con
            JOIN pg_catalog.pg_namespace n ON n.oid = con.connamespace
            WHERE n.nspname = current_schema()
              AND (
                con.conname = 'job_applications_privacy_policy_fkey'
                OR con.conname LIKE '%privacy_policies%'
              )
          `;
          assert.strictEqual(remainingConstraints.length, 0);

          const remainingIndexes = await rbClient.$queryRaw<Array<{ relname: string }>>`
            SELECT ci.relname FROM pg_catalog.pg_index i
            JOIN pg_catalog.pg_class ci ON ci.oid = i.indexrelid
            JOIN pg_catalog.pg_namespace n ON n.oid = ci.relnamespace
            WHERE n.nspname = current_schema()
              AND ci.relname IN (
                'uq_privacy_policies_single_active',
                'privacy_policies_status_order_idx',
                'job_applications_privacy_policy_id_consent_idx'
              )
          `;
          assert.strictEqual(remainingIndexes.length, 0);

          const remainingProcs = await rbClient.$queryRaw<Array<{ proname: string }>>`
            SELECT p.proname FROM pg_catalog.pg_proc p
            JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
            WHERE n.nspname = current_schema()
              AND p.proname IN (
                'protect_privacy_policy_lifecycle',
                'enforce_replacement_on_policy_archive',
                'protect_job_application_consent_immutability',
                'enforce_application_policy_published'
              )
          `;
          assert.strictEqual(remainingProcs.length, 0);

          const remainingTriggers = await rbClient.$queryRaw<Array<{ tgname: string }>>`
            SELECT t.tgname FROM pg_catalog.pg_trigger t
            JOIN pg_catalog.pg_class c ON c.oid = t.tgrelid
            JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
            WHERE n.nspname = current_schema()
              AND NOT t.tgisinternal
              AND t.tgname IN (
                'trg_protect_privacy_policy_lifecycle',
                'trg_enforce_replacement_on_policy_archive',
                'trg_protect_job_application_consent_immutability',
                'trg_enforce_application_policy_published'
              )
          `;
          assert.strictEqual(remainingTriggers.length, 0);

          // FTC-R08-05: Historical data and pre-existing stage-history immutability trigger remain intact
          const histApp = await rbClient.$queryRaw<
            Array<{ application_number: string; privacy_policy_version: string }>
          >`
            SELECT application_number, privacy_policy_version
            FROM job_applications WHERE id = ${histAppId}::uuid
          `;
          assert.strictEqual(histApp.length, 1);
          assert.strictEqual(histApp[0]!.application_number, 'MSO-261204-RB001');
          assert.strictEqual(histApp[0]!.privacy_policy_version, '1.0-env');

          const histStageCount = await rbClient.$queryRaw<Array<{ cnt: bigint }>>`
            SELECT COUNT(*)::bigint AS cnt FROM application_stage_histories WHERE id = ${histStageId}::uuid
          `;
          assert.strictEqual(Number(histStageCount[0]!.cnt), 1);

          await assert.rejects(
            () =>
              rbClient.$executeRaw`
                DELETE FROM application_stage_histories WHERE id = ${histStageId}::uuid
              `,
            /append-only|IMMUTABILITY|immutable/i,
          );

          // FTC-R08-06 & RF-R01-05: Genuine migration succeeds cleanly on the SAME schema after rollback
          execPrismaSqlFile(phaseA.sqlPath, databaseUrl);

          const postTable = await rbClient.$queryRaw<Array<{ relname: string }>>`
            SELECT c.relname FROM pg_catalog.pg_class c
            JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
            WHERE n.nspname = current_schema() AND c.relname = 'privacy_policies'
          `;
          assert.strictEqual(postTable.length, 1);

          const postProcs = await rbClient.$queryRaw<Array<{ proname: string }>>`
            SELECT p.proname FROM pg_catalog.pg_proc p
            JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
            WHERE n.nspname = current_schema()
              AND p.proname IN (
                'protect_privacy_policy_lifecycle',
                'enforce_replacement_on_policy_archive',
                'protect_job_application_consent_immutability',
                'enforce_application_policy_published'
              )
          `;
          assert.strictEqual(postProcs.length, 4);

          const postTriggers = await rbClient.$queryRaw<Array<{ tgname: string }>>`
            SELECT t.tgname FROM pg_catalog.pg_trigger t
            JOIN pg_catalog.pg_class c ON c.oid = t.tgrelid
            JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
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
          assert.strictEqual(postTriggers.length, 5);

          const postHistApp = await rbClient.$queryRaw<
            Array<{ privacy_policy_id: string | null; privacy_policy_version: string }>
          >`
            SELECT privacy_policy_id, privacy_policy_version
            FROM job_applications WHERE id = ${histAppId}::uuid
          `;
          assert.strictEqual(postHistApp.length, 1);
          assert.strictEqual(postHistApp[0]!.privacy_policy_id, null);
          assert.strictEqual(postHistApp[0]!.privacy_policy_version, '1.0-env');

          // FTC-R08-07: Genuine migration.sql SHA-256 unchanged
          const actualSha = createHash('sha256')
            .update(fs.readFileSync(phaseA.sqlPath))
            .digest('hex');
          assert.strictEqual(actualSha, EXPECTED_PHASE_A_SHA256);
        },
      );
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('RF-R02-02..RF-R02-07: blocks shadow-schema and pg_temp relation spoofing (both consent and deferred archival triggers) even under altered search_path before deferred COMMIT', async () => {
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

    await withOwnedDisposableRawSchema(
      prismaA,
      disposable.databaseUrl,
      async ({ schemaName: shadowSchema }) => {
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

        // RF-R02-06 (Consent Trigger): TEMP TABLE in pg_temp cannot bypass enforce_application_policy_published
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

        // RF-R02-06 (Deferred Archival Trigger): TEMP TABLE in pg_temp cannot satisfy enforce_replacement_on_policy_archive
        await assert.rejects(
          () =>
            prismaB.$transaction(async (tx) => {
              await tx.$executeRawUnsafe(
                `CREATE TEMP TABLE "privacy_policies" ("id" UUID, "status" VARCHAR(20)) ON COMMIT DROP`,
              );
              await tx.$executeRawUnsafe(
                `INSERT INTO pg_temp."privacy_policies" VALUES ('${randomUUID()}'::uuid, 'ACTIVE')`,
              );
              await tx.$executeRawUnsafe(
                `SET LOCAL search_path TO pg_temp, "${realSchema}"`,
              );
              await tx.$executeRawUnsafe(
                `UPDATE "${realSchema}"."privacy_policies" SET "status" = 'ARCHIVED', "archived_at" = '2026-12-06T15:30:00.000Z'::timestamptz, "updated_at" = '2026-12-06T15:30:00.000Z'::timestamptz WHERE "id" = '${realActive.id}'::uuid`,
              );
            }),
          /LIFECYCLE VIOLATION/,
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
      },
    );
  });

  it('FTC-R07-01..FTC-R07-06: enforces disposable schema ownership guard, sentinel collision preservation, failure cleanup, unsafe name rejection, and parallel isolation', async () => {
    // FTC-R07-01: Happy-path owned creation & cleanup
    let happySchemaName = '';
    await withOwnedDisposableRawSchema(
      prismaA,
      disposable.databaseUrl,
      async ({ schemaName, client }) => {
        happySchemaName = schemaName;
        const rows = await client.$queryRaw<Array<{ schema: string }>>`
          SELECT current_schema() AS schema
        `;
        assert.strictEqual(rows[0]!.schema, schemaName);
      },
    );
    const happyRemaining = await prismaA.$queryRaw<Array<{ schema_name: string }>>`
      SELECT schema_name FROM information_schema.schemata WHERE schema_name = ${happySchemaName}
    `;
    assert.strictEqual(happyRemaining.length, 0);

    // FTC-R07-02: Sentinel collision preservation — inner colliding call MUST NOT drop pre-existing schema
    let sentinelSchemaName = '';
    await withOwnedDisposableRawSchema(
      prismaA,
      disposable.databaseUrl,
      async ({ schemaName }) => {
        sentinelSchemaName = schemaName;
        await prismaA.$executeRawUnsafe(
          `CREATE TABLE "${schemaName}"."sentinel_guard" (id INT PRIMARY KEY, marker TEXT NOT NULL)`,
        );
        await prismaA.$executeRawUnsafe(
          `INSERT INTO "${schemaName}"."sentinel_guard" (id, marker) VALUES (1, 'MUST_SURVIVE_COLLISION')`,
        );

        await assert.rejects(
          () =>
            withOwnedDisposableRawSchema(
              prismaA,
              disposable.databaseUrl,
              async () => {
                throw new Error('CALLBACK_MUST_NOT_RUN_ON_COLLISION');
              },
              { schemaNameOverride: schemaName },
            ),
          /already exists|42P06/i,
        );

        // Verify sentinel schema, table, and row survived intact
        const sentinelRows = await prismaA.$queryRawUnsafe<
          Array<{ id: number; marker: string }>
        >(`SELECT id, marker FROM "${schemaName}"."sentinel_guard"`);
        assert.strictEqual(sentinelRows.length, 1);
        assert.strictEqual(sentinelRows[0]!.marker, 'MUST_SURVIVE_COLLISION');
      },
    );
    const sentinelRemaining = await prismaA.$queryRaw<Array<{ schema_name: string }>>`
      SELECT schema_name FROM information_schema.schemata WHERE schema_name = ${sentinelSchemaName}
    `;
    assert.strictEqual(sentinelRemaining.length, 0);

    // FTC-R07-03: Failure-after-creation cleanup — original error preserved unmasked, owned schema & temp dir cleaned
    let failedSchemaName = '';
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rms-r07-cleanup-'));
    try {
      await assert.rejects(
        () =>
          withOwnedDisposableRawSchema(
            prismaA,
            disposable.databaseUrl,
            async ({ schemaName }) => {
              failedSchemaName = schemaName;
              fs.writeFileSync(path.join(tempDir, 'artifact.sql'), 'SELECT 1;', 'utf8');
              throw new Error('INTENTIONAL_POST_CREATE_FAILURE');
            },
          ),
        /INTENTIONAL_POST_CREATE_FAILURE/,
      );
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
    assert.ok(failedSchemaName.length > 0);
    assert.strictEqual(fs.existsSync(tempDir), false);
    const failedRemaining = await prismaA.$queryRaw<Array<{ schema_name: string }>>`
      SELECT schema_name FROM information_schema.schemata WHERE schema_name = ${failedSchemaName}
    `;
    assert.strictEqual(failedRemaining.length, 0);

    // FTC-R07-04: Unsafe schema name rejection BEFORE any SQL runs
    for (const unsafeName of [
      'public',
      '',
      'bad;DROP SCHEMA public;--',
      'stage4b6a3_it_UPPER01',
      'other_12345678',
    ]) {
      await assert.rejects(
        () =>
          withOwnedDisposableRawSchema(
            prismaA,
            disposable.databaseUrl,
            async () => {
              throw new Error('MUST_NOT_EXECUTE');
            },
            { schemaNameOverride: unsafeName },
          ),
        /UNSAFE_DISPOSABLE_SCHEMA_NAME/,
      );
    }

    // FTC-R07-06: Parallel two-schema isolation & cleanup
    const [parallelA, parallelB] = await Promise.all([
      withOwnedDisposableRawSchema(
        prismaA,
        disposable.databaseUrl,
        async ({ schemaName, client }) => {
          await client.$executeRawUnsafe(
            `CREATE TABLE "iso_marker" (val TEXT NOT NULL)`,
          );
          await client.$executeRawUnsafe(
            `INSERT INTO "iso_marker" (val) VALUES ('ALPHA')`,
          );
          const rows = await client.$queryRawUnsafe<Array<{ val: string }>>(
            `SELECT val FROM "iso_marker"`,
          );
          assert.deepStrictEqual(
            rows.map((r) => r.val),
            ['ALPHA'],
          );
          return schemaName;
        },
      ),
      withOwnedDisposableRawSchema(
        prismaA,
        disposable.databaseUrl,
        async ({ schemaName, client }) => {
          await client.$executeRawUnsafe(
            `CREATE TABLE "iso_marker" (val TEXT NOT NULL)`,
          );
          await client.$executeRawUnsafe(
            `INSERT INTO "iso_marker" (val) VALUES ('BETA')`,
          );
          const rows = await client.$queryRawUnsafe<Array<{ val: string }>>(
            `SELECT val FROM "iso_marker"`,
          );
          assert.deepStrictEqual(
            rows.map((r) => r.val),
            ['BETA'],
          );
          return schemaName;
        },
      ),
    ]);
    assert.notStrictEqual(parallelA, parallelB);
    const parallelRemaining = await prismaA.$queryRaw<Array<{ schema_name: string }>>`
      SELECT schema_name FROM information_schema.schemata
      WHERE schema_name IN (${parallelA}, ${parallelB})
    `;
    assert.strictEqual(parallelRemaining.length, 0);
  });

  it('FTC-R09-01..FTC-R09-07: verifies concurrent activation of different drafts blocks deterministically and enforces uq_privacy_policies_single_active', async () => {
    // FTC-R09-01: Fresh isolated 11-migration disposable schema
    const r09Disposable = await createDisposablePostgresSchema('stage4b6a3_it');
    const clientA = new PrismaClient({
      datasources: { db: { url: r09Disposable.databaseUrl } },
    }) as unknown as PrismaService;
    const clientB = new PrismaClient({
      datasources: { db: { url: r09Disposable.databaseUrl } },
    }) as unknown as PrismaService;
    const observerClient = new PrismaClient({
      datasources: { db: { url: r09Disposable.databaseUrl } },
    }) as unknown as PrismaService;

    try {
      await clientA.$connect();
      await clientB.$connect();
      await observerClient.$connect();
      await r09Disposable.verifyClientIsolation(clientA);
      await r09Disposable.verifyClientIsolation(clientB);
      await r09Disposable.verifyClientIsolation(observerClient);

      const r09UserId = randomUUID();
      const createdAt = new Date('2026-12-05T16:00:00.000Z');
      const pubAt = new Date('2026-12-05T16:15:00.000Z');

      await clientA.user.create({
        data: {
          id: r09UserId,
          email: 'hr.r09@stage4b6a3.local',
          username: 'hr_r09',
          name: 'HR Manager R09',
          status: UserStatus.ACTIVE,
        },
      });

      const draftA = await clientA.privacyPolicy.create({
        data: {
          version: '1.0',
          title: 'Concurrent Policy A',
          content: '## Policy A\n\nBody A',
          contentSha256: VALID_SHA,
          createdById: r09UserId,
          createdAt,
          updatedAt: createdAt,
        },
      });
      const draftB = await clientA.privacyPolicy.create({
        data: {
          version: '1.1',
          title: 'Concurrent Policy B',
          content: '## Policy B\n\nBody B',
          contentSha256: ALT_SHA,
          createdById: r09UserId,
          createdAt,
          updatedAt: createdAt,
        },
      });

      assert.strictEqual(
        await observerClient.privacyPolicy.count({ where: { status: 'ACTIVE' } }),
        0,
      );
      assert.strictEqual(
        await observerClient.privacyPolicy.count({ where: { status: 'ARCHIVED' } }),
        0,
      );

      // FTC-R09-02..05: Concurrent activation race on two independent connections
      const txAActivated = createDeferred<void>();
      const allowTxACommit = createDeferred<void>();
      let pidA = 0;
      let pidB = 0;

      const pA = clientA.$transaction(async (tx) => {
        pidA = await getBackendPid(tx as unknown as PrismaClient);
        await tx.$executeRaw`
          UPDATE privacy_policies
          SET status = 'ACTIVE',
              published_by_id = ${r09UserId}::uuid,
              published_at = ${pubAt},
              updated_at = ${pubAt}
          WHERE id = ${draftA.id}::uuid
        `;
        txAActivated.resolve();
        await allowTxACommit.promise;
      });

      await withTimeout(txAActivated.promise, 5_000, 'Tx A activated Draft A');

      const pB = clientB.$transaction(async (tx) => {
        pidB = await getBackendPid(tx as unknown as PrismaClient);
        await tx.$executeRaw`
          UPDATE privacy_policies
          SET status = 'ACTIVE',
              published_by_id = ${r09UserId}::uuid,
              published_at = ${pubAt},
              updated_at = ${pubAt}
          WHERE id = ${draftB.id}::uuid
        `;
      });

      for (let i = 0; i < 40 && pidB === 0; i += 1) {
        await new Promise((r) => setTimeout(r, 15));
      }
      assert.ok(pidA > 0 && pidB > 0 && pidA !== pidB);

      // FTC-R09-03: Deterministic blocking observation via pg_blocking_pids()
      const blockedByA = await waitForSpecificBlocker(
        observerClient as unknown as PrismaClient,
        pidB,
        pidA,
      );
      assert.strictEqual(
        blockedByA,
        true,
        `Expected backend pidA (${pidA}) to block pidB (${pidB}) on uq_privacy_policies_single_active`,
      );

      allowTxACommit.resolve();
      const [resA, resB] = await Promise.allSettled([pA, pB]);

      // FTC-R09-04: Tx A commits cleanly
      assert.strictEqual(resA.status, 'fulfilled');

      // FTC-R09-05: Tx B fails specifically due to uq_privacy_policies_single_active (SQLSTATE 23505 on constant key (1))
      assert.strictEqual(resB.status, 'rejected');
      const errText = String(resB.reason);
      assert.match(
        errText,
        /23505/,
        `Expected PostgreSQL SQLSTATE 23505 on concurrent activation, got: ${errText}`,
      );
      assert.match(
        errText,
        /uq_privacy_policies_single_active|\(\(1\)\)=\(1\)/,
        `Expected single-active unique index violation (uq_privacy_policies_single_active / ((1))=(1)) in error, got: ${errText}`,
      );
      // Confirm in pg_indexes that uq_privacy_policies_single_active is the sole ((1)) partial unique index on privacy_policies
      const singleActiveIdx = await observerClient.$queryRaw<
        Array<{ indexname: string; indexdef: string }>
      >`
        SELECT indexname, indexdef
        FROM pg_indexes
        WHERE schemaname = current_schema()
          AND tablename = 'privacy_policies'
          AND indexdef LIKE '%(1)%'
      `;
      assert.strictEqual(singleActiveIdx.length, 1);
      assert.strictEqual(
        singleActiveIdx[0]!.indexname,
        'uq_privacy_policies_single_active',
      );

      // FTC-R09-06: Fresh post-race state verification
      const allPolicies = await observerClient.privacyPolicy.findMany({
        orderBy: { version: 'asc' },
      });
      assert.strictEqual(allPolicies.length, 2);
      const activeRows = allPolicies.filter((p) => p.status === 'ACTIVE');
      const archivedRows = allPolicies.filter((p) => p.status === 'ARCHIVED');
      const draftRows = allPolicies.filter((p) => p.status === 'DRAFT');

      assert.strictEqual(activeRows.length, 1);
      assert.strictEqual(archivedRows.length, 0);
      assert.strictEqual(draftRows.length, 1);

      assert.strictEqual(activeRows[0]!.id, draftA.id);
      assert.strictEqual(activeRows[0]!.version, '1.0');
      assert.strictEqual(activeRows[0]!.publishedById, r09UserId);
      assert.strictEqual(activeRows[0]!.publishedAt?.toISOString(), pubAt.toISOString());
      assert.strictEqual(activeRows[0]!.updatedAt.toISOString(), pubAt.toISOString());

      assert.strictEqual(draftRows[0]!.id, draftB.id);
      assert.strictEqual(draftRows[0]!.version, '1.1');
      assert.strictEqual(draftRows[0]!.revision, 1);
      assert.strictEqual(draftRows[0]!.publishedById, null);
      assert.strictEqual(draftRows[0]!.publishedAt, null);
      assert.strictEqual(draftRows[0]!.archivedAt, null);
    } finally {
      // FTC-R09-07: Clean disconnect & isolated schema drop
      try {
        await clientA.$disconnect();
      } catch {
        // ignore
      }
      try {
        await clientB.$disconnect();
      } catch {
        // ignore
      }
      try {
        await observerClient.$disconnect();
      } catch {
        // ignore
      }
      await r09Disposable.drop();
    }
  });
});
