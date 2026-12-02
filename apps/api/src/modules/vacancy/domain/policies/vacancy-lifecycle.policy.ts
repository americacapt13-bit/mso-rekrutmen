import {
  InvalidVacancyTransitionException,
  VacancyAlreadyClosedException,
} from '../exceptions/vacancy.exceptions';

export type VacancyStatus = 'DRAFT' | 'PUBLISHED' | 'CLOSED' | 'ARCHIVED';

/**
 * Domain Policy governing Job Vacancy Lifecycle transitions (Stage 4A.2 Final).
 * Strict one-way state machine (OQ-4A1-01):
 *   DRAFT ---> PUBLISHED ---> CLOSED ---> ARCHIVED
 *
 * Invariant rules:
 * - No backward transitions (PUBLISHED -> DRAFT / unpublish is forbidden).
 * - Same-status transitions are rejected (e.g. PUBLISHED -> PUBLISHED rejected per OQ-4A2-04).
 * - CLOSED is strictly terminal for publication (cannot transition to PUBLISHED, DRAFT, or CLOSED).
 * - ARCHIVED is permanently terminal.
 * - Legacy OPEN and PAUSED statuses are eliminated and forbidden.
 */
export class VacancyLifecyclePolicy {
  private static readonly ALLOWED_TRANSITIONS: Record<
    VacancyStatus,
    readonly VacancyStatus[]
  > = {
    DRAFT: ['PUBLISHED'],
    PUBLISHED: ['CLOSED'],
    CLOSED: ['ARCHIVED'],
    ARCHIVED: [],
  };

  public static isTransitionAllowed(
    fromStatus: VacancyStatus,
    toStatus: VacancyStatus,
  ): boolean {
    if (fromStatus === toStatus) {
      return false;
    }
    const allowedTargets = VacancyLifecyclePolicy.ALLOWED_TRANSITIONS[fromStatus];
    return allowedTargets.includes(toStatus);
  }

  public static assertCanTransition(
    vacancyId: string,
    fromStatus: VacancyStatus,
    toStatus: VacancyStatus,
  ): void {
    if (
      fromStatus === 'CLOSED' &&
      (toStatus === 'PUBLISHED' || toStatus === 'DRAFT' || toStatus === 'CLOSED')
    ) {
      throw new VacancyAlreadyClosedException(vacancyId);
    }

    if (fromStatus === 'ARCHIVED') {
      throw new InvalidVacancyTransitionException(
        fromStatus,
        toStatus,
        'ARCHIVED is a terminal state and cannot transition to any other status',
      );
    }

    if (fromStatus === toStatus) {
      throw new InvalidVacancyTransitionException(
        fromStatus,
        toStatus,
        `Vacancy is already in status "${fromStatus}"`,
      );
    }

    const allowed = VacancyLifecyclePolicy.isTransitionAllowed(
      fromStatus,
      toStatus,
    );
    if (!allowed) {
      throw new InvalidVacancyTransitionException(
        fromStatus,
        toStatus,
        `Allowed transitions from "${fromStatus}" are: [${VacancyLifecyclePolicy.ALLOWED_TRANSITIONS[fromStatus].join(', ')}]`,
      );
    }
  }
}
