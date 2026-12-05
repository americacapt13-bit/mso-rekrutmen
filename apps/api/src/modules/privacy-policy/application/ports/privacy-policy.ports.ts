import {
  ITransactionContext,
  PaginatedResult,
} from '../../../../application/ports';
import {
  PrivacyPolicy,
  PrivacyPolicyContentFormat,
  PrivacyPolicyStatus,
  PrivacyPolicyVersion,
} from '../../domain';
import { PrivacyPolicyConsentSummary } from '../dtos/privacy-policy.dtos';

/**
 * Reserved PostgreSQL 64-bit (`bigint`, `pg_locks.objsubid = 1`) advisory lock key
 * for the Privacy Policy stream (`PO-4B.6A-08`, `TD-04`).
 * Mathematically disjoint from the existing candidate/vacancy 2-`int4` (`objsubid = 2`) key space.
 */
export const PRIVACY_POLICY_STREAM_LOCK_KEY = 4_061_000_001n;

export interface ListPrivacyPoliciesFilter {
  readonly status?: PrivacyPolicyStatus;
  readonly skip: number;
  readonly take: number;
}

export interface ListPrivacyPolicyConsentsFilter {
  readonly policyId: string;
  readonly skip: number;
  readonly take: number;
}

export interface PrivacyPolicySummaryRecord {
  readonly id: string;
  readonly version: PrivacyPolicyVersion;
  readonly title: string;
  readonly contentFormat: PrivacyPolicyContentFormat;
  readonly status: PrivacyPolicyStatus;
  readonly revision: number;
  readonly createdById: string;
  readonly updatedById: string | null;
  readonly publishedById: string | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
  readonly publishedAt: Date | null;
  readonly archivedAt: Date | null;
}

/**
 * Application-layer persistence port for Privacy Policy Management.
 * Implemented in Infrastructure (`Stage 4B.6A.4`) by `PrismaPrivacyPolicyRepository`.
 * Mutation and row-locking methods strictly require an active `ITransactionContext`.
 */
export interface IPrivacyPolicyRepository {
  findById(id: string, tx?: ITransactionContext): Promise<PrivacyPolicy | null>;

  findByIdForUpdate(
    id: string,
    tx: ITransactionContext,
  ): Promise<PrivacyPolicy | null>;

  findByVersion(
    version: string,
    tx?: ITransactionContext,
  ): Promise<PrivacyPolicy | null>;

  findActive(tx?: ITransactionContext): Promise<PrivacyPolicy | null>;

  findPaginated(
    params: ListPrivacyPoliciesFilter,
  ): Promise<PaginatedResult<PrivacyPolicySummaryRecord>>;

  /**
   * Returns the highest numeric `(major, minor)` version across ALL existing rows
   * (`DRAFT`, `ACTIVE`, `ARCHIVED`) for advisory next-version suggestion (`TD-05`).
   */
  findHighestVersion(
    tx?: ITransactionContext,
  ): Promise<PrivacyPolicyVersion | null>;

  createDraft(policy: PrivacyPolicy, tx: ITransactionContext): Promise<void>;

  updateDraft(
    policy: PrivacyPolicy,
    expectedRevision: number,
    tx: ITransactionContext,
  ): Promise<void>;

  deleteDraft(
    id: string,
    expectedRevision: number,
    tx: ITransactionContext,
  ): Promise<void>;

  archiveActive(
    activeId: string,
    archivedAt: Date,
    tx: ITransactionContext,
  ): Promise<void>;

  activateDraft(
    draft: PrivacyPolicy,
    expectedRevision: number,
    tx: ITransactionContext,
  ): Promise<void>;

  findConsentSummaries(
    params: ListPrivacyPolicyConsentsFilter,
    tx?: ITransactionContext,
  ): Promise<PaginatedResult<PrivacyPolicyConsentSummary>>;
}

export interface ValidatedPrivacyPolicyContent {
  readonly canonicalContent: string;
  readonly contentFormat: PrivacyPolicyContentFormat;
  /**
   * Lowercase 64-char hex SHA-256 of the normalized UTF-8 Markdown body bytes only.
   * Integrity digest only — not a digital signature or standalone legal non-repudiation.
   */
  readonly contentSha256: string;
  readonly utf8ByteLength: number;
}

/**
 * Application-layer contract for Restricted Markdown validation and trusted content hashing (`R03`).
 * - Draft create/update MUST compute `contentSha256` exclusively via `validateAndHash()`
 *   (arbitrary caller-supplied digests are never trusted).
 * - Publication MUST call `verifyDigest()` against the stored canonical content before activating
 *   and reject mismatches fail-closed without silently rewriting the digest.
 * - Implemented in Infrastructure (`Stage 4B.6A.5`) after separate exact-version approval of `marked` (`OD-04`).
 */
export interface IPrivacyPolicyContentValidator {
  validateAndHash(rawContent: string): ValidatedPrivacyPolicyContent;
  verifyDigest(canonicalContent: string, expectedSha256: string): boolean;
}
