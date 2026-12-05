import {
  Prisma,
  PrivacyPolicy as PrismaPrivacyPolicyRow,
} from '@prisma/client';
import { DuplicateResourceException } from '../../application/ports';
import {
  InvalidPrivacyPolicyInputException,
  InvalidPrivacyPolicyRevisionException,
  InvalidPrivacyPolicyTimestampException,
  InvalidPrivacyPolicyTransitionException,
  PrivacyPolicy,
  PrivacyPolicyContentFormat,
  PrivacyPolicyStatus,
  PrivacyPolicyVersion,
  PublishedPolicyImmutableException,
  isValidPrivacyPolicyContentFormat,
  isValidPrivacyPolicyStatus,
} from '../../modules/privacy-policy/domain';
import {
  PrivacyPolicyConsentSummary,
  PrivacyPolicySummaryRecord,
  StaleActivePrivacyPolicyException,
} from '../../modules/privacy-policy/application';
import { mapPrismaDatabaseError } from '../database';

export interface RawPrivacyPolicyRow {
  readonly id: string;
  readonly version: string;
  readonly title: string;
  readonly content: string;
  readonly contentFormat: string;
  readonly contentSha256: string;
  readonly status: string;
  readonly changeNotes: string | null;
  readonly revision: number;
  readonly createdById: string;
  readonly updatedById: string | null;
  readonly publishedById: string | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
  readonly publishedAt: Date | null;
  readonly archivedAt: Date | null;
}

export interface PrivacyPolicySummarySelectRow {
  readonly id: string;
  readonly version: string;
  readonly title: string;
  readonly contentFormat: string;
  readonly status: string;
  readonly revision: number;
  readonly createdById: string;
  readonly updatedById: string | null;
  readonly publishedById: string | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
  readonly publishedAt: Date | null;
  readonly archivedAt: Date | null;
}

export interface ConsentSummarySelectRow {
  readonly id: string;
  readonly applicationNumber: string;
  readonly privacyConsentAt: Date;
  readonly privacyPolicyVersion: string;
}

/**
 * Lossless persistence-to-domain rehydration.
 * Preserves stored version, content, digest, revision, actors, and timestamps verbatim;
 * fails closed if persisted rows violate domain invariants.
 * Note: PostgreSQL `timestamptz(6)` stores microsecond precision while JS `Date` has millisecond precision.
 */
export function toPrivacyPolicyDomain(
  row: PrismaPrivacyPolicyRow | RawPrivacyPolicyRow,
): PrivacyPolicy {
  return PrivacyPolicy.rehydrate({
    id: row.id,
    version: row.version,
    title: row.title,
    content: row.content,
    contentFormat: row.contentFormat,
    contentSha256: row.contentSha256,
    status: row.status,
    changeNotes: row.changeNotes,
    revision: row.revision,
    createdById: row.createdById,
    updatedById: row.updatedById,
    publishedById: row.publishedById,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    publishedAt: row.publishedAt,
    archivedAt: row.archivedAt,
  });
}

export function toPrivacyPolicySummaryRecord(
  row: PrivacyPolicySummarySelectRow,
): PrivacyPolicySummaryRecord {
  if (!isValidPrivacyPolicyContentFormat(row.contentFormat)) {
    throw new InvalidPrivacyPolicyInputException(
      `Persisted privacy policy contentFormat "${String(row.contentFormat)}" is invalid.`,
    );
  }
  if (!isValidPrivacyPolicyStatus(row.status)) {
    throw new InvalidPrivacyPolicyTransitionException(
      `Persisted privacy policy status "${String(row.status)}" is invalid.`,
    );
  }
  return {
    id: row.id,
    version: PrivacyPolicyVersion.create(row.version),
    title: row.title,
    contentFormat: row.contentFormat as PrivacyPolicyContentFormat,
    status: row.status as PrivacyPolicyStatus,
    revision: row.revision,
    createdById: row.createdById,
    updatedById: row.updatedById,
    publishedById: row.publishedById,
    createdAt: new Date(row.createdAt.getTime()),
    updatedAt: new Date(row.updatedAt.getTime()),
    publishedAt: row.publishedAt ? new Date(row.publishedAt.getTime()) : null,
    archivedAt: row.archivedAt ? new Date(row.archivedAt.getTime()) : null,
  };
}

export function toPrivacyPolicyConsentSummary(
  row: ConsentSummarySelectRow,
): PrivacyPolicyConsentSummary {
  return {
    applicationId: row.id,
    applicationNumber: row.applicationNumber,
    privacyConsentAt: new Date(row.privacyConsentAt.getTime()),
    privacyPolicyVersion: row.privacyPolicyVersion,
  };
}

