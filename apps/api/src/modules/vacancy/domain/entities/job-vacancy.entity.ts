import {
  InvalidDateRangeException,
  InvalidVacancyInputException,
  InvalidVacancyTransitionException,
  VacancyAlreadyClosedException,
  VacancyNotOpenForApplicationException,
} from '../exceptions/vacancy.exceptions';
import {
  VacancyLifecyclePolicy,
  VacancyStatus,
} from '../policies/vacancy-lifecycle.policy';
import { VacancySlug } from '../value-objects/vacancy-slug.vo';

export const EMPLOYMENT_TYPES = [
  'FULL_TIME',
  'PART_TIME',
  'CONTRACT',
  'INTERNSHIP',
] as const;

export type EmploymentType = (typeof EMPLOYMENT_TYPES)[number];

const EMPLOYMENT_TYPE_SET: ReadonlySet<string> = new Set(EMPLOYMENT_TYPES);
const MAX_TITLE_LENGTH = 255;
const MAX_WORK_LOCATION_LENGTH = 100;

export interface JobVacancyProps {
  id: string;
  departmentId: string;
  title: string;
  slug: VacancySlug;
  description: string;
  requirements: string;
  employmentType: EmploymentType;
  workLocation: string;
  quota?: number | null;
  status: VacancyStatus;
  publishedAt?: Date | null;
  closingAt?: Date | null;
  applicationDeadlineAt?: Date | null;
  closedAt?: Date | null;
  closedById?: string | null;
  createdById: string;
  createdAt?: Date;
  updatedAt?: Date;
}

export interface UpdateJobVacancyDetailsParams {
  departmentId?: string;
  title?: string;
  slug?: VacancySlug;
  description?: string;
  requirements?: string;
  employmentType?: EmploymentType;
  workLocation?: string;
  quota?: number | null;
  closingAt?: Date | null;
}

function assertNonEmptyId(value: string, fieldName: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new InvalidVacancyInputException(`${fieldName} is required.`);
  }
  return value.trim();
}

function validateTitle(rawTitle: string): string {
  if (typeof rawTitle !== 'string') {
    throw new InvalidVacancyInputException('Vacancy title is required.');
  }
  const trimmed = rawTitle.trim();
  if (trimmed.length === 0 || trimmed.length > MAX_TITLE_LENGTH) {
    throw new InvalidVacancyInputException(
      `Vacancy title must be between 1 and ${MAX_TITLE_LENGTH} characters.`,
    );
  }
  return trimmed;
}

function validateNonEmptyText(rawText: string, fieldName: string): string {
  if (typeof rawText !== 'string' || rawText.trim().length === 0) {
    throw new InvalidVacancyInputException(
      `Vacancy ${fieldName} must be a non-empty string.`,
    );
  }
  return rawText.trim();
}

function validateWorkLocation(rawLocation: string): string {
  if (typeof rawLocation !== 'string') {
    throw new InvalidVacancyInputException('Vacancy workLocation is required.');
  }
  const trimmed = rawLocation.trim();
  if (trimmed.length === 0 || trimmed.length > MAX_WORK_LOCATION_LENGTH) {
    throw new InvalidVacancyInputException(
      `Vacancy workLocation must be between 1 and ${MAX_WORK_LOCATION_LENGTH} characters.`,
    );
  }
  return trimmed;
}

function validateEmploymentType(value: EmploymentType): EmploymentType {
  if (!EMPLOYMENT_TYPE_SET.has(value)) {
    throw new InvalidVacancyInputException(
      `Invalid employmentType "${String(value)}". Allowed values: ${EMPLOYMENT_TYPES.join(', ')}.`,
    );
  }
  return value;
}

function validateQuota(quota?: number | null): number | null {
  if (quota === undefined || quota === null) {
    return null;
  }
  if (!Number.isInteger(quota) || quota <= 0) {
    throw new InvalidVacancyInputException(
      'Vacancy quota must be a positive integer when provided.',
    );
  }
  return quota;
}

