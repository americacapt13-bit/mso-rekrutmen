import { EmailAddress } from '../value-objects/email-address.vo';
import {
  UserDeactivatedException,
  UserDeletedException,
  UserPendingVerificationException,
  UserSuspendedException,
} from '../exceptions/identity-access.exceptions';

export const USER_STATUS = {
  ACTIVE: 'ACTIVE',
  PENDING_VERIFICATION: 'PENDING_VERIFICATION',
  SUSPENDED: 'SUSPENDED',
  DEACTIVATED: 'DEACTIVATED',
} as const;

export type UserStatus = (typeof USER_STATUS)[keyof typeof USER_STATUS];

export interface UserProps {
  id: string;
  email: EmailAddress;
  name: string;
  status: UserStatus;
  emailVerifiedAt?: Date | null;
  passwordChangedAt?: Date | null;
  lastLoginAt?: Date | null;
  createdAt: Date;
  updatedAt: Date;
  deletedAt?: Date | null;
}

/**
 * Domain Entity representing an Internal User (Employee / Staff).
 * Candidates are completely excluded from this entity.
 */
export class User {
  private readonly _id: string;
  private _email: EmailAddress;
  private _name: string;
  private _status: UserStatus;
  private _emailVerifiedAt: Date | null;
  private _passwordChangedAt: Date | null;
  private _lastLoginAt: Date | null;
  private readonly _createdAt: Date;
  private _updatedAt: Date;
  private _deletedAt: Date | null;

  constructor(props: UserProps) {
    this._id = props.id;
    this._email = props.email;
    this._name = props.name;
    this._status = props.status;
    this._emailVerifiedAt = props.emailVerifiedAt ?? null;
    this._passwordChangedAt = props.passwordChangedAt ?? null;
    this._lastLoginAt = props.lastLoginAt ?? null;
    this._createdAt = props.createdAt;
    this._updatedAt = props.updatedAt;
    this._deletedAt = props.deletedAt ?? null;
  }

  public get id(): string {
    return this._id;
  }

  public get email(): EmailAddress {
    return this._email;
  }

  public get name(): string {
    return this._name;
  }

  public get status(): UserStatus {
    return this._status;
  }

  public get emailVerifiedAt(): Date | null {
    return this._emailVerifiedAt;
  }

  public get passwordChangedAt(): Date | null {
    return this._passwordChangedAt;
  }

  public get lastLoginAt(): Date | null {
    return this._lastLoginAt;
  }

  public get createdAt(): Date {
    return this._createdAt;
  }

  public get updatedAt(): Date {
    return this._updatedAt;
  }

  public get deletedAt(): Date | null {
    return this._deletedAt;
  }

  public isActive(): boolean {
    return this._status === 'ACTIVE' && this._deletedAt === null;
  }

  public isSuspended(): boolean {
    return this._status === 'SUSPENDED';
  }

  public isDeactivated(): boolean {
    return this._status === 'DEACTIVATED';
  }

  public isPendingVerification(): boolean {
    return this._status === 'PENDING_VERIFICATION';
  }

  public isDeleted(): boolean {
    return this._deletedAt !== null;
  }

  public canAuthenticate(): boolean {
    return this.isActive();
  }

  /**
   * Asserts whether user satisfies all prerequisites for authentication.
   * Throws explicit domain exception with precise reason if invalid.
   */
  public ensureCanAuthenticate(): void {
    if (this._deletedAt !== null) {
      throw new UserDeletedException();
    }
    if (this._status === 'SUSPENDED') {
      throw new UserSuspendedException();
    }
    if (this._status === 'DEACTIVATED') {
      throw new UserDeactivatedException();
    }
    if (this._status === 'PENDING_VERIFICATION') {
      throw new UserPendingVerificationException();
    }
  }

  public activate(now: Date = new Date()): void {
    this._status = 'ACTIVE';
    this._updatedAt = now;
  }

  public suspend(now: Date = new Date()): void {
    this._status = 'SUSPENDED';
    this._updatedAt = now;
  }

  public deactivate(now: Date = new Date()): void {
    this._status = 'DEACTIVATED';
    this._updatedAt = now;
  }

  public recordLogin(at: Date = new Date()): void {
    this.ensureCanAuthenticate();
    this._lastLoginAt = at;
    this._updatedAt = at;
  }

  public recordPasswordChange(at: Date = new Date()): void {
    this._passwordChangedAt = at;
    this._updatedAt = at;
  }

  public updateEmail(newEmail: EmailAddress, at: Date = new Date()): void {
    this._email = newEmail;
    this._updatedAt = at;
  }

  public updateName(name: string, at: Date = new Date()): void {
    const trimmed = name.trim();
    if (!trimmed) {
      throw new Error('User name cannot be empty');
    }
    this._name = trimmed;
    this._updatedAt = at;
  }

  public softDelete(at: Date = new Date()): void {
    this._deletedAt = at;
    this._updatedAt = at;
  }
}
