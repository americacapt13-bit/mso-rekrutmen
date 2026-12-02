import { FeedbackScore } from '../value-objects/feedback-score.vo';
import { FeedbackRecommendation } from '../value-objects/feedback-recommendation.vo';

export interface FeedbackRevisionProps {
  id: string;
  feedbackId: string;
  version: number;
  score: FeedbackScore;
  recommendation: FeedbackRecommendation;
  strengths?: string | null;
  weaknesses?: string | null;
  comments?: string | null;
  revisedById: string;
  revisionReason: string;
  createdAt?: Date;
}

/**
 * Domain Entity representing an Immutable Feedback Revision in the append-only ledger.
 * Version numbering is sequential (2, 3, 4...).
 */
export class FeedbackRevision {
  private readonly _id: string;
  private readonly _feedbackId: string;
  private readonly _version: number;
  private readonly _score: FeedbackScore;
  private readonly _recommendation: FeedbackRecommendation;
  private readonly _strengths: string | null;
  private readonly _weaknesses: string | null;
  private readonly _comments: string | null;
  private readonly _revisedById: string;
  private readonly _revisionReason: string;
  private readonly _createdAt: Date;

  constructor(props: FeedbackRevisionProps) {
    if (props.version < 2) {
      throw new Error(`Revision version must be >= 2 (given: ${props.version})`);
    }

    const trimmedReason = props.revisionReason?.trim();
    if (!trimmedReason) {
      throw new Error('Revision reason is mandatory');
    }

    this._id = props.id;
    this._feedbackId = props.feedbackId;
    this._version = props.version;
    this._score = props.score;
    this._recommendation = props.recommendation;
    this._strengths = props.strengths?.trim() ?? null;
    this._weaknesses = props.weaknesses?.trim() ?? null;
    this._comments = props.comments?.trim() ?? null;
    this._revisedById = props.revisedById.trim();
    this._revisionReason = trimmedReason;
    this._createdAt = props.createdAt ?? new Date();
  }

  public get id(): string {
    return this._id;
  }

  public get feedbackId(): string {
    return this._feedbackId;
  }

  public get version(): number {
    return this._version;
  }

  public get score(): FeedbackScore {
    return this._score;
  }

  public get recommendation(): FeedbackRecommendation {
    return this._recommendation;
  }

  public get strengths(): string | null {
    return this._strengths;
  }

  public get weaknesses(): string | null {
    return this._weaknesses;
  }

  public get comments(): string | null {
    return this._comments;
  }

  public get revisedById(): string {
    return this._revisedById;
  }

  public get revisionReason(): string {
    return this._revisionReason;
  }

  public get createdAt(): Date {
    return this._createdAt;
  }
}

