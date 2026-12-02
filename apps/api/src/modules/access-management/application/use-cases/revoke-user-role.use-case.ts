import {
  EntityNotFoundException,
  IBusinessAuditLogRepository,
  IRoleRepository,
  ISecurityEventLogRepository,
  IUnitOfWork,
  IUserRepository,
} from '../../../../application/ports';
import {
  PermissionDeniedException,
  Role,
  RoleAssignmentActor,
  RoleAssignmentPolicy,
} from '../../domain';
import {
  RBAC_LOCK_NAMESPACE,
  SUPER_ADMIN_MEMBERSHIP_LOCK_KEY,
} from '../constants/access-management.constants';
import {
  RevokeUserRoleCommand,
  RoleSummaryDto,
  UserRolesResult,
} from '../dtos/access-management.dtos';
import {
  InvalidRoleInputException,
  LastSuperAdminProtectedException,
} from '../exceptions/access-management.application.exceptions';

/**
 * Revokes a single role assignment from an internal user.
 * Enforces deterministic lock ordering:
 * 1. SUPER_ADMIN_MEMBERSHIP_LOCK_KEY (only if target roleSlug === 'super-admin')
 * 2. Target User FOR UPDATE
 * 3. Read current roles
 * 4. Target Role FOR SHARE
 * Missing assignment is treated as an idempotent no-op without audit or security events.
 */
export class RevokeUserRoleUseCase {
  constructor(
    private readonly unitOfWork: IUnitOfWork,
    private readonly userRepo: IUserRepository,
    private readonly roleRepo: IRoleRepository,
    private readonly businessAuditLogger: IBusinessAuditLogRepository,
    private readonly securityEventLogger: ISecurityEventLogRepository,
  ) {}

  public async execute(
    command: RevokeUserRoleCommand,
  ): Promise<UserRolesResult> {
    if (!command.actor.effectivePermissions.includes('roles.assign')) {
      throw new PermissionDeniedException('roles.assign');
    }

    const normalizedSlug = command.roleSlug.trim().toLowerCase();
    if (!normalizedSlug) {
      throw new InvalidRoleInputException('Role slug must not be empty.');
    }

    return this.unitOfWork.execute(async (tx) => {
      // 1. Acquire advisory lock only when target role is super-admin
      if (normalizedSlug === Role.SUPER_ADMIN_SLUG) {
        await this.unitOfWork.acquireAdvisoryLock(
          RBAC_LOCK_NAMESPACE,
          SUPER_ADMIN_MEMBERSHIP_LOCK_KEY,
          tx,
        );
      }

      // 2. Lock target user FOR UPDATE
      const targetUser = await this.userRepo.findByIdForUpdate(
        command.targetUserId,
        tx,
      );
      if (!targetUser) {
        throw new EntityNotFoundException('User', command.targetUserId);
      }

      // 3. Read current roles
      const currentRoles = await this.roleRepo.findRolesByUserId(
        targetUser.id,
        tx,
      );

      // 4. Lock target role FOR SHARE
      const targetRole = await this.roleRepo.findBySlugForShare(
        normalizedSlug,
        tx,
      );
      if (!targetRole) {
        throw new EntityNotFoundException('Role', normalizedSlug);
      }

      // 5. Enforce RoleAssignmentPolicy
      const roleActor: RoleAssignmentActor = {
        id: command.actor.userId,
        isSuperAdmin: command.actor.activeRoles.includes(Role.SUPER_ADMIN_SLUG),
        isHRManager: command.actor.activeRoles.includes(Role.HR_MANAGER_SLUG),
      };
      RoleAssignmentPolicy.assertCanAssignRole(roleActor, targetRole.slug);

      // 6. Missing assignment -> idempotent no-op (no Last Super Admin check, no audit, no security event)
      const hasAssignment = currentRoles.some(
        (r) => r.id === targetRole.id || r.slug === targetRole.slug,
      );
      if (!hasAssignment) {
        return {
          userId: targetUser.id,
          roles: this.toSortedRoleDtos(currentRoles),
        };
      }

      // 7. Last Active Super Admin Protection (only for actual removal from ACTIVE user)
      if (
        targetRole.slug === Role.SUPER_ADMIN_SLUG &&
        targetUser.isActive()
      ) {
        const activeSuperAdmins = await this.roleRepo.countActiveUsersByRoleSlug(
          Role.SUPER_ADMIN_SLUG,
          tx,
        );
        if (activeSuperAdmins <= 1) {
          throw new LastSuperAdminProtectedException();
        }
      }

      // 8. Revoke assignment & record audit / security event
      const removed = await this.roleRepo.revokeUserRole(
        targetUser.id,
        targetRole.id,
        tx,
      );
      if (!removed) {
        return {
          userId: targetUser.id,
          roles: this.toSortedRoleDtos(currentRoles),
        };
      }

      const remainingRoles = currentRoles.filter((r) => r.id !== targetRole.id);
      const previousSlugs = currentRoles.map((r) => r.slug).sort();
      const remainingSlugs = remainingRoles.map((r) => r.slug).sort();

      await this.businessAuditLogger.append(
        {
          actorId: command.actor.userId,
          action: 'USER_ROLE_REVOKED',
          resourceType: 'User',
          resourceId: targetUser.id,
          payloadBefore: { roleSlugs: previousSlugs },
          payloadAfter: {
            revokedRoleSlug: targetRole.slug,
            roleSlugs: remainingSlugs,
          },
          ipAddress: command.ipAddress ?? null,
          userAgent: command.userAgent ?? null,
        },
        tx,
      );

      if (targetRole.slug === Role.SUPER_ADMIN_SLUG) {
        await this.securityEventLogger.append(
          {
            userId: targetUser.id,
            eventType: 'PRIVILEGE_ROLE_MODIFIED',
            severity: 'WARN',
            ipAddress: command.ipAddress ?? null,
            userAgent: command.userAgent ?? null,
            metadata: {
              modifiedBy: command.actor.userId,
              roleSlug: Role.SUPER_ADMIN_SLUG,
              action: 'REVOKED',
            },
          },
          tx,
        );
      }

      return {
        userId: targetUser.id,
        roles: this.toSortedRoleDtos(remainingRoles),
      };
    });
  }

  private toSortedRoleDtos(roles: readonly Role[]): RoleSummaryDto[] {
    return [...roles]
      .sort((a, b) => a.slug.localeCompare(b.slug))
      .map((r) => ({
        id: r.id,
        name: r.name,
        slug: r.slug,
        description: r.description,
        isSystem: r.isSystem,
        isActive: r.isActive,
        createdAt: r.createdAt,
        updatedAt: r.updatedAt,
      }));
  }
}
