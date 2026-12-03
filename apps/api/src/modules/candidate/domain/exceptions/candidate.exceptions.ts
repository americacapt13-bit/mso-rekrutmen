import { DomainException } from '../../../../common/domain/exceptions/domain.exception';

export class CandidateDeletionNotAllowedException extends DomainException {
  constructor(candidateId: string) {
    super(
      `Candidate profile "${candidateId}" cannot be deleted through standard CRUD operations. Historical application data and audit trails must be preserved.`,
      'CANDIDATE_DELETION_NOT_ALLOWED'
    );
  }
}

export class InvalidCandidateNameException extends DomainException {
  constructor(reason: string) {
    super(`Invalid candidate name: ${reason}`, 'INVALID_CANDIDATE_NAME');
  }
}

export class InvalidCandidatePhoneException extends DomainException {
  constructor(reason: string) {
    super(`Invalid candidate phone: ${reason}`, 'INVALID_CANDIDATE_PHONE');
  }
}

export class DuplicateCandidateEmailException extends DomainException {
  constructor(email: string) {
    super(
      `A candidate profile with normalized email "${email}" already exists`,
      'DUPLICATE_CANDIDATE_EMAIL'
    );
  }
}

