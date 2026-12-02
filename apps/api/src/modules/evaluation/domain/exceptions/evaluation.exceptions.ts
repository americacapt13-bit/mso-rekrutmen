import { DomainException } from '../../../../common/domain/exceptions/domain.exception';

export class FeedbackAlreadySubmittedException extends DomainException {
  constructor(feedbackId: string) {
    super(
      `Interview feedback "${feedbackId}" has already been submitted and is locked. Direct modifications are forbidden; revisions must be appended to the revision ledger.`,
      'FEEDBACK_ALREADY_SUBMITTED'
    );
  }
}

export class FeedbackRevisionNotAllowedException extends DomainException {
  constructor(actorId: string, authorId: string, reason?: string) {
    super(
      `User "${actorId}" cannot revise feedback authored by "${authorId}". Interviewers may only revise their own evaluations${reason ? `: ${reason}` : ''}.`,
      'FEEDBACK_REVISION_NOT_ALLOWED'
    );
  }
}

export class InvalidFeedbackScoreException extends DomainException {
  constructor(score: number) {
    super(
      `Invalid feedback score: ${score}. Evaluation score must be an integer between 1 and 5.`,
      'INVALID_FEEDBACK_SCORE'
    );
  }
}

export class InvalidFeedbackRecommendationException extends DomainException {
  constructor(recommendation: string) {
    super(
      `Invalid feedback recommendation: "${recommendation}". Allowed values are: STRONG_YES, YES, HOLD, NO, STRONG_NO (or STRONG_HIRE, HIRE, HOLD, NO_HIRE, STRONG_NO_HIRE).`,
      'INVALID_FEEDBACK_RECOMMENDATION'
    );
  }
}

export class InvalidRevisionRequestException extends DomainException {
  constructor(reason: string) {
    super(
      `Invalid feedback revision request: ${reason}`,
      'INVALID_REVISION_REQUEST'
    );
  }
}

