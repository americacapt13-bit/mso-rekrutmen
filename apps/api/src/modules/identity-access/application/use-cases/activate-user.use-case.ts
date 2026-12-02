import {
  EntityNotFoundException,
  IBusinessAuditLogRepository,
  IClockPort,
  IRoleRepository,
  ISecurityEventLogRepository,
  IUnitOfWork,
  IUserRepository,
} from '../../../../application/ports';
import {
  PermissionDeniedException,
  Role,
} from '../../../access-management/domain';
import {
  ActivateUserCommand,
  UserStatusChangeResult,
} from '../dtos/user-management.dtos';
import { InvalidUserInputException } from '../exceptions/user-management.application.exceptions';

const MAX_REASON_LENGTH = 500;

/**
 * Activates a non-deleted internal user (PENDING_VERIFICATION, SUSPENDED, or DEACTIVATED -> ACTIVE)
 * under an exclusive FOR UPDATE lock.
 * - Enforces Super Admin hierarchy protection.
 * - Idempotent no-op if already ACTIVE (no save, no duplicate audit/security logs).
 */
export class ActivateUserUseCase {
  constructor(
    private readonly unitOfWork: IUnitOfWork,
    private readonly userRepo: IUserRepository,
    private readonly roleRepo: IRoleRepository,
    private readonly businessAuditLogger: IBusinessAuditLogRepository,
    private readonly securityEventLogger: ISecurityEventLogRepository,
    private readonly clock: IClockPort,
  ) {}

  public async execute(
    command: ActivateUserCommand,
  ): Promise<UserStatusChangeResult> {
    if (!command.actor.effectivePermissions.includes('users.manage')) {
      throw new PermissionDeniedException('users.manage');
    }

    const reason =
      command.reason !== null && command.reason !== undefined
        ? command.reason.trim() || null
        : null;
    if (reason && reason.length > MAX_REASON_LENGTH) {
      throw new InvalidUserInputException(
        `Activation reason must not exceed ${MAX_REASON_LENGTH} characters.`,
      );
    }

    return this.unitOfWork.execute(async (tx) => {
      const targetUser = await this.userRepo.findByIdForUpdate(
        command.targetUserId,
        tx,
      );
      if (!targetUser || targetUser.isDeleted()) {
        throw new EntityNotFoundException('User', command.targetUserId);
      }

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

      if (targetUser.isActive()) {
        return {
          userId: targetUser.id,
          status: targetUser.status,
          revokedSessionsCount: 0,
          updatedAt: targetUser.updatedAt,
        };
      }

      const previousStatus = targetUser.status;
      const now = this.clock.now();
      targetUser.activate(now);
      await this.userRepo.save(targetUser, tx);

      await this.businessAuditLogger.append(
        {
          actorId: command.actor.userId,
          action: 'USER_ACTIVATED',
          resourceType: 'User',
          resourceId: targetUser.id,
          payloadBefore: { status: previousStatus },
          payloadAfter: { status: targetUser.status, reason },
          ipAddress: command.ipAddress ?? null,
          userAgent: command.userAgent ?? null,
        },
        tx,
      );

      await this.securityEventLogger.append(
        {
          userId: targetUser.id,
          eventType: 'USER_ACCOUNT_ACTIVATED',
          severity: 'INFO',
          ipAddress: command.ipAddress ?? null,
          userAgent: command.userAgent ?? null,
          metadata: {
            activatedBy: command.actor.userId,
            previousStatus,
            reason,
          },
        },
        tx,
      );

      return {
        userId: targetUser.id,
        status: targetUser.status,
        revokedSessionsCount: 0,
        updatedAt: targetUser.updatedAt,
      };
    });
  }
}
