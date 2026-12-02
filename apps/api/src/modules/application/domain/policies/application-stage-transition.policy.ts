import {
  ApplicationStatus,
} from '../entities/application-stage-history.entity';
import {
  ApplicationTerminalStatusException,
  InvalidApplicationStageTransitionException,
  StageTransitionUnauthorizedException,
} from '../exceptions/application.exceptions';
import { ApplicationReapplicationPolicy } from './application-reapplication.policy';

export interface StageTransitionActor {
  id: string;
  roleSlug: string;
  isSuperAdmin?: boolean;
  isHRManager?: boolean;
  isRecruiter?: boolean;
  isInterviewer?: boolean;
}

/**
 * Domain Policy governing Application Stage transitions and Role-based Stage Restrictions.
 *
 * State Machine:
 *   SUBMITTED ----> SCREENING ----> SHORTLISTED ----> INTERVIEW ----> OFFER ----> HIRED
 *       |                |                |               |             |
 *       +----------------+----------------+---------------+-------------+-----> REJECTED (Terminal)
 *       |                |                |               |             |
 *       +----------------+----------------+---------------+-------------+-----> WITHDRAWN (Terminal)
 *
 * Invariant rules:
 * - Terminal statuses (REJECTED, WITHDRAWN, HIRED) cannot transition to any status.
 * - OFFER and HIRED transitions are exclusive to HR Manager (Strict Separation of Duties; Super Admin, Recruiter, and Custom Roles are forbidden).
 * - Interviewer cannot modify application stages under any circumstance.
 * - Arbitrary status leaps (e.g. SUBMITTED directly to OFFER) are forbidden.
 */
export class ApplicationStageTransitionPolicy {
  private static readonly ALLOWED_TRANSITIONS: Record<
    ApplicationStatus,
    readonly ApplicationStatus[]
  > = {
    SUBMITTED: ['SCREENING', 'REJECTED', 'WITHDRAWN'],
    SCREENING: ['SHORTLISTED', 'REJECTED', 'WITHDRAWN'],
    SHORTLISTED: ['INTERVIEW', 'REJECTED', 'WITHDRAWN'],
    INTERVIEW: ['OFFER', 'REJECTED', 'WITHDRAWN'],
    OFFER: ['HIRED', 'REJECTED', 'WITHDRAWN'],
    REJECTED: [],
    WITHDRAWN: [],
    HIRED: [],
  };

  public static isTransitionAllowed(
    fromStatus: ApplicationStatus,
    toStatus: ApplicationStatus
  ): boolean {
    if (fromStatus === toStatus) {
      return true;
    }
    const allowed = ApplicationStageTransitionPolicy.ALLOWED_TRANSITIONS[fromStatus];
    return allowed.includes(toStatus);
  }

  public static assertValidTransition(
    applicationId: string,
    fromStatus: ApplicationStatus,
    toStatus: ApplicationStatus,
    actor?: StageTransitionActor
  ): void {
    if (fromStatus === toStatus) {
      return;
    }

    // 1. Check terminal status immutability
    if (ApplicationReapplicationPolicy.isTerminalStatus(fromStatus)) {
      throw new ApplicationTerminalStatusException(applicationId, fromStatus);
    }

    // 2. Validate state machine path
    if (!ApplicationStageTransitionPolicy.isTransitionAllowed(fromStatus, toStatus)) {
      throw new InvalidApplicationStageTransitionException(
        fromStatus,
        toStatus,
        `Allowed transitions from "${fromStatus}" are: [${ApplicationStageTransitionPolicy.ALLOWED_TRANSITIONS[fromStatus].join(', ')}]`
      );
    }

    // 3. Validate actor role authorization if actor is provided
    if (actor) {
      ApplicationStageTransitionPolicy.assertActorAuthorized(actor, toStatus);
    }
  }

  public static assertActorAuthorized(
    actor: StageTransitionActor,
    targetStatus: ApplicationStatus
  ): void {
    const isInterviewer = actor.isInterviewer || actor.roleSlug === 'interviewer';
    if (isInterviewer) {
      throw new StageTransitionUnauthorizedException(
        actor.roleSlug,
        targetStatus,
        'Interviewers are strictly prohibited from modifying application stages'
      );
    }

    const isHRManager = actor.isHRManager || actor.roleSlug === 'hr-manager';

    // Strict Separation of Duties (PO Directive):
    // HR Manager is the SOLE role authorized to perform operational transitions into OFFER and HIRED.
    // Super Admin, Recruiter, and Custom Roles are strictly forbidden from OFFER and HIRED.
    if (targetStatus === 'OFFER' || targetStatus === 'HIRED') {
      if (!isHRManager) {
        throw new StageTransitionUnauthorizedException(
          actor.roleSlug,
          targetStatus,
          'Operational hiring decisions (OFFER and HIRED) are strictly and exclusively reserved for HR Manager. Super Admin, Recruiter, and Custom Roles are not authorized.'
        );
      }
      return;
    }

    const isSuperAdmin = actor.isSuperAdmin || actor.roleSlug === 'super-admin';
    if (isSuperAdmin) {
      return;
    }

    if (isHRManager) {
      return;
    }

    const isRecruiter = actor.isRecruiter || actor.roleSlug === 'recruiter';
    if (isRecruiter) {
      return;
    }
  }
}

