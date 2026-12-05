import {
  DEFAULT_IDEMPOTENCY_RETENTION_HOURS,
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
  IUnitOfWork,
  IdempotencyLockTimeoutException,
  IdempotencyPayloadConflictException,
} from '../../../../application/ports';
import { CandidateIdentity, CandidateProfile } from '../../../candidate/domain';
import { VacancySlug } from '../../../vacancy/domain';
import {
  ApplicationNumber,
  ApplicationReapplicationPolicy,
  ExistingApplicationSummary,
  JobApplication,
} from '../../domain';
import {
  ApplicationNumberGenerationExhaustedException,
  CorruptedIdempotencyResponseException,
  InactivePrivacyPolicyException,
  InvalidPublicApplicationInputException,
  PublicApplicationResponseDto,
  SubmitPublicApplicationCommand,
  SubmitPublicApplicationResult,
} from '../dtos/submit-public-application.dtos';
import {
  IPrivacyPolicyProvider,
  IPublicApplicationLockKeyDeriver,
  IResumeFileValidator,
  SanitizedDiagnosticsLogger,
} from '../ports/public-application.ports';

export const PUBLIC_APPLICATION_IDEMPOTENCY_SCOPE = 'public_application_submit';
export const MAX_APPLICATION_NUMBER_ATTEMPTS = 5;
export const MAX_PUBLIC_RESUME_SIZE_BYTES = 5 * 1024 * 1024; // 5,242,880 bytes (PO-4B.5-01)
export const APPLICATION_CONFIRMATION_EMAIL_TEMPLATE =
  'application_confirmation';

const MAX_IDEMPOTENCY_KEY_LENGTH = 128;
const MAX_COVER_LETTER_LENGTH = 10_000;
const MAX_PRIVACY_POLICY_VERSION_LENGTH = 20;

const CANONICAL_UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CANONICAL_UTC_ISO_REGEX =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

const ALLOWED_RESPONSE_KEYS = new Set([
  'applicationId',
  'applicationNumber',
  'candidateId',
  'status',
  'appliedAt',
]);

function hasControlCharacters(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) {
      return true;
    }
  }
  return false;
}

function validateIdempotencyKey(rawKey: unknown): string {
  if (typeof rawKey !== 'string') {
    throw new InvalidPublicApplicationInputException(
      'Idempotency key is required and must be a string.',
    );
  }
  if (
    rawKey.length === 0 ||
    rawKey.length > MAX_IDEMPOTENCY_KEY_LENGTH ||
    hasControlCharacters(rawKey)
  ) {
    throw new InvalidPublicApplicationInputException(
      `Idempotency key must be between 1 and ${MAX_IDEMPOTENCY_KEY_LENGTH} characters without control characters.`,
    );
  }
  return rawKey;
}

function normalizeAndValidateCoverLetter(raw: unknown): string | null {
  if (raw === undefined || raw === null) {
    return null;
  }
  if (typeof raw !== 'string') {
    throw new InvalidPublicApplicationInputException(
      'Cover letter must be a string when provided.',
    );
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return null;
  }
  if (trimmed.length > MAX_COVER_LETTER_LENGTH) {
    throw new InvalidPublicApplicationInputException(
      `Cover letter cannot exceed ${MAX_COVER_LETTER_LENGTH} characters.`,
    );
  }
  return trimmed;
}

function parseStoredPublicApplicationResponse(
  rawBody: unknown,
  responseCode: number | null,
): PublicApplicationResponseDto {
  if (responseCode !== 201) {
    throw new CorruptedIdempotencyResponseException();
  }
  if (!rawBody || typeof rawBody !== 'object' || Array.isArray(rawBody)) {
    throw new CorruptedIdempotencyResponseException();
  }
  const obj = rawBody as Record<string, unknown>;
  const keys = Object.keys(obj);
  if (
    keys.length !== ALLOWED_RESPONSE_KEYS.size ||
    keys.some((k) => !ALLOWED_RESPONSE_KEYS.has(k))
  ) {
    throw new CorruptedIdempotencyResponseException();
  }

  const { applicationId, applicationNumber, candidateId, status, appliedAt } =
    obj;
  if (
    typeof applicationId !== 'string' ||
    !CANONICAL_UUID_REGEX.test(applicationId) ||
    typeof candidateId !== 'string' ||
    !CANONICAL_UUID_REGEX.test(candidateId) ||
    typeof applicationNumber !== 'string' ||
    status !== 'SUBMITTED' ||
    typeof appliedAt !== 'string' ||
    !CANONICAL_UTC_ISO_REGEX.test(appliedAt)
  ) {
    throw new CorruptedIdempotencyResponseException();
  }

  // Validate applicationNumber strictly via domain VO (preserves canonical MSO and historical APP formats)
  try {
    const parsedAppNum = ApplicationNumber.create(applicationNumber);
    if (parsedAppNum.getValue() !== applicationNumber) {
      throw new CorruptedIdempotencyResponseException();
    }
  } catch {
    throw new CorruptedIdempotencyResponseException();
  }

  // Verify calendar validity and exact canonical UTC ISO-8601 round-trip
  const parsedDate = new Date(appliedAt);
  if (
    Number.isNaN(parsedDate.getTime()) ||
    parsedDate.toISOString() !== appliedAt
  ) {
    throw new CorruptedIdempotencyResponseException();
  }

  return {
    applicationId,
    applicationNumber,
    candidateId,
    status: 'SUBMITTED',
    appliedAt,
  };
}

