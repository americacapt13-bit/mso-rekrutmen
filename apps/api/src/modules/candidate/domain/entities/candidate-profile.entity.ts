import { EmailAddress } from '../../../identity-access/domain/value-objects/email-address.vo';
import { CandidateIdentity } from '../value-objects/candidate-identity.vo';
import { CandidateDeletionNotAllowedException } from '../exceptions/candidate.exceptions';

export interface CandidateProfileProps {
  id: string;
  userId?: string | null;
  name: string;
  email: EmailAddress;
  phone?: string | null;
  headline?: string | null;
  createdAt?: Date;
  updatedAt?: Date;
}

/**
 * Domain Entity representing a Candidate Profile.
 * Invariant rules:
 * - Independent of internal Users (userId is nullable on MVP).
 * - Identifies uniquely by normalized email.
 * - Standard CRUD deletion is explicitly blocked to protect historical applications and audit trails.
 */
export class CandidateProfile {
  private readonly _id: string;
  private _userId: string | null;
  private _name: string;
  private _email: EmailAddress;
  private _phone: string | null;
  private _headline: string | null;
  private readonly _createdAt: Date;
  private _updatedAt: Date;

  constructor(props: CandidateProfileProps) {
    this._id = props.id;
    this._userId = props.userId ?? null;
    this._name = props.name.trim();
    this._email = props.email;
    this._phone = props.phone?.trim() ?? null;
    this._headline = props.headline?.trim() ?? null;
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
      headline: null,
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

  public get headline(): string | null {
    return this._headline;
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

  public updateDetails(
    name: string,
    phone?: string | null,
    headline?: string | null,
    at: Date = new Date()
  ): void {
    const trimmedName = name.trim();
    if (!trimmedName) {
      throw new Error('Candidate name cannot be empty');
    }
    this._name = trimmedName;
    this._phone = phone ? phone.trim() : null;
    this._headline = headline ? headline.trim() : null;
    this._updatedAt = at;
  }

  /**
   * Hard business invariant: Candidates cannot be deleted via normal CRUD operations.
   */
  public delete(): never {
    throw new CandidateDeletionNotAllowedException(this._id);
  }
}
