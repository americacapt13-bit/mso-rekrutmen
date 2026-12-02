import {
  ApplicationException,
  EntityNotFoundException,
  IBusinessAuditLogRepository,
  IRoleRepository,
  ISecurityEventLogRepository,
  IUnitOfWork,
  IUserRepository,
  IUserSessionRepository,
} from '../../../../application/ports';
import {
  PermissionDeniedException,
  Role,
} from '../../../access-management/domain';
import {
  AdminRevokeUserSessionsCommand,
  LogoutAllSessionsResult,
} from '../dtos/identity-access.dtos';

export class InvalidRevocationReasonException extends ApplicationException {
  constructor() {
    super(
      'INVALID_REVOCATION_REASON',
      'Administrative session revocation requires a non-empty reason.',
    );
  }
}

/**
 * Administrative revocation of all active sessions for a target user.
 * Requires dedicated permission ('users.manage' or 'users.deactivate'),
 * enforces hierarchical resource scope, and records both business audit and security logs.
 */
export class AdminRevokeUserSessionsUseCase {
  constructor(
    private readonly unitOfWork: IUnitOfWork,
    private readonly userRepo: IUserRepository,
    private readonly roleRepo: IRoleRepository,
    private readonly userSessionRepo: IUserSessionRepository,
    private readonly businessAuditLogger: IBusinessAuditLogRepository,
    private readonly securityEventLogger: ISecurityEventLogRepository,
  ) {}

  public async execute(
    command: AdminRevokeUserSessionsCommand,
  ): Promise<LogoutAllSessionsResult> {
    const { actor, targetUserId, reason, ipAddress, userAgent } = command;

    const hasPermission =
      actor.effectivePermissions.includes('users.manage') ||
      actor.effectivePermissions.includes('users.deactivate');

    if (!hasPermission) {
      throw new PermissionDeniedException('users.manage');
    }

    const trimmedReason = reason.trim();
    if (!trimmedReason) {
      throw new InvalidRevocationReasonException();
    }

    return this.unitOfWork.execute(async (tx) => {
      const targetUser = await this.userRepo.findById(targetUserId, tx);
      if (!targetUser) {
        throw new EntityNotFoundException('User', targetUserId);
      }

      const targetRoles = await this.roleRepo.findActiveRolesByUserId(
        targetUserId,
        tx,
      );
      const targetIsSuperAdmin = targetRoles.some(
        (r) => r.slug === Role.SUPER_ADMIN_SLUG,
      );
      const actorIsSuperAdmin = actor.activeRoles.includes(
        Role.SUPER_ADMIN_SLUG,
      );

      if (targetIsSuperAdmin && !actorIsSuperAdmin) {
        throw new PermissionDeniedException('super-admin.session_revocation');
      }

      const revokedCount = await this.userSessionRepo.revokeAllUserSessions(
        targetUserId,
        'ADMIN_REVOCATION',
        tx,
      );

      await this.businessAuditLogger.append(
        {
          actorId: actor.userId,
          action: 'USER_SESSIONS_REVOKED_BY_ADMIN',
          resourceType: 'User',
          resourceId: targetUserId,
          payloadAfter: {
            revokedCount,
            reason: trimmedReason,
          },
          ipAddress: ipAddress ?? null,
          userAgent: userAgent ?? null,
        },
        tx,
      );

      await this.securityEventLogger.append(
        {
          userId: targetUserId,
          eventType: 'AUTH_SESSION_REVOKED_ALL',
          severity: 'WARN',
          ipAddress: ipAddress ?? null,
          userAgent: userAgent ?? null,
          metadata: {
            revokedBy: actor.userId,
            reason: trimmedReason,
            revokedCount,
          },
        },
        tx,
      );

      return { revokedCount };
    });
  }
}
