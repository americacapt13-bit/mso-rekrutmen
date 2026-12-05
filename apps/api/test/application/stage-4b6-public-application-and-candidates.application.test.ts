import { describe, it } from 'node:test';
import assert from 'node:assert';
import { randomUUID } from 'node:crypto';
import {
  ActorContext,
  CandidateSummaryProjection,
  DuplicateResourceException,
  EntityNotFoundException,
  IApplicationNumberGenerator,
  IApplicationStageHistoryRepository,
  IBusinessAuditLogRepository,
  ICandidateDocumentSubmissionRepository,
  ICandidateRepository,
  IClockPort,
  IEmailOutboxEnqueuer,
  IFileStoragePort,
  IIdempotencyRepository,
  IIdGenerator,
  IJobApplicationRepository,
  IJobVacancyRepository,
  IRequestFingerprintService,
  ITransactionContext,
  IUnitOfWork,
  IdempotencyPayloadConflictException,
} from '../../src/application/ports';
import { PermissionDeniedException } from '../../src/modules/access-management/domain';
import {
  ApplicationNumber,
  ApplicationAlreadyActiveException,
} from '../../src/modules/application/domain';
import {
  ApplicationNumberGenerationExhaustedException,
  CorruptedIdempotencyResponseException,
  InactivePrivacyPolicyException,
  InvalidPublicApplicationInputException,
  MAX_PUBLIC_RESUME_SIZE_BYTES,
  SubmitPublicApplicationCommand,
  SubmitPublicApplicationDeps,
  SubmitPublicApplicationUseCase,
} from '../../src/modules/application/application';
import {
  CandidateProfile,
  InvalidCandidateNameException,
  InvalidCandidatePhoneException,
} from '../../src/modules/candidate/domain';
import {
  GetCandidateDetailUseCase,
  InvalidCandidateQueryException,
  ListCandidatesUseCase,
} from '../../src/modules/candidate/application';
import {
  EmailAddress,
  InvalidEmailAddressException,
} from '../../src/modules/identity-access/domain';
import { JobVacancy, VacancySlug } from '../../src/modules/vacancy/domain';
import {
  EnvPrivacyPolicyProvider,
  PublicApplicationLockKeyDeriver,
  ResumeFileValidationException,
  Rfc8785RequestFingerprintService,
  computeSha256Hex,
} from '../../src/infrastructure/services';

function makeActor(overrides: Partial<ActorContext>): ActorContext {
  return {
    userId: overrides.userId ?? randomUUID(),
    sessionId: overrides.sessionId ?? randomUUID(),
    activeRoles: overrides.activeRoles ?? [],
    effectivePermissions: overrides.effectivePermissions ?? [],
  };
}

function makeOpenVacancy(id = randomUUID(), slug = 'senior-engineer'): JobVacancy {
  const publishedAt = new Date('2026-12-01T00:00:00.000Z');
  return new JobVacancy({
    id,
    departmentId: randomUUID(),
    title: 'Senior Backend Engineer',
    slug: VacancySlug.create(slug),
    description: 'Build reliable recruitment systems.',
    requirements: 'TypeScript and PostgreSQL.',
    employmentType: 'FULL_TIME',
    workLocation: 'Purwokerto',
    quota: 2,
    status: 'PUBLISHED',
    publishedAt,
    closingAt: new Date('2026-12-31T00:00:00.000Z'),
    createdById: randomUUID(),
    createdAt: publishedAt,
    updatedAt: publishedAt,
  });
}

function makeValidCommand(
  overrides: Partial<SubmitPublicApplicationCommand> = {},
): SubmitPublicApplicationCommand {
  const pdfBytes = Buffer.from('%PDF-1.7\nCandidate Resume\n%%EOF\n');
  return {
    vacancySlug: 'senior-engineer',
    candidateName: '  Jane Doe  ',
    candidateEmail: '  Jane.Doe@Example.COM  ',
    candidatePhone: '  +628123456789  ',
    coverLetter: '  Excited to contribute!  ',
    privacyConsent: true,
    privacyPolicyVersion: 'v1.0-test',
    idempotencyKey: `idem-${randomUUID()}`,
    resume: {
      content: pdfBytes,
      originalFilename: 'Jane_CV.pdf',
      declaredMimeType: 'application/pdf',
    },
    ipAddress: '127.0.0.1',
    userAgent: 'unit-test-agent',
    ...overrides,
  };
}