export function toCreateDraftPersistenceData(
  policy: PrivacyPolicy,
): Prisma.PrivacyPolicyUncheckedCreateInput {
  if (policy.status !== PrivacyPolicyStatus.DRAFT) {
    throw new InvalidPrivacyPolicyTransitionException(
      'createDraft requires a PrivacyPolicy aggregate in DRAFT status.',
    );
  }
  if (policy.revision !== 1) {
    throw new InvalidPrivacyPolicyRevisionException(
      'createDraft requires an initial revision of 1.',
    );
  }
  if (policy.updatedById !== null) {
    throw new InvalidPrivacyPolicyInputException(
      'createDraft requires updatedById to be null.',
    );
  }
  if (policy.publishedById !== null || policy.publishedAt !== null || policy.archivedAt !== null) {
    throw new InvalidPrivacyPolicyTransitionException(
      'createDraft requires null publication and archival metadata.',
    );
  }
  const createdAt = policy.createdAt;
  const updatedAt = policy.updatedAt;
  if (createdAt.getTime() !== updatedAt.getTime()) {
    throw new InvalidPrivacyPolicyTimestampException(
      'createDraft requires updatedAt to equal createdAt.',
    );
  }

  return {
    id: policy.id,
    version: policy.version.getValue(),
    title: policy.title,
    content: policy.content,
    contentFormat: policy.contentFormat,
    contentSha256: policy.contentSha256,
    status: PrivacyPolicyStatus.DRAFT,
    changeNotes: policy.changeNotes,
    revision: 1,
    createdById: policy.createdById,
    updatedById: null,
    publishedById: null,
    createdAt,
    updatedAt: new Date(createdAt.getTime()),
    publishedAt: null,
    archivedAt: null,
  };
}

function getConstraintTargetText(error: Prisma.PrismaClientKnownRequestError): string {
  const meta = error.meta as Record<string, unknown> | undefined;
  if (!meta) {
    return error.message;
  }
  const target = meta.target;
  if (Array.isArray(target)) {
    return target.map(String).join(',');
  }
  if (typeof target === 'string') {
    return target;
  }
  if (typeof meta.message === 'string') {
    return meta.message;
  }
  return error.message;
}

/**
 * Maps Privacy Policy PostgreSQL/Prisma errors into accurate domain/application/infrastructure
 * exceptions without misclassifying unrelated unique violations or exposing policy content.
 */
export function mapPrivacyPolicyDatabaseError(
  error: unknown,
  context?: { readonly version?: string },
): unknown {
  const baseMapped = mapPrismaDatabaseError(error);
  if (baseMapped !== error) {
    return baseMapped;
  }

  if (error instanceof Prisma.PrismaClientKnownRequestError) {
    const meta = error.meta as Record<string, unknown> | undefined;
    const rawCode = typeof meta?.code === 'string' ? meta.code : null;
    const rawMessage =
      typeof meta?.message === 'string' ? meta.message : error.message;

    // P2002 unique violation
    if (error.code === 'P2002') {
      const targetText = getConstraintTargetText(error);
      if (
        targetText === 'version' ||
        targetText.includes('uq_privacy_policies_version')
      ) {
        return new DuplicateResourceException(
          'DUPLICATE_PRIVACY_POLICY_VERSION',
          context?.version
            ? `Privacy policy version "${context.version}" already exists.`
            : 'Privacy policy version already exists.',
        );
      }
      if (
        targetText.includes('uq_privacy_policies_single_active') ||
        targetText.includes('(1)')
      ) {
        return new StaleActivePrivacyPolicyException(
          'Another privacy policy is already ACTIVE (single-active constraint conflict).',
        );
      }
      return error;
    }

    // Raw query SQLSTATE 23505 (unique violation)
    if (rawCode === '23505') {
      if (
        rawMessage.includes('uq_privacy_policies_version') ||
        rawMessage.includes('(version)=')
      ) {
        return new DuplicateResourceException(
          'DUPLICATE_PRIVACY_POLICY_VERSION',
          context?.version
            ? `Privacy policy version "${context.version}" already exists.`
            : 'Privacy policy version already exists.',
        );
      }
      if (
        rawMessage.includes('uq_privacy_policies_single_active') ||
        rawMessage.includes('((1))=(1)')
      ) {
        return new StaleActivePrivacyPolicyException(
          'Another privacy policy is already ACTIVE (single-active constraint conflict).',
        );
      }
      return error;
    }

    // Trigger-raised immutability / lifecycle violations
    if (rawMessage.includes('IMMUTABILITY VIOLATION')) {
      return new PublishedPolicyImmutableException(
        'Published or archived privacy policy cannot be modified or deleted.',
      );
    }
    if (rawMessage.includes('LIFECYCLE VIOLATION')) {
      return new InvalidPrivacyPolicyTransitionException(
        'Privacy policy lifecycle invariant violated at database boundary.',
      );
    }
  }

  return error;
}
