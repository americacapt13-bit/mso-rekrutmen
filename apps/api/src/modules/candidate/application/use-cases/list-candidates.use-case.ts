import {
  ICandidateRepository,
  PaginatedResult,
} from '../../../../application/ports';
import { PermissionDeniedException } from '../../../access-management/domain';
import {
  CandidateSummaryDto,
  InvalidCandidateQueryException,
  ListCandidatesQuery,
  toCandidateSummaryDto,
} from '../dtos/candidate.dtos';
import { resolveCandidateAccessScope } from '../policies/candidate-access-scope.policy';

export const DEFAULT_CANDIDATE_LIST_PAGE = 1;
export const DEFAULT_CANDIDATE_LIST_LIMIT = 20;
export const MIN_CANDIDATE_LIST_LIMIT = 1;
export const MAX_CANDIDATE_LIST_LIMIT = 100;
// PostgreSQL / Prisma signed 32-bit integer upper bound for OFFSET (`skip`)
export const MAX_CANDIDATE_LIST_OFFSET = 2_147_483_647;

function validatePagination(
  rawPage?: number,
  rawLimit?: number,
): { readonly skip: number; readonly take: number } {
  const page = rawPage === undefined ? DEFAULT_CANDIDATE_LIST_PAGE : rawPage;
  const limit =
    rawLimit === undefined ? DEFAULT_CANDIDATE_LIST_LIMIT : rawLimit;

  if (
    typeof page !== 'number' ||
    !Number.isSafeInteger(page) ||
    page < 1
  ) {
    throw new InvalidCandidateQueryException(
      'Pagination page must be a positive safe integer (>= 1).',
    );
  }

  if (
    typeof limit !== 'number' ||
    !Number.isSafeInteger(limit) ||
    limit < MIN_CANDIDATE_LIST_LIMIT ||
    limit > MAX_CANDIDATE_LIST_LIMIT
  ) {
    throw new InvalidCandidateQueryException(
      `Pagination limit must be a safe integer between ${MIN_CANDIDATE_LIST_LIMIT} and ${MAX_CANDIDATE_LIST_LIMIT}.`,
    );
  }

  const skip = (page - 1) * limit;
  if (
    !Number.isSafeInteger(skip) ||
    skip < 0 ||
    skip > MAX_CANDIDATE_LIST_OFFSET
  ) {
    throw new InvalidCandidateQueryException(
      'Calculated pagination offset exceeds supported persistence bounds.',
    );
  }

  return {
    skip,
    take: limit,
  };
}

export class ListCandidatesUseCase {
  constructor(private readonly candidateRepo: ICandidateRepository) {}

  public async execute(
    query: ListCandidatesQuery,
  ): Promise<PaginatedResult<CandidateSummaryDto>> {
    if (!query.actor.effectivePermissions.includes('candidates.read')) {
      throw new PermissionDeniedException('candidates.read');
    }

    const scope = resolveCandidateAccessScope(query.actor);
    if (scope === 'DENIED') {
      throw new PermissionDeniedException('candidates.read');
    }

    const { skip, take } = validatePagination(query.page, query.limit);

    if (query.search !== undefined && typeof query.search !== 'string') {
      throw new InvalidCandidateQueryException(
        'Search parameter must be a string when provided.',
      );
    }
    const normalizedSearch = query.search?.trim();

    const result = await this.candidateRepo.findPaginatedSummaries({
      skip,
      take,
      search:
        normalizedSearch && normalizedSearch.length > 0
          ? normalizedSearch
          : undefined,
      assignedRecruiterId:
        scope === 'ASSIGNED_RECRUITER' ? query.actor.userId : undefined,
    });

    return {
      items: result.items.map(toCandidateSummaryDto),
      totalCount: result.totalCount,
    };
  }
}
