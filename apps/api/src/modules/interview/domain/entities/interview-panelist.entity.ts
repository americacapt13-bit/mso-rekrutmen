export interface InterviewPanelistProps {
  id: string;
  interviewId: string;
  interviewerId: string;
  createdAt?: Date;
}

/**
 * Domain Entity representing an Assigned Interviewer Panelist for an Interview Session.
 */
export class InterviewPanelist {
  private readonly _id: string;
  private readonly _interviewId: string;
  private readonly _interviewerId: string;
  private readonly _createdAt: Date;

  constructor(props: InterviewPanelistProps) {
    this._id = props.id;
    this._interviewId = props.interviewId;
    this._interviewerId = props.interviewerId;
    this._createdAt = props.createdAt ?? new Date();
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

  public get createdAt(): Date {
    return this._createdAt;
  }

  public equals(other?: InterviewPanelist | null): boolean {
    if (!other || !(other instanceof InterviewPanelist)) {
      return false;
    }
    return (
      this._interviewId === other._interviewId &&
      this._interviewerId === other._interviewerId
    );
  }
}

