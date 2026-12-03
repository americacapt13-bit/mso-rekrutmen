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
      const isAssigned = await this.candidateRepo.isAssignedToRecruiter(
        candidateId,
        query.actor.userId,
      );
      if (!isAssigned) {
        // Same forbidden error whether candidate exists or not (no existence oracle)
        throw new PermissionDeniedException('candidates.read_pii');
      }
    }

    const profile = await this.candidateRepo.findById(candidateId);
    if (!profile) {
      throw new EntityNotFoundException('CandidateProfile', candidateId);
    }

    const applicationCount =
      await this.candidateRepo.countApplicationsByCandidateId(candidateId);

    return toCandidateDetailDto(profile, applicationCount);
  }
}
