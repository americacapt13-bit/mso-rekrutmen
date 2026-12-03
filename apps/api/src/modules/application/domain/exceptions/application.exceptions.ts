import { DomainException } from '../../../../common/domain/exceptions/domain.exception';

export class ApplicationAlreadyActiveException extends DomainException {
  constructor(candidateId: string, vacancyId: string, currentStatus: string) {
    super(
      `Candidate "${candidateId}" already has an active application for vacancy "${vacancyId}" (status: ${currentStatus}). Concurrent active applications for the same vacancy are forbidden.`,
      'APPLICATION_ALREADY_ACTIVE'
    );
  }
}

export class ApplicationCannotBeReappliedException extends DomainException {
  constructor(candidateId: string, vacancyId: string, terminalStatus: string) {
    super(
      `Re-application to vacancy "${vacancyId}" is permanently rejected for candidate "${candidateId}". Applications terminating in "${terminalStatus}" cannot reapply. Only previously REJECTED applications may reapply.`,
      'APPLICATION_CANNOT_BE_REAPPLIED'
    );
  }
}

export class InvalidApplicationStageTransitionException extends DomainException {
  constructor(fromStatus: string, toStatus: string, reason?: string) {
    super(
      `Invalid application stage transition from "${fromStatus}" to "${toStatus}"${reason ? `: ${reason}` : ''}`,
      'INVALID_STAGE_TRANSITION'
    );
  }
}

export class ApplicationTerminalStatusException extends DomainException {
  constructor(applicationId: string, currentStatus: string) {
    super(
      `Application "${applicationId}" is in terminal status "${currentStatus}". Terminal statuses are immutable and cannot transition back to active stages.`,
      'APPLICATION_TERMINAL_STATUS'
    );
  }
}

export class StageTransitionUnauthorizedException extends DomainException {
  constructor(actorRole: string, targetStatus: string, reason?: string) {
    super(
      `Role "${actorRole}" is not authorized to transition application to "${targetStatus}"${reason ? `: ${reason}` : ''}`,
      'STAGE_TRANSITION_UNAUTHORIZED'
    );
  }
}

export class InvalidApplicationNumberException extends DomainException {
  constructor(applicationNumber: string, reason: string) {
    super(
      `Invalid application number "${applicationNumber}": ${reason}`,
      'INVALID_APPLICATION_NUMBER'
    );
  }
}

export class InvalidApplicationSubmissionException extends DomainException {
  constructor(reason: string) {
    super(
      `Invalid application submission: ${reason}`,
      'INVALID_APPLICATION_SUBMISSION'
    );
  }
}

export class InvalidStageHistoryActorException extends DomainException {
  constructor(reason: string) {
    super(
      `Invalid stage history actor: ${reason}`,
      'INVALID_STAGE_HISTORY_ACTOR'
    );
  }
}