function validateDateConsistency(
  publishedAt: Date | null,
  closingAt: Date | null,
): void {
  if (publishedAt !== null && Number.isNaN(publishedAt.getTime())) {
    throw new InvalidDateRangeException('publishedAt must be a valid Date.');
  }
  if (closingAt !== null && Number.isNaN(closingAt.getTime())) {
    throw new InvalidDateRangeException('closingAt must be a valid Date.');
  }
  if (
    publishedAt !== null &&
    closingAt !== null &&
    closingAt.getTime() <= publishedAt.getTime()
  ) {
    throw new InvalidDateRangeException(
      'closingAt must be strictly after publishedAt.',
    );
  }
}

function validateClosureConsistency(
  status: VacancyStatus,
  closedAt: Date | null,
  closedById: string | null,
): void {
  if (status === 'DRAFT' || status === 'PUBLISHED') {
    if (closedAt !== null || closedById !== null) {
      throw new InvalidVacancyInputException(
        `Vacancy in status "${status}" must not have closedAt or closedById.`,
      );
    }
    return;
  }

  // CLOSED or ARCHIVED (R-01)
  if (
    closedAt === null ||
    Number.isNaN(closedAt.getTime()) ||
    closedById === null ||
    closedById.trim().length === 0
  ) {
    throw new InvalidVacancyInputException(
      `Vacancy in status "${status}" requires both closedAt and closedById.`,
    );
  }
}

/**
 * Domain Entity representing a Job Vacancy (Stage 4A.2 Final Design).
 * Invariant rules:
 * - Strict one-way 4-status lifecycle: DRAFT -> PUBLISHED -> CLOSED -> ARCHIVED (no unpublish).
 * - Re-publishing a PUBLISHED vacancy is rejected (OQ-4A2-04).
 * - DRAFT and PUBLISHED may be edited; PUBLISHED edit keeps status & publishedAt unchanged and freezes slug (OQ-4A2-03, PO-EDIT-PUB).
 * - CLOSED and ARCHIVED cannot be edited.
 * - Closure consistency enforced 1:1 with DB constraint (R-01).
 * - Exclusive deadline semantics: application accepted ONLY when `now < closingAt`.
 */
export class JobVacancy {
  private readonly _id: string;
  private _departmentId: string;
  private _title: string;
  private _slug: VacancySlug;
  private _description: string;
  private _requirements: string;
  private _employmentType: EmploymentType;
  private _workLocation: string;
  private _quota: number | null;
  private _status: VacancyStatus;
  private _publishedAt: Date | null;
  private _applicationDeadlineAt: Date | null;
  private _closedAt: Date | null;
  private _closedById: string | null;
  private readonly _createdById: string;
  private readonly _createdAt: Date;
  private _updatedAt: Date;

  constructor(props: JobVacancyProps) {
    const id = assertNonEmptyId(props.id, 'id');
    const departmentId = assertNonEmptyId(props.departmentId, 'departmentId');
    const createdById = assertNonEmptyId(props.createdById, 'createdById');
    const title = validateTitle(props.title);
    const description = validateNonEmptyText(props.description, 'description');
    const requirements = validateNonEmptyText(
      props.requirements,
      'requirements',
    );
    const employmentType = validateEmploymentType(props.employmentType);
    const workLocation = validateWorkLocation(props.workLocation);
    const quota = validateQuota(props.quota);
    const publishedAt = props.publishedAt ?? null;
    const closingAt = props.applicationDeadlineAt ?? props.closingAt ?? null;
    const closedAt = props.closedAt ?? null;
    const closedById =
      props.closedById !== undefined && props.closedById !== null
        ? props.closedById.trim() || null
        : null;

    validateDateConsistency(publishedAt, closingAt);
    validateClosureConsistency(props.status, closedAt, closedById);

    this._id = id;
    this._departmentId = departmentId;
    this._title = title;
    this._slug = props.slug;
    this._description = description;
    this._requirements = requirements;
    this._employmentType = employmentType;
    this._workLocation = workLocation;
    this._quota = quota;
    this._status = props.status;
    this._publishedAt = publishedAt;
    this._applicationDeadlineAt = closingAt;
    this._closedAt = closedAt;
    this._closedById = closedById;
    this._createdById = createdById;
    this._createdAt = props.createdAt ?? new Date();
    this._updatedAt = props.updatedAt ?? new Date();
  }