function createSubmissionHarness(overrides?: Partial<SubmitPublicApplicationDeps>) {
  const vacancy = makeOpenVacancy();
  const storedFiles = new Map<string, Uint8Array>();
  const deletedKeys: string[] = [];
  const warnings: string[] = [];
  const fixedNow = new Date('2026-12-03T10:00:00.000Z');
  let appNumberAttempt = 0;

  const unitOfWork: IUnitOfWork = {
    async execute<T>(work: (tx: ITransactionContext) => Promise<T>): Promise<T> {
      return work({ transactionId: `tx-${randomUUID()}` });
    },
    async acquireAdvisoryLock(): Promise<void> {},
  };

  const fileStorage: IFileStoragePort = {
    async saveToQuarantine(input) {
      const key = `quarantine/resumes/${randomUUID()}.${input.extension}`;
      const copy = Uint8Array.from(input.content);
      storedFiles.set(key, copy);
      return {
        storageKey: key,
        sha256: computeSha256Hex(copy),
        sizeBytes: copy.byteLength,
      };
    },
    async moveToClean(key) {
      return key.replace('quarantine/', 'clean/');
    },
    async deleteFile(key) {
      deletedKeys.push(key);
      storedFiles.delete(key);
    },
    async readCleanFile() {
      return new Uint8Array();
    },
  };

  const deps: SubmitPublicApplicationDeps = {
    unitOfWork,
    vacancyRepo: {
      findById: async () => vacancy,
      findBySlug: async (slug) => (slug === vacancy.slug.getValue() ? vacancy : null),
      findByIdForUpdate: async () => vacancy,
      findByIdForShare: async () => vacancy,
      save: async () => {},
      findPublicOpenVacancies: async () => ({ items: [vacancy], totalCount: 1 }),
      findInternalVacancies: async () => ({ items: [vacancy], totalCount: 1 }),
    } as IJobVacancyRepository,
    candidateRepo: {
      findById: async () => null,
      findByEmail: async () => null,
      findOrCreateByEmail: async (profile) => profile,
      updateEmail: async () => {},
      save: async () => {},
      findPaginated: async () => ({ items: [], totalCount: 0 }),
      findPaginatedSummaries: async () => ({ items: [], totalCount: 0 }),
      countApplicationsByCandidateId: async () => 0,
      findScopedDetailById: async () => null,
      isAssignedToRecruiter: async () => false,
      isAssignedToInterviewer: async () => false,
    } as ICandidateRepository,
    applicationRepo: {
      findById: async () => null,
      findByApplicationNumber: async () => null,
      findByIdForUpdate: async () => null,
      findActiveByCandidateAndVacancy: async () => null,
      findLatestByCandidateAndVacancy: async () => null,
      save: async () => {},
      updateStatus: async () => {},
      assignRecruiter: async () => {},
      findPaginated: async () => ({ items: [], totalCount: 0 }),
    } as IJobApplicationRepository,
    documentRepo: {
      create: async () => randomUUID(),
      findById: async () => null,
      findByApplicationId: async () => [],
      existsByStorageKey: async () => false,
    } as ICandidateDocumentSubmissionRepository,
    historyRepo: {
      append: async () => {},
      findByApplicationId: async () => [],
    } as IApplicationStageHistoryRepository,
    idempotencyRepo: {
      claimAtomic: async (params) => ({
        isNewClaim: true,
        record: {
          id: randomUUID(),
          scope: params.scope,
          idempotencyKey: params.idempotencyKey,
          requestHash: params.requestHash,
          status: 'PROCESSING',
          responseCode: null,
          responseBody: null,
          expiresAt: new Date(fixedNow.getTime() + 48 * 3600 * 1000),
        },
      }),
      findByScopeAndKey: async () => null,
      finalize: async () => {},
      deleteExpiredRecords: async () => 0,
    } as IIdempotencyRepository,
    auditRepo: {
      append: async () => {},
    } as IBusinessAuditLogRepository,
    emailOutbox: {
      enqueue: async () => {},
    } as IEmailOutboxEnqueuer,
    fileStorage,
    resumeValidator: {
      async validate(input) {
        if (input.content.byteLength === 0) {
          throw new ResumeFileValidationException('FILE_EMPTY', 'Empty file');
        }
        return {
          extension: 'pdf',
          mimeType: 'application/pdf',
          sanitizedFilename: input.originalFilename.trim(),
          sizeBytes: input.content.byteLength,
          sha256: computeSha256Hex(input.content),
          initialScanStatus: 'PENDING',
        };
      },
    },
    fingerprintService: new Rfc8785RequestFingerprintService() as IRequestFingerprintService,
    applicationNumberGenerator: {
      generate(date: Date) {
        appNumberAttempt += 1;
        return ApplicationNumber.fromParts(date, `TST0${appNumberAttempt}`);
      },
    } as IApplicationNumberGenerator,
    idGenerator: { generateUuid: () => randomUUID() } as IIdGenerator,
    clock: { now: () => fixedNow } as IClockPort,
    privacyPolicyProvider: { getActivePolicyVersion: () => 'v1.0-test' },
    lockKeyDeriver: new PublicApplicationLockKeyDeriver(),
    logger: { warn: (msg) => warnings.push(msg) },
    ...overrides,
  };

  return {
    useCase: new SubmitPublicApplicationUseCase(deps),
    deps,
    vacancy,
    storedFiles,
    deletedKeys,
    warnings,
  };
}

