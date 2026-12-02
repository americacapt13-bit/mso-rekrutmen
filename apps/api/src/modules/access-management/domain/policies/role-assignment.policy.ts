import { Role } from '../entities/role.entity';
import {
  CannotAssignSuperAdminException,
  RoleAssignmentUnauthorizedException,
} from '../exceptions/access-management.exceptions';

export interface RoleAssignmentActor {
  id: string;
  isSuperAdmin: boolean;
  isHRManager: boolean;
}

/**
 * Domain Policy governing role assignment authority:
 * - Super Admin can assign or revoke any role.
 * - HR Manager can assign or revoke staff roles, but is STRICTLY FORBIDDEN
 *   from assigning or revoking the Super Admin role.
 * - Other internal roles cannot assign or revoke roles.
 */
export class RoleAssignmentPolicy {
  public static canAssignRole(
    actor: RoleAssignmentActor,
    targetRoleSlug: string
  ): { allowed: boolean; reason?: string } {
    const slug = targetRoleSlug.trim().toLowerCase();

    if (actor.isSuperAdmin) {
      return { allowed: true };
    }

    if (actor.isHRManager) {
      if (slug === Role.SUPER_ADMIN_SLUG) {
        return {
          allowed: false,
          reason: 'HR Manager cannot assign or revoke the Super Admin role',
        };
      }
      return { allowed: true };
    }

    return {
      allowed: false,
      reason: 'Only Super Admin and HR Manager are authorized to assign roles',
    };
  }

  public static assertCanAssignRole(
    actor: RoleAssignmentActor,
    targetRoleSlug: string
  ): void {
    const slug = targetRoleSlug.trim().toLowerCase();

    if (actor.isSuperAdmin) {
      return;
    }

    if (actor.isHRManager) {
      if (slug === Role.SUPER_ADMIN_SLUG) {
        throw new CannotAssignSuperAdminException();
      }
      return;
    }

    throw new RoleAssignmentUnauthorizedException('NON_PRIVILEGED_ACTOR');
  }
}

