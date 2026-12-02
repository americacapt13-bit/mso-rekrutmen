import { InvalidRevisionRequestException } from '../exceptions/evaluation.exceptions';

export type RevisionRequestStatus = 'REQUESTED' | 'RESPONDED' | 'CLOSED';

export interface FeedbackRevisionRequestProps {
  id: string;
  feedbackId: string;
  requestedById: string;
  interviewerId: string;
  requestReason: string;
  status: RevisionRequestStatus;
  requestedAt?: Date;
  respondedAt?: Date | null;
  closedAt?: Date | null;
  createdAt?: Date;
  updatedAt?: Date;
}

/**
 * Domain Entity representing a Clarification / Revision Request Ticket.
 * Allows HR Manager to formally request clarification or re-evaluation from an interviewer panelist.
 * Non-approval workflow: no PENDING_APPROVAL or APPROVED status.
 */
export class FeedbackRevisionRequest {
  private readonly _id: string;
  private readonly _feedbackId: string;
  private readonly _requestedById: string;
  private readonly _interviewerId: string;
  private _requestReason: string;
  private _status: RevisionRequestStatus;
  private readonly _requestedAt: Date;
  private _respondedAt: Date | null;
  private _closedAt: Date | null;
  private readonly _createdAt: Date;
  private _updatedAt: Date;

  constructor(props: FeedbackRevisionRequestProps) {
    const reason = props.requestReason?.trim();
    if (!reason) {
      throw new InvalidRevisionRequestException('Request reason cannot be empty or whitespace');
    }

    this._id = props.id;
    this._feedbackId = props.feedbackId;
    this._requestedById = props.requestedById.trim();
    this._interviewerId = props.interviewerId.trim();
    this._requestReason = reason;
    this._status = props.status;
    this._requestedAt = props.requestedAt ?? new Date();
    this._respondedAt = props.respondedAt ?? null;
    this._closedAt = props.closedAt ?? null;
    this._createdAt = props.createdAt ?? new Date();
    this._updatedAt = props.updatedAt ?? new Date();
  }

  public get id(): string {
    return this._id;
  }

  public get feedbackId(): string {
    return this._feedbackId;
  }

  public get requestedById(): string {
    return this._requestedById;
  }

  public get interviewerId(): string {
    return this._interviewerId;
  }

  public get requestReason(): string {
    return this._requestReason;
  }

  public get status(): RevisionRequestStatus {
    return this._status;
  }

  public get requestedAt(): Date {
    return this._requestedAt;
  }

  public get respondedAt(): Date | null {
    return this._respondedAt;
  }

  public get closedAt(): Date | null {
    return this._closedAt;
  }

  public get createdAt(): Date {
    return this._createdAt;
  }

  public get updatedAt(): Date {
    return this._updatedAt;
  }

  public isOpen(): boolean {
    return this._status === 'REQUESTED';
  }

  public isPending(): boolean {
    return this.isOpen();
  }

  public isResponded(): boolean {
    return this._status === 'RESPONDED';
  }

  public isClosed(): boolean {
    return this._status === 'CLOSED';
  }

  public markResponded(at: Date = new Date()): void {
    if (this._status === 'CLOSED') {
      throw new InvalidRevisionRequestException('Cannot respond to a closed revision request ticket');
    }
    this._status = 'RESPONDED';
    this._respondedAt = at;
    this._updatedAt = at;
  }

  public close(at: Date = new Date()): void {
    this._status = 'CLOSED';
    this._closedAt = at;
    this._updatedAt = at;
  }
}
