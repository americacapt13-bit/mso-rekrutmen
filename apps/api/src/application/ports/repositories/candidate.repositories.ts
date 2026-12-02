import { CandidateProfile } from '../../../modules/candidate/domain';
import {
  ITransactionContext,
  PaginatedResult,
  PaginationParams,
} from '../common';

export interface CandidateFilterParams extends PaginationParams {
  readonly search?: string;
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

export interface ICandidateDocumentRepository {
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
  ): Promise<CandidateDocumentRecord[]>;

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