describe('Stage 4B.6 — Application Use Cases Unit Tests', () => {
  describe('A. SubmitPublicApplicationUseCase — Input Validation & Fail-Closed Privacy Policy', () => {
    it('should reject invalid name, email, phone, cover letter, non-boolean/false consent, missing/inactive privacy policy, invalid idempotency key, and invalid resume BEFORE persisting files', async () => {
      const { useCase, storedFiles } = createSubmissionHarness();

      await assert.rejects(
        () => useCase.execute(makeValidCommand({ candidateName: 'A' })),
        InvalidCandidateNameException,
      );
      await assert.rejects(
        () => useCase.execute(makeValidCommand({ candidateName: 'A'.repeat(256) })),
        InvalidCandidateNameException,
      );
      await assert.rejects(
        () => useCase.execute(makeValidCommand({ candidateEmail: 'not-an-email' })),
        InvalidEmailAddressException,
      );
      await assert.rejects(
        () => useCase.execute(makeValidCommand({ candidatePhone: '1'.repeat(31) })),
        InvalidCandidatePhoneException,
      );
      await assert.rejects(
        () => useCase.execute(makeValidCommand({ coverLetter: 'x'.repeat(10001) })),
        InvalidPublicApplicationInputException,
      );
      await assert.rejects(
        () => useCase.execute(makeValidCommand({ privacyConsent: false })),
        InvalidPublicApplicationInputException,
      );
      await assert.rejects(
        () =>
          useCase.execute(
            makeValidCommand({
              privacyConsent: 'true' as unknown as boolean,
            }),
          ),
        InvalidPublicApplicationInputException,
      );
      await assert.rejects(
        () =>
          useCase.execute(
            makeValidCommand({ privacyPolicyVersion: 'v9.9-inactive' }),
          ),
        InactivePrivacyPolicyException,
      );
      await assert.rejects(
        () => useCase.execute(makeValidCommand({ idempotencyKey: '' })),
        InvalidPublicApplicationInputException,
      );
      await assert.rejects(
        () => useCase.execute(makeValidCommand({ idempotencyKey: 'bad\nkey' })),
        InvalidPublicApplicationInputException,
      );
      await assert.rejects(
        () =>
          useCase.execute(
            makeValidCommand({
              resume: {
                content: new Uint8Array(0),
                originalFilename: 'empty.pdf',
                declaredMimeType: 'application/pdf',
              },
            }),
          ),
        InvalidPublicApplicationInputException,
      );

      // R-04: Oversized resume (> 5 MiB) rejected BEFORE validator or storage allocation
      let validatorCalledOnOversize = false;
      const oversizeHarness = createSubmissionHarness({
        resumeValidator: {
          async validate() {
            validatorCalledOnOversize = true;
            throw new ResumeFileValidationException('FILE_TOO_LARGE', 'too large');
          },
        },
      });
      await assert.rejects(
        () =>
          oversizeHarness.useCase.execute(
            makeValidCommand({
              resume: {
                content: new Uint8Array(MAX_PUBLIC_RESUME_SIZE_BYTES + 1),
                originalFilename: 'huge.pdf',
                declaredMimeType: 'application/pdf',
              },
            }),
          ),
        InvalidPublicApplicationInputException,
      );
      assert.strictEqual(validatorCalledOnOversize, false);
      assert.strictEqual(oversizeHarness.storedFiles.size, 0);

      // Fail-closed EnvPrivacyPolicyProvider when PRIVACY_POLICY_VERSION is unset
      const unconfigured = createSubmissionHarness({
        privacyPolicyProvider: EnvPrivacyPolicyProvider.withEnv({}),
      });
      await assert.rejects(
        () => unconfigured.useCase.execute(makeValidCommand()),
        InactivePrivacyPolicyException,
      );

      // Zero files persisted to storage on any validation failure
      assert.strictEqual(storedFiles.size, 0);
      assert.strictEqual(unconfigured.storedFiles.size, 0);
    });

    it('should snapshot resume bytes so external mutation after invocation does not corrupt stored or fingerprinted bytes', async () => {
      const mutableBytes = Buffer.from('%PDF-1.7\nOriginal\n%%EOF\n');
      const expectedSha = computeSha256Hex(mutableBytes);
      let validatedBytesRef: Uint8Array | null = null;
      const harness = createSubmissionHarness({
        resumeValidator: {
          async validate(input) {
            validatedBytesRef = input.content;
            // Mutate caller's original buffer mid-flight
            mutableBytes.fill(0x58);
            return {
              extension: 'pdf',
              mimeType: 'application/pdf',
              sanitizedFilename: input.originalFilename,
              sizeBytes: input.content.byteLength,
              sha256: computeSha256Hex(input.content),
              initialScanStatus: 'PENDING',
            };
          },
        },
      });

      await harness.useCase.execute(
        makeValidCommand({
          resume: {
            content: mutableBytes,
            originalFilename: 'cv.pdf',
            declaredMimeType: 'application/pdf',
          },
        }),
      );

      assert.ok(validatedBytesRef);
      assert.strictEqual(computeSha256Hex(validatedBytesRef), expectedSha);
      const storedBytes = [...harness.storedFiles.values()][0];
      assert.ok(storedBytes);
      assert.strictEqual(computeSha256Hex(storedBytes), expectedSha);
    });
  });

  describe('B. SubmitPublicApplicationUseCase — Collisions, Malformed Replay, Rollback & Ambiguous Commit Compensation', () => {
    it('should retry up to 5 attempts on DUPLICATE_APPLICATION_NUMBER reusing one quarantine file and exhaust cleanly after 5 collisions', async () => {
      let saveCalls = 0;
      const recoverHarness = createSubmissionHarness({
        applicationRepo: {
          ...createSubmissionHarness().deps.applicationRepo,
          async save() {
            saveCalls += 1;
            if (saveCalls < 3) {
              throw new DuplicateResourceException(
                'DUPLICATE_APPLICATION_NUMBER',
                'collision',
              );
            }
          },
        },
      });

      const res = await recoverHarness.useCase.execute(makeValidCommand());
      assert.strictEqual(res.replayed, false);
      assert.strictEqual(saveCalls, 3);
      assert.strictEqual(recoverHarness.storedFiles.size, 1);
      assert.strictEqual(recoverHarness.deletedKeys.length, 0);

      // Exhaust all 5 attempts -> cleans up owned quarantine file & throws ApplicationNumberGenerationExhaustedException
      let exhaustCalls = 0;
      const exhaustHarness = createSubmissionHarness({
        applicationRepo: {
          ...createSubmissionHarness().deps.applicationRepo,
          async save() {
            exhaustCalls += 1;
            throw new DuplicateResourceException(
              'DUPLICATE_APPLICATION_NUMBER',
              'collision',
            );
          },
        },
      });

      await assert.rejects(
        () => exhaustHarness.useCase.execute(makeValidCommand()),
        ApplicationNumberGenerationExhaustedException,
      );
      assert.strictEqual(exhaustCalls, 5);
      assert.strictEqual(exhaustHarness.storedFiles.size, 0);
      assert.strictEqual(exhaustHarness.deletedKeys.length, 1);

      // Non-number unique violation (active application) is NOT retried
      let activeCalls = 0;
      const activeHarness = createSubmissionHarness({
        applicationRepo: {
          ...createSubmissionHarness().deps.applicationRepo,
          async save() {
            activeCalls += 1;
            throw new ApplicationAlreadyActiveException('c', 'v', 'SUBMITTED');
          },
        },
      });
      await assert.rejects(
        () => activeHarness.useCase.execute(makeValidCommand()),
        ApplicationAlreadyActiveException,
      );
      assert.strictEqual(activeCalls, 1);
      assert.strictEqual(activeHarness.storedFiles.size, 0);
    });

    it('should clean up owned quarantine file on confirmed rollback at every persistence boundary and preserve primary error even if cleanup fails', async () => {
      const boundaries: Array<{
        name: string;
        override: (base: SubmitPublicApplicationDeps) => Partial<SubmitPublicApplicationDeps>;
      }> = [
        {
          name: 'candidate',
          override: (b) => ({
            candidateRepo: {
              ...b.candidateRepo,
              findOrCreateByEmail: async () => {
                throw new Error('CANDIDATE_WRITE_FAIL');
              },
            },
          }),
        },
        {
          name: 'document',
          override: (b) => ({
            documentRepo: {
              ...b.documentRepo,
              create: async () => {
                throw new Error('DOCUMENT_WRITE_FAIL');
              },
            },
          }),
        },
        {
          name: 'history',
          override: (b) => ({
            historyRepo: {
              ...b.historyRepo,
              append: async () => {
                throw new Error('HISTORY_WRITE_FAIL');
              },
            },
          }),
        },
        {
          name: 'audit',
          override: (b) => ({
            auditRepo: {
              append: async () => {
                throw new Error('AUDIT_WRITE_FAIL');
              },
            },
          }),
        },
        {
          name: 'outbox',
          override: (b) => ({
            emailOutbox: {
              enqueue: async () => {
                throw new Error('OUTBOX_WRITE_FAIL');
              },
            },
          }),
        },
        {
          name: 'finalize',
          override: (b) => ({
            idempotencyRepo: {
              ...b.idempotencyRepo,
              finalize: async () => {
                throw new Error('FINALIZE_WRITE_FAIL');
              },
            },
          }),
        },
      ];

      for (const boundary of boundaries) {
        const base = createSubmissionHarness();
        const h = createSubmissionHarness(boundary.override(base.deps));
        await assert.rejects(
          () => h.useCase.execute(makeValidCommand()),
          (err: unknown) =>
            err instanceof Error && err.message.includes('_WRITE_FAIL'),
        );
        assert.strictEqual(
          h.storedFiles.size,
          0,
          `Expected quarantine file cleanup on ${boundary.name} failure`,
        );
      }

      // Cleanup failure must NEVER mask primary business exception
      const base = createSubmissionHarness();
      const cleanupFailHarness = createSubmissionHarness({
        auditRepo: {
          append: async () => {
            throw new Error('PRIMARY_AUDIT_ERROR');
          },
        },
        fileStorage: {
          ...base.deps.fileStorage,
          deleteFile: async () => {
            throw new Error('DISK_UNLINK_FAILED');
          },
        },
      });
      await assert.rejects(
        () => cleanupFailHarness.useCase.execute(makeValidCommand()),
        (err: unknown) =>
          err instanceof Error && err.message === 'PRIMARY_AUDIT_ERROR',
      );
      assert.strictEqual(cleanupFailHarness.warnings.length, 1);
      assert.ok(
        cleanupFailHarness.warnings[0]?.includes('quarantine/resumes/'),
      );
    });

    it('should preserve quarantine file on ambiguous commit outcome (error after callback completion) and reject corrupted stored replay responses', async () => {
      const ambiguousHarness = createSubmissionHarness({
        unitOfWork: {
          async execute<T>(work: (tx: ITransactionContext) => Promise<T>): Promise<T> {
            await work({ transactionId: 'tx-ambiguous' });
            throw new Error('CONNECTION_LOST_DURING_COMMIT');
          },
          async acquireAdvisoryLock(): Promise<void> {},
        },
      });

      await assert.rejects(
        () => ambiguousHarness.useCase.execute(makeValidCommand()),
        (err: unknown) =>
          err instanceof Error &&
          err.message === 'CONNECTION_LOST_DURING_COMMIT',
      );
      // File MUST be retained for reconciliation (NOT deleted!)
      assert.strictEqual(ambiguousHarness.storedFiles.size, 1);
      assert.strictEqual(ambiguousHarness.deletedKeys.length, 0);
      assert.strictEqual(ambiguousHarness.warnings.length, 1);

      // Corrupted stored replay response rejected safely
      const badReplayHarness = createSubmissionHarness({
        idempotencyRepo: {
          ...createSubmissionHarness().deps.idempotencyRepo,
          async claimAtomic(params) {
            return {
              isNewClaim: false,
              record: {
                id: randomUUID(),
                scope: params.scope,
                idempotencyKey: params.idempotencyKey,
                requestHash: params.requestHash,
                status: 'COMPLETED',
                responseCode: 201,
                responseBody: { unexpectedField: 'corrupt' },
                expiresAt: new Date(Date.now() + 3600_000),
              },
            };
          },
        },
      });
      await assert.rejects(
        () => badReplayHarness.useCase.execute(makeValidCommand()),
        CorruptedIdempotencyResponseException,
      );
      assert.strictEqual(badReplayHarness.storedFiles.size, 0);

      // Hash conflict rejected with IdempotencyPayloadConflictException & file cleaned
      const conflictHarness = createSubmissionHarness({
        idempotencyRepo: {
          ...createSubmissionHarness().deps.idempotencyRepo,
          async claimAtomic(params) {
            return {
              isNewClaim: false,
              record: {
                id: randomUUID(),
                scope: params.scope,
                idempotencyKey: params.idempotencyKey,
                requestHash: 'f'.repeat(64),
                status: 'COMPLETED',
                responseCode: 201,
                responseBody: {},
                expiresAt: new Date(Date.now() + 3600_000),
              },
            };
          },
        },
      });
      await assert.rejects(
        () => conflictHarness.useCase.execute(makeValidCommand()),
        IdempotencyPayloadConflictException,
      );
      assert.strictEqual(conflictHarness.storedFiles.size, 0);
    });

    it('should handle lock-key derivation failure, checksum/size mismatch, throwing logger during cleanup/replay/ambiguous commit, and strict R-03 replay validation', async () => {
      // 1. R-02: Lock key derivation failure happens BEFORE file storage -> zero orphan files
      const lockFailHarness = createSubmissionHarness({
        lockKeyDeriver: {
          derive() {
            throw new Error('LOCK_KEY_DERIVE_FAILED');
          },
        },
      });
      await assert.rejects(
        () => lockFailHarness.useCase.execute(makeValidCommand()),
        (err: unknown) =>
          err instanceof Error && err.message === 'LOCK_KEY_DERIVE_FAILED',
      );
      assert.strictEqual(lockFailHarness.storedFiles.size, 0);

      // 2. R-02: Stored checksum mismatch cleans up owned file
      const base = createSubmissionHarness();
      const checksumMismatch = createSubmissionHarness({
        fileStorage: {
          ...base.deps.fileStorage,
          async saveToQuarantine(input) {
            const res = await base.deps.fileStorage.saveToQuarantine(input);
            return { ...res, sha256: '0'.repeat(64) };
          },
        },
      });
      await assert.rejects(
        () => checksumMismatch.useCase.execute(makeValidCommand()),
        InvalidPublicApplicationInputException,
      );
      assert.strictEqual(base.storedFiles.size, 0);

      // 3. R-02: Throwing logger during cleanup failure & ambiguous commit NEVER masks primary error
      const throwingLogger = {
        warn() {
          throw new Error('LOGGER_CRASHED');
        },
      };
      const loggerCleanupFail = createSubmissionHarness({
        auditRepo: {
          append: async () => {
            throw new Error('PRIMARY_AUDIT_FAIL');
          },
        },
        fileStorage: {
          ...createSubmissionHarness().deps.fileStorage,
          deleteFile: async () => {
            throw new Error('UNLINK_FAIL');
          },
        },
        logger: throwingLogger,
      });
      await assert.rejects(
        () => loggerCleanupFail.useCase.execute(makeValidCommand()),
        (err: unknown) =>
          err instanceof Error && err.message === 'PRIMARY_AUDIT_FAIL',
      );

      const loggerAmbiguous = createSubmissionHarness({
        unitOfWork: {
          async execute<T>(work: (tx: ITransactionContext) => Promise<T>): Promise<T> {
            await work({ transactionId: 'tx-ambig-log' });
            throw new Error('COMMIT_TIMEOUT');
          },
          async acquireAdvisoryLock(): Promise<void> {},
        },
        logger: throwingLogger,
      });
      await assert.rejects(
        () => loggerAmbiguous.useCase.execute(makeValidCommand()),
        (err: unknown) =>
          err instanceof Error && err.message === 'COMMIT_TIMEOUT',
      );
      assert.strictEqual(loggerAmbiguous.storedFiles.size, 1);

      // 4. R-02 + PO-4B.6-08: Successful replay across policy rotation even when BOTH cleanup & logger throw
      const validStoredResponse = {
        applicationId: randomUUID(),
        applicationNumber: 'APP-20260115-X9Y8Z', // historical format also accepted (R-03)
        candidateId: randomUUID(),
        status: 'SUBMITTED' as const,
        appliedAt: '2026-12-03T10:00:00.000Z',
      };
      const replayLoggerCrash = createSubmissionHarness({
        privacyPolicyProvider: { getActivePolicyVersion: () => '1.1' },
        idempotencyRepo: {
          ...createSubmissionHarness().deps.idempotencyRepo,
          async claimAtomic(params) {
            return {
              isNewClaim: false,
              record: {
                id: randomUUID(),
                scope: params.scope,
                idempotencyKey: params.idempotencyKey,
                requestHash: params.requestHash,
                status: 'COMPLETED',
                responseCode: 201,
                responseBody: validStoredResponse,
                expiresAt: new Date(Date.now() + 3600_000),
              },
            };
          },
        },
        fileStorage: {
          ...createSubmissionHarness().deps.fileStorage,
          deleteFile: async () => {
            throw new Error('CLEANUP_FAIL');
          },
        },
        logger: throwingLogger,
      });
      const replayResult = await replayLoggerCrash.useCase.execute(
        makeValidCommand({ privacyPolicyVersion: '1.0' }),
      );
      assert.strictEqual(replayResult.replayed, true);
      assert.deepStrictEqual(replayResult.response, validStoredResponse);

      // 5. R-03: Strict stored response validation rejects bad responseCode, bad UUID, bad appNumber, non-canonical ISO
      const invalidCases: Array<{ code: number | null; body: unknown }> = [
        { code: 200, body: validStoredResponse },
        { code: null, body: validStoredResponse },
        { code: 201, body: { ...validStoredResponse, applicationId: 'not-a-uuid' } },
        { code: 201, body: { ...validStoredResponse, candidateId: '12345' } },
        { code: 201, body: { ...validStoredResponse, applicationNumber: 'INVALID-123' } },
        { code: 201, body: { ...validStoredResponse, applicationNumber: 'mso-261203-aaaaa' } },
        { code: 201, body: { ...validStoredResponse, appliedAt: '2026-12-03 10:00:00' } },
        { code: 201, body: { ...validStoredResponse, appliedAt: '2026-12-03T10:00:00+07:00' } },
        { code: 201, body: { ...validStoredResponse, appliedAt: '2026-02-30T10:00:00.000Z' } },
        { code: 201, body: { ...validStoredResponse, extra: 'leak' } },
        { code: 201, body: null },
        { code: 201, body: [] },
      ];
      for (const bad of invalidCases) {
        const h = createSubmissionHarness({
          idempotencyRepo: {
            ...createSubmissionHarness().deps.idempotencyRepo,
            async claimAtomic(params) {
              return {
                isNewClaim: false,
                record: {
                  id: randomUUID(),
                  scope: params.scope,
                  idempotencyKey: params.idempotencyKey,
                  requestHash: params.requestHash,
                  status: 'COMPLETED',
                  responseCode: bad.code,
                  responseBody: bad.body,
                  expiresAt: new Date(Date.now() + 3600_000),
                },
              };
            },
          },
        });
        await assert.rejects(
          () => h.useCase.execute(makeValidCommand()),
          CorruptedIdempotencyResponseException,
        );
      }
    });
  });

  describe('C. ListCandidatesUseCase & GetCandidateDetailUseCase — Authorization, Scope & Projections', () => {
    const candidateId = randomUUID();
    const recruiterId = randomUUID();
    const hrId = randomUUID();
    const sampleProfile = new CandidateProfile({
      id: candidateId,
      name: 'Alice Candidate',
      email: EmailAddress.create('alice@example.com'),
      phone: '+62811112222',
      dateOfBirth: new Date('1995-05-15T00:00:00.000Z'),
      address: 'Jl. Merdeka 10, Purwokerto',
      linkedinUrl: 'https://linkedin.com/in/alice',
      portfolioUrl: 'https://alice.dev',
      summary: 'Staff Engineer',
      createdAt: new Date('2026-12-01T00:00:00.000Z'),
      updatedAt: new Date('2026-12-02T00:00:00.000Z'),
    });

    it('should enforce candidates.read permission, role/resource scopes, pagination bounds, and restricted summary projection in ListCandidatesUseCase', async () => {
      let lastParams: { skip: number; take: number; search?: string; assignedRecruiterId?: string } | null = null;
      const summaryRow: CandidateSummaryProjection = {
        id: candidateId,
        name: 'Alice Candidate',
        email: 'alice@example.com',
        applicationCount: 2,
        createdAt: new Date('2026-12-01T00:00:00.000Z'),
      };
      const repo = {
        findPaginatedSummaries: async (params: {
          skip: number;
          take: number;
          search?: string;
          assignedRecruiterId?: string;
        }) => {
          lastParams = params;
          return { items: [summaryRow], totalCount: 1 };
        },
      } as unknown as ICandidateRepository;

      const listUseCase = new ListCandidatesUseCase(repo);

      // Missing permission
      await assert.rejects(
        () =>
          listUseCase.execute({
            actor: makeActor({ activeRoles: ['hr-manager'], effectivePermissions: [] }),
          }),
        PermissionDeniedException,
      );

      // Super Admin without operational scope denied (no implicit bypass)
      await assert.rejects(
        () =>
          listUseCase.execute({
            actor: makeActor({
              activeRoles: ['super-admin'],
              effectivePermissions: ['candidates.read'],
            }),
          }),
        PermissionDeniedException,
      );

      // Interviewer denied (until Stage 4D assignment model)
      await assert.rejects(
        () =>
          listUseCase.execute({
            actor: makeActor({
              activeRoles: ['interviewer'],
              effectivePermissions: ['candidates.read'],
            }),
          }),
        PermissionDeniedException,
      );

      // HR Manager authorized with default pagination (page=1, limit=20) and unscoped
      const hrRes = await listUseCase.execute({
        actor: makeActor({
          userId: hrId,
          activeRoles: ['hr-manager'],
          effectivePermissions: ['candidates.read'],
        }),
        search: '  alice  ',
      });
      assert.deepStrictEqual(lastParams, {
        skip: 0,
        take: 20,
        search: 'alice',
        assignedRecruiterId: undefined,
      });
      assert.deepStrictEqual(Object.keys(hrRes.items[0]!).sort(), [
        'applicationCount',
        'createdAt',
        'email',
        'id',
        'name',
      ]);

      // Recruiter (including multi-role recruiter + interviewer) scoped to assignedRecruiterId
      await listUseCase.execute({
        actor: makeActor({
          userId: recruiterId,
          activeRoles: ['recruiter', 'interviewer'],
          effectivePermissions: ['candidates.read'],
        }),
        page: 2,
        limit: 100,
      });
      assert.deepStrictEqual(lastParams, {
        skip: 100,
        take: 100,
        search: undefined,
        assignedRecruiterId: recruiterId,
      });

      // Invalid pagination bounds rejected (R-04: including NaN, Infinity, unsafe int, string, INT4 offset overflow)
      for (const bad of [
        { page: 0, limit: 20 },
        { page: -1, limit: 20 },
        { page: 1.5, limit: 20 },
        { page: Number.NaN, limit: 20 },
        { page: Number.POSITIVE_INFINITY, limit: 20 },
        { page: Number.MAX_SAFE_INTEGER, limit: 10 },
        { page: 21_474_838, limit: 100 }, // (page-1)*100 > 2_147_483_647 INT4 overflow
        { page: '1' as unknown as number, limit: 20 },
        { page: 1, limit: 0 },
        { page: 1, limit: 101 },
      ]) {
        await assert.rejects(
          () =>
            listUseCase.execute({
              actor: makeActor({
                activeRoles: ['hr-manager'],
                effectivePermissions: ['candidates.read'],
              }),
              ...bad,
            }),
          InvalidCandidateQueryException,
        );
      }
    });

    it('should enforce candidates.read_pii permission, single-query scoped detail without existence oracle, and lossless detail projection in GetCandidateDetailUseCase (R-01)', async () => {
      const repo = {
        findScopedDetailById: async (
          id: string,
          params?: { readonly assignedRecruiterId?: string },
        ) => {
          if (id !== candidateId) return null;
          if (params?.assignedRecruiterId) {
            return params.assignedRecruiterId === recruiterId
              ? { profile: sampleProfile, applicationCount: 1 }
              : null;
          }
          return { profile: sampleProfile, applicationCount: 3 };
        },
      } as unknown as ICandidateRepository;

      const detailUseCase = new GetCandidateDetailUseCase(repo);

      // Missing permission
      await assert.rejects(
        () =>
          detailUseCase.execute({
            actor: makeActor({ activeRoles: ['hr-manager'], effectivePermissions: [] }),
            candidateId,
          }),
        PermissionDeniedException,
      );

      // Super Admin without scope denied (even with candidates.read_pii)
      await assert.rejects(
        () =>
          detailUseCase.execute({
            actor: makeActor({
              activeRoles: ['super-admin'],
              effectivePermissions: ['candidates.read_pii'],
            }),
            candidateId,
          }),
        PermissionDeniedException,
      );

      // Interviewer denied
      await assert.rejects(
        () =>
          detailUseCase.execute({
            actor: makeActor({
              activeRoles: ['interviewer'],
              effectivePermissions: ['candidates.read_pii'],
            }),
            candidateId,
          }),
        PermissionDeniedException,
      );

      // Unassigned recruiter denied (same error for existing and unknown candidate -> no existence oracle!)
      const otherRecruiter = makeActor({
        userId: randomUUID(),
        activeRoles: ['recruiter'],
        effectivePermissions: ['candidates.read_pii'],
      });
      await assert.rejects(
        () => detailUseCase.execute({ actor: otherRecruiter, candidateId }),
        PermissionDeniedException,
      );
      await assert.rejects(
        () =>
          detailUseCase.execute({
            actor: otherRecruiter,
            candidateId: randomUUID(),
          }),
        PermissionDeniedException,
      );

      // Assigned recruiter receives recruiter-scoped applicationCount (1, NOT 3!) and no storageKey
      const recDetail = await detailUseCase.execute({
        actor: makeActor({
          userId: recruiterId,
          activeRoles: ['recruiter'],
          effectivePermissions: ['candidates.read_pii'],
        }),
        candidateId,
      });
      assert.strictEqual(recDetail.id, candidateId);
      assert.strictEqual(recDetail.applicationCount, 1);
      assert.strictEqual(recDetail.phone, '+62811112222');
      assert.strictEqual(recDetail.dateOfBirth, '1995-05-15');
      assert.strictEqual(recDetail.address, 'Jl. Merdeka 10, Purwokerto');
      assert.strictEqual(recDetail.linkedinUrl, 'https://linkedin.com/in/alice');
      assert.strictEqual(recDetail.portfolioUrl, 'https://alice.dev');
      assert.strictEqual(recDetail.summary, 'Staff Engineer');
      assert.strictEqual('storageKey' in recDetail, false);

      // Centralized HR Manager (including multi-role hr-manager + recruiter) receives complete applicationCount (3)
      const hrDetail = await detailUseCase.execute({
        actor: makeActor({
          userId: hrId,
          activeRoles: ['hr-manager', 'recruiter'],
          effectivePermissions: ['candidates.read_pii'],
        }),
        candidateId,
      });
      assert.strictEqual(hrDetail.applicationCount, 3);

      // HR Manager unknown candidate -> EntityNotFoundException
      await assert.rejects(
        () =>
          detailUseCase.execute({
            actor: makeActor({
              userId: hrId,
              activeRoles: ['hr-manager'],
              effectivePermissions: ['candidates.read_pii'],
            }),
            candidateId: randomUUID(),
          }),
        EntityNotFoundException,
      );

      // Blank candidateId -> InvalidCandidateQueryException
      await assert.rejects(
        () =>
          detailUseCase.execute({
            actor: makeActor({
              userId: hrId,
              activeRoles: ['hr-manager'],
              effectivePermissions: ['candidates.read_pii'],
            }),
            candidateId: '   ',
          }),
        InvalidCandidateQueryException,
      );
    });
  });
});
