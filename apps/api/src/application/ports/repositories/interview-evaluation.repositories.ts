import { Interview } from '../../../modules/interview/domain';
import {
  FeedbackRevision,
  FeedbackRevisionRequest,
  InterviewFeedback,
} from '../../../modules/evaluation/domain';
import { ITransactionContext } from '../common';

export interface IInterviewRepository {
  findById(id: string, tx?: ITransactionContext): Promise<Interview | null>;

  /**
   * Acquires an exclusive row lock (FOR UPDATE) on the parent interview record.
   * Used consistently by SubmitInterviewFeedbackUseCase, CompleteInterviewUseCase,
   * and assignment mutations to prevent race conditions.
   */
  findByIdForUpdate(
    id: string,
    tx: ITransactionContext,
  ): Promise<Interview | null>;

  save(interview: Interview, tx?: ITransactionContext): Promise<void>;
  updateStatus(
    id: string,
    status: string,
    tx?: ITransactionContext,
  ): Promise<void>;

  findByApplicationId(applicationId: string): Promise<Interview[]>;
  findAssignedInterviews(
    interviewerId: string,
    status?: string,
  ): Promise<Interview[]>;

  // Multi-panelist assignments (interview_assignments)
  addPanelists(
    interviewId: string,
    interviewerIds: readonly string[],
    tx: ITransactionContext,
  ): Promise<void>;
  removePanelist(
    interviewId: string,
    interviewerId: string,
    tx: ITransactionContext,
  ): Promise<void>;
  getPanelistIds(
    interviewId: string,
    tx?: ITransactionContext,
  ): Promise<string[]>;
  hasAnyFeedback(interviewId: string, tx: ITransactionContext): Promise<boolean>;
}

export interface IInterviewFeedbackRepository {
  findById(
    id: string,
    tx?: ITransactionContext,
  ): Promise<InterviewFeedback | null>;
  findByInterviewAndInterviewer(
    interviewId: string,
    interviewerId: string,
    tx?: ITransactionContext,
  ): Promise<InterviewFeedback | null>;
  findByInterviewId(
    interviewId: string,
    tx?: ITransactionContext,
  ): Promise<InterviewFeedback[]>;

  /**
   * Locks parent feedback row exclusively (FOR UPDATE) prior to allocating a new revision version.
   */
  findByIdForUpdate(
    id: string,
    tx: ITransactionContext,
  ): Promise<InterviewFeedback | null>;

  /**
   * Inserts locked initial feedback (Version 1). Direct updates are strictly forbidden.
   */
  create(feedback: InterviewFeedback, tx: ITransactionContext): Promise<void>;
}

export interface IInterviewFeedbackRevisionRepository {
  append(revision: FeedbackRevision, tx: ITransactionContext): Promise<void>;
  findByFeedbackId(feedbackId: string): Promise<FeedbackRevision[]>;
  getLatestVersionNumber(
    feedbackId: string,
    tx: ITransactionContext,
  ): Promise<number>;
}

export interface IFeedbackRevisionRequestRepository {
  create(
    request: FeedbackRevisionRequest,
    tx?: ITransactionContext,
  ): Promise<void>;
  findById(
    id: string,
    tx?: ITransactionContext,
  ): Promise<FeedbackRevisionRequest | null>;
  findByFeedbackId(feedbackId: string): Promise<FeedbackRevisionRequest[]>;

  /**
   * Atomically transitions all open requests ('REQUESTED') for a feedback
   * to 'RESPONDED' when a revision is committed.
   */
  markOpenRequestsAsResponded(
    feedbackId: string,
    tx: ITransactionContext,
  ): Promise<number>;
}
