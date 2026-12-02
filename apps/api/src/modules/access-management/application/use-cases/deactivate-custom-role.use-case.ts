import {
  EntityNotFoundException,
  IBusinessAuditLogRepository,
  IClockPort,
  IRoleRepository,
  IUnitOfWork,
} from '../../../../application/ports';
import { PermissionDeniedException } from '../../domain';
import {
  DeactivateCustomRoleCommand,
  DeactivateCustomRoleResult,
} from '../dtos/access-management.dtos';

/**
 * Idempotently deactivates a custom role under an exclusive FOR UPDATE row lock.
 * System roles are protected by Role.deactivate().
 * If already inactive, returns success as a no-op without saving or emitting duplicate audit logs.
 */
export class DeactivateCustomRoleUseCase {
  constructor(
    private readonly unitOfWork: IUnitOfWork,
    private readonly roleRepo: IRoleRepository,
    private readonly businessAuditLogger: IBusinessAuditLogRepository,
    private readonly clock: IClockPort,
  ) {}

  public async execute(
    command: DeactivateCustomRoleCommand,
  ): Promise<DeactivateCustomRoleResult> {
    if (!command.actor.effectivePermissions.includes('roles.manage')) {
      throw new PermissionDeniedException('roles.manage');
    }

    return this.unitOfWork.execute(async (tx) => {
      const role = await this.roleRepo.findByIdForUpdate(command.roleId, tx);
      if (!role) {
        throw new EntityNotFoundException('Role', command.roleId);
      }

      if (role.isSystem) {
        role.deactivate(this.clock.now());
      }

      if (!role.isActive) {
        return {
          roleId: role.id,
          slug: role.slug,
          isActive: false,
          updatedAt: role.updatedAt,
        };
      }

      const now = this.clock.now();
      role.deactivate(now);
      await this.roleRepo.save(role, tx);

      const reason = command.reason?.trim() || null;
      await this.businessAuditLogger.append(
        {
          actorId: command.actor.userId,
          action: 'ROLE_DEACTIVATED',
          resourceType: 'Role',
          resourceId: role.id,
          payloadBefore: { isActive: true },
          payloadAfter: { isActive: false, reason },
          ipAddress: command.ipAddress ?? null,
          userAgent: command.userAgent ?? null,
        },
        tx,
      );

      return {
        roleId: role.id,
        slug: role.slug,
        isActive: false,
        updatedAt: role.updatedAt,
      };
    });
  }
}