export interface SubmitPublicApplicationDeps {
  readonly unitOfWork: IUnitOfWork;
  readonly vacancyRepo: IJobVacancyRepository;
  readonly candidateRepo: ICandidateRepository;
  readonly applicationRepo: IJobApplicationRepository;
  readonly documentRepo: ICandidateDocumentSubmissionRepository;
  readonly historyRepo: IApplicationStageHistoryRepository;
  readonly idempotencyRepo: IIdempotencyRepository;
  readonly auditRepo: IBusinessAuditLogRepository;
  readonly emailOutbox: IEmailOutboxEnqueuer;
  readonly fileStorage: IFileStoragePort;
  readonly resumeValidator: IResumeFileValidator;
  readonly fingerprintService: IRequestFingerprintService;
  readonly applicationNumberGenerator: IApplicationNumberGenerator;
  readonly idGenerator: IIdGenerator;
  readonly clock: IClockPort;
  readonly privacyPolicyProvider: IPrivacyPolicyProvider;
  readonly lockKeyDeriver: IPublicApplicationLockKeyDeriver;
  readonly logger?: SanitizedDiagnosticsLogger;
}

type TransactionOutcome =
  | { readonly kind: 'CREATED'; readonly response: PublicApplicationResponseDto }
  | { readonly kind: 'REPLAY'; readonly response: PublicApplicationResponseDto };

/**
 * Orchestrates atomic public job application submission:
 * 1. Runtime input, domain identity, fail-closed active privacy policy, and async resume validation.
 * 2. Vacancy slug lookup (without prematurely filtering closed/expired vacancies before replay) + RFC 8785 fingerprint.
 * 3. Private quarantine file persistence outside the DB transaction.
 * 4. Atomic UnitOfWork with deterministic lock order (idempotency claim -> advisory lock -> vacancy FOR SHARE),
 *    fresh post-lock server clock, atomic candidate find-or-create, reapplication policy, CSPRNG MSO application number
 *    (up to 5 whole-UnitOfWork retries on confirmed DUPLICATE_APPLICATION_NUMBER rollback), PENDING document metadata,
 *    null-actor initial history, APPLICATION_SUBMITTED audit, email outbox enqueue, and same-tx idempotency finalization.
 * 5. Outcome-aware filesystem compensation (retains on commit/ambiguous commit; deletes owned file on replay/confirmed rollback).
 */
export class SubmitPublicApplicationUseCase {
  constructor(private readonly deps: SubmitPublicApplicationDeps) {}

