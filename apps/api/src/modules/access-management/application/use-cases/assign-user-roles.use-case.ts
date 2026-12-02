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
  RoleAssignmentUnauthorizedException,
} from '../../domain';
import {
  RBAC_LOCK_NAMESPACE,
  SUPER_ADMIN_MEMBERSHIP_LOCK_KEY,
} from '../constants/access-management.constants';
import {
  AssignUserRolesCommand,
  RoleSummaryDto,
  UserRolesResult,
} from '../dtos/access-management.dtos';
import {
  InactiveRoleAssignmentException,
  InvalidRoleInputException,
  LastSuperAdminProtectedException,
} from '../exceptions/access-management.application.exceptions';

/**
 * Replaces the complete role assignment set for an internal user (replace-all semantics).
 * Enforces strict deterministic lock ordering:
 * 1. SUPER_ADMIN_MEMBERSHIP_LOCK_KEY (advisory lock, always first)
 * 2. Target User FOR UPDATE
 * 3. Read current roles
 * 4. Target Roles FOR SHARE (ORDER BY id ASC)
 * Enforces RoleAssignmentPolicy and Last Active Super Admin Protection.
 */
export class AssignUserRolesUseCase {
  constructor(
    private readonly unitOfWork: IUnitOfWork,
    private readonly userRepo: IUserRepository,
    private readonly roleRepo: IRoleRepository,
    private readonly businessAuditLogger: IBusinessAuditLogRepository,
    private readonly securityEventLogger: ISecurityEventLogRepository,
  ) {}

  public async execute(
    command: AssignUserRolesCommand,
  ): Promise<UserRolesResult> {
    if (!command.actor.effectivePermissions.includes('roles.assign')) {
      throw new PermissionDeniedException('roles.assign');
    }

    const uniqueSlugs: string[] = [];
    const seenSlugs = new Set<string>();
    for (const rawSlug of command.roleSlugs) {
      const norm = rawSlug.trim().toLowerCase();
      if (!norm) {
        throw new InvalidRoleInputException(
          'Role slugs must not contain empty values.',
        );
      }
      if (!seenSlugs.has(norm)) {
        seenSlugs.add(norm);
        uniqueSlugs.push(norm);
      }
    }

    return this.unitOfWork.execute(async (tx) => {
      // 1. Always acquire advisory lock first (replace-all can remove super-admin)
      await this.unitOfWork.acquireAdvisoryLock(
        RBAC_LOCK_NAMESPACE,
        SUPER_ADMIN_MEMBERSHIP_LOCK_KEY,
        tx,
      );

      // 2. Lock target user FOR UPDATE
      const targetUser = await this.userRepo.findByIdForUpdate(
        command.targetUserId,
        tx,
      );
      if (!targetUser) {
        throw new EntityNotFoundException('User', command.targetUserId);
      }

      targetUser.ensureCanAuthenticate();

      // 3. Read current role assignments
      const currentRoles = await this.roleRepo.findRolesByUserId(
        targetUser.id,
        tx,
      );

      // 4. Lock target roles FOR SHARE in deterministic ID ASC order
      const targetRoles =
        uniqueSlugs.length > 0
          ? await this.roleRepo.findBySlugsForShare(uniqueSlugs, tx)
          : [];

      if (targetRoles.length !== uniqueSlugs.length) {
        const foundSlugs = new Set(targetRoles.map((r) => r.slug));
        const missing = uniqueSlugs.find((s) => !foundSlugs.has(s));
        throw new EntityNotFoundException('Role', missing);
      }

      const inactiveRole = targetRoles.find((r) => !r.isActive);
      if (inactiveRole) {
        throw new InactiveRoleAssignmentException(inactiveRole.slug);
      }

      // 5. Enforce hierarchical authority for all added and removed roles
      const roleActor: RoleAssignmentActor = {
        id: command.actor.userId,
        isSuperAdmin: command.actor.activeRoles.includes(Role.SUPER_ADMIN_SLUG),
        isHRManager: command.actor.activeRoles.includes(Role.HR_MANAGER_SLUG),
      };

      if (!roleActor.isSuperAdmin && !roleActor.isHRManager) {
        throw new RoleAssignmentUnauthorizedException('NON_PRIVILEGED_ACTOR');
      }

      const currentSlugsSet = new Set(currentRoles.map((r) => r.slug));
      const targetSlugsSet = new Set(targetRoles.map((r) => r.slug));

      const addedSlugs = targetRoles
        .map((r) => r.slug)
        .filter((s) => !currentSlugsSet.has(s));
      const removedSlugs = currentRoles
        .map((r) => r.slug)
        .filter((s) => !targetSlugsSet.has(s));

      for (const slug of [...addedSlugs, ...removedSlugs]) {
        RoleAssignmentPolicy.assertCanAssignRole(roleActor, slug);
      }

      // 6. No-op if role set is unchanged
      if (addedSlugs.length === 0 && removedSlugs.length === 0) {
        return {
          userId: targetUser.id,
          roles: this.toSortedRoleDtos(currentRoles),
        };
      }

      // 7. Last Active Super Admin Protection
      const hadSuperAdmin = currentSlugsSet.has(Role.SUPER_ADMIN_SLUG);
      const willHaveSuperAdmin = targetSlugsSet.has(Role.SUPER_ADMIN_SLUG);

      if (hadSuperAdmin && !willHaveSuperAdmin && targetUser.isActive()) {
        const activeSuperAdmins = await this.roleRepo.countActiveUsersByRoleSlug(
          Role.SUPER_ADMIN_SLUG,
          tx,
        );
        if (activeSuperAdmins <= 1) {
          throw new LastSuperAdminProtectedException();
        }
      }

      // 8. Replace-all assignment + audit + security event inside same transaction
      await this.roleRepo.assignUserRoles(
        targetUser.id,
        targetRoles.map((r) => r.id),
        tx,
      );

      const previousSlugs = currentRoles.map((r) => r.slug).sort();
      const nextSlugs = targetRoles.map((r) => r.slug).sort();

      await this.businessAuditLogger.append(
        {
          actorId: command.actor.userId,
          action: 'USER_ROLES_MODIFIED',
          resourceType: 'User',
          resourceId: targetUser.id,
          payloadBefore: { roleSlugs: previousSlugs },
          payloadAfter: { roleSlugs: nextSlugs },
          ipAddress: command.ipAddress ?? null,
          userAgent: command.userAgent ?? null,
        },
        tx,
      );

      if (hadSuperAdmin !== willHaveSuperAdmin) {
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
              action: willHaveSuperAdmin ? 'ASSIGNED' : 'REVOKED',
            },
          },
          tx,
        );
      }

      return {
        userId: targetUser.id,
        roles: this.toSortedRoleDtos(targetRoles),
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
