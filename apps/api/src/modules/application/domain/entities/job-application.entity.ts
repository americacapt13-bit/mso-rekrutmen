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
import {
  InvalidApplicationSubmissionException,
  InvalidStageHistoryActorException,
} from '../exceptions/application.exceptions';

export interface JobApplicationSubmissionMetadata {
  readonly candidateNameSnapshot: string;
  readonly candidatePhoneSnapshot?: string | null;
  readonly coverLetter?: string | null;
  readonly privacyConsentAt: Date;
  readonly privacyPolicyVersion: string;
}

export interface JobApplicationProps {
  id: string;
  applicationNumber: ApplicationNumber;
  candidateId: string;
  vacancyId: string;
  status: ApplicationStatus;
  /**
   * Canonical submission timestamp mapped to database column `applied_at`.
   */
  submittedAt: Date;
  /**
   * Optional alias for `submittedAt` when rehydrating directly from `applied_at`.
   */
  appliedAt?: Date;
  currentStageChangedAt?: Date;
  assignedRecruiterId?: string | null;
  rejectionReason?: string | null;
  withdrawnReason?: string | null;
  candidateNameSnapshot?: string | null;
  candidatePhoneSnapshot?: string | null;
  coverLetter?: string | null;
  privacyConsentAt?: Date | null;
  privacyPolicyVersion?: string | null;
  submissionMetadata?: JobApplicationSubmissionMetadata;
  stageHistories?: ApplicationStageHistory[];
  createdAt?: Date;
  updatedAt?: Date;
}

