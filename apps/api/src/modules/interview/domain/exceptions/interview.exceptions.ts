import { DomainException } from '../../../../common/domain/exceptions/domain.exception';

export class InterviewCannotBeCompletedException extends DomainException {
  constructor(interviewId: string, missingInterviewerIds: string[]) {
    super(
      `Interview "${interviewId}" cannot be completed. All assigned interviewers must submit required evaluation feedback first. Missing feedback from interviewers: [${missingInterviewerIds.join(', ')}]`,
      'INTERVIEW_CANNOT_BE_COMPLETED'
    );
  }
}

export class InterviewAlreadyCancelledException extends DomainException {
  constructor(interviewId: string) {
    super(
      `Interview "${interviewId}" is already CANCELLED and cannot be modified or completed`,
      'INTERVIEW_ALREADY_CANCELLED'
    );
  }
}

export class InterviewAlreadyCompletedException extends DomainException {
  constructor(interviewId: string) {
    super(
      `Interview "${interviewId}" has already been COMPLETED`,
      'INTERVIEW_ALREADY_COMPLETED'
    );
  }
}

export class InvalidInterviewCancellationException extends DomainException {
  constructor(reason: string) {
    super(
      `Cannot cancel interview: ${reason}. A valid, non-empty cancellation reason is mandatory.`,
      'INVALID_INTERVIEW_CANCELLATION'
    );
  }
}

export class InterviewPanelistRequiredException extends DomainException {
  constructor(interviewId: string) {
    super(
      `Interview "${interviewId}" must have at least one assigned interviewer panelist`,
      'INTERVIEW_PANELIST_REQUIRED'
    );
  }
}

