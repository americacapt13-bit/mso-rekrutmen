import { describe, it, before, after } from 'node:test';
import assert from 'node:assert';
import { PrismaClient } from '@prisma/client';

const prisma = new PrismaClient();

describe('Phase 1.2-C Database Schema Verification', () => {
  // Test fixture IDs
  let departmentId: string;
  let userId: string;
  let vacancyId: string;
  let candidateAId: string;
  let candidateBId: string;
  let application1Id: string;
  let application2Id: string;

  before(async () => {
    // Clean up test data if any via DO block
    await prisma.$executeRawUnsafe(`
      DO $$
      BEGIN
        DELETE FROM "candidate_documents" WHERE "storage_key" LIKE 'test/%';
        DELETE FROM "interview_feedback" WHERE "strengths" = 'Test Strengths';
        DELETE FROM "interviews" WHERE "title" LIKE 'Test Interview%';
        ALTER TABLE "application_stage_histories" DISABLE TRIGGER trg_protect_stage_histories_immutability;
        DELETE FROM "application_stage_histories" WHERE "reason" LIKE 'Test Stage%';
        ALTER TABLE "application_stage_histories" ENABLE TRIGGER trg_protect_stage_histories_immutability;
        DELETE FROM "job_applications" WHERE "application_number" LIKE 'TEST-%';
        DELETE FROM "job_vacancies" WHERE "slug" LIKE 'test-vacancy-%';
        DELETE FROM "candidate_profiles" WHERE "email" LIKE '%@test-schema.local';
        DELETE FROM "departments" WHERE "code" LIKE 'TEST_%';
        DELETE FROM "users" WHERE "email" = 'recruiter.test@test-schema.local';
      END $$;
    `);

    // 1. Create a Department
    const dept = await prisma.department.create({
      data: {
        name: 'Test Engineering Dept',
        code: 'TEST_ENG',
        description: 'Department for schema verification testing',
        isActive: true,
      },
    });
    departmentId = dept.id;

    // 2. Create a test Recruiter User
    const user = await prisma.user.create({
      data: {
        name: 'Test Recruiter',
        email: 'recruiter.test@test-schema.local',
        username: 'test_recruiter',
        status: 'ACTIVE',
      },
    });
    userId = user.id;

    // 3. Create a Job Vacancy
    const now = new Date();
    const vacancy = await prisma.jobVacancy.create({
      data: {
        departmentId,
        createdById: userId,
        title: 'Senior Software Engineer',
        slug: 'test-vacancy-senior-se',
        description: 'Test vacancy description',
        requirements: 'Test vacancy requirements',
        employmentType: 'FULL_TIME',
        workLocation: 'Jakarta',
        status: 'OPEN',
        quota: 3,
        publishedAt: new Date(now.getTime() - 3600000), // 1 hour ago
        closingAt: new Date(now.getTime() + 86400000 * 30), // 30 days ahead
      },
    });
    vacancyId = vacancy.id;
  });

  after(async () => {
    // Clean up test records
    try {
      await prisma.$executeRawUnsafe(`
        DO $$
        BEGIN
          DELETE FROM "candidate_documents" WHERE "storage_key" LIKE 'test/%';
          DELETE FROM "interview_feedback" WHERE "strengths" = 'Test Strengths';
          DELETE FROM "interviews" WHERE "title" LIKE 'Test Interview%';
          ALTER TABLE "application_stage_histories" DISABLE TRIGGER trg_protect_stage_histories_immutability;
          DELETE FROM "application_stage_histories" WHERE "reason" LIKE 'Test Stage%';
          ALTER TABLE "application_stage_histories" ENABLE TRIGGER trg_protect_stage_histories_immutability;
          DELETE FROM "job_applications" WHERE "application_number" LIKE 'TEST-%';
          DELETE FROM "job_vacancies" WHERE "id" = '${vacancyId}'::uuid;
          DELETE FROM "candidate_profiles" WHERE "email" LIKE '%@test-schema.local';
          DELETE FROM "departments" WHERE "id" = '${departmentId}'::uuid;
          DELETE FROM "users" WHERE "id" = '${userId}'::uuid;
        END $$;
      `);
    } catch (e) {
      console.warn('Cleanup warning:', e);
    } finally {
      await prisma.$disconnect();
    }
  });

  // =========================================================================
  // 1. DDL & CONSTRAINT METADATA VERIFICATION
  // =========================================================================
  describe('1. Database Tables & Constraint Verification', () => {
    it('should have all 8 recruitment tables in PostgreSQL', async () => {
      const tables: Array<{ table_name: string }> = await prisma.$queryRawUnsafe(`
        SELECT table_name FROM information_schema.tables 
        WHERE table_schema = 'public' 
          AND table_name IN (
            'departments', 'job_vacancies', 'candidate_profiles', 'job_applications',
            'candidate_documents', 'application_stage_histories', 'interviews', 'interview_feedback'
          )
        ORDER BY table_name;
      `);
      const names = tables.map((t) => t.table_name);
      assert.strictEqual(names.length, 8);
      assert(names.includes('departments'));
      assert(names.includes('job_vacancies'));
      assert(names.includes('candidate_profiles'));
      assert(names.includes('job_applications'));
      assert(names.includes('candidate_documents'));
      assert(names.includes('application_stage_histories'));
      assert(names.includes('interviews'));
      assert(names.includes('interview_feedback'));
    });

    it('should have all expected CHECK constraints', async () => {
      const checks: Array<{ conname: string }> = await prisma.$queryRawUnsafe(`
        SELECT conname FROM pg_constraint 
        WHERE contype = 'c' 
          AND conname LIKE 'chk_%'
        ORDER BY conname;
      `);
      const checkNames = checks.map((c) => c.conname);

      const expectedChecks = [
        'chk_departments_code_format',
        'chk_job_vacancies_slug_normalized',
        'chk_job_vacancies_status',
        'chk_job_vacancies_employment_type',
        'chk_job_vacancies_dates',
        'chk_job_vacancies_quota',
        'chk_candidate_profiles_email_normalized',
        'chk_candidate_profiles_name_not_empty',
        'chk_job_applications_status',
        'chk_job_applications_policy_version',
        'chk_job_applications_name_snapshot',
        'chk_candidate_documents_size',
        'chk_candidate_documents_type',
        'chk_candidate_documents_scan',
        'chk_candidate_documents_retry_count',
        'chk_candidate_documents_failure_code',
        'chk_stage_histories_to_status',
        'chk_stage_histories_from_status',
        'chk_interviews_time_range',
        'chk_interviews_status',
        'chk_interviews_round',
        'chk_interview_feedback_rating',
        'chk_interview_feedback_recommendation',
      ];

      for (const expected of expectedChecks) {
        assert(checkNames.includes(expected), `Missing expected CHECK constraint: ${expected}`);
      }
    });

    it('should have partial unique index uq_active_application_per_candidate_vacancy', async () => {
      const index: Array<{ indexname: string; indexdef: string }> = await prisma.$queryRawUnsafe(`
        SELECT indexname, indexdef FROM pg_indexes 
        WHERE tablename = 'job_applications' 
          AND indexname = 'uq_active_application_per_candidate_vacancy';
      `);
      assert.strictEqual(index.length, 1);
      assert(index[0].indexdef.includes('candidate_id'));
      assert(index[0].indexdef.includes('vacancy_id'));
      assert(index[0].indexdef.includes('WHERE'));
    });

    it('should have composite unique constraint job_applications_id_candidate_key', async () => {
      const uq: Array<{ conname: string }> = await prisma.$queryRawUnsafe(`
        SELECT conname FROM pg_constraint 
        WHERE conrelid = 'job_applications'::regclass 
          AND conname = 'job_applications_id_candidate_key' 
          AND contype = 'u';
      `);
      assert.strictEqual(uq.length, 1);
    });

    it('should have composite FK candidate_documents_application_candidate_fkey', async () => {
      const fk: Array<{ conname: string }> = await prisma.$queryRawUnsafe(`
        SELECT conname FROM pg_constraint 
        WHERE conrelid = 'candidate_documents'::regclass 
          AND conname = 'candidate_documents_application_candidate_fkey' 
          AND contype = 'f';
      `);
      assert.strictEqual(fk.length, 1);
    });

    it('should have immutability trigger on application_stage_histories', async () => {
      const trg: Array<{ tgname: string }> = await prisma.$queryRawUnsafe(`
        SELECT tgname FROM pg_trigger 
        WHERE tgrelid = 'application_stage_histories'::regclass 
          AND tgname = 'trg_protect_stage_histories_immutability';
      `);
      assert.strictEqual(trg.length, 1);
    });
  });

  // =========================================================================
  // 2. CANDIDATE IDENTITY & NORMALIZED EMAIL UNIQUENESS
  // =========================================================================
  describe('2. Candidate Identity & Normalized Email Uniqueness', () => {
    it('should create candidate profile without user_id (MVP Guest Candidate)', async () => {
      const candidate = await prisma.candidateProfile.create({
        data: {
          name: 'Budi Santoso',
          email: 'budi.santoso@test-schema.local',
          phone: '+6281234567890',
          address: 'Jakarta Selatan',
        },
      });
      candidateAId = candidate.id;
      assert(candidate.id);
      assert.strictEqual(candidate.userId, null);
      assert.strictEqual(candidate.email, 'budi.santoso@test-schema.local');
    });

    it('should allow another candidate profile with user_id = null (Unique Index allows multiple NULLs)', async () => {
      const candidate = await prisma.candidateProfile.create({
        data: {
          name: 'Siti Rahma',
          email: 'siti.rahma@test-schema.local',
          phone: '+6289876543210',
        },
      });
      candidateBId = candidate.id;
      assert(candidate.id);
      assert.strictEqual(candidate.userId, null);
      assert.notStrictEqual(candidate.id, candidateAId);
    });

    it('should reject duplicate email on candidate_profiles', async () => {
      await assert.rejects(
        prisma.candidateProfile.create({
          data: {
            name: 'Budi Duplicate',
            email: 'budi.santoso@test-schema.local', // Exact duplicate
          },
        }),
        (err: any) => err.code === 'P2002' || err.message.includes('unique')
      );
    });

    it('should reject unnormalized uppercase email via chk_candidate_profiles_email_normalized', async () => {
      await assert.rejects(
        prisma.$executeRawUnsafe(`
          INSERT INTO "candidate_profiles" ("id", "name", "email", "updated_at")
          VALUES (gen_random_uuid(), 'Invalid Email Guy', 'UPPERCASE@test-schema.local', CURRENT_TIMESTAMP);
        `),
        (err: any) => err.message.includes('chk_candidate_profiles_email_normalized')
      );
    });

    it('should reject whitespace-padded name via chk_candidate_profiles_name_not_empty', async () => {
      await assert.rejects(
        prisma.$executeRawUnsafe(`
          INSERT INTO "candidate_profiles" ("id", "name", "email", "updated_at")
          VALUES (gen_random_uuid(), '   ', 'untrimmed.name@test-schema.local', CURRENT_TIMESTAMP);
        `),
        (err: any) => err.message.includes('chk_candidate_profiles_name_not_empty')
      );
    });
  });

  // =========================================================================
  // 3. FIRST APPLICATION SUBMISSION & STAGE HISTORY
  // =========================================================================
  describe('3. First Application Submission & Append-Only Stage History', () => {
    it('should create first application with initial SUBMITTED stage history', async () => {
      const app = await prisma.jobApplication.create({
        data: {
          applicationNumber: 'TEST-APP-20261110-00001',
          vacancyId,
          candidateId: candidateAId,
          candidateNameSnapshot: 'Budi Santoso',
          candidatePhoneSnapshot: '+6281234567890',
          status: 'SUBMITTED',
          privacyConsentAt: new Date(),
          privacyPolicyVersion: 'v1.0',
        },
      });
      application1Id = app.id;
      assert(app.id);
      assert.strictEqual(app.status, 'SUBMITTED');

      // Create initial stage history
      const history = await prisma.applicationStageHistory.create({
        data: {
          applicationId: app.id,
          fromStatus: null,
          toStatus: 'SUBMITTED',
          changedById: null,
          reason: 'Test Stage Initial Submission',
        },
      });
      assert(history.id);
      assert.strictEqual(history.toStatus, 'SUBMITTED');
    });

    it('should block UPDATE on application_stage_histories via immutability trigger', async () => {
      const history = await prisma.applicationStageHistory.findFirst({
        where: { applicationId: application1Id },
      });
      assert(history);

      await assert.rejects(
        prisma.$executeRawUnsafe(`
          UPDATE "application_stage_histories" 
          SET "reason" = 'Tampered Reason' 
          WHERE "id" = '${history.id}'::uuid;
        `),
        (err: any) => err.message.includes('IMMUTABILITY VIOLATION')
      );
    });

    it('should block DELETE on application_stage_histories via immutability trigger', async () => {
      const history = await prisma.applicationStageHistory.findFirst({
        where: { applicationId: application1Id },
      });
      assert(history);

      await assert.rejects(
        prisma.$executeRawUnsafe(`
          DELETE FROM "application_stage_histories" 
          WHERE "id" = '${history.id}'::uuid;
        `),
        (err: any) => err.message.includes('IMMUTABILITY VIOLATION')
      );
    });
  });

  // =========================================================================
  // 4. RE-APPLICATION POLICY (ACTIVE VS TERMINAL STATUS)
  // =========================================================================
  describe('4. Re-Application Policy (Partial Unique Index & Transitions)', () => {
    it('should PREVENT duplicate active application for same candidate & vacancy (Partial Unique Index)', async () => {
      // Candidate A already has an active SUBMITTED application for vacancyId
      await assert.rejects(
        prisma.jobApplication.create({
          data: {
            applicationNumber: 'TEST-APP-20261110-00002',
            vacancyId,
            candidateId: candidateAId,
            candidateNameSnapshot: 'Budi Santoso',
            status: 'SUBMITTED', // Active status
            privacyConsentAt: new Date(),
            privacyPolicyVersion: 'v1.0',
          },
        }),
        (err: any) =>
          err.code === 'P2002' ||
          err.message.includes('uq_active_application_per_candidate_vacancy')
      );
    });

    it('should ALLOW re-application after first application transitions to REJECTED', async () => {
      // 1. Recruiter updates first application to terminal status REJECTED
      await prisma.jobApplication.update({
        where: { id: application1Id },
        data: {
          status: 'REJECTED',
          rejectionReason: 'Does not match senior requirements at this time',
          currentStageChangedAt: new Date(),
        },
      });

      // 2. Candidate A now applies again to the same vacancy
      const newApp = await prisma.jobApplication.create({
        data: {
          applicationNumber: 'TEST-APP-20261110-00003',
          vacancyId,
          candidateId: candidateAId,
          candidateNameSnapshot: 'Budi Santoso',
          status: 'SUBMITTED',
          privacyConsentAt: new Date(),
          privacyPolicyVersion: 'v1.0',
        },
      });
      application2Id = newApp.id;
      assert(newApp.id);
      assert.strictEqual(newApp.status, 'SUBMITTED');
    });

    it('should prevent 3rd application when 2nd application is still active (SUBMITTED)', async () => {
      await assert.rejects(
        prisma.jobApplication.create({
          data: {
            applicationNumber: 'TEST-APP-20261110-00004',
            vacancyId,
            candidateId: candidateAId,
            candidateNameSnapshot: 'Budi Santoso',
            status: 'SCREENING', // Active status
            privacyConsentAt: new Date(),
            privacyPolicyVersion: 'v1.0',
          },
        }),
        (err: any) =>
          err.code === 'P2002' ||
          err.message.includes('uq_active_application_per_candidate_vacancy')
      );
    });
  });

  // =========================================================================
  // 5. CANDIDATE-DOCUMENT COMPOSITE RELATIONSHIP INTEGRITY
  // =========================================================================
  describe('5. Candidate-Document Ownership & Composite FK Integrity', () => {
    it('should successfully attach document belonging to candidate A to candidate A application', async () => {
      const doc = await prisma.candidateDocument.create({
        data: {
          candidateId: candidateAId,
          applicationId: application2Id,
          documentType: 'CV',
          originalFilename: 'budi_resume.pdf',
          storageKey: 'test/quarantine/budi_doc_1.pdf',
          mimeType: 'application/pdf',
          sizeBytes: BigInt(1048576), // 1 MB
          checksumSha256: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
          scanStatus: 'CLEAN',
        },
      });
      assert(doc.id);
      assert.strictEqual(doc.candidateId, candidateAId);
      assert.strictEqual(doc.applicationId, application2Id);
    });

    it('should REJECT attaching document of Candidate B to an application belonging to Candidate A (Cross-Ownership Attack)', async () => {
      // Candidate B document trying to attach to application2Id (owned by Candidate A)
      await assert.rejects(
        prisma.$executeRawUnsafe(`
          INSERT INTO "candidate_documents" (
            "id", "candidate_id", "application_id", "document_type",
            "original_filename", "storage_key", "mime_type", "size_bytes",
            "scan_status", "updated_at"
          ) VALUES (
            gen_random_uuid(),
            '${candidateBId}'::uuid,
            '${application2Id}'::uuid,
            'CV',
            'siti_stolen.pdf',
            'test/quarantine/siti_stolen.pdf',
            'application/pdf',
            50000,
            'PENDING',
            CURRENT_TIMESTAMP
          );
        `),
        (err: any) => err.message.includes('candidate_documents_application_candidate_fkey')
      );
    });

    it('should reject document exceeding 5MB via chk_candidate_documents_size', async () => {
      await assert.rejects(
        prisma.$executeRawUnsafe(`
          INSERT INTO "candidate_documents" (
            "id", "candidate_id", "document_type", "original_filename",
            "storage_key", "mime_type", "size_bytes", "scan_status", "updated_at"
          ) VALUES (
            gen_random_uuid(),
            '${candidateAId}'::uuid,
            'CV',
            'too_large.pdf',
            'test/quarantine/too_large.pdf',
            'application/pdf',
            6000000, -- 6 MB > 5242880 bytes
            'PENDING',
            CURRENT_TIMESTAMP
          );
        `),
        (err: any) => err.message.includes('chk_candidate_documents_size')
      );
    });
  });

  // =========================================================================
  // 6. FOREIGN KEY DELETE RESTRICTIONS (ON DELETE RESTRICT)
  // =========================================================================
  describe('6. Foreign Key Delete Policy Integrity (RESTRICT Policies)', () => {
    it('should reject DELETE on department when it has job vacancies (ON DELETE RESTRICT)', async () => {
      await assert.rejects(
        prisma.department.delete({
          where: { id: departmentId },
        }),
        (err: any) => err.code === 'P2003' || err.message.includes('foreign key')
      );
    });

    it('should reject DELETE on vacancy when it has applications (ON DELETE RESTRICT)', async () => {
      await assert.rejects(
        prisma.jobVacancy.delete({
          where: { id: vacancyId },
        }),
        (err: any) => err.code === 'P2003' || err.message.includes('foreign key')
      );
    });

    it('should reject DELETE on candidate when candidate has applications (ON DELETE RESTRICT)', async () => {
      await assert.rejects(
        prisma.candidateProfile.delete({
          where: { id: candidateAId },
        }),
        (err: any) => err.code === 'P2003' || err.message.includes('foreign key')
      );
    });
  });

  // =========================================================================
  // 7. CONCURRENCY ADVISORY LOCKING & ROW LOCKING
  // =========================================================================
  describe('7. Concurrency Advisory Locking Simulation', () => {
    it('should successfully acquire canonical transaction advisory lock on (candidate_id, vacancy_id)', async () => {
      await prisma.$transaction(async (tx) => {
        // In PostgreSQL pg_advisory_xact_lock returns void, cast to text for Prisma $queryRaw deserialization
        const lockResult = await tx.$queryRaw<Array<{ pg_advisory_xact_lock: string }>>`
          SELECT pg_advisory_xact_lock(
            hashtext(${candidateBId}::text),
            hashtext(${vacancyId}::text)
          )::text;
        `;
        assert(lockResult);

        // Under lock, shared row lock on vacancy
        const lockedVacancy = await tx.$queryRaw<Array<{ id: string; status: string }>>`
          SELECT id, status FROM job_vacancies WHERE id = ${vacancyId}::uuid FOR SHARE;
        `;
        assert.strictEqual(lockedVacancy.length, 1);
        assert.strictEqual(lockedVacancy[0].status, 'OPEN');
      });
    });

    it('should serialize concurrent application submissions via pg_advisory_xact_lock on two separate DB connections', async () => {
      const prismaA = new PrismaClient();
      const prismaB = new PrismaClient();

      // Synchronization coordination
      let txALockAcquired = false;
      let resolveTxALockAcquired!: () => void;
      const txALockAcquiredPromise = new Promise<void>((resolve) => {
        resolveTxALockAcquired = resolve;
      });

      let isTxACommitReleased = false;
      let resolveTxACommit!: () => void;
      const txACommitPromise = new Promise<void>((resolve) => {
        resolveTxACommit = resolve;
      });
      const releaseTxACommit = () => {
        if (!isTxACommitReleased) {
          isTxACommitReleased = true;
          resolveTxACommit();
        }
      };

      let txBPid: number | null = null;
      let resolveTxBPid!: (pid: number) => void;
      const txBPidPromise = new Promise<number>((resolve) => {
        resolveTxBPid = resolve;
      });

      let txAPromise: Promise<any> | null = null;
      let txBPromise: Promise<any> | null = null;

      try {
        // Ensure Candidate B has NO active applications before this concurrency test
        await prisma.$executeRawUnsafe(`
          DO $$
          BEGIN
            DELETE FROM "candidate_documents" WHERE "candidate_id" = '${candidateBId}'::uuid;
            DELETE FROM "application_stage_histories" WHERE "application_id" IN (
              SELECT "id" FROM "job_applications" WHERE "candidate_id" = '${candidateBId}'::uuid
            );
            DELETE FROM "job_applications" WHERE "candidate_id" = '${candidateBId}'::uuid;
          END $$;
        `);

        // Transaction A execution on connection A
        txAPromise = prismaA.$transaction(async (txA) => {
          // 1. Acquire transaction advisory lock
          await txA.$queryRaw`
            SELECT pg_advisory_xact_lock(
              hashtext(${candidateBId}::text),
              hashtext(${vacancyId}::text)
            )::text;
          `;
          txALockAcquired = true;
          resolveTxALockAcquired();

          // Hold transaction until runner verifies Tx B is waiting in pg_locks (or test cleans up)
          await txACommitPromise;

          // Tx A inserts the application
          const createdApp = await txA.jobApplication.create({
            data: {
              applicationNumber: 'TEST-APP-TX-A-001',
              vacancyId,
              candidateId: candidateBId,
              candidateNameSnapshot: 'Siti Rahma',
              status: 'SUBMITTED',
              privacyConsentAt: new Date(),
              privacyPolicyVersion: 'v1.0',
            },
          });

          return createdApp;
        });

        // Wait for Tx A to acquire the advisory lock (with timeout safeguard)
        await Promise.race([
          txALockAcquiredPromise,
          txAPromise, // if Tx A fails early, this will reject immediately
          new Promise((_, reject) =>
            setTimeout(() => reject(new Error('Timeout waiting for Tx A to acquire lock')), 4000)
          ),
        ]);
        assert.strictEqual(txALockAcquired, true, 'Tx A must have acquired the advisory lock');

        // Transaction B execution on separate connection B
        txBPromise = prismaB.$transaction(async (txB) => {
          // 1. Retrieve backend PID of Tx B's connection BEFORE attempting the advisory lock
          const pidRes = await txB.$queryRaw<Array<{ pid: number }>>`
            SELECT pg_backend_pid() as pid;
          `;
          txBPid = pidRes[0].pid;
          resolveTxBPid(txBPid);

          // 2. Tx B attempts to acquire the EXACT SAME advisory lock
          // This will block in the PostgreSQL kernel lock manager until Tx A commits and releases lock
          await txB.$queryRaw`
            SELECT pg_advisory_xact_lock(
              hashtext(${candidateBId}::text),
              hashtext(${vacancyId}::text)
            )::text;
          `;

          // 3. Once unblocked (Tx A committed), Tx B inspects latest application state under its lock
          const latestApp = await txB.jobApplication.findFirst({
            where: { candidateId: candidateBId, vacancyId },
            orderBy: [{ appliedAt: 'desc' }, { createdAt: 'desc' }, { id: 'desc' }],
          });

          // Invariant check: Active application exists -> do NOT insert duplicate
          const activeStatuses = ['SUBMITTED', 'SCREENING', 'SHORTLISTED', 'INTERVIEW', 'OFFER'];
          if (latestApp && activeStatuses.includes(latestApp.status)) {
            return {
              created: false,
              reason: 'ACTIVE_APPLICATION_EXISTS',
              observedStatus: latestApp.status,
              observedAppId: latestApp.id,
            };
          }

          // Otherwise create application
          const newApp = await txB.jobApplication.create({
            data: {
              applicationNumber: 'TEST-APP-TX-B-001',
              vacancyId,
              candidateId: candidateBId,
              candidateNameSnapshot: 'Siti Rahma',
              status: 'SUBMITTED',
              privacyConsentAt: new Date(),
              privacyPolicyVersion: 'v1.0',
            },
          });
          return { created: true, app: newApp };
        });

        // Retrieve Tx B backend PID with timeout safeguard
        const targetTxBPid = await Promise.race([
          txBPidPromise,
          txBPromise,
          new Promise<never>((_, reject) =>
            setTimeout(() => reject(new Error('Timeout waiting for Tx B PID')), 4000)
          ),
        ]);
        assert(targetTxBPid > 0, 'Tx B backend PID must be a valid positive integer');

        // Deterministically poll pg_locks using separate connection until Tx B is blocked
        // Filter strictly by Tx B's specific backend PID AND the exact candidate-vacancy lock coordinates
        let txBWaitingInPgLocks = false;
        const deadline = Date.now() + 4000;
        while (Date.now() < deadline) {
          const waitingLocks = await prisma.$queryRaw<Array<{ count: number }>>`
            SELECT count(*)::int as count
            FROM pg_locks
            WHERE locktype = 'advisory'
              AND pid = ${targetTxBPid}
              AND classid = hashtext(${candidateBId}::text)::oid
              AND objid = hashtext(${vacancyId}::text)::oid
              AND objsubid = 2
              AND granted = false;
          `;
          if (waitingLocks[0] && Number(waitingLocks[0].count) > 0) {
            txBWaitingInPgLocks = true;
            break;
          }
          await new Promise((r) => setTimeout(r, 50));
        }

        assert.strictEqual(
          txBWaitingInPgLocks,
          true,
          `Deterministic verification: Tx B PID (${targetTxBPid}) must be found waiting in pg_locks for candidate-vacancy advisory lock with granted=false`
        );

        // Now signal Tx A that it can commit
        releaseTxACommit();

        // Both transactions complete with timeout safeguard
        const [appA, resultB] = await Promise.race([
          Promise.all([txAPromise, txBPromise]),
          new Promise<never>((_, reject) =>
            setTimeout(() => reject(new Error('Timeout waiting for transactions to complete')), 5000)
          ),
        ]);

        // Assertions
        assert(appA.id, 'Transaction A successfully created application');
        assert.strictEqual(appA.status, 'SUBMITTED');

        assert.strictEqual(
          resultB.created,
          false,
          'Transaction B was serialized, observed committed state from Tx A, and cleanly avoided duplicate submission'
        );
        assert.strictEqual(resultB.reason, 'ACTIVE_APPLICATION_EXISTS');
        assert.strictEqual(resultB.observedAppId, appA.id);

        // Verify in DB that exactly one application exists for Candidate B
        const totalApps = await prisma.jobApplication.count({
          where: { candidateId: candidateBId, vacancyId },
        });
        assert.strictEqual(totalApps, 1, 'Database must have exactly 1 application created');
      } finally {
        // Safe cleanup: always release Tx A if still paused (e.g. on assertion failure)
        releaseTxACommit();

        // Wait for both transaction promises to settle so no unhandled rejections or dangling transactions linger
        const promisesToSettle: Promise<any>[] = [];
        if (txAPromise) promisesToSettle.push(txAPromise);
        if (txBPromise) promisesToSettle.push(txBPromise);
        if (promisesToSettle.length > 0) {
          await Promise.allSettled(promisesToSettle);
        }

        await prismaA.$disconnect();
        await prismaB.$disconnect();
      }
    });

    it('should handle concurrent application submissions where partial unique index acts as absolute safety guard', async () => {
      // Candidate B submits 2 simultaneous applications concurrently without advisory locking
      const results = await Promise.allSettled([
        prisma.jobApplication.create({
          data: {
            applicationNumber: 'TEST-APP-CONCURRENT-001',
            vacancyId,
            candidateId: candidateBId,
            candidateNameSnapshot: 'Siti Rahma',
            status: 'SUBMITTED',
            privacyConsentAt: new Date(),
            privacyPolicyVersion: 'v1.0',
          },
        }),
        prisma.jobApplication.create({
          data: {
            applicationNumber: 'TEST-APP-CONCURRENT-002',
            vacancyId,
            candidateId: candidateBId,
            candidateNameSnapshot: 'Siti Rahma',
            status: 'SUBMITTED',
            privacyConsentAt: new Date(),
            privacyPolicyVersion: 'v1.0',
          },
        }),
      ]);

      const fulfilled = results.filter((r) => r.status === 'fulfilled');
      const rejected = results.filter((r) => r.status === 'rejected');

      // Note: Because Candidate B already has 1 active application from the previous test,
      // BOTH concurrent submissions without lock will be rejected by the partial unique index!
      assert.strictEqual(fulfilled.length, 0, 'No new active application should succeed when one already exists');
      assert.strictEqual(rejected.length, 2, 'Both submissions must fail against partial unique index');

      for (const res of rejected) {
        const error = (res as PromiseRejectedResult).reason;
        assert(
          error.code === 'P2002' ||
            error.message.includes('uq_active_application_per_candidate_vacancy'),
          'Rejected submissions must fail with partial unique index violation'
        );
      }
    });
  });

  // =========================================================================
  // 8. DETERMINISTIC LATEST-STATUS QUERY VERIFICATION FOR TERMINAL STATUSES (WITHDRAWN / HIRED)
  // =========================================================================
  describe('8. Deterministic Latest-Status Query Verification for Terminal Statuses (WITHDRAWN / HIRED)', () => {
    /**
     * Architectural Clarification:
     * - The PostgreSQL partial unique index `uq_active_application_per_candidate_vacancy` ONLY indexes
     *   active statuses: ('SUBMITTED', 'SCREENING', 'SHORTLISTED', 'INTERVIEW', 'OFFER').
     * - Terminal statuses ('WITHDRAWN', 'HIRED', 'REJECTED') are intentionally excluded from that index.
     * - From a pure database constraint perspective, a raw INSERT with WITHDRAWN or HIRED would succeed.
     * - Re-application rejection for WITHDRAWN and HIRED is a DOMAIN INVARIANT enforced by the application /
     *   use-case layer (under the `pg_advisory_xact_lock` serialization boundary).
     * - These tests verify the deterministic query contract used by the domain layer to identify latest status,
     *   and verify that domain policy flags WITHDRAWN and HIRED as terminal blocked states.
     * - Full use-case submission rejection (e.g. throwing ReapplicationDisallowedException / HTTP 422)
     *   will be tested in Phase 1.3 application-layer tests.
     */
    it('should deterministically retrieve latest status as WITHDRAWN and evaluate domain re-application rejection (App-layer invariant)', async () => {
      // Find Candidate B's active application and transition to WITHDRAWN
      const app = await prisma.jobApplication.findFirst({
        where: { candidateId: candidateBId, vacancyId },
        orderBy: [{ appliedAt: 'desc' }, { createdAt: 'desc' }, { id: 'desc' }],
      });
      assert(app);

      await prisma.jobApplication.update({
        where: { id: app.id },
        data: {
          status: 'WITHDRAWN',
          withdrawnReason: 'Accepted an offer elsewhere',
          currentStageChangedAt: new Date(),
        },
      });

      // Deterministic latest status query (ordering: appliedAt DESC, createdAt DESC, id DESC)
      const latestApp = await prisma.jobApplication.findFirst({
        where: { candidateId: candidateBId, vacancyId },
        orderBy: [{ appliedAt: 'desc' }, { createdAt: 'desc' }, { id: 'desc' }],
      });
      assert(latestApp);
      assert.strictEqual(latestApp.status, 'WITHDRAWN');

      // Domain invariant check: only REJECTED allows re-application; WITHDRAWN is permanently blocked
      const canReapply = latestApp.status === 'REJECTED';
      const isTerminalBlocked = ['WITHDRAWN', 'HIRED'].includes(latestApp.status);
      assert.strictEqual(canReapply, false, 'WITHDRAWN status must not be eligible for re-application');
      assert.strictEqual(isTerminalBlocked, true, 'WITHDRAWN must be classified as terminal blocked in domain logic');
    });

    it('should deterministically retrieve latest status as HIRED and evaluate domain re-application rejection (App-layer invariant)', async () => {
      // Update Candidate B's application to HIRED
      const app = await prisma.jobApplication.findFirst({
        where: { candidateId: candidateBId, vacancyId },
        orderBy: [{ appliedAt: 'desc' }, { createdAt: 'desc' }, { id: 'desc' }],
      });
      assert(app);

      await prisma.jobApplication.update({
        where: { id: app.id },
        data: {
          status: 'HIRED',
          currentStageChangedAt: new Date(),
        },
      });

      // Deterministic latest status query
      const latestApp = await prisma.jobApplication.findFirst({
        where: { candidateId: candidateBId, vacancyId },
        orderBy: [{ appliedAt: 'desc' }, { createdAt: 'desc' }, { id: 'desc' }],
      });
      assert(latestApp);
      assert.strictEqual(latestApp.status, 'HIRED');

      // Domain invariant check: only REJECTED allows re-application; HIRED is permanently blocked
      const canReapply = latestApp.status === 'REJECTED';
      const isTerminalBlocked = ['WITHDRAWN', 'HIRED'].includes(latestApp.status);
      assert.strictEqual(canReapply, false, 'HIRED status must not be eligible for re-application');
      assert.strictEqual(isTerminalBlocked, true, 'HIRED must be classified as terminal blocked in domain logic');
    });
  });
});
