import { InvalidPrivacyPolicyVersionException } from '../exceptions/privacy-policy.exceptions';

export const PRIVACY_POLICY_VERSION_MAX_LENGTH = 19;
export const PRIVACY_POLICY_VERSION_MAX_COMPONENT = 999_999_999;

// Canonical ASCII MAJOR.MINOR with max 9 digits per component, no leading zeros except single '0'
const CANONICAL_VERSION_REGEX =
  /^(0|[1-9][0-9]{0,8})\.(0|[1-9][0-9]{0,8})$/;

/**
 * Immutable Value Object representing a canonical Privacy Policy version (`MAJOR.MINOR`).
 * Accepts strictly canonical ASCII numeric strings (no silent trimming, no prefixes,
 * no leading zeros, no Unicode numerals, and rejects `0.0`).
 */
export class PrivacyPolicyVersion {
  private readonly value: string;
  public readonly major: number;
  public readonly minor: number;

  private constructor(value: string, major: number, minor: number) {
    this.value = value;
    this.major = major;
    this.minor = minor;
  }

  public static create(raw: string): PrivacyPolicyVersion {
    if (typeof raw !== 'string') {
      throw new InvalidPrivacyPolicyVersionException(
        'Privacy policy version must be a string.',
      );
    }

    // Explicitly reject control characters / trailing line terminators and surrounding whitespace
    if (
      raw.length === 0 ||
      raw.length > PRIVACY_POLICY_VERSION_MAX_LENGTH ||
      raw.includes('\n') ||
      raw.includes('\r')
    ) {
      throw new InvalidPrivacyPolicyVersionException(
        `Privacy policy version "${raw}" is invalid.`,
      );
    }

    const match = CANONICAL_VERSION_REGEX.exec(raw);
    if (!match) {
      throw new InvalidPrivacyPolicyVersionException(
        `Privacy policy version "${raw}" must match canonical MAJOR.MINOR format (ASCII digits, max 9 digits per component, no leading zeros or whitespace).`,
      );
    }

    const major = Number(match[1]);
    const minor = Number(match[2]);

    if (
      !Number.isSafeInteger(major) ||
      !Number.isSafeInteger(minor) ||
      major < 0 ||
      minor < 0 ||
      major > PRIVACY_POLICY_VERSION_MAX_COMPONENT ||
      minor > PRIVACY_POLICY_VERSION_MAX_COMPONENT
    ) {
      throw new InvalidPrivacyPolicyVersionException(
        `Privacy policy version "${raw}" components exceed supported integer bounds.`,
      );
    }

    if (major === 0 && minor === 0) {
      throw new InvalidPrivacyPolicyVersionException(
        'Privacy policy version "0.0" is prohibited.',
      );
    }

    return new PrivacyPolicyVersion(raw, major, minor);
  }

  public getValue(): string {
    return this.value;
  }

  public toString(): string {
    return this.value;
  }

  public equals(other: PrivacyPolicyVersion): boolean {
    return this.major === other.major && this.minor === other.minor;
  }

  /**
   * Pure numeric tuple comparison: returns -1 if this < other, 0 if equal, 1 if this > other.
   * Ensures `1.10 > 1.9` without floating-point conversion or lexicographical sorting.
   */
  public compare(other: PrivacyPolicyVersion): -1 | 0 | 1 {
    if (this.major !== other.major) {
      return this.major < other.major ? -1 : 1;
    }
    if (this.minor !== other.minor) {
      return this.minor < other.minor ? -1 : 1;
    }
    return 0;
  }

  /**
   * Advisory next-version suggestion based on the highest existing version across all statuses.
   * - Empty (`null` or empty list) -> `1.0`
   * - `minor < 999_999_999` -> `major.(minor + 1)`
   * - `minor === 999_999_999` and `major < 999_999_999` -> `(major + 1).0`
   * - `999999999.999999999` -> `null` (version space exhausted; never emits invalid version)
   */
  public static suggestNext(
    highestExisting: PrivacyPolicyVersion | null,
  ): PrivacyPolicyVersion | null {
    if (highestExisting === null) {
      return PrivacyPolicyVersion.create('1.0');
    }

    if (highestExisting.minor < PRIVACY_POLICY_VERSION_MAX_COMPONENT) {
      return PrivacyPolicyVersion.create(
        `${highestExisting.major}.${highestExisting.minor + 1}`,
      );
    }

    if (highestExisting.major < PRIVACY_POLICY_VERSION_MAX_COMPONENT) {
      return PrivacyPolicyVersion.create(`${highestExisting.major + 1}.0`);
    }

    return null;
  }

  public static suggestNextFromList(
    existingVersions: readonly PrivacyPolicyVersion[],
  ): PrivacyPolicyVersion | null {
    if (existingVersions.length === 0) {
      return PrivacyPolicyVersion.create('1.0');
    }
    let highest = existingVersions[0]!;
    for (let i = 1; i < existingVersions.length; i += 1) {
      const candidate = existingVersions[i]!;
      if (candidate.compare(highest) > 0) {
        highest = candidate;
      }
    }
    return PrivacyPolicyVersion.suggestNext(highest);
  }
}
