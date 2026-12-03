import { InvalidStageHistoryActorException } from '../exceptions/application.exceptions';

export type ActiveApplicationStatus =
  | 'SUBMITTED'
  | 'SCREENING'
  | 'SHORTLISTED'
  | 'INTERVIEW'
  | 'OFFER';

export type TerminalApplicationStatus = 'REJECTED' | 'WITHDRAWN' | 'HIRED';

export type ApplicationStatus =
  | ActiveApplicationStatus
  | TerminalApplicationStatus;

export interface ApplicationStageHistoryProps {
  id: string;
  applicationId: string;
  fromStatus: ApplicationStatus | null;
  toStatus: ApplicationStatus;
  /**
   * Internal user ID who performed the transition, or `null` strictly for
   * initial public application submissions (`fromStatus === null && toStatus === 'SUBMITTED'`).
   */
  changedById: string | null;
  reason?: string | null;
  createdAt?: Date;
}

/**
 * Domain Entity representing an Immutable Stage Transition History record.
 * Mirrors database trigger `trg_protect_stage_histories_immutability`
 * (append-only ledger; mutasi UPDATE and DELETE are strictly forbidden).
 */
export class ApplicationStageHistory {
  private readonly _id: string;
  private readonly _applicationId: string;
  private readonly _fromStatus: ApplicationStatus | null;
  private readonly _toStatus: ApplicationStatus;
  private readonly _changedById: string | null;
  private readonly _reason: string | null;
  private readonly _createdAt: Date;

  constructor(props: ApplicationStageHistoryProps) {
    const isInitialPublicSubmission =
      props.fromStatus === null && props.toStatus === 'SUBMITTED';

    let normalizedChangedById: string | null;
    if (props.changedById === null) {
      if (!isInitialPublicSubmission) {
        throw new InvalidStageHistoryActorException(
          'Internal stage transitions require a non-null actor ID',
        );
      }
      normalizedChangedById = null;
    } else {
      const trimmedActorId = props.changedById.trim();
      if (trimmedActorId.length === 0) {
        throw new InvalidStageHistoryActorException(
          'Actor ID cannot be empty or blank whitespace',
        );
      }
      normalizedChangedById = trimmedActorId;
    }

    this._id = props.id;
    this._applicationId = props.applicationId;
    this._fromStatus = props.fromStatus;
    this._toStatus = props.toStatus;
    this._changedById = normalizedChangedById;
    this._reason = props.reason ?? null;
    this._createdAt = props.createdAt ?? new Date();
  }

  public get id(): string {
    return this._id;
  }

  public get applicationId(): string {
    return this._applicationId;
  }

  public get fromStatus(): ApplicationStatus | null {
    return this._fromStatus;
  }

  public get toStatus(): ApplicationStatus {
    return this._toStatus;
  }

  public get changedById(): string | null {
    return this._changedById;
  }

  public get reason(): string | null {
    return this._reason;
  }

  public get createdAt(): Date {
    return this._createdAt;
  }
}

