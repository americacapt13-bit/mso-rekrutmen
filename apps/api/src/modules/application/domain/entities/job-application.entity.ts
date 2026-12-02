import { ApplicationNumber } from '../value-objects/application-number.vo';
import {
  ApplicationStageHistory,
  ApplicationStatus,
} from './application-stage-history.entity';
import {
  ApplicationStageTransitionPolicy,
  StageTransitionActor,
} from '../policies/application-stage-transition.policy';
import { ApplicationReapplicationPolicy } from '../policies/application-reapplication.policy';

export interface JobApplicationProps {
  id: string;
  applicationNumber: ApplicationNumber;
  candidateId: string;
  vacancyId: string;
  status: ApplicationStatus;
  submittedAt: Date;
  stageHistories?: ApplicationStageHistory[];
  createdAt?: Date;
  updatedAt?: Date;
}

/**
 * Domain Entity representing a Job Application submission.
 * Enforces stage transitions, immutability of terminal stages,
 * and maintains an append-only audit trail of stage histories.
 */
export class JobApplication {
  private readonly _id: string;
  private readonly _applicationNumber: ApplicationNumber;
  private readonly _candidateId: string;
  private readonly _vacancyId: string;
  private _status: ApplicationStatus;
  private readonly _submittedAt: Date;
  private _stageHistories: ApplicationStageHistory[];
  private readonly _createdAt: Date;
  private _updatedAt: Date;

  constructor(props: JobApplicationProps) {
    this._id = props.id;
    this._applicationNumber = props.applicationNumber;
    this._candidateId = props.candidateId;
    this._vacancyId = props.vacancyId;
    this._status = props.status;
    this._submittedAt = props.submittedAt;
    this._stageHistories = props.stageHistories ? [...props.stageHistories] : [];
    this._createdAt = props.createdAt ?? new Date();
    this._updatedAt = props.updatedAt ?? new Date();
  }

  public static createInitial(params: {
    id: string;
    applicationNumber: ApplicationNumber;
    candidateId: string;
    vacancyId: string;
    initialHistoryId: string;
    actorId: string;
    submittedAt?: Date;
  }): JobApplication {
    const now = params.submittedAt || new Date();
    const initialHistory = new ApplicationStageHistory({
      id: params.initialHistoryId,
      applicationId: params.id,
      fromStatus: null,
      toStatus: 'SUBMITTED',
      changedById: params.actorId,
      reason: 'Initial public application submission',
      createdAt: now,
    });

    return new JobApplication({
      id: params.id,
      applicationNumber: params.applicationNumber,
      candidateId: params.candidateId,
      vacancyId: params.vacancyId,
      status: 'SUBMITTED',
      submittedAt: now,
      stageHistories: [initialHistory],
      createdAt: now,
      updatedAt: now,
    });
  }

  public get id(): string {
    return this._id;
  }

  public get applicationNumber(): ApplicationNumber {
    return this._applicationNumber;
  }

  public get candidateId(): string {
    return this._candidateId;
  }

  public get vacancyId(): string {
    return this._vacancyId;
  }

  public get status(): ApplicationStatus {
    return this._status;
  }

  public get submittedAt(): Date {
    return this._submittedAt;
  }

  public get stageHistories(): readonly ApplicationStageHistory[] {
    return [...this._stageHistories];
  }

  public get createdAt(): Date {
    return this._createdAt;
  }

  public get updatedAt(): Date {
    return this._updatedAt;
  }

  public isActive(): boolean {
    return ApplicationReapplicationPolicy.isActiveStatus(this._status);
  }

  public isTerminal(): boolean {
    return ApplicationReapplicationPolicy.isTerminalStatus(this._status);
  }

  public isRejected(): boolean {
    return this._status === 'REJECTED';
  }

  public isWithdrawn(): boolean {
    return this._status === 'WITHDRAWN';
  }

  public isHired(): boolean {
    return this._status === 'HIRED';
  }

  /**
   * Executes an authorized stage transition, validating against
   * the state machine and RBAC stage transition policies.
   */
  public transitionStage(params: {
    toStatus: ApplicationStatus;
    historyId: string;
    actor: StageTransitionActor;
    reason?: string | null;
    at?: Date;
  }): ApplicationStageHistory {
    const at = params.at || new Date();

    ApplicationStageTransitionPolicy.assertValidTransition(
      this._id,
      this._status,
      params.toStatus,
      params.actor
    );

    const fromStatus = this._status;
    this._status = params.toStatus;
    this._updatedAt = at;

    const historyRecord = new ApplicationStageHistory({
      id: params.historyId,
      applicationId: this._id,
      fromStatus,
      toStatus: params.toStatus,
      changedById: params.actor.id,
      reason: params.reason ?? null,
      createdAt: at,
    });

    this._stageHistories.push(historyRecord);
    return historyRecord;
  }

  public reject(
    historyId: string,
    actor: StageTransitionActor,
    reason?: string | null,
    at?: Date
  ): ApplicationStageHistory {
    return this.transitionStage({
      toStatus: 'REJECTED',
      historyId,
      actor,
      reason: reason ?? 'Application rejected',
      at,
    });
  }

  public withdraw(
    historyId: string,
    actor: StageTransitionActor,
    reason?: string | null,
    at?: Date
  ): ApplicationStageHistory {
    return this.transitionStage({
      toStatus: 'WITHDRAWN',
      historyId,
      actor,
      reason: reason ?? 'Candidate withdrew application',
      at,
    });
  }
}

