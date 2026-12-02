import { InvalidApplicationNumberException } from '../exceptions/application.exceptions';

/**
 * Value Object representing a canonical Application Number.
 * Format: APP-YYYYMMDD-XXXXX
 * Example: APP-20261111-00001
 */
export class ApplicationNumber {
  private static readonly REGEX = /^APP-\d{8}-[A-Z0-9]{5}$/;

  private readonly value: string;

  private constructor(applicationNumber: string) {
    this.value = applicationNumber;
  }

  public static create(rawNumber: string): ApplicationNumber {
    if (!rawNumber || typeof rawNumber !== 'string') {
      throw new InvalidApplicationNumberException(
        String(rawNumber),
        'Application number must be a non-empty string'
      );
    }

    const trimmed = rawNumber.trim().toUpperCase();
    if (!ApplicationNumber.REGEX.test(trimmed)) {
      throw new InvalidApplicationNumberException(
        trimmed,
        'Application number must strictly match the canonical format APP-YYYYMMDD-XXXXX'
      );
    }

    return new ApplicationNumber(trimmed);
  }

  /**
   * Constructs an ApplicationNumber from a date and a 5-character uppercase alphanumeric suffix.
   * Note: The cryptographically secure random generator itself resides in Application Layer port / Infrastructure adapter.
   */
  public static fromParts(date: Date, randomSuffix: string): ApplicationNumber {
    const year = date.getUTCFullYear();
    const month = String(date.getUTCMonth() + 1).padStart(2, '0');
    const day = String(date.getUTCDate()).padStart(2, '0');
    const datePart = `${year}${month}${day}`;
    const cleanSuffix = randomSuffix.trim().toUpperCase();

    return ApplicationNumber.create(`APP-${datePart}-${cleanSuffix}`);
  }

  public static generate(date: Date = new Date(), suffix: string = 'A1B2C'): ApplicationNumber {
    return ApplicationNumber.fromParts(date, suffix);
  }

  public getValue(): string {
    return this.value;
  }

  public equals(other?: ApplicationNumber | null): boolean {
    if (!other || !(other instanceof ApplicationNumber)) {
      return false;
    }
    return this.value === other.value;
  }

  public toString(): string {
    return this.value;
  }
}

