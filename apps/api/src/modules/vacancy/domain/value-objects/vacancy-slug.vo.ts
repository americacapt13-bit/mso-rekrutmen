import { InvalidVacancySlugException } from '../exceptions/vacancy.exceptions';

/**
 * Value Object representing a Vacancy URL Slug.
 * Invariants:
 * - Normalized lowercase string.
 * - Alphanumeric characters and hyphens only (`^[a-z0-9]+(?:-[a-z0-9]+)*$`).
 * - Length between 3 and 100 characters.
 */
export class VacancySlug {
  private static readonly SLUG_REGEX = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

  private readonly value: string;

  private constructor(slug: string) {
    this.value = slug;
  }

  public static create(rawSlug: string): VacancySlug {
    if (!rawSlug || typeof rawSlug !== 'string') {
      throw new InvalidVacancySlugException(String(rawSlug), 'Slug must be a non-empty string');
    }

    const trimmed = rawSlug.trim().toLowerCase();
    if (trimmed.length < 3 || trimmed.length > 100) {
      throw new InvalidVacancySlugException(
        trimmed,
        'Slug length must be between 3 and 100 characters'
      );
    }

    if (!VacancySlug.SLUG_REGEX.test(trimmed)) {
      throw new InvalidVacancySlugException(
        trimmed,
        'Slug may only contain lowercase letters, numbers, and hyphens without consecutive hyphens'
      );
    }

    return new VacancySlug(trimmed);
  }

  public static fromTitle(title: string, suffix?: string): VacancySlug {
    if (!title || typeof title !== 'string') {
      throw new InvalidVacancySlugException(String(title), 'Title must be a non-empty string');
    }

    const cleaned = title
      .toLowerCase()
      .trim()
      .replace(/[^a-z0-9\s-]/g, '')
      .replace(/[\s_]+/g, '-')
      .replace(/-+/g, '-')
      .replace(/^-|-$/g, '');

    const finalSlug = suffix ? `${cleaned}-${suffix.toLowerCase()}` : cleaned;
    return VacancySlug.create(finalSlug);
  }

  public getValue(): string {
    return this.value;
  }

  public equals(other?: VacancySlug | null): boolean {
    if (!other || !(other instanceof VacancySlug)) {
      return false;
    }
    return this.value === other.value;
  }

  public toString(): string {
    return this.value;
  }
}

