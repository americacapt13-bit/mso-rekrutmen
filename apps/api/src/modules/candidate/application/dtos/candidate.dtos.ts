import {
  ActorContext,
  ApplicationException,
  CandidateSummaryProjection,
} from '../../../../application/ports';
import { CandidateProfile } from '../../domain';

export class InvalidCandidateQueryException extends ApplicationException {
  constructor(message: string) {
    super('INVALID_CANDIDATE_QUERY', message);
  }
}

export interface ListCandidatesQuery {
  readonly actor: ActorContext;
  readonly page?: number;
  readonly limit?: number;
  readonly search?: string;
}

/**
 * Approved summary projection for `candidates.read`.
 * Note: `name` and `email` are personal data permitted by the approved `candidates.read` contract.
 * Intentionally excludes phone, dateOfBirth, address, linkedinUrl, portfolioUrl, coverLetter,
 * resumeFilename, storageKey, resume checksum, and internal audit data.
 */
export interface CandidateSummaryDto {
  readonly id: string;
  readonly name: string;
  readonly email: string;
  readonly applicationCount: number;
  readonly createdAt: string;
}

export interface GetCandidateDetailQuery {
  readonly actor: ActorContext;
  readonly candidateId: string;
}

/**
 * Approved detail projection for `candidates.read_pii` + resource scope.
 * Preserves lossless approved profile fields while excluding private storage keys,
 * absolute paths, resume bytes, and unapproved document metadata (Stage 4F).
 */
export interface CandidateDetailDto {
  readonly id: string;
  readonly name: string;
  readonly email: string;
  readonly phone: string | null;
  readonly dateOfBirth: string | null;
  readonly address: string | null;
  readonly linkedinUrl: string | null;
  readonly portfolioUrl: string | null;
  readonly summary: string | null;
  readonly applicationCount: number;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export function toCandidateSummaryDto(
  projection: CandidateSummaryProjection,
): CandidateSummaryDto {
  return {
    id: projection.id,
    name: projection.name,
    email: projection.email,
    applicationCount: projection.applicationCount,
    createdAt: projection.createdAt.toISOString(),
  };
}

export function toCandidateDetailDto(
  profile: CandidateProfile,
  applicationCount: number,
): CandidateDetailDto {
  return {
    id: profile.id,
    name: profile.name,
    email: profile.email.getValue(),
    phone: profile.phone,
    dateOfBirth: profile.dateOfBirth
      ? profile.dateOfBirth.toISOString().slice(0, 10)
      : null,
    address: profile.address,
    linkedinUrl: profile.linkedinUrl,
    portfolioUrl: profile.portfolioUrl,
    summary: profile.summary,
    applicationCount,
    createdAt: profile.createdAt.toISOString(),
    updatedAt: profile.updatedAt.toISOString(),
  };
}
