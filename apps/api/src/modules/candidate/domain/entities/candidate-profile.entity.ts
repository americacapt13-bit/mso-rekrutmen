import { EmailAddress } from '../../../identity-access/domain/value-objects/email-address.vo';
import { CandidateIdentity } from '../value-objects/candidate-identity.vo';
import {
  CandidateDeletionNotAllowedException,
  InvalidCandidateNameException,
  InvalidCandidatePhoneException,
} from '../exceptions/candidate.exceptions';

export interface CandidateProfileProps {
  id: string;
  userId?: string | null;
  name: string;
  email: EmailAddress;
  phone?: string | null;
  dateOfBirth?: Date | null;
  address?: string | null;
  linkedinUrl?: string | null;
  portfolioUrl?: string | null;
  summary?: string | null;
  /**
   * @deprecated Compatibility alias for `summary`.
   * When both `summary` and `headline` are provided, `summary` takes precedence.
   */
  headline?: string | null;
  createdAt?: Date;
  updatedAt?: Date;
}

function normalizeOptionalString(value?: string | null): string | null {
  if (value === undefined || value === null) {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/**
 * Domain Entity representing a Candidate Profile.
 * Invariant rules:
 * - Independent of internal Users (userId is nullable on MVP).
 * - Identifies uniquely by normalized email.
 * - Preserves all persisted database profile fields losslessly during rehydration and updates.
 * - Standard CRUD deletion is explicitly blocked to protect historical applications and audit trails.
 */
export class CandidateProfile {
  private readonly _id: string;
  private _userId: string | null;
  private _name: string;
  private _email: EmailAddress;
  private _phone: string | null;
  private _dateOfBirth: Date | null;
  private _address: string | null;
  private _linkedinUrl: string | null;
  private _portfolioUrl: string | null;
  private _summary: string | null;
  private readonly _createdAt: Date;
  private _updatedAt: Date;

  constructor(props: CandidateProfileProps) {
    this._id = props.id;
    this._userId = props.userId ?? null;
    this._name = props.name.trim();
    this._email = props.email;
    this._phone = normalizeOptionalString(props.phone);
    this._dateOfBirth = props.dateOfBirth ? new Date(props.dateOfBirth.getTime()) : null;
    this._address = normalizeOptionalString(props.address);
    this._linkedinUrl = normalizeOptionalString(props.linkedinUrl);
    this._portfolioUrl = normalizeOptionalString(props.portfolioUrl);
    this._summary =
      props.summary !== undefined
        ? normalizeOptionalString(props.summary)
        : normalizeOptionalString(props.headline);
    this._createdAt = props.createdAt ?? new Date();
    this._updatedAt = props.updatedAt ?? new Date();
  }

  public static createFromIdentity(
    id: string,
    identity: CandidateIdentity,
    userId?: string | null,
    now: Date = new Date()
  ): CandidateProfile {
    return new CandidateProfile({
      id,
      userId: userId ?? null,
      name: identity.name,
      email: identity.email,
      phone: identity.phone,
      dateOfBirth: null,
      address: null,
      linkedinUrl: null,
      portfolioUrl: null,
      summary: null,
      createdAt: now,
      updatedAt: now,
    });
  }

  public get id(): string {
    return this._id;
  }

  public get userId(): string | null {
    return this._userId;
  }

  public get name(): string {
    return this._name;
  }

  public get email(): EmailAddress {
    return this._email;
  }

  public get phone(): string | null {
    return this._phone;
  }

  public get dateOfBirth(): Date | null {
    return this._dateOfBirth ? new Date(this._dateOfBirth.getTime()) : null;
  }

  public get address(): string | null {
    return this._address;
  }

  public get linkedinUrl(): string | null {
    return this._linkedinUrl;
  }

  public get portfolioUrl(): string | null {
    return this._portfolioUrl;
  }

  public get summary(): string | null {
    return this._summary;
  }

  /**
   * @deprecated Alias for `summary` retained for backward compatibility.
   */
  public get headline(): string | null {
    return this._summary;
  }

  public get createdAt(): Date {
    return this._createdAt;
  }

  public get updatedAt(): Date {
    return this._updatedAt;
  }

  public isGuestCandidate(): boolean {
    return this._userId === null;
  }

  public linkToUser(userId: string, at: Date = new Date()): void {
    this._userId = userId;
    this._updatedAt = at;
  }

  public updateEmail(newEmail: EmailAddress, at: Date = new Date()): void {
    this._email = newEmail;
    this._updatedAt = at;
  }

  /**
   * Updates core candidate details while preserving existing profile fields
   * (`dateOfBirth`, `address`, `linkedinUrl`, `portfolioUrl`).
   * The third parameter (`summaryOrHeadline`) maps to `summary` for backward compatibility.
   */
  public updateDetails(
    name: string,
    phone?: string | null,
    summaryOrHeadline?: string | null,
    at: Date = new Date()
  ): void {
    const trimmedName = name.trim();
    if (trimmedName.length < CandidateIdentity.MIN_NAME_LENGTH) {
      throw new InvalidCandidateNameException(
        `Name must be at least ${CandidateIdentity.MIN_NAME_LENGTH} characters`,
      );
    }
    if (trimmedName.length > CandidateIdentity.MAX_NAME_LENGTH) {
      throw new InvalidCandidateNameException(
        `Name cannot exceed ${CandidateIdentity.MAX_NAME_LENGTH} characters`,
      );
    }

    const normalizedPhone = normalizeOptionalString(phone);
    if (normalizedPhone && normalizedPhone.length > CandidateIdentity.MAX_PHONE_LENGTH) {
      throw new InvalidCandidatePhoneException(
        `Phone cannot exceed ${CandidateIdentity.MAX_PHONE_LENGTH} characters`,
      );
    }

    this._name = trimmedName;
    this._phone = normalizedPhone;
    this._summary = normalizeOptionalString(summaryOrHeadline);
    this._updatedAt = at;
  }

  /**
   * Hard business invariant: Candidates cannot be deleted via normal CRUD operations.
   */
  public delete(): never {
    throw new CandidateDeletionNotAllowedException(this._id);
  }
}
