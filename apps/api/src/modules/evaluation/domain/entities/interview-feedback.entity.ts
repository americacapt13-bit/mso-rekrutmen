import { FeedbackScore } from '../value-objects/feedback-score.vo';
import { FeedbackRecommendation } from '../value-objects/feedback-recommendation.vo';
import { FeedbackRevision } from './feedback-revision.entity';
import { FeedbackRevisionPolicy } from '../policies/feedback-revision.policy';
import { FeedbackAlreadySubmittedException } from '../exceptions/evaluation.exceptions';

export interface InterviewFeedbackProps {
  id: string;
  interviewId: string;
  interviewerId: string;
  score: FeedbackScore;
  recommendation: FeedbackRecommendation;
  strengths?: string | null;
  weaknesses?: string | null;
  comments?: string | null;
  submittedAt?: Date;
  revisions?: FeedbackRevision[];
  createdAt?: Date;
  updatedAt?: Date;
}

export interface ActiveFeedbackSnapshot {
  version: number;
  score: FeedbackScore;
  recommendation: FeedbackRecommendation;
  strengths: string | null;
  weaknesses: string | null;
  comments: string | null;
  isRevised: boolean;
}

/**
 * Domain Entity representing an Interviewer Evaluation Feedback.
 * Invariant rules:
 * - Once submitted, direct updates and deletes are strictly prohibited (locked feedback).
 * - All revisions are appended to an append-only revision ledger with sequential versioning.
 * - The original feedback represents Version 1 and is permanently preserved.
 * - Interviewer recommendations are advisory and do not automatically transition application stages.
 */
export class InterviewFeedback {
  private readonly _id: string;
  private readonly _interviewId: string;
  private readonly _interviewerId: string;
  private readonly _initialScore: FeedbackScore;
  private readonly _initialRecommendation: FeedbackRecommendation;
  private readonly _initialStrengths: string | null;
  private readonly _initialWeaknesses: string | null;
  private readonly _initialComments: string | null;
  private readonly _submittedAt: Date;
  private _revisions: FeedbackRevision[];
  private readonly _createdAt: Date;
  private _updatedAt: Date;

  constructor(props: InterviewFeedbackProps) {
    this._id = props.id;
    this._interviewId = props.interviewId;
    this._interviewerId = props.interviewerId.trim();
    this._initialScore = props.score;
    this._initialRecommendation = props.recommendation;
    this._initialStrengths = props.strengths?.trim() ?? null;
    this._initialWeaknesses = props.weaknesses?.trim() ?? null;
    this._initialComments = props.comments?.trim() ?? null;
    this._submittedAt = props.submittedAt ?? new Date();
    this._revisions = props.revisions ? [...props.revisions].sort((a, b) => a.version - b.version) : [];
    this._createdAt = props.createdAt ?? new Date();
    this._updatedAt = props.updatedAt ?? new Date();
  }

  public get id(): string {
    return this._id;
  }

  public get interviewId(): string {
    return this._interviewId;
  }

  public get interviewerId(): string {
    return this._interviewerId;
  }

  public get initialScore(): FeedbackScore {
    return this._initialScore;
  }

  public get initialRecommendation(): FeedbackRecommendation {
    return this._initialRecommendation;
  }

  public get initialStrengths(): string | null {
    return this._initialStrengths;
  }

  public get initialWeaknesses(): string | null {
    return this._initialWeaknesses;
  }

  public get initialComments(): string | null {
    return this._initialComments;
  }

  public get submittedAt(): Date {
    return this._submittedAt;
  }

  public get revisions(): readonly FeedbackRevision[] {
    return [...this._revisions];
  }

  public get createdAt(): Date {
    return this._createdAt;
  }

  public get updatedAt(): Date {
    return this._updatedAt;
  }

  public get revisionsCount(): number {
    return this._revisions.length;
  }

  public hasRevisions(): boolean {
    return this._revisions.length > 0;
  }

  public get activeVersion(): number {
    if (this._revisions.length === 0) {
      return 1;
    }
    const latest = this._revisions[this._revisions.length - 1];
    return latest ? latest.version : 1;
  }

  /**
   * Returns the current active evaluation snapshot (latest revision if exists, else version 1).
   */
  public getActiveFeedback(): ActiveFeedbackSnapshot {
    if (this._revisions.length === 0) {
      return {
        version: 1,
        score: this._initialScore,
        recommendation: this._initialRecommendation,
        strengths: this._initialStrengths,
        weaknesses: this._initialWeaknesses,
        comments: this._initialComments,
        isRevised: false,
      };
    }

    const latest = this._revisions[this._revisions.length - 1];
    if (!latest) {
      return {
        version: 1,
        score: this._initialScore,
        recommendation: this._initialRecommendation,
        strengths: this._initialStrengths,
        weaknesses: this._initialWeaknesses,
        comments: this._initialComments,
        isRevised: false,
      };
    }

    return {
      version: latest.version,
      score: latest.score,
      recommendation: latest.recommendation,
      strengths: latest.strengths,
      weaknesses: latest.weaknesses,
      comments: latest.comments,
      isRevised: true,
    };
  }

  /**
   * Appends a new revision to the immutable ledger.
   * Version number is calculated sequentially (version = revisions.length + 2).
   */
  public addRevision(params: {
    revisionId: string;
    revisedById: string;
    score: FeedbackScore;
    recommendation: FeedbackRecommendation;
    strengths?: string | null;
    weaknesses?: string | null;
    comments?: string | null;
    revisionReason: string;
    at?: Date;
  }): FeedbackRevision {
    const at = params.at || new Date();

    FeedbackRevisionPolicy.assertCanRevise(
      this._interviewerId,
      params.revisedById,
      params.revisionReason
    );

    const nextVersion = this._revisions.length + 2;

    const revision = new FeedbackRevision({
      id: params.revisionId,
      feedbackId: this._id,
      version: nextVersion,
      score: params.score,
      recommendation: params.recommendation,
      strengths: params.strengths,
      weaknesses: params.weaknesses,
      comments: params.comments,
      revisedById: params.revisedById,
      revisionReason: params.revisionReason,
      createdAt: at,
    });

    this._revisions.push(revision);
    this._updatedAt = at;
    return revision;
  }

  /**
   * Direct in-place mutation is strictly blocked.
   */
  public directUpdate(): never {
    throw new FeedbackAlreadySubmittedException(this._id);
  }
}
