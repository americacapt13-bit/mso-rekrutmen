import { User } from '../entities/user.entity';
import {
  UserDeactivatedException,
  UserDeletedException,
  UserNotActiveException,
  UserPendingVerificationException,
  UserSuspendedException,
} from '../exceptions/identity-access.exceptions';

export interface UserAccessEvaluationResult {
  canAccess: boolean;
  code?: string;
  reason?: string;
}

/**
 * Domain Policy governing internal user access and authentication eligibility.
 * Enforces business invariants:
 * - Only users with status ACTIVE can log in.
 * - Soft-deleted users are permanently blocked.
 * - SUSPENDED, DEACTIVATED, and PENDING_VERIFICATION users are blocked with specific domain diagnostics.
 */
export class UserAccessPolicy {
  public static evaluate(user: User): UserAccessEvaluationResult {
    if (user.isDeleted()) {
      return {
        canAccess: false,
        code: 'USER_DELETED',
        reason: 'User account has been deleted',
      };
    }

    if (user.isSuspended()) {
      return {
        canAccess: false,
        code: 'USER_SUSPENDED',
        reason: 'User account is suspended due to security or policy restriction',
      };
    }

    if (user.isDeactivated()) {
      return {
        canAccess: false,
        code: 'USER_DEACTIVATED',
        reason: 'User account is deactivated',
      };
    }

    if (user.isPendingVerification()) {
      return {
        canAccess: false,
        code: 'USER_PENDING_VERIFICATION',
        reason: 'User account is awaiting email verification',
      };
    }

    if (!user.isActive()) {
      return {
        canAccess: false,
        code: 'USER_NOT_ACTIVE',
        reason: `User is not active (current status: ${user.status})`,
      };
    }

    return {
      canAccess: true,
    };
  }

  public static assertCanAccess(user: User): void {
    if (user.isDeleted()) {
      throw new UserDeletedException();
    }
    if (user.isSuspended()) {
      throw new UserSuspendedException();
    }
    if (user.isDeactivated()) {
      throw new UserDeactivatedException();
    }
    if (user.isPendingVerification()) {
      throw new UserPendingVerificationException();
    }
    if (!user.isActive()) {
      throw new UserNotActiveException(user.status);
    }
  }

  public static assertCanLogin(user: User): void {
    this.assertCanAccess(user);
  }
}
