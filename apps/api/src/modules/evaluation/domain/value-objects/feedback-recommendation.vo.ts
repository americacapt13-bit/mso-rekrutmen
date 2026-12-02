import { InvalidFeedbackRecommendationException } from '../exceptions/evaluation.exceptions';

export type CanonicalFeedbackRecommendation =
  | 'STRONG_YES'
  | 'YES'
  | 'HOLD'
  | 'NO'
  | 'STRONG_NO';

/**
 * Value Object representing an Interviewer Evaluation Recommendation.
 * Canonical values: STRONG_YES, YES, HOLD, NO, STRONG_NO.
 * Transparently accepts and normalizes database hire aliases.
 */
export class FeedbackRecommendation {
  private static readonly CANONICAL_VALUES: readonly CanonicalFeedbackRecommendation[] = [
    'STRONG_YES',
    'YES',
    'HOLD',
    'NO',
    'STRONG_NO',
  ];

  private static readonly ALIAS_MAP: Record<string, CanonicalFeedbackRecommendation> = {
    STRONG_HIRE: 'STRONG_YES',
    HIRE: 'YES',
    HOLD: 'HOLD',
    NO_HIRE: 'NO',
    STRONG_NO_HIRE: 'STRONG_NO',
    STRONG_YES: 'STRONG_YES',
    YES: 'YES',
    NO: 'NO',
    STRONG_NO: 'STRONG_NO',
  };

  private readonly value: CanonicalFeedbackRecommendation;

  private constructor(recommendation: CanonicalFeedbackRecommendation) {
    this.value = recommendation;
  }

  public static getCanonicalValues(): readonly CanonicalFeedbackRecommendation[] {
    return FeedbackRecommendation.CANONICAL_VALUES;
  }

  public static create(raw: string): FeedbackRecommendation {
    if (!raw || typeof raw !== 'string') {
      throw new InvalidFeedbackRecommendationException(String(raw));
    }

    const normalized = raw.trim().toUpperCase();
    const mapped = FeedbackRecommendation.ALIAS_MAP[normalized];

    if (!mapped) {
      throw new InvalidFeedbackRecommendationException(raw);
    }

    return new FeedbackRecommendation(mapped);
  }

  public getValue(): CanonicalFeedbackRecommendation {
    return this.value;
  }

  public isPositive(): boolean {
    return this.value === 'STRONG_YES' || this.value === 'YES';
  }

  public isNegative(): boolean {
    return this.value === 'STRONG_NO' || this.value === 'NO';
  }

  public isHold(): boolean {
    return this.value === 'HOLD';
  }

  public equals(other?: FeedbackRecommendation | null): boolean {
    if (!other || !(other instanceof FeedbackRecommendation)) {
      return false;
    }
    return this.value === other.value;
  }

  public toString(): string {
    return this.value;
  }
}
