import { FeedbackRevisionNotAllowedException } from '../exceptions/evaluation.exceptions';

/**
 * Domain Policy governing Interview Feedback revisions.
 * Invariant rules:
 * - An evaluation feedback can ONLY be revised by its original authoring interviewer.
 * - HR Manager and Recruiter are STRICTLY FORBIDDEN from modifying or submitting
 *   revisions on behalf of another interviewer.
 * - Non-approval workflow: revisions submitted by the interviewer become active immediately.
 */
export class FeedbackRevisionPolicy {
  public static assertCanRevise(
    feedbackAuthorId: string,
    revisionActorId: string,
    revisionReason: string
  ): void {
    if (feedbackAuthorId.trim() !== revisionActorId.trim()) {
      throw new FeedbackRevisionNotAllowedException(
        revisionActorId,
        feedbackAuthorId,
        'Only the assigned interviewer who authored this evaluation is authorized to submit revisions'
      );
    }

    const trimmedReason = revisionReason?.trim();
    if (!trimmedReason) {
      throw new Error('A valid, non-empty revision reason is required');
    }
  }
}