  public async execute(
    command: SubmitPublicApplicationCommand,
  ): Promise<SubmitPublicApplicationResult> {
    if (!command || typeof command !== 'object') {
      throw new InvalidPublicApplicationInputException(
        'Public application command is required.',
      );
    }

    // 1. Validate runtime inputs, domain identity, and fail-closed privacy policy
    const idempotencyKey = validateIdempotencyKey(command.idempotencyKey);
    const vacancySlug = VacancySlug.create(command.vacancySlug);
    const identity = CandidateIdentity.create({
      name: command.candidateName,
      email: command.candidateEmail,
      phone: command.candidatePhone,
    });
    const coverLetter = normalizeAndValidateCoverLetter(command.coverLetter);

    if (typeof command.privacyConsent !== 'boolean') {
      throw new InvalidPublicApplicationInputException(
        'Privacy consent must be an explicit boolean value.',
      );
    }
    if (command.privacyConsent !== true) {
      throw new InvalidPublicApplicationInputException(
        'Explicit privacy consent is required to submit an application.',
      );
    }

    if (
      typeof command.privacyPolicyVersion !== 'string' ||
      command.privacyPolicyVersion.trim().length === 0 ||
      command.privacyPolicyVersion.trim().length >
        MAX_PRIVACY_POLICY_VERSION_LENGTH
    ) {
      throw new InvalidPublicApplicationInputException(
        'Privacy policy version is required and must be a valid version string.',
      );
    }
    const privacyPolicyVersion = command.privacyPolicyVersion.trim();

    // Fail closed when active privacy policy configuration is missing or unavailable.
    // Equality against the active version is enforced ONLY on new/reclaimed claims inside the transaction
    // so identical completed replays succeed across policy version rotations (Decision PO-4B.6-08).
    const configuredActivePolicy =
      this.deps.privacyPolicyProvider.getActivePolicyVersion();
    if (
      configuredActivePolicy === null ||
      configuredActivePolicy.trim().length === 0
    ) {
      throw new InactivePrivacyPolicyException();
    }

    if (
      !command.resume ||
      typeof command.resume !== 'object' ||
      !(command.resume.content instanceof Uint8Array)
    ) {
      throw new InvalidPublicApplicationInputException(
        'A resume file is required for public application submission.',
      );
    }

    // R-04: Enforce size bounds BEFORE allocating an owned byte snapshot
    if (command.resume.content.byteLength === 0) {
      throw new InvalidPublicApplicationInputException(
        'Resume file cannot be empty.',
      );
    }
    if (command.resume.content.byteLength > MAX_PUBLIC_RESUME_SIZE_BYTES) {
      throw new InvalidPublicApplicationInputException(
        `Resume file exceeds maximum allowed size of ${MAX_PUBLIC_RESUME_SIZE_BYTES} bytes.`,
      );
    }

    // Snapshot bytes so external caller mutation cannot alter bytes between validation, fingerprinting, and storage
    const trustedBytes = Uint8Array.from(command.resume.content);

    // 2. Async resume validation BEFORE any filesystem persistence
    const validatedResume = await this.deps.resumeValidator.validate({
      content: trustedBytes,
      originalFilename: command.resume.originalFilename,
      declaredMimeType: command.resume.declaredMimeType,
    });

    // 3. Resolve vacancy slug to stable vacancy ID (without filtering CLOSED/expired before replay check)
    const resolvedVacancy = await this.deps.vacancyRepo.findBySlug(
      vacancySlug.getValue(),
    );
    if (!resolvedVacancy) {
      throw new EntityNotFoundException('JobVacancy', vacancySlug.getValue());
    }

    // 4. Derive advisory lock keys & compute canonical RFC 8785 + SHA-256 fingerprint BEFORE persisting files (R-02)
    const lockKeys = this.deps.lockKeyDeriver.derive(
      identity.email.getValue(),
      resolvedVacancy.id,
    );

    const canonicalPayload: Record<string, unknown> = {
      vacancyId: resolvedVacancy.id.trim().toLowerCase(),
      candidateName: identity.name,
      candidateEmail: identity.email.getValue(),
      candidatePhone: identity.phone,
      coverLetter,
      privacyConsent: true,
      privacyPolicyVersion,
    };
    const requestHash = await this.deps.fingerprintService.computeFingerprint(
      canonicalPayload,
      [
        {
          fieldName: 'resume',
          originalFilename: validatedResume.sanitizedFilename,
          mimeType: validatedResume.mimeType,
          sizeBytes: validatedResume.sizeBytes,
          content: trustedBytes,
        },
      ],
    );

    // 5. Persist validated resume to private quarantine storage outside DB transaction
    const storedFile = await this.deps.fileStorage.saveToQuarantine({
      content: trustedBytes,
      extension: validatedResume.extension,
    });
    if (
      storedFile.sha256 !== validatedResume.sha256 ||
      storedFile.sizeBytes !== validatedResume.sizeBytes
    ) {
      await this.bestEffortCleanupOwnedFile(storedFile.storageKey);
      throw new InvalidPublicApplicationInputException(
        'Stored resume checksum or size did not match validated bytes.',
      );
    }

    // 6. Execute atomic UnitOfWork (up to 5 attempts on confirmed DUPLICATE_APPLICATION_NUMBER rollback)
    for (let attempt = 1; attempt <= MAX_APPLICATION_NUMBER_ATTEMPTS; attempt += 1) {
      let reachedEndOfWork = false;
      try {
        const outcome = await this.deps.unitOfWork.execute<TransactionOutcome>(
          async (tx) => {
            // 6.1 Atomic idempotency claim (5s lock timeout + expiry reclaim inside repo)
            const claim = await this.deps.idempotencyRepo.claimAtomic(
              {
                scope: PUBLIC_APPLICATION_IDEMPOTENCY_SCOPE,
                idempotencyKey,
                requestHash,
                retentionHours: DEFAULT_IDEMPOTENCY_RETENTION_HOURS,
              },
              tx,
            );

            if (!claim.isNewClaim) {
              if (claim.record.requestHash !== requestHash) {
                throw new IdempotencyPayloadConflictException();
              }
              if (claim.record.status === 'COMPLETED') {
                const replayResponse = parseStoredPublicApplicationResponse(
                  claim.record.responseBody,
                  claim.record.responseCode,
                );
                reachedEndOfWork = true;
                return { kind: 'REPLAY', response: replayResponse };
              }
              throw new IdempotencyLockTimeoutException();
            }

            // 6.1b Active privacy policy check for genuinely new/reclaimed claims (PO-4B.6-08)
            const currentActivePolicy =
              this.deps.privacyPolicyProvider.getActivePolicyVersion();
            if (
              currentActivePolicy === null ||
              currentActivePolicy.trim().length === 0 ||
              privacyPolicyVersion !== currentActivePolicy.trim()
            ) {
              throw new InactivePrivacyPolicyException();
            }

            // 6.2 Deterministic advisory lock for (normalizedEmail, vacancyId)
            await this.deps.unitOfWork.acquireAdvisoryLock(
              lockKeys.key1,
              lockKeys.key2,
              tx,
            );

            // 6.3 Lock vacancy row FOR SHARE
            const lockedVacancy = await this.deps.vacancyRepo.findByIdForShare(
              resolvedVacancy.id,
              tx,
            );
            if (!lockedVacancy) {
              throw new EntityNotFoundException(
                'JobVacancy',
                resolvedVacancy.id,
              );
            }

            // 6.4 Read fresh server clock AFTER acquiring vacancy lock and validate eligibility
            const now = this.deps.clock.now();
            lockedVacancy.assertOpenForApplication(now);

            // 6.5 Atomic candidate find-or-create (never overwrites existing profile)
            const candidateDraft = CandidateProfile.createFromIdentity(
              this.deps.idGenerator.generateUuid(),
              identity,
              null,
              now,
            );
            const candidate = await this.deps.candidateRepo.findOrCreateByEmail(
              candidateDraft,
              tx,
            );

            // 6.6 Reapplication policy enforcement (active + deterministic latest)
            const [activeApp, latestApp] = await Promise.all([
              this.deps.applicationRepo.findActiveByCandidateAndVacancy(
                candidate.id,
                lockedVacancy.id,
                tx,
              ),
              this.deps.applicationRepo.findLatestByCandidateAndVacancy(
                candidate.id,
                lockedVacancy.id,
                tx,
              ),
            ]);
            const existingSummaries: ExistingApplicationSummary[] = [];
            if (activeApp) {
              existingSummaries.push({
                id: activeApp.id,
                candidateId: activeApp.candidateId,
                vacancyId: activeApp.vacancyId,
                status: activeApp.status,
                appliedAt: activeApp.appliedAt,
                createdAt: activeApp.createdAt,
              });
            }
            if (latestApp && latestApp.id !== activeApp?.id) {
              existingSummaries.push({
                id: latestApp.id,
                candidateId: latestApp.candidateId,
                vacancyId: latestApp.vacancyId,
                status: latestApp.status,
                appliedAt: latestApp.appliedAt,
                createdAt: latestApp.createdAt,
              });
            }
            ApplicationReapplicationPolicy.assertCanReapply(
              candidate.id,
              lockedVacancy.id,
              existingSummaries,
            );

            // 6.7 Generate canonical MSO-YYMMDD-XXXXX (WIB) application number & persist aggregate
            const applicationNumber =
              this.deps.applicationNumberGenerator.generate(now);
            const applicationId = this.deps.idGenerator.generateUuid();
            const initialHistoryId = this.deps.idGenerator.generateUuid();

            const application = JobApplication.createPublicSubmission({
              id: applicationId,
              applicationNumber,
              candidateId: candidate.id,
              vacancyId: lockedVacancy.id,
              initialHistoryId,
              candidateNameSnapshot: identity.name,
              candidatePhoneSnapshot: identity.phone,
              coverLetter,
              privacyConsentAt: now,
              privacyPolicyVersion,
              submittedAt: now,
            });

            await this.deps.applicationRepo.save(application, tx);

            // 6.8 Persist PENDING resume document metadata (relative storage key only)
            await this.deps.documentRepo.create(
              {
                candidateId: candidate.id,
                applicationId: application.id,
                documentType: 'CV',
                originalFilename: validatedResume.sanitizedFilename,
                storageKey: storedFile.storageKey,
                mimeType: validatedResume.mimeType,
                sizeBytes: BigInt(storedFile.sizeBytes),
                checksumSha256: storedFile.sha256,
                scanStatus: 'PENDING',
              },
              tx,
            );

            // 6.9 Append initial SUBMITTED stage history (actorId = null)
            const initialHistory = application.stageHistories[0];
            if (!initialHistory) {
              throw new InvalidPublicApplicationInputException(
                'Initial application stage history was not created.',
              );
            }
            await this.deps.historyRepo.append(initialHistory, tx);

            // 6.10 Append minimal non-PII APPLICATION_SUBMITTED business audit event
            await this.deps.auditRepo.append(
              {
                actorId: null,
                action: 'APPLICATION_SUBMITTED',
                resourceType: 'JobApplication',
                resourceId: application.id,
                payloadBefore: null,
                payloadAfter: {
                  applicationId: application.id,
                  applicationNumber: application.applicationNumber.getValue(),
                  candidateId: candidate.id,
                  vacancyId: lockedVacancy.id,
                  status: application.status,
                  privacyPolicyVersion,
                  documentScanStatus: 'PENDING',
                },
                ipAddress: command.ipAddress ?? null,
                userAgent: command.userAgent ?? null,
              },
              tx,
            );

            // 6.11 Enqueue confirmation email outbox event (same tx, minimal payload)
            await this.deps.emailOutbox.enqueue(
              {
                recipient: identity.email.getValue(),
                subject: `Application Received — ${application.applicationNumber.getValue()}`,
                template: APPLICATION_CONFIRMATION_EMAIL_TEMPLATE,
                payload: {
                  applicationId: application.id,
                  applicationNumber: application.applicationNumber.getValue(),
                  vacancyId: lockedVacancy.id,
                  appliedAt: application.appliedAt.toISOString(),
                },
              },
              tx,
            );

            // 6.12 Finalize newly acquired idempotency claim inside same tx
            const response: PublicApplicationResponseDto = {
              applicationId: application.id,
              applicationNumber: application.applicationNumber.getValue(),
              candidateId: candidate.id,
              status: 'SUBMITTED',
              appliedAt: application.appliedAt.toISOString(),
            };
            await this.deps.idempotencyRepo.finalize(
              {
                id: claim.record.id,
                responseCode: 201,
                responseBody: response,
              },
              tx,
            );

            reachedEndOfWork = true;
            return { kind: 'CREATED', response };
          },
        );

        if (outcome.kind === 'REPLAY') {
          // Delete ONLY the newly persisted retry file; original committed file stays untouched
          await this.bestEffortCleanupOwnedFile(storedFile.storageKey);
          return { response: outcome.response, replayed: true };
        }

        // Committed new submission: retain quarantine file
        return { response: outcome.response, replayed: false };
      } catch (error) {
        if (reachedEndOfWork) {
          // Ambiguous commit outcome: callback completed and failure happened during COMMIT/transport.
          // Fail safe: preserve quarantine file until reconciliation confirms DB state; do NOT retry.
          this.safeWarn(
            `Ambiguous commit outcome for quarantine key "${storedFile.storageKey}"; preserving file for manual/reaper reconciliation.`,
          );
          throw error;
        }

        // Confirmed rollback (failure occurred inside callback before COMMIT)
        const isAppNumberCollision =
          error instanceof DuplicateResourceException &&
          error.code === 'DUPLICATE_APPLICATION_NUMBER';

        if (isAppNumberCollision) {
          if (attempt < MAX_APPLICATION_NUMBER_ATTEMPTS) {
            // Retain owned quarantine file across internal collision retries
            continue;
          }
          await this.bestEffortCleanupOwnedFile(storedFile.storageKey);
          throw new ApplicationNumberGenerationExhaustedException();
        }

        await this.bestEffortCleanupOwnedFile(storedFile.storageKey);
        throw error;
      }
    }

    await this.bestEffortCleanupOwnedFile(storedFile.storageKey);
    throw new ApplicationNumberGenerationExhaustedException();
  }

  private async bestEffortCleanupOwnedFile(storageKey: string): Promise<void> {
    try {
      await this.deps.fileStorage.deleteFile(storageKey);
    } catch {
      this.safeWarn(
        `Failed to clean up owned quarantine key "${storageKey}"; manual/reaper recovery required.`,
      );
    }
  }

  private safeWarn(message: string): void {
    try {
      this.deps.logger?.warn(message);
    } catch {
      // Diagnostic logging must never mask primary outcomes or trigger repeated compensation (R-02)
    }
  }
}
