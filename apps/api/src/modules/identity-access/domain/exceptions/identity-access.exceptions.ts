import { DomainException } from '../../../../common/domain/exceptions/domain.exception';

export class InvalidEmailException extends DomainException {
  constructor(email: string) {
    super(`Invalid email address format: "${email}"`, 'INVALID_EMAIL');
  }
}

export class UserNotActiveException extends DomainException {
  constructor(status: string) {
    super(`User is not active (current status: ${status})`, 'USER_NOT_ACTIVE');
  }
}

export class UserSuspendedException extends DomainException {
  constructor(reason?: string) {
    super(
      `User account is suspended${reason ? `: ${reason}` : ''}`,
      'USER_SUSPENDED'
    );
  }
}

export class UserDeactivatedException extends DomainException {
  constructor() {
    super('User account has been deactivated', 'USER_DEACTIVATED');
  }
}

export class UserPendingVerificationException extends DomainException {
  constructor() {
    super(
      'User account is pending email verification',
      'USER_PENDING_VERIFICATION'
    );
  }
}

export class UserDeletedException extends DomainException {
  constructor() {
    super('User account has been deleted', 'USER_DELETED');
  }
}

export class SessionRevokedException extends DomainException {
  constructor(reason?: string) {
    super(
      `Session has been revoked${reason ? ` (reason: ${reason})` : ''}`,
      'SESSION_REVOKED'
    );
  }
}

export class SessionExpiredException extends DomainException {
  constructor(type: 'SLIDING' | 'ABSOLUTE' = 'SLIDING') {
    super(
      `Session has expired (${type === 'ABSOLUTE' ? 'absolute 30-day limit reached' : '14-day sliding inactivity limit reached'})`,
      'SESSION_EXPIRED'
    );
  }
}

