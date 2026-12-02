import { InvalidDepartmentInputException } from '../exceptions/vacancy.exceptions';
import { DepartmentCode } from '../value-objects/department-code.vo';

const MAX_DEPARTMENT_NAME_LENGTH = 100;

export interface DepartmentProps {
  id: string;
  name: string;
  code: DepartmentCode;
  description?: string | null;
  isActive?: boolean;
  createdAt?: Date;
  updatedAt?: Date;
}

export interface UpdateDepartmentDetailsParams {
  name: string;
  code: DepartmentCode;
  description: string | null;
}

function validateDepartmentName(rawName: string): string {
  if (typeof rawName !== 'string') {
    throw new InvalidDepartmentInputException(
      'Department name must be a non-empty string.',
    );
  }
  const trimmed = rawName.trim();
  if (trimmed.length === 0 || trimmed.length > MAX_DEPARTMENT_NAME_LENGTH) {
    throw new InvalidDepartmentInputException(
      `Department name must be between 1 and ${MAX_DEPARTMENT_NAME_LENGTH} characters.`,
    );
  }
  return trimmed;
}

function normalizeDescription(description?: string | null): string | null {
  if (description === undefined || description === null) {
    return null;
  }
  const trimmed = description.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/**
 * Domain Entity representing an internal Company Department.
 * Supports non-destructive activation/deactivation (no hard delete).
 */
export class Department {
  private readonly _id: string;
  private _name: string;
  private _code: DepartmentCode;
  private _description: string | null;
  private _isActive: boolean;
  private readonly _createdAt: Date;
  private _updatedAt: Date;

  constructor(props: DepartmentProps) {
    if (typeof props.id !== 'string' || props.id.trim().length === 0) {
      throw new InvalidDepartmentInputException('Department id is required.');
    }
    this._id = props.id;
    this._name = validateDepartmentName(props.name);
    this._code = props.code;
    this._description = normalizeDescription(props.description);
    this._isActive = props.isActive ?? true;
    this._createdAt = props.createdAt ?? new Date();
    this._updatedAt = props.updatedAt ?? new Date();
  }

  public get id(): string {
    return this._id;
  }

  public get name(): string {
    return this._name;
  }

  public get code(): DepartmentCode {
    return this._code;
  }

  public get description(): string | null {
    return this._description;
  }

  public get isActive(): boolean {
    return this._isActive;
  }

  public get createdAt(): Date {
    return this._createdAt;
  }

  public get updatedAt(): Date {
    return this._updatedAt;
  }

  /**
   * Updates department details. Returns true if any field actually changed.
   */
  public updateDetails(
    params: UpdateDepartmentDetailsParams,
    at: Date = new Date(),
  ): boolean {
    const nextName = validateDepartmentName(params.name);
    const nextDescription = normalizeDescription(params.description);
    const changed =
      nextName !== this._name ||
      !params.code.equals(this._code) ||
      nextDescription !== this._description;

    if (!changed) {
      return false;
    }

    this._name = nextName;
    this._code = params.code;
    this._description = nextDescription;
    this._updatedAt = at;
    return true;
  }

  /**
   * Idempotently activates the department. Returns true if state changed.
   */
  public activate(at: Date = new Date()): boolean {
    if (this._isActive) {
      return false;
    }
    this._isActive = true;
    this._updatedAt = at;
    return true;
  }

  /**
   * Idempotently deactivates the department. Returns true if state changed.
   */
  public deactivate(at: Date = new Date()): boolean {
    if (!this._isActive) {
      return false;
    }
    this._isActive = false;
    this._updatedAt = at;
    return true;
  }
}
