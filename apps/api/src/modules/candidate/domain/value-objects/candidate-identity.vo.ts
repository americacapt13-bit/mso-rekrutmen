import { EmailAddress } from '../../../identity-access/domain/value-objects/email-address.vo';
import {
  InvalidCandidateNameException,
  InvalidCandidatePhoneException,
} from '../exceptions/candidate.exceptions';

export interface CandidateIdentityProps {
  name: string;
  email: EmailAddress;
  phone?: string | null;
}

/**
 * Value Object representing a Candidate's Public Identity.
 * Invariant rules:
 * - Candidate name must be trimmed and 2–255 characters.
 * - Email must be a valid, normalized EmailAddress instance (max 255 chars).
 * - Phone is optional; when provided and non-blank, trimmed and max 30 characters.
 */
export class CandidateIdentity {
  public static readonly MIN_NAME_LENGTH = 2;
  public static readonly MAX_NAME_LENGTH = 255;
  public static readonly MAX_EMAIL_LENGTH = 255;
  public static readonly MAX_PHONE_LENGTH = 30;

  private readonly _name: string;
  private readonly _email: EmailAddress;
  private readonly _phone: string | null;

  private constructor(name: string, email: EmailAddress, phone?: string | null) {
    this._name = name;
    this._email = email;
    this._phone = phone ?? null;
  }

  public static create(props: {
    name: string;
    email: EmailAddress | string;
    phone?: string | null;
  }): CandidateIdentity {
    if (!props.name || typeof props.name !== 'string') {
      throw new InvalidCandidateNameException('Name must be a non-empty string');
    }

    const trimmedName = props.name.trim();
    if (trimmedName.length === 0) {
      throw new InvalidCandidateNameException('Name cannot be empty or blank whitespace');
    }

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

    const email =
      props.email instanceof EmailAddress
        ? props.email
        : EmailAddress.create(props.email);

    let sanitizedPhone: string | null = null;
    if (props.phone !== undefined && props.phone !== null) {
      if (typeof props.phone !== 'string') {
        throw new InvalidCandidatePhoneException('Phone must be a string');
      }

      const trimmedPhone = props.phone.trim();
      if (trimmedPhone.length > CandidateIdentity.MAX_PHONE_LENGTH) {
        throw new InvalidCandidatePhoneException(
          `Phone cannot exceed ${CandidateIdentity.MAX_PHONE_LENGTH} characters`,
        );
      }

      if (trimmedPhone.length > 0) {
        sanitizedPhone = trimmedPhone;
      }
    }

    return new CandidateIdentity(trimmedName, email, sanitizedPhone);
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

  public equals(other?: CandidateIdentity | null): boolean {
    if (!other || !(other instanceof CandidateIdentity)) {
      return false;
    }
    return (
      this._name === other._name &&
      this._email.equals(other._email) &&
      this._phone === other._phone
    );
  }
}
