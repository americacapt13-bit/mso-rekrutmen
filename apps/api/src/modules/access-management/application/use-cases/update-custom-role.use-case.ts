import {
  EntityNotFoundException,
  IBusinessAuditLogRepository,
  IClockPort,
  IPermissionRepository,
  IRoleRepository,
  IUnitOfWork,
} from '../../../../application/ports';
import { PermissionDeniedException } from '../../domain';
import {
  PermissionDto,
  RoleDetailResult,
  UpdateCustomRoleCommand,
} from '../dtos/access-management.dtos';
import { InvalidRoleInputException } from '../exceptions/access-management.application.exceptions';

const MAX_ROLE_NAME_LENGTH = 100;
const MAX_ROLE_DESCRIPTION_LENGTH = 255;

/**
 * Updates metadata (name, description) of a custom role under an exclusive FOR UPDATE row lock.
 * System roles are strictly protected by Role.updateDetails().
 * Skips persistence and audit logging if no state change occurred.
 */
export class UpdateCustomRoleUseCase {
  constructor(
    private readonly unitOfWork: IUnitOfWork,
    private readonly roleRepo: IRoleRepository,
    private readonly permissionRepo: IPermissionRepository,
    private readonly businessAuditLogger: IBusinessAuditLogRepository,
    private readonly clock: IClockPort,
  ) {}

  public async execute(
    command: UpdateCustomRoleCommand,
  ): Promise<RoleDetailResult> {
    if (!command.actor.effectivePermissions.includes('roles.manage')) {
      throw new PermissionDeniedException('roles.manage');
    }

    const name = command.name.trim();
    if (!name || name.length > MAX_ROLE_NAME_LENGTH) {
      throw new InvalidRoleInputException(
        `Role name must be between 1 and ${MAX_ROLE_NAME_LENGTH} characters.`,
      );
    }

    const description =
      command.description !== null && command.description !== undefined
        ? command.description.trim() || null
        : null;
    if (description && description.length > MAX_ROLE_DESCRIPTION_LENGTH) {
      throw new InvalidRoleInputException(
        `Role description must not exceed ${MAX_ROLE_DESCRIPTION_LENGTH} characters.`,
      );
    }

    return this.unitOfWork.execute(async (tx) => {
      const role = await this.roleRepo.findByIdForUpdate(command.roleId, tx);
      if (!role) {
        throw new EntityNotFoundException('Role', command.roleId);
      }

      const previousName = role.name;
      const previousDescription = role.description;

      role.updateDetails(name, description, this.clock.now());

      const hasChanged =
        previousName !== role.name || previousDescription !== role.description;

      if (hasChanged) {
        await this.roleRepo.save(role, tx);

        await this.businessAuditLogger.append(
          {
            actorId: command.actor.userId,
            action: 'ROLE_UPDATED',
            resourceType: 'Role',
            resourceId: role.id,
            payloadBefore: {
              name: previousName,
              description: previousDescription,
            },
            payloadAfter: {
              name: role.name,
              description: role.description,
            },
            ipAddress: command.ipAddress ?? null,
            userAgent: command.userAgent ?? null,
          },
          tx,
        );
      }

      const assignedPermissions = await this.permissionRepo.findByRoleIds(
        [role.id],
        tx,
      );
      const permissions: PermissionDto[] = [...assignedPermissions]
        .sort((a, b) => a.key.localeCompare(b.key))
        .map((p) => ({
          id: p.id,
          resource: p.resource,
          action: p.action,
          key: p.key,
          description: p.description,
        }));

      return {
        id: role.id,
        name: role.name,
        slug: role.slug,
        description: role.description,
        isSystem: role.isSystem,
        isActive: role.isActive,
        createdAt: role.createdAt,
        updatedAt: role.updatedAt,
        permissions,
      };
    });
  }
}