  public get id(): string {
    return this._id;
  }

  public get departmentId(): string {
    return this._departmentId;
  }

  public get title(): string {
    return this._title;
  }

  public get slug(): VacancySlug {
    return this._slug;
  }

  public get description(): string {
    return this._description;
  }

  public get requirements(): string {
    return this._requirements;
  }

  public get employmentType(): EmploymentType {
    return this._employmentType;
  }

  public get workLocation(): string {
    return this._workLocation;
  }

  public get quota(): number | null {
    return this._quota;
  }

  public get status(): VacancyStatus {
    return this._status;
  }

  public get publishedAt(): Date | null {
    return this._publishedAt;
  }

  public get applicationDeadlineAt(): Date | null {
    return this._applicationDeadlineAt;
  }

  public get closingAt(): Date | null {
    return this._applicationDeadlineAt;
  }

  public get closedAt(): Date | null {
    return this._closedAt;
  }

  public get closedById(): string | null {
    return this._closedById;
  }

  public get createdById(): string {
    return this._createdById;
  }

  public get createdAt(): Date {
    return this._createdAt;
  }

  public get updatedAt(): Date {
    return this._updatedAt;
  }

  public isPublished(): boolean {
    return this._status === 'PUBLISHED';
  }

  public isClosed(): boolean {
    return this._status === 'CLOSED';
  }

  public isDraft(): boolean {
    return this._status === 'DRAFT';
  }

  public isArchived(): boolean {
    return this._status === 'ARCHIVED';
  }

  /**
   * Evaluates if the vacancy is currently open for public candidate application.
   */
  public isOpenForApplication(now: Date = new Date()): boolean {
    if (this._status !== 'PUBLISHED') {
      return false;
    }
    if (!this._publishedAt || this._publishedAt.getTime() > now.getTime()) {
      return false;
    }
    if (this._closedAt !== null) {
      return false;
    }
    // Exclusive deadline semantics:
    // Application is accepted ONLY when `now < applicationDeadlineAt`.
    // If `now >= applicationDeadlineAt` (including exact timestamp match), it is rejected.
    if (
      this._applicationDeadlineAt !== null &&
      now.getTime() >= this._applicationDeadlineAt.getTime()
    ) {
      return false;
    }
    return true;
  }

  public assertOpenForApplication(now: Date = new Date()): void {
    if (this._status === 'CLOSED') {
      throw new VacancyAlreadyClosedException(this._id);
    }
    if (this._status !== 'PUBLISHED') {
      throw new VacancyNotOpenForApplicationException(
        this._id,
        `Vacancy is in status "${this._status}", not PUBLISHED`,
      );
    }
    if (!this._publishedAt || this._publishedAt.getTime() > now.getTime()) {
      throw new VacancyNotOpenForApplicationException(
        this._id,
        'Vacancy publication date is in the future',
      );
    }
    if (this._closedAt !== null) {
      throw new VacancyNotOpenForApplicationException(
        this._id,
        'Vacancy has been closed',
      );
    }
    if (
      this._applicationDeadlineAt !== null &&
      now.getTime() >= this._applicationDeadlineAt.getTime()
    ) {
      throw new VacancyNotOpenForApplicationException(
        this._id,
        'Vacancy application deadline has reached or passed (exclusive deadline)',
      );
    }
  }

  /**
   * Transitions DRAFT -> PUBLISHED.
   * Rejects re-publishing an already PUBLISHED vacancy (OQ-4A2-04) without mutating timestamps.
   */
  public publish(
    at: Date = new Date(),
    scheduledPublishedAt?: Date | null,
  ): void {
    VacancyLifecyclePolicy.assertCanTransition(
      this._id,
      this._status,
      'PUBLISHED',
    );
    const effectivePublishedAt = scheduledPublishedAt ?? at;
    validateDateConsistency(effectivePublishedAt, this._applicationDeadlineAt);

    this._status = 'PUBLISHED';
    this._publishedAt = effectivePublishedAt;
    this._updatedAt = at;
  }

