import { InvalidDepartmentCodeException } from '../exceptions/vacancy.exceptions';

/**
 * Value Object representing a canonical Department Code.
 * Aligned 1:1 with PostgreSQL CHECK constraint `chk_departments_code_format` (R-03):
 * - Normalized via trim().toUpperCase().
 * - Length between 2 and 20 characters.
 * - Matches `^[A-Z0-9]+(?:[-_][A-Z0-9]+)*$` (no leading, trailing, or consecutive separators).
 */
export class DepartmentCode {
  private static readonly CODE_REGEX = /^[A-Z0-9]+(?:[-_][A-Z0-9]+)*$/;
  private static readonly MIN_LENGTH = 2;
  private static readonly MAX_LENGTH = 20;

  private readonly value: string;

  private constructor(code: string) {
    this.value = code;
  }

  public static create(rawCode: string): DepartmentCode {
    if (typeof rawCode !== 'string' || rawCode.trim().length === 0) {
      throw new InvalidDepartmentCodeException(
        String(rawCode),
        'Department code must be a non-empty string',
      );
    }

    const normalized = rawCode.trim().toUpperCase();
    if (
      normalized.length < DepartmentCode.MIN_LENGTH ||
      normalized.length > DepartmentCode.MAX_LENGTH
    ) {
      throw new InvalidDepartmentCodeException(
        normalized,
        `Department code length must be between ${DepartmentCode.MIN_LENGTH} and ${DepartmentCode.MAX_LENGTH} characters`,
      );
    }

    if (!DepartmentCode.CODE_REGEX.test(normalized)) {
      throw new InvalidDepartmentCodeException(
        normalized,
        'Department code may only contain uppercase letters, digits, and single non-leading/non-trailing hyphens or underscores',
      );
    }

    return new DepartmentCode(normalized);
  }

  public getValue(): string {
    return this.value;
  }

  public equals(other?: DepartmentCode | null): boolean {
    if (!other || !(other instanceof DepartmentCode)) {
      return false;
    }
    return this.value === other.value;
  }

  public toString(): string {
    return this.value;
  }
}
