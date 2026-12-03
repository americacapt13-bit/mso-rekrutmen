import { InvalidApplicationNumberException } from '../exceptions/application.exceptions';

const WIB_OFFSET_MS = 7 * 60 * 60 * 1000;

function isValidCalendarDate(year: number, month: number, day: number): boolean {
  if (month < 1 || month > 12 || day < 1 || day > 31) {
    return false;
  }
  const candidate = new Date(Date.UTC(year, month - 1, day));
  return (
    candidate.getUTCFullYear() === year &&
    candidate.getUTCMonth() === month - 1 &&
    candidate.getUTCDate() === day
  );
}

/**
 * Value Object representing a canonical Application Number.
 *
 * Approved canonical format (Decision PO-4B.5-02):
 *   `MSO-YYMMDD-XXXXX` (16 chars, date in Asia/Jakarta WIB UTC+7, 5 uppercase A-Z0-9 suffix)
 *   Example: `MSO-261203-A7K2P`
 *
 * Historical compatibility:
 *   Safe rehydration of previously persisted `APP-YYYYMMDD-XXXXX` numbers is preserved.
 */
export class ApplicationNumber {
  public static readonly CANONICAL_MSO_REGEX = /^MSO-(\d{2})(\d{2})(\d{2})-[A-Z0-9]{5}$/;
  public static readonly LEGACY_APP_REGEX = /^APP-(\d{4})(\d{2})(\d{2})-[A-Z0-9]{5}$/;

  private readonly value: string;

  private constructor(applicationNumber: string) {
    this.value = applicationNumber;
  }

  public static create(rawNumber: string): ApplicationNumber {
    if (!rawNumber || typeof rawNumber !== 'string') {
      throw new InvalidApplicationNumberException(
        String(rawNumber),
        'Application number must be a non-empty string',
      );
    }

    const trimmed = rawNumber.trim().toUpperCase();
    const msoMatch = ApplicationNumber.CANONICAL_MSO_REGEX.exec(trimmed);
    if (msoMatch && msoMatch[1] && msoMatch[2] && msoMatch[3]) {
      const year = 2000 + Number.parseInt(msoMatch[1], 10);
      const month = Number.parseInt(msoMatch[2], 10);
      const day = Number.parseInt(msoMatch[3], 10);
      if (!isValidCalendarDate(year, month, day)) {
        throw new InvalidApplicationNumberException(
          trimmed,
          'Application number contains an invalid calendar date',
        );
      }
      return new ApplicationNumber(trimmed);
    }

    const legacyMatch = ApplicationNumber.LEGACY_APP_REGEX.exec(trimmed);
    if (legacyMatch && legacyMatch[1] && legacyMatch[2] && legacyMatch[3]) {
      const year = Number.parseInt(legacyMatch[1], 10);
      const month = Number.parseInt(legacyMatch[2], 10);
      const day = Number.parseInt(legacyMatch[3], 10);
      if (!isValidCalendarDate(year, month, day)) {
        throw new InvalidApplicationNumberException(
          trimmed,
          'Application number contains an invalid calendar date',
        );
      }
      return new ApplicationNumber(trimmed);
    }

    throw new InvalidApplicationNumberException(
      trimmed,
      'Application number must match canonical format MSO-YYMMDD-XXXXX (or legacy APP-YYYYMMDD-XXXXX)',
    );
  }

  /**
   * Constructs a new canonical `MSO-YYMMDD-XXXXX` ApplicationNumber from a timestamp
   * converted explicitly to `Asia/Jakarta` (WIB, UTC+7) and a 5-character uppercase alphanumeric suffix.
   * Cryptographically secure random generation resides in the Infrastructure Layer adapter.
   */
  public static fromParts(date: Date, randomSuffix: string): ApplicationNumber {
    if (!(date instanceof Date) || Number.isNaN(date.getTime())) {
      throw new InvalidApplicationNumberException(
        String(date),
        'Date must be a valid Date instance',
      );
    }

    // Asia/Jakarta (WIB) is fixed UTC+7 with no daylight saving time.
    const wibDate = new Date(date.getTime() + WIB_OFFSET_MS);
    const yearTwoDigit = String(wibDate.getUTCFullYear() % 100).padStart(2, '0');
    const month = String(wibDate.getUTCMonth() + 1).padStart(2, '0');
    const day = String(wibDate.getUTCDate()).padStart(2, '0');
    const datePart = `${yearTwoDigit}${month}${day}`;
    const cleanSuffix = randomSuffix.trim().toUpperCase();

    return ApplicationNumber.create(`MSO-${datePart}-${cleanSuffix}`);
  }

  public static generate(
    date: Date = new Date(),
    suffix: string = 'A1B2C',
  ): ApplicationNumber {
    return ApplicationNumber.fromParts(date, suffix);
  }

  public isCanonicalMsoFormat(): boolean {
    return ApplicationNumber.CANONICAL_MSO_REGEX.test(this.value);
  }

  public isLegacyFormat(): boolean {
    return ApplicationNumber.LEGACY_APP_REGEX.test(this.value);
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

