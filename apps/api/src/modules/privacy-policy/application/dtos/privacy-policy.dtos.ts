import { ActorContext } from '../../../../application/ports';
import {
  PrivacyPolicyContentFormat,
  PrivacyPolicyStatus,
} from '../../domain';

export interface PrivacyPolicyAuditRequestContext {
  readonly ipAddress?: string | null;
  readonly userAgent?: string | null;
}

export interface CreatePrivacyPolicyDraftCommand {
  readonly actor: ActorContext;
  readonly version: string;
  readonly title: string;
  readonly content: string;
  readonly changeNotes?: string | null;
  readonly requestContext?: PrivacyPolicyAuditRequestContext;
}

export interface UpdatePrivacyPolicyDraftCommand {
  readonly actor: ActorContext;
  readonly policyId: string;
  readonly expectedRevision: number;
  readonly version?: string;
  readonly title?: string;
  readonly content?: string;
  readonly changeNotes?: string | null;
  readonly requestContext?: PrivacyPolicyAuditRequestContext;
}

export interface DeletePrivacyPolicyDraftCommand {
  readonly actor: ActorContext;
  readonly policyId: string;
  readonly expectedRevision: number;
  readonly requestContext?: PrivacyPolicyAuditRequestContext;
}

/**
 * Mandatory optimistic concurrency preconditions (`OD-02`, `TD-02`):
 * - `expectedRevision`: required positive safe int32 matching the draft revision.
 * - `expectedActivePolicyId`: required (`null` explicitly for first publication;
 *   omitted/undefined/empty is invalid).
 */
export interface PublishPrivacyPolicyCommand {
  readonly policyId: string;
  readonly expectedRevision: number;
  readonly expectedActivePolicyId: string | null;
}

export interface PublishPrivacyPolicyInput {
  readonly actor: ActorContext;
  readonly command: PublishPrivacyPolicyCommand;
  readonly requestContext?: PrivacyPolicyAuditRequestContext;
}

export interface ListPrivacyPoliciesQuery {
  readonly actor: ActorContext;
  readonly status?: PrivacyPolicyStatus;
  readonly page?: number;
  readonly limit?: number;
}

export interface GetPrivacyPolicyDetailQuery {
  readonly actor: ActorContext;
  readonly policyId: string;
}

export interface ListPrivacyPolicyConsentsQuery {
  readonly actor: ActorContext;
  readonly policyId: string;
  readonly page?: number;
  readonly limit?: number;
  readonly requestContext?: PrivacyPolicyAuditRequestContext;
}

export interface PrivacyPolicySummaryDto {
  readonly id: string;
  readonly version: string;
  readonly title: string;
  readonly contentFormat: PrivacyPolicyContentFormat;
  readonly status: PrivacyPolicyStatus;
  readonly revision: number;
  readonly createdById: string;
  readonly updatedById: string | null;
  readonly publishedById: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly publishedAt: string | null;
  readonly archivedAt: string | null;
}

export interface PrivacyPolicyDetailDto extends PrivacyPolicySummaryDto {
  readonly content: string;
  readonly contentSha256: string;
  readonly changeNotes: string | null;
}

export interface ListPrivacyPoliciesResult {
  readonly items: readonly PrivacyPolicySummaryDto[];
  readonly totalCount: number;
  readonly page: number;
  readonly limit: number;
  readonly suggestedNextVersion: string | null;
}

/**
 * Restricted, potentially linkable consent metadata projection (`PO-4B.6A-12`, `AR-05`).
 * Intentionally excludes candidate name, email, phone, address, CV metadata/keys, and cover letter.
 */
export interface PrivacyPolicyConsentSummary {
  readonly applicationId: string;
  readonly applicationNumber: string;
  readonly privacyConsentAt: Date;
  readonly privacyPolicyVersion: string;
}

/**
 * Exact public active policy allowlist (`PO-4B.6A-09`, `OD-03`).
 * Intentionally excludes internal policy UUID, actor IDs, drafts, archived versions,
 * change notes, revision counters, and internal audit metadata.
 */
export interface PublicActivePrivacyPolicyDto {
  readonly version: string;
  readonly title: string;
  readonly content: string;
  readonly contentFormat: PrivacyPolicyContentFormat;
  readonly publishedAt: string;
}
