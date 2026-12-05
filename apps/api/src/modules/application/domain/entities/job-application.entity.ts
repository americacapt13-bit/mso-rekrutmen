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
  privacyPolicyId?: string | null;
  privacyPolicyVersion?: string | null;
  submissionMetadata?: JobApplicationSubmissionMetadata;
  stageHistories?: ApplicationStageHistory[];
  createdAt?: Date;
  updatedAt?: Date;
}

interface SubmissionMetadataFields {
  readonly candidateNameSnapshot: string | null;
  readonly candidatePhoneSnapshot: string | null;
  readonly coverLetter: string | null;
  readonly privacyConsentAt: Date | null;
  readonly privacyPolicyVersion: string | null;
}

const MIN_CANDIDATE_NAME_LENGTH = 2;
const MAX_CANDIDATE_NAME_LENGTH = 255;
const MAX_CANDIDATE_PHONE_LENGTH = 30;
const MAX_COVER_LETTER_LENGTH = 10000;
const MAX_PRIVACY_POLICY_VERSION_LENGTH = 20;

function getSubmissionMetadataValidationError(
  fields: SubmissionMetadataFields,
): string | null {
  if (
    fields.candidateNameSnapshot === null ||
    typeof fields.candidateNameSnapshot !== 'string'
  ) {
    return 'candidateNameSnapshot is required';
  }
  if (fields.candidateNameSnapshot !== fields.candidateNameSnapshot.trim()) {
    return 'candidateNameSnapshot must not have leading or trailing whitespace';
  }
  if (
    fields.candidateNameSnapshot.length < MIN_CANDIDATE_NAME_LENGTH ||
    fields.candidateNameSnapshot.length > MAX_CANDIDATE_NAME_LENGTH
  ) {
    return `candidateNameSnapshot must be between ${MIN_CANDIDATE_NAME_LENGTH} and ${MAX_CANDIDATE_NAME_LENGTH} characters`;
  }

  if (fields.candidatePhoneSnapshot !== null) {
    if (typeof fields.candidatePhoneSnapshot !== 'string') {
      return 'candidatePhoneSnapshot must be a string';
    }
    if (
      fields.candidatePhoneSnapshot.length === 0 ||
      fields.candidatePhoneSnapshot !== fields.candidatePhoneSnapshot.trim()
    ) {
      return 'candidatePhoneSnapshot must be trimmed and non-empty when provided';
    }
    if (fields.candidatePhoneSnapshot.length > MAX_CANDIDATE_PHONE_LENGTH) {
      return `candidatePhoneSnapshot cannot exceed ${MAX_CANDIDATE_PHONE_LENGTH} characters`;
    }
  }

  if (fields.coverLetter !== null) {
    if (typeof fields.coverLetter !== 'string') {
      return 'coverLetter must be a string';
    }
    if (fields.coverLetter.length > MAX_COVER_LETTER_LENGTH) {
      return `coverLetter cannot exceed ${MAX_COVER_LETTER_LENGTH} characters`;
    }
  }

  if (
    !(fields.privacyConsentAt instanceof Date) ||
    Number.isNaN(fields.privacyConsentAt.getTime())
  ) {
    return 'privacyConsentAt must be a valid Date';
  }

  if (
    fields.privacyPolicyVersion === null ||
    typeof fields.privacyPolicyVersion !== 'string'
  ) {
    return 'privacyPolicyVersion is required';
  }
  if (fields.privacyPolicyVersion !== fields.privacyPolicyVersion.trim()) {
    return 'privacyPolicyVersion must not have leading or trailing whitespace';
  }
  if (
    fields.privacyPolicyVersion.length === 0 ||
    fields.privacyPolicyVersion.length > MAX_PRIVACY_POLICY_VERSION_LENGTH
  ) {
    return `privacyPolicyVersion must be between 1 and ${MAX_PRIVACY_POLICY_VERSION_LENGTH} characters`;
  }

  return null;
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
    normalizedCoverLetter =
      trimmedCoverLetter.length > 0 ? trimmedCoverLetter : null;
  }

  if (
    !metadata.privacyPolicyVersion ||
    typeof metadata.privacyPolicyVersion !== 'string'
  ) {
    throw new InvalidApplicationSubmissionException(
      'privacyPolicyVersion is required',
    );
  }

  const normalized = {
    candidateNameSnapshot: metadata.candidateNameSnapshot.trim(),
    candidatePhoneSnapshot: normalizedPhone,
    coverLetter: normalizedCoverLetter,
    privacyConsentAt: metadata.privacyConsentAt,
    privacyPolicyVersion: metadata.privacyPolicyVersion.trim(),
  };

  const validationError = getSubmissionMetadataValidationError(normalized);
  if (validationError !== null) {
    throw new InvalidApplicationSubmissionException(validationError);
  }

  return normalized;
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
  private readonly _privacyPolicyId: string | null;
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
    this._candidateNameSnapshot =
      props.candidateNameSnapshot !== undefined
        ? (props.candidateNameSnapshot ?? null)
        : (meta?.candidateNameSnapshot ?? null);
    this._candidatePhoneSnapshot =
      props.candidatePhoneSnapshot !== undefined
        ? (props.candidatePhoneSnapshot ?? null)
        : (meta?.candidatePhoneSnapshot ?? null);
    this._coverLetter =
      props.coverLetter !== undefined
        ? (props.coverLetter ?? null)
        : (meta?.coverLetter ?? null);
    this._privacyConsentAt =
      props.privacyConsentAt !== undefined
        ? (props.privacyConsentAt ?? null)
        : (meta?.privacyConsentAt ?? null);
    this._privacyPolicyId = props.privacyPolicyId ?? null;
    this._privacyPolicyVersion =
      props.privacyPolicyVersion !== undefined
        ? (props.privacyPolicyVersion ?? null)
        : (meta?.privacyPolicyVersion ?? null);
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
    privacyPolicyId?: string | null;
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
      privacyPolicyId: params.privacyPolicyId ?? null,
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

  public get privacyPolicyId(): string | null {
    return this._privacyPolicyId;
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
      getSubmissionMetadataValidationError({
        candidateNameSnapshot: this._candidateNameSnapshot,
        candidatePhoneSnapshot: this._candidatePhoneSnapshot,
        coverLetter: this._coverLetter,
        privacyConsentAt: this._privacyConsentAt,
        privacyPolicyVersion: this._privacyPolicyVersion,
      }) === null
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

