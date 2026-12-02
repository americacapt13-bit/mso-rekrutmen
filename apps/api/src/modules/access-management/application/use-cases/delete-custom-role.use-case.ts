import {
  EntityNotFoundException,
  IBusinessAuditLogRepository,
  IRoleRepository,
  IUnitOfWork,
} from '../../../../application/ports';
import { PermissionDeniedException } from '../../domain';
import {
  DeleteCustomRoleCommand,
  DeleteCustomRoleResult,
} from '../dtos/access-management.dtos';
import { RoleInUseException } from '../exceptions/access-management.application.exceptions';

/**
 * Deletes an unused custom role under an exclusive FOR UPDATE row lock.
 * System roles are protected by Role.delete().
 * Rejects deletion if any user_roles assignment exists (including inactive users),
 * preventing silent cascade deletion from schema.prisma onDelete: Cascade.
 */
export class DeleteCustomRoleUseCase {
  constructor(
    private readonly unitOfWork: IUnitOfWork,
    private readonly roleRepo: IRoleRepository,
    private readonly businessAuditLogger: IBusinessAuditLogRepository,
  ) {}

  public async execute(
    command: DeleteCustomRoleCommand,
  ): Promise<DeleteCustomRoleResult> {
    if (!command.actor.effectivePermissions.includes('roles.manage')) {
      throw new PermissionDeniedException('roles.manage');
    }

    return this.unitOfWork.execute(async (tx) => {
      const role = await this.roleRepo.findByIdForUpdate(command.roleId, tx);
      if (!role) {
        throw new EntityNotFoundException('Role', command.roleId);
      }

      role.delete();

      const assignedCount = await this.roleRepo.countUsersByRoleId(role.id, tx);
      if (assignedCount > 0) {
        throw new RoleInUseException(role.slug, assignedCount);
      }

      await this.roleRepo.delete(role.id, tx);

      await this.businessAuditLogger.append(
        {
          actorId: command.actor.userId,
          action: 'ROLE_DELETED',
          resourceType: 'Role',
          resourceId: role.id,
          payloadBefore: {
            name: role.name,
            slug: role.slug,
            isSystem: false,
            isActive: role.isActive,
          },
          ipAddress: command.ipAddress ?? null,
          userAgent: command.userAgent ?? null,
        },
        tx,
      );

      return {
        deletedRoleId: role.id,
        slug: role.slug,
      };
    });
  }
}
