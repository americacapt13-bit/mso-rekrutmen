import { CandidateProfile } from '../../../modules/candidate/domain';
import {
  ITransactionContext,
  PaginatedResult,
  PaginationParams,
} from '../common';

export interface CandidateFilterParams extends PaginationParams {
  readonly search?: string;
  readonly assignedRecruiterId?: string;
}

/**
 * Restricted candidate summary projection for internal list views (`candidates.read`).
 * Includes candidate name and email (personal data permitted by the approved `candidates.read` contract),
 * while intentionally excluding sensitive PII and extended profile/document fields
 * (`phone`, `dateOfBirth`, `address`, `linkedinUrl`, `portfolioUrl`, and CV metadata)
 * that require `candidates.read_pii` and resource-scope authorization.
 */
export interface CandidateSummaryProjection {
  readonly id: string;
  readonly name: string;
  readonly email: string;
  readonly applicationCount: number;
  readonly createdAt: Date;
}

export interface CandidateScopedDetailProjection {
  readonly profile: CandidateProfile;
  readonly applicationCount: number;
}

export interface ICandidateRepository {
  findById(
    id: string,
    tx?: ITransactionContext,
  ): Promise<CandidateProfile | null>;
  findByEmail(
    normalizedEmail: string,
    tx?: ITransactionContext,
  ): Promise<CandidateProfile | null>;

  /**
   * Atomic find-or-create operation for candidate profiles during public application submission.
   * Matches by normalized email and MUST return the existing profile unchanged on conflict
   * without overwriting any existing profile fields.
   */
  findOrCreateByEmail(
    profile: CandidateProfile,
    tx: ITransactionContext,
  ): Promise<CandidateProfile>;

  updateEmail(
    candidateId: string,
    newNormalizedEmail: string,
    tx?: ITransactionContext,
  ): Promise<void>;
  save(profile: CandidateProfile, tx?: ITransactionContext): Promise<void>;
  findPaginated(
    params: CandidateFilterParams,
  ): Promise<PaginatedResult<CandidateProfile>>;

  /**
   * Paginated read projection with per-candidate application count for `candidates.read`.
   * Search filters MUST be restricted to allowed projection fields (name, email).
   */
  findPaginatedSummaries(
    params: CandidateFilterParams,
  ): Promise<PaginatedResult<CandidateSummaryProjection>>;

  /**
   * Counts total job applications submitted by a candidate.
   */
  countApplicationsByCandidateId(
    candidateId: string,
    tx?: ITransactionContext,
  ): Promise<number>;

  /**
   * Single-statement scoped detail projection evaluating candidate existence,
   * optional recruiter assignment scope, profile fields, and scoped applicationCount coherently.
   * Returns `null` when the candidate does not exist or is outside the specified recruiter scope.
   */
  findScopedDetailById(
    candidateId: string,
    params?: { readonly assignedRecruiterId?: string },
    tx?: ITransactionContext,
  ): Promise<CandidateScopedDetailProjection | null>;

  /**
   * Resource-scope check: returns true if the recruiter is assigned to at least one
   * job application belonging to the specified candidate.
   */
  isAssignedToRecruiter(
    candidateId: string,
    recruiterUserId: string,
    tx?: ITransactionContext,
  ): Promise<boolean>;

  /**
   * Resource-scope check: returns true if the interviewer is explicitly assigned to an
   * interview for the specified candidate. Until interview assignment schema is introduced
   * in Stage 4D, implementations MUST return false (never use scheduledById or feedback).
   */
  isAssignedToInterviewer(
    candidateId: string,
    interviewerUserId: string,
    tx?: ITransactionContext,
  ): Promise<boolean>;
}

export type DocumentScanStatus =
  | 'PENDING'
  | 'SCANNING'
  | 'CLEAN'
  | 'INFECTED'
  | 'FAILED';

export interface CandidateDocumentRecord {
  readonly id: string;
  readonly candidateId: string;
  readonly applicationId: string | null;
  readonly documentType: string;
  readonly originalFilename: string;
  readonly storageKey: string;
  readonly mimeType: string;
  readonly sizeBytes: bigint;
  readonly checksumSha256: string | null;
  readonly scanStatus: DocumentScanStatus;
  readonly leaseOwner: string | null;
  readonly leaseToken: string | null;
  readonly leaseExpiresAt: Date | null;
  readonly retryCount: number;
  readonly nextRetryAt: Date | null;
  readonly failureCode: string | null;
  readonly uploadedAt: Date;
}

export interface CreateCandidateDocumentInput {
  readonly candidateId: string;
  readonly applicationId: string | null;
  readonly documentType: string;
  readonly originalFilename: string;
  readonly storageKey: string;
  readonly mimeType: string;
  readonly sizeBytes: bigint;
  readonly checksumSha256: string | null;
  readonly scanStatus: DocumentScanStatus;
}

export interface ClaimScanJobsParams {
  readonly workerId: string;
  readonly leaseToken: string;
  readonly leaseDurationSeconds: number;
  readonly batchSize: number;
}

export interface UpdateScanResultParams {
  readonly id: string;
  readonly claimedToken: string;
  readonly scanStatus: 'CLEAN' | 'INFECTED' | 'PENDING' | 'FAILED';
  readonly newStorageKey?: string;
  readonly checksumSha256?: string;
  readonly failureCode?: string;
  readonly retryCount?: number;
  readonly nextRetryAt?: Date | null;
}

/**
 * Narrowly scoped document port for public application submission and read/reconciliation
 * workflows. Isolates submission/API callers from background scanner leasing operations (Stage 4F).
 */
export interface ICandidateDocumentSubmissionRepository {
  create(
    doc: CreateCandidateDocumentInput,
    tx?: ITransactionContext,
  ): Promise<string>;
  findById(
    id: string,
    tx?: ITransactionContext,
  ): Promise<CandidateDocumentRecord | null>;
  findByApplicationId(
    applicationId: string,
    tx?: ITransactionContext,
  ): Promise<CandidateDocumentRecord[]>;
  existsByStorageKey(
    storageKey: string,
    tx?: ITransactionContext,
  ): Promise<boolean>;
}

export interface ICandidateDocumentRepository
  extends ICandidateDocumentSubmissionRepository {
  /**
   * Claims pending document scan jobs for Background Worker using PostgreSQL FOR UPDATE SKIP LOCKED.
   */
  claimPendingScanJobs(
    params: ClaimScanJobsParams,
    tx: ITransactionContext,
  ): Promise<CandidateDocumentRecord[]>;

  /**
   * Persists scan result with fencing token validation (WHERE id = :id AND lease_token = :claimedToken).
   * If antivirus fails or is unavailable, status transitions to 'PENDING' (with retry backoff)
   * or 'FAILED' (after max retries), never 'CLEAN'.
   */
  updateScanResult(
    params: UpdateScanResultParams,
    tx?: ITransactionContext,
  ): Promise<boolean>;

  /**
   * Resets a FAILED document back to PENDING for manual administrative requeue.
   */
  requeueFailedScan(id: string, tx?: ITransactionContext): Promise<void>;
}
