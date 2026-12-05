import {
  EntityNotFoundException,
  ICandidateRepository,
} from '../../../../application/ports';
import { PermissionDeniedException } from '../../../access-management/domain';
import {
  CandidateDetailDto,
  GetCandidateDetailQuery,
  InvalidCandidateQueryException,
  toCandidateDetailDto,
} from '../dtos/candidate.dtos';
import { resolveCandidateAccessScope } from '../policies/candidate-access-scope.policy';

export class GetCandidateDetailUseCase {
  constructor(private readonly candidateRepo: ICandidateRepository) {}

  public async execute(
    query: GetCandidateDetailQuery,
  ): Promise<CandidateDetailDto> {
    if (!query.actor.effectivePermissions.includes('candidates.read_pii')) {
      throw new PermissionDeniedException('candidates.read_pii');
    }

    if (
      typeof query.candidateId !== 'string' ||
      query.candidateId.trim().length === 0
    ) {
      throw new InvalidCandidateQueryException(
        'candidateId must be a non-empty string.',
      );
    }
    const candidateId = query.candidateId.trim();

    const scope = resolveCandidateAccessScope(query.actor);
    if (scope === 'DENIED') {
      // Fail closed BEFORE candidate lookup so unauthorized roles never get an existence oracle
      throw new PermissionDeniedException('candidates.read_pii');
    }

    if (scope === 'ASSIGNED_RECRUITER') {
      const scopedDetail = await this.candidateRepo.findScopedDetailById(
        candidateId,
        { assignedRecruiterId: query.actor.userId },
      );
      if (!scopedDetail) {
        // Same forbidden error whether candidate is unassigned or nonexistent (no existence oracle)
        throw new PermissionDeniedException('candidates.read_pii');
      }
      return toCandidateDetailDto(
        scopedDetail.profile,
        scopedDetail.applicationCount,
      );
    }

    const detail = await this.candidateRepo.findScopedDetailById(candidateId);
    if (!detail) {
      throw new EntityNotFoundException('CandidateProfile', candidateId);
    }

    return toCandidateDetailDto(detail.profile, detail.applicationCount);
  }
}