  /**
   * Transitions PUBLISHED -> CLOSED.
   * Validates closedById and `at` Date before mutating any entity state (R-01).
   */
  public close(closedById: string, at: Date = new Date()): void {
    const normalizedClosedById = assertNonEmptyId(closedById, 'closedById');
    if (!(at instanceof Date) || Number.isNaN(at.getTime())) {
      throw new InvalidDateRangeException('closedAt must be a valid Date.');
    }
    VacancyLifecyclePolicy.assertCanTransition(
      this._id,
      this._status,
      'CLOSED',
    );
    this._status = 'CLOSED';
    this._closedAt = at;
    this._closedById = normalizedClosedById;
    this._updatedAt = at;
  }

  /**
   * Transitions CLOSED -> ARCHIVED while preserving closedAt & closedById (R-01).
   */
  public archive(at: Date = new Date()): void {
    VacancyLifecyclePolicy.assertCanTransition(
      this._id,
      this._status,
      'ARCHIVED',
    );
    validateClosureConsistency('ARCHIVED', this._closedAt, this._closedById);
    this._status = 'ARCHIVED';
    this._updatedAt = at;
  }

  /**
   * Updates editable vacancy details for DRAFT and PUBLISHED vacancies.
   * - Rejects CLOSED (VacancyAlreadyClosedException) and ARCHIVED (InvalidVacancyTransitionException).
   * - Rejects slug mutation when status is PUBLISHED (OQ-4A2-03).
   * - Preserves status and publishedAt when editing a PUBLISHED vacancy (PO-EDIT-PUB).
   */
  public updateDetails(
    params: UpdateJobVacancyDetailsParams,
    at: Date = new Date(),
  ): void {
    if (this.isClosed()) {
      throw new VacancyAlreadyClosedException(this._id);
    }
    if (this.isArchived()) {
      throw new InvalidVacancyTransitionException(
        'ARCHIVED',
        'ARCHIVED',
        'Archived vacancy is read-only and cannot be edited',
      );
    }

    if (
      this.isPublished() &&
      params.slug !== undefined &&
      !params.slug.equals(this._slug)
    ) {
      throw new InvalidVacancyTransitionException(
        'PUBLISHED',
        'PUBLISHED',
        'Vacancy slug cannot be modified after publication',
      );
    }

    const nextDepartmentId =
      params.departmentId !== undefined
        ? assertNonEmptyId(params.departmentId, 'departmentId')
        : this._departmentId;
    const nextTitle =
      params.title !== undefined ? validateTitle(params.title) : this._title;
    const nextSlug = params.slug !== undefined ? params.slug : this._slug;
    const nextDescription =
      params.description !== undefined
        ? validateNonEmptyText(params.description, 'description')
        : this._description;
    const nextRequirements =
      params.requirements !== undefined
        ? validateNonEmptyText(params.requirements, 'requirements')
        : this._requirements;
    const nextEmploymentType =
      params.employmentType !== undefined
        ? validateEmploymentType(params.employmentType)
        : this._employmentType;
    const nextWorkLocation =
      params.workLocation !== undefined
        ? validateWorkLocation(params.workLocation)
        : this._workLocation;
    const nextQuota =
      params.quota !== undefined ? validateQuota(params.quota) : this._quota;
    const nextClosingAt =
      params.closingAt !== undefined
        ? params.closingAt
        : this._applicationDeadlineAt;

    validateDateConsistency(this._publishedAt, nextClosingAt);

    this._departmentId = nextDepartmentId;
    this._title = nextTitle;
    this._slug = nextSlug;
    this._description = nextDescription;
    this._requirements = nextRequirements;
    this._employmentType = nextEmploymentType;
    this._workLocation = nextWorkLocation;
    this._quota = nextQuota;
    this._applicationDeadlineAt = nextClosingAt;
    this._updatedAt = at;
  }
}
