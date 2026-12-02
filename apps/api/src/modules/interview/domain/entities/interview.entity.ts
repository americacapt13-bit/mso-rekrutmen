import { InterviewPanelist } from './interview-panelist.entity';
import { InterviewCompletionPolicy } from '../policies/interview-completion.policy';
import {
  InterviewAlreadyCancelledException,
  InterviewAlreadyCompletedException,
  InterviewPanelistRequiredException,
  InvalidInterviewCancellationException,
} from '../exceptions/interview.exceptions';

export type InterviewStatus = 'SCHEDULED' | 'COMPLETED' | 'CANCELLED';

export interface InterviewProps {
  id: string;
  applicationId: string;
  title: string;
  round: number;
  status: InterviewStatus;
  scheduledStartsAt: Date;
  scheduledEndsAt: Date;
  location?: string | null;
  meetingLink?: string | null;
  panelists?: InterviewPanelist[];
  cancellationReason?: string | null;
  cancelledAt?: Date | null;
  cancelledById?: string | null;
  completedAt?: Date | null;
  createdAt?: Date;
  updatedAt?: Date;
}

/**
 * Domain Entity representing a Scheduled Interview Session.
 * Enforces multi-panelist management, cancellation justification,
 * and completion strictly gated on all assigned panelists' feedback.
 */
export class Interview {
  private readonly _id: string;
  private readonly _applicationId: string;
  private _title: string;
  private readonly _round: number;
  private _status: InterviewStatus;
  private _scheduledStartsAt: Date;
  private _scheduledEndsAt: Date;
  private _location: string | null;
  private _meetingLink: string | null;
  private _panelists: Map<string, InterviewPanelist>;
  private _cancellationReason: string | null;
  private _cancelledAt: Date | null;
  private _cancelledById: string | null;
  private _completedAt: Date | null;
  private readonly _createdAt: Date;
  private _updatedAt: Date;

  constructor(props: InterviewProps) {
    if (props.scheduledStartsAt.getTime() > props.scheduledEndsAt.getTime()) {
      throw new Error('Interview scheduled start time cannot be after end time');
    }

    this._id = props.id;
    this._applicationId = props.applicationId;
    this._title = props.title.trim();
    this._round = props.round > 0 ? props.round : 1;
    this._status = props.status;
    this._scheduledStartsAt = props.scheduledStartsAt;
    this._scheduledEndsAt = props.scheduledEndsAt;
    this._location = props.location?.trim() ?? null;
    this._meetingLink = props.meetingLink?.trim() ?? null;
    this._panelists = new Map();
    if (props.panelists) {
      for (const p of props.panelists) {
        this._panelists.set(p.interviewerId, p);
      }
    }
    this._cancellationReason = props.cancellationReason ?? null;
    this._cancelledAt = props.cancelledAt ?? null;
    this._cancelledById = props.cancelledById ?? null;
    this._completedAt = props.completedAt ?? null;
    this._createdAt = props.createdAt ?? new Date();
    this._updatedAt = props.updatedAt ?? new Date();
  }

  public get id(): string {
    return this._id;
  }

  public get applicationId(): string {
    return this._applicationId;
  }

  public get title(): string {
    return this._title;
  }

  public get round(): number {
    return this._round;
  }

  public get status(): InterviewStatus {
    return this._status;
  }

  public get scheduledStartsAt(): Date {
    return this._scheduledStartsAt;
  }

  public get scheduledEndsAt(): Date {
    return this._scheduledEndsAt;
  }

  public get location(): string | null {
    return this._location;
  }

  public get meetingLink(): string | null {
    return this._meetingLink;
  }

  public get panelists(): InterviewPanelist[] {
    return Array.from(this._panelists.values());
  }

  public get assignedInterviewerIds(): string[] {
    return Array.from(this._panelists.keys());
  }

  public get cancellationReason(): string | null {
    return this._cancellationReason;
  }

  public get cancelledAt(): Date | null {
    return this._cancelledAt;
  }

  public get cancelledById(): string | null {
    return this._cancelledById;
  }

  public get completedAt(): Date | null {
    return this._completedAt;
  }

  public get createdAt(): Date {
    return this._createdAt;
  }

  public get updatedAt(): Date {
    return this._updatedAt;
  }

  public isScheduled(): boolean {
    return this._status === 'SCHEDULED';
  }

  public isCompleted(): boolean {
    return this._status === 'COMPLETED';
  }

  public isCancelled(): boolean {
    return this._status === 'CANCELLED';
  }

  public isPanelistAssigned(interviewerId: string): boolean {
    return this._panelists.has(interviewerId.trim());
  }

  public addPanelist(panelist: InterviewPanelist, at: Date = new Date()): void {
    if (this._status !== 'SCHEDULED') {
      throw new Error(`Cannot add panelists to an interview in status "${this._status}"`);
    }
    this._panelists.set(panelist.interviewerId, panelist);
    this._updatedAt = at;
  }

  public removePanelist(interviewerId: string, at: Date = new Date()): void {
    if (this._status !== 'SCHEDULED') {
      throw new Error(`Cannot remove panelists from an interview in status "${this._status}"`);
    }
    this._panelists.delete(interviewerId.trim());
    this._updatedAt = at;
  }

  /**
   * Reschedules an existing scheduled interview session.
   */
  public reschedule(
    startsAt: Date,
    endsAt: Date,
    location?: string | null,
    meetingLink?: string | null,
    at: Date = new Date()
  ): void {
    if (this._status !== 'SCHEDULED') {
      throw new Error(`Cannot reschedule an interview that is in status "${this._status}"`);
    }
    if (startsAt.getTime() > endsAt.getTime()) {
      throw new Error('Interview startsAt cannot be after endsAt');
    }

    this._scheduledStartsAt = startsAt;
    this._scheduledEndsAt = endsAt;
    if (location !== undefined) {
      this._location = location ? location.trim() : null;
    }
    if (meetingLink !== undefined) {
      this._meetingLink = meetingLink ? meetingLink.trim() : null;
    }
    this._updatedAt = at;
  }

  /**
   * Cancels the scheduled interview with a mandatory official cancellation reason.
   * Cancellation does NOT alter the associated application stage.
   */
  public cancel(cancelledById: string, reason: string, at: Date = new Date()): void {
    if (this._status === 'CANCELLED') {
      throw new InterviewAlreadyCancelledException(this._id);
    }
    if (this._status === 'COMPLETED') {
      throw new InterviewAlreadyCompletedException(this._id);
    }

    const trimmedReason = reason?.trim();
    if (!trimmedReason) {
      throw new InvalidInterviewCancellationException('Cancellation reason cannot be empty or whitespace');
    }

    this._status = 'CANCELLED';
    this._cancelledById = cancelledById.trim();
    this._cancellationReason = trimmedReason;
    this._cancelledAt = at;
    this._updatedAt = at;
  }

  /**
   * Completes the interview. Strictly gated on the after_feedback rule:
   * ALL assigned panelists must have submitted their feedback.
   */
  public complete(submittedInterviewerIds: string[], at: Date = new Date()): void {
    if (this._status === 'CANCELLED') {
      throw new InterviewAlreadyCancelledException(this._id);
    }
    if (this._status === 'COMPLETED') {
      throw new InterviewAlreadyCompletedException(this._id);
    }
    if (this._panelists.size === 0) {
      throw new InterviewPanelistRequiredException(this._id);
    }

    InterviewCompletionPolicy.assertCanComplete(
      this._id,
      this.assignedInterviewerIds,
      submittedInterviewerIds
    );

    this._status = 'COMPLETED';
    this._completedAt = at;
    this._updatedAt = at;
  }
}

