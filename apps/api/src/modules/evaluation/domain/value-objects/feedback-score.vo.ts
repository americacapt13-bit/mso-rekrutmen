import { InvalidFeedbackScoreException } from '../exceptions/evaluation.exceptions';

/**
 * Value Object representing an Interview Evaluation Score.
 * Invariant:
 * - Must be an integer between 1 and 5 inclusive.
 */
export class FeedbackScore {
  private readonly value: number;

  private constructor(score: number) {
    this.value = score;
  }

  public static create(score: number): FeedbackScore {
    if (typeof score !== 'number' || !Number.isInteger(score) || score < 1 || score > 5) {
      throw new InvalidFeedbackScoreException(score);
    }
    return new FeedbackScore(score);
  }

  public getValue(): number {
    return this.value;
  }

  public equals(other?: FeedbackScore | null): boolean {
    if (!other || !(other instanceof FeedbackScore)) {
      return false;
    }
    return this.value === other.value;
  }
}

