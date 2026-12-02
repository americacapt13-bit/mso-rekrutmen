import { InterviewCannotBeCompletedException } from '../exceptions/interview.exceptions';

export interface InterviewCompletionEvaluation {
  canComplete: boolean;
  missingInterviewerIds: string[];
}

/**
 * Domain Policy governing Interview completion (`after_feedback` rule).
 * Invariant rule:
 * - An interview may ONLY transition to COMPLETED once all assigned
 *   interviewer panelists have successfully submitted their evaluation feedback.
 */
export class InterviewCompletionPolicy {
  public static evaluate(
    assignedInterviewerIds: string[],
    submittedInterviewerIds: string[]
  ): InterviewCompletionEvaluation {
    const submittedSet = new Set(
      submittedInterviewerIds.map((id) => id.trim())
    );

    const missing = assignedInterviewerIds.filter(
      (assignedId) => !submittedSet.has(assignedId.trim())
    );

    return {
      canComplete: missing.length === 0,
      missingInterviewerIds: missing,
    };
  }

  public static assertCanComplete(
    interviewId: string,
    assignedInterviewerIds: string[],
    submittedInterviewerIds: string[]
  ): void {
    const evaluation = InterviewCompletionPolicy.evaluate(
      assignedInterviewerIds,
      submittedInterviewerIds
    );

    if (!evaluation.canComplete) {
      throw new InterviewCannotBeCompletedException(
        interviewId,
        evaluation.missingInterviewerIds
      );
    }
  }
}

