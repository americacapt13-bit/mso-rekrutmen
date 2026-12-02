import { InvalidEmailException } from '../exceptions/identity-access.exceptions';

/**
 * Value Object representing an immutable, normalized Email Address.
 * Invariant rules:
 * - Trims leading and trailing whitespace.
 * - Converts to lowercase.
 * - Strictly PRESERVES dots ('.') and plus signs ('+').
 * - Validates standard RFC email syntax.
 */
export class EmailAddress {
  private static readonly EMAIL_REGEX =
    /^[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)+$/;

  private readonly value: string;

  private constructor(normalizedEmail: string) {
    this.value = normalizedEmail;
  }

  public static create(rawEmail: string): EmailAddress {
    if (!rawEmail || typeof rawEmail !== 'string') {
      throw new InvalidEmailException(String(rawEmail));
    }

    const trimmed = rawEmail.trim();
    if (!trimmed || trimmed.length > 255) {
      throw new InvalidEmailException(trimmed);
    }

    const normalized = trimmed.toLowerCase();

    if (!EmailAddress.EMAIL_REGEX.test(normalized)) {
      throw new InvalidEmailException(normalized);
    }

    return new EmailAddress(normalized);
  }

  public getValue(): string {
    return this.value;
  }

  public equals(other?: EmailAddress | null): boolean {
    if (!other || !(other instanceof EmailAddress)) {
      return false;
    }
    return this.value === other.value;
  }

  public toString(): string {
    return this.value;
  }
}

