import {
  ActiveApplicationStatus,
  ApplicationStatus,
} from '../entities/application-stage-history.entity';
import {
  ApplicationAlreadyActiveException,
  ApplicationCannotBeReappliedException,
} from '../exceptions/application.exceptions';

export interface ExistingApplicationSummary {
  id: string;
  candidateId: string;
  vacancyId: string;
  status: ApplicationStatus;
  appliedAt?: Date;
  createdAt: Date;
}

function compareLatestFirst(
  a: ExistingApplicationSummary,
  b: ExistingApplicationSummary,
): number {
  const aApplied = (a.appliedAt ?? a.createdAt).getTime();
  const bApplied = (b.appliedAt ?? b.createdAt).getTime();
  if (bApplied !== aApplied) {
    return bApplied - aApplied;
  }

  const aCreated = a.createdAt.getTime();
  const bCreated = b.createdAt.getTime();
  if (bCreated !== aCreated) {
    return bCreated - aCreated;
  }

  if (b.id > a.id) return 1;
  if (b.id < a.id) return -1;
  return 0;
}

export const ACTIVE_APPLICATION_STATUSES: readonly ActiveApplicationStatus[] = [
  'SUBMITTED',
  'SCREENING',
  'SHORTLISTED',
  'INTERVIEW',
  'OFFER',
] as const;

export const TERMINAL_APPLICATION_STATUSES: readonly ApplicationStatus[] = [
  'REJECTED',
  'WITHDRAWN',
  'HIRED',
] as const;

/**
 * Domain Policy governing candidate Re-Application behavior.
 * Invariant rules:
 * - A candidate may re-apply to the same vacancy ONLY if their previous application was REJECTED.
 * - If any active application exists, re-application is blocked (ApplicationAlreadyActiveException).
 * - If the latest application is WITHDRAWN or HIRED, re-application is permanently rejected.
 * - When permitted, re-application generates a brand new application record without altering previous records.
 */
export class ApplicationReapplicationPolicy {
  public static isActiveStatus(status: ApplicationStatus): status is ActiveApplicationStatus {
    return (ACTIVE_APPLICATION_STATUSES as readonly string[]).includes(status);
  }

  public static isTerminalStatus(status: ApplicationStatus): boolean {
    return (TERMINAL_APPLICATION_STATUSES as readonly string[]).includes(status);
  }

  public static canReapply(
    _candidateId: string,
    _vacancyId: string,
    existingApplications: ExistingApplicationSummary[]
  ): { allowed: boolean; reason?: string } {
    if (!existingApplications || existingApplications.length === 0) {
      return { allowed: true };
    }

    // 1. Check if there is an active application
    const activeApp = existingApplications.find((app) =>
      ApplicationReapplicationPolicy.isActiveStatus(app.status)
    );
    if (activeApp) {
      return {
        allowed: false,
        reason: `Candidate already has an active application (status: ${activeApp.status})`,
      };
    }

    // 2. Sort by createdAt descending to get the latest application
    const sorted = [...existingApplications].sort(compareLatestFirst);
    const latest = sorted[0];
    if (!latest) {
      return { allowed: true };
    }

    // 3. Evaluate terminal statuses
    if (latest.status === 'REJECTED') {
      return { allowed: true };
    }

    if (latest.status === 'WITHDRAWN') {
      return {
        allowed: false,
        reason: 'Candidates whose latest application was WITHDRAWN cannot reapply to the same vacancy',
      };
    }

    if (latest.status === 'HIRED') {
      return {
        allowed: false,
        reason: 'Candidates who have already been HIRED cannot reapply to the same vacancy',
      };
    }

    return { allowed: false, reason: 'Unknown application status evaluation' };
  }

  public static assertCanReapply(
    candidateId: string,
    vacancyId: string,
    existingApplications: ExistingApplicationSummary[]
  ): void {
    if (!existingApplications || existingApplications.length === 0) {
      return;
    }

    const activeApp = existingApplications.find((app) =>
      ApplicationReapplicationPolicy.isActiveStatus(app.status)
    );
    if (activeApp) {
      throw new ApplicationAlreadyActiveException(
        candidateId,
        vacancyId,
        activeApp.status
      );
    }

    const sorted = [...existingApplications].sort(compareLatestFirst);
    const latest = sorted[0];
    if (!latest) {
      return;
    }

    if (latest.status === 'REJECTED') {
      return;
    }

    if (latest.status === 'WITHDRAWN' || latest.status === 'HIRED') {
      throw new ApplicationCannotBeReappliedException(
        candidateId,
        vacancyId,
        latest.status
      );
    }
  }
}