function normalizeOptionalText(value?: string | null): string | null {
  if (value === undefined || value === null) {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function validateSubmissionMetadata(
  metadata: JobApplicationSubmissionMetadata,
): {
  candidateNameSnapshot: string;
  candidatePhoneSnapshot: string | null;
  coverLetter: string | null;
  privacyConsentAt: Date;
  privacyPolicyVersion: string;
} {
  if (
    !metadata.candidateNameSnapshot ||
    typeof metadata.candidateNameSnapshot !== 'string'
  ) {
    throw new InvalidApplicationSubmissionException(
      'candidateNameSnapshot is required',
    );
  }
  const trimmedName = metadata.candidateNameSnapshot.trim();
  if (trimmedName.length < 2 || trimmedName.length > 255) {
    throw new InvalidApplicationSubmissionException(
      'candidateNameSnapshot must be between 2 and 255 characters',
    );
  }

  let normalizedPhone: string | null = null;
  if (
    metadata.candidatePhoneSnapshot !== undefined &&
    metadata.candidatePhoneSnapshot !== null
  ) {
    if (typeof metadata.candidatePhoneSnapshot !== 'string') {
      throw new InvalidApplicationSubmissionException(
        'candidatePhoneSnapshot must be a string',
      );
    }
    const trimmedPhone = metadata.candidatePhoneSnapshot.trim();
    if (trimmedPhone.length > 30) {
      throw new InvalidApplicationSubmissionException(
        'candidatePhoneSnapshot cannot exceed 30 characters',
      );
    }
    normalizedPhone = trimmedPhone.length > 0 ? trimmedPhone : null;
  }

  let normalizedCoverLetter: string | null = null;
  if (metadata.coverLetter !== undefined && metadata.coverLetter !== null) {
    if (typeof metadata.coverLetter !== 'string') {
      throw new InvalidApplicationSubmissionException(
        'coverLetter must be a string',
      );
    }
    const trimmedCoverLetter = metadata.coverLetter.trim();
    if (trimmedCoverLetter.length > 10000) {
      throw new InvalidApplicationSubmissionException(
        'coverLetter cannot exceed 10000 characters',
      );
    }
    normalizedCoverLetter =
      trimmedCoverLetter.length > 0 ? trimmedCoverLetter : null;
  }

  if (
    !(metadata.privacyConsentAt instanceof Date) ||
    Number.isNaN(metadata.privacyConsentAt.getTime())
  ) {
    throw new InvalidApplicationSubmissionException(
      'privacyConsentAt must be a valid Date',
    );
  }

  if (
    !metadata.privacyPolicyVersion ||
    typeof metadata.privacyPolicyVersion !== 'string'
  ) {
    throw new InvalidApplicationSubmissionException(
      'privacyPolicyVersion is required',
    );
  }
  const trimmedPolicyVersion = metadata.privacyPolicyVersion.trim();
  if (trimmedPolicyVersion.length === 0 || trimmedPolicyVersion.length > 20) {
    throw new InvalidApplicationSubmissionException(
      'privacyPolicyVersion must be between 1 and 20 characters',
    );
  }

  return {
    candidateNameSnapshot: trimmedName,
    candidatePhoneSnapshot: normalizedPhone,
    coverLetter: normalizedCoverLetter,
    privacyConsentAt: metadata.privacyConsentAt,
    privacyPolicyVersion: trimmedPolicyVersion,
  };
}

/**
 * Domain Entity representing a Job Application submission.
 * Enforces stage transitions, immutability of terminal stages,
 * preserves submission snapshot/consent & existing operational metadata losslessly,
 * and maintains an append-only audit trail of stage histories.
 */
export class JobApplication {
  private readonly _id: string;
  private readonly _applicationNumber: ApplicationNumber;
  private readonly _candidateId: string;
  private readonly _vacancyId: string;
  private _status: ApplicationStatus;
  private readonly _appliedAt: Date;
  private _currentStageChangedAt: Date;
  private _assignedRecruiterId: string | null;
  private _rejectionReason: string | null;
  private _withdrawnReason: string | null;
  private readonly _candidateNameSnapshot: string | null;
  private readonly _candidatePhoneSnapshot: string | null;
  private readonly _coverLetter: string | null;
  private readonly _privacyConsentAt: Date | null;
  private readonly _privacyPolicyVersion: string | null;
  private _stageHistories: ApplicationStageHistory[];
  private readonly _createdAt: Date;
  private _updatedAt: Date;

  constructor(props: JobApplicationProps) {
    const appliedAt = props.appliedAt ?? props.submittedAt;
    const meta = props.submissionMetadata;

    this._id = props.id;
    this._applicationNumber = props.applicationNumber;
    this._candidateId = props.candidateId;
    this._vacancyId = props.vacancyId;
    this._status = props.status;
    this._appliedAt = appliedAt;
    this._currentStageChangedAt = props.currentStageChangedAt ?? appliedAt;
    this._assignedRecruiterId = props.assignedRecruiterId ?? null;
    this._rejectionReason = props.rejectionReason ?? null;
    this._withdrawnReason = props.withdrawnReason ?? null;
    this._candidateNameSnapshot = normalizeOptionalText(
      props.candidateNameSnapshot ?? meta?.candidateNameSnapshot,
    );
    this._candidatePhoneSnapshot = normalizeOptionalText(
      props.candidatePhoneSnapshot ?? meta?.candidatePhoneSnapshot,
    );
    this._coverLetter = normalizeOptionalText(
      props.coverLetter ?? meta?.coverLetter,
    );
    this._privacyConsentAt =
      props.privacyConsentAt ?? meta?.privacyConsentAt ?? null;
    this._privacyPolicyVersion = normalizeOptionalText(
      props.privacyPolicyVersion ?? meta?.privacyPolicyVersion,
    );
    this._stageHistories = props.stageHistories ? [...props.stageHistories] : [];
    this._createdAt = props.createdAt ?? new Date();
    this._updatedAt = props.updatedAt ?? new Date();
  }

  /**
   * Factory for public application submissions.
   * Requires complete submission snapshot and privacy consent metadata,
   * and records initial SUBMITTED stage history with `changedById = null`.
   */
  public static createPublicSubmission(params: {
    id: string;
    applicationNumber: ApplicationNumber;
    candidateId: string;
    vacancyId: string;
    initialHistoryId: string;
    candidateNameSnapshot: string;
    candidatePhoneSnapshot?: string | null;
    coverLetter?: string | null;
    privacyConsentAt: Date;
    privacyPolicyVersion: string;
    submittedAt?: Date;
  }): JobApplication {
    const validated = validateSubmissionMetadata({
      candidateNameSnapshot: params.candidateNameSnapshot,
      candidatePhoneSnapshot: params.candidatePhoneSnapshot,
      coverLetter: params.coverLetter,
      privacyConsentAt: params.privacyConsentAt,
      privacyPolicyVersion: params.privacyPolicyVersion,
    });

    const now = params.submittedAt ?? new Date();
    const initialHistory = new ApplicationStageHistory({
      id: params.initialHistoryId,
      applicationId: params.id,
      fromStatus: null,
      toStatus: 'SUBMITTED',
      changedById: null,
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
      appliedAt: now,
      currentStageChangedAt: now,
      assignedRecruiterId: null,
      rejectionReason: null,
      withdrawnReason: null,
      candidateNameSnapshot: validated.candidateNameSnapshot,
      candidatePhoneSnapshot: validated.candidatePhoneSnapshot,
      coverLetter: validated.coverLetter,
      privacyConsentAt: validated.privacyConsentAt,
      privacyPolicyVersion: validated.privacyPolicyVersion,
      stageHistories: [initialHistory],
      createdAt: now,
      updatedAt: now,
    });
  }

  /**
   * Backward-compatible initial factory.
   * Supports `actorId: null` (or omitted) for public SUBMITTED history as well as
   * legacy string actor IDs, and optional submission metadata.
   */
  public static createInitial(params: {
    id: string;
    applicationNumber: ApplicationNumber;
    candidateId: string;
    vacancyId: string;
    initialHistoryId: string;
    actorId?: string | null;
    submittedAt?: Date;
    submissionMetadata?: JobApplicationSubmissionMetadata;
  }): JobApplication {
    const now = params.submittedAt || new Date();
    const validatedMeta = params.submissionMetadata
      ? validateSubmissionMetadata(params.submissionMetadata)
      : undefined;

    const initialHistory = new ApplicationStageHistory({
      id: params.initialHistoryId,
      applicationId: params.id,
      fromStatus: null,
      toStatus: 'SUBMITTED',
      changedById: params.actorId ?? null,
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
      appliedAt: now,
      currentStageChangedAt: now,
      assignedRecruiterId: null,
      rejectionReason: null,
      withdrawnReason: null,
      submissionMetadata: validatedMeta,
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
    return this._appliedAt;
  }

  public get appliedAt(): Date {
    return this._appliedAt;
  }

  public get currentStageChangedAt(): Date {
    return this._currentStageChangedAt;
  }

  public get assignedRecruiterId(): string | null {
    return this._assignedRecruiterId;
  }

  public get rejectionReason(): string | null {
    return this._rejectionReason;
  }

  public get withdrawnReason(): string | null {
    return this._withdrawnReason;
  }

  public get candidateNameSnapshot(): string | null {
    return this._candidateNameSnapshot;
  }

  public get candidatePhoneSnapshot(): string | null {
    return this._candidatePhoneSnapshot;
  }

  public get coverLetter(): string | null {
    return this._coverLetter;
  }

  public get privacyConsentAt(): Date | null {
    return this._privacyConsentAt;
  }

  public get privacyPolicyVersion(): string | null {
    return this._privacyPolicyVersion;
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

  public hasCompleteSubmissionMetadata(): boolean {
    return (
      this._candidateNameSnapshot !== null &&
      this._candidateNameSnapshot.length >= 2 &&
      this._privacyConsentAt !== null &&
      !Number.isNaN(this._privacyConsentAt.getTime()) &&
      this._privacyPolicyVersion !== null &&
      this._privacyPolicyVersion.length > 0
    );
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
   * Internal stage transitions always require a non-empty actor ID.
   */
  public transitionStage(params: {
    toStatus: ApplicationStatus;
    historyId: string;
    actor: StageTransitionActor;
    reason?: string | null;
    at?: Date;
  }): ApplicationStageHistory {
    if (!params.actor || !params.actor.id || params.actor.id.trim().length === 0) {
      throw new InvalidStageHistoryActorException(
        'Internal stage transitions require a valid actor',
      );
    }

    const at = params.at || new Date();

    ApplicationStageTransitionPolicy.assertValidTransition(
      this._id,
      this._status,
      params.toStatus,
      params.actor
    );

    const fromStatus = this._status;
    this._status = params.toStatus;
    this._currentStageChangedAt = at;
    this._updatedAt = at;

    if (params.toStatus === 'REJECTED' && params.reason !== undefined) {
      this._rejectionReason = params.reason ?? null;
    }
    if (params.toStatus === 'WITHDRAWN' && params.reason !== undefined) {
      this._withdrawnReason = params.reason ?? null;
    }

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

