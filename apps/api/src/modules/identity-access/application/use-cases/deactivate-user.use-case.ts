import {
  EntityNotFoundException,
  IBusinessAuditLogRepository,
  IClockPort,
  IRoleRepository,
  ISecurityEventLogRepository,
  IUnitOfWork,
  IUserRepository,
  IUserSessionRepository,
} from '../../../../application/ports';
import {
  LastSuperAdminProtectedException,
  RBAC_LOCK_NAMESPACE,
  SUPER_ADMIN_MEMBERSHIP_LOCK_KEY,
} from '../../../access-management/application';
import {
  PermissionDeniedException,
  Role,
} from '../../../access-management/domain';
import {
  DeactivateUserCommand,
  UserStatusChangeResult,
} from '../dtos/user-management.dtos';
import { InvalidUserInputException } from '../exceptions/user-management.application.exceptions';

const MAX_REASON_LENGTH = 500;

/**
 * Deactivates an internal user account and atomically revokes all active sessions.
 * Strict lock order (matching Stage 2.2 to prevent deadlocks):
 * 1. Advisory lock (1042, 1) — SUPER_ADMIN_MEMBERSHIP_LOCK_KEY
 * 2. Target User FOR UPDATE
 * Enforces Super Admin hierarchy, Last Active Super Admin protection, and idempotency.
 */
export class DeactivateUserUseCase {
  constructor(
    private readonly unitOfWork: IUnitOfWork,
    private readonly userRepo: IUserRepository,
    private readonly roleRepo: IRoleRepository,
    private readonly userSessionRepo: IUserSessionRepository,
    private readonly businessAuditLogger: IBusinessAuditLogRepository,
    private readonly securityEventLogger: ISecurityEventLogRepository,
    private readonly clock: IClockPort,
  ) {}

  public async execute(
    command: DeactivateUserCommand,
  ): Promise<UserStatusChangeResult> {
    if (!command.actor.effectivePermissions.includes('users.deactivate')) {
      throw new PermissionDeniedException('users.deactivate');
    }

    const reason =
      command.reason !== null && command.reason !== undefined
        ? command.reason.trim() || null
        : null;
    if (reason && reason.length > MAX_REASON_LENGTH) {
      throw new InvalidUserInputException(
        `Deactivation reason must not exceed ${MAX_REASON_LENGTH} characters.`,
      );
    }

    return this.unitOfWork.execute(async (tx) => {
      // 1. Acquire advisory lock BEFORE row lock (deterministic lock ordering)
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
      if (!targetUser || targetUser.isDeleted()) {
        throw new EntityNotFoundException('User', command.targetUserId);
      }

      // 3. Enforce Super Admin hierarchy protection
      const activeRoles = await this.roleRepo.findActiveRolesByUserId(
        targetUser.id,
        tx,
      );
      const targetIsSuperAdmin = activeRoles.some(
        (r) => r.slug === Role.SUPER_ADMIN_SLUG,
      );
      const actorIsSuperAdmin = command.actor.activeRoles.includes(
        Role.SUPER_ADMIN_SLUG,
      );

      if (targetIsSuperAdmin && !actorIsSuperAdmin) {
        throw new PermissionDeniedException('super-admin.user_management');
      }

      // 4. Idempotent no-op if already DEACTIVATED
      if (targetUser.isDeactivated()) {
        return {
          userId: targetUser.id,
          status: targetUser.status,
          revokedSessionsCount: 0,
          updatedAt: targetUser.updatedAt,
        };
      }

      // 5. Last Active Super Admin Protection
      if (targetUser.isActive() && targetIsSuperAdmin) {
        const activeSuperAdmins =
          await this.roleRepo.countActiveUsersByRoleSlug(
            Role.SUPER_ADMIN_SLUG,
            tx,
          );
        if (activeSuperAdmins <= 1) {
          throw new LastSuperAdminProtectedException();
        }
      }

      // 6. Deactivate user, revoke all sessions, and log audit + security event atomically
      const previousStatus = targetUser.status;
      const now = this.clock.now();
      targetUser.deactivate(now);
      await this.userRepo.save(targetUser, tx);

      const revokedSessionsCount =
        await this.userSessionRepo.revokeAllUserSessions(
          targetUser.id,
          'ADMIN_REVOCATION',
          tx,
        );

      await this.businessAuditLogger.append(
        {
          actorId: command.actor.userId,
          action: 'USER_DEACTIVATED',
          resourceType: 'User',
          resourceId: targetUser.id,
          payloadBefore: { status: previousStatus },
          payloadAfter: {
            status: targetUser.status,
            reason,
            revokedSessionsCount,
          },
          ipAddress: command.ipAddress ?? null,
          userAgent: command.userAgent ?? null,
        },
        tx,
      );

      await this.securityEventLogger.append(
        {
          userId: targetUser.id,
          eventType: 'USER_ACCOUNT_DEACTIVATED',
          severity: 'WARN',
          ipAddress: command.ipAddress ?? null,
          userAgent: command.userAgent ?? null,
          metadata: {
            deactivatedBy: command.actor.userId,
            previousStatus,
            reason,
            revokedSessionsCount,
          },
        },
        tx,
      );

      return {
        userId: targetUser.id,
        status: targetUser.status,
        revokedSessionsCount,
        updatedAt: targetUser.updatedAt,
      };
    });
  }
}
