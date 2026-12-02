import {
  EntityNotFoundException,
  IPermissionRepository,
  IRoleRepository,
} from '../../../../application/ports';
import { PermissionDeniedException } from '../../domain';
import {
  GetRoleDetailQuery,
  PermissionDto,
  RoleDetailResult,
} from '../dtos/access-management.dtos';

/**
 * Retrieves detailed information for a single role along with its assigned canonical permissions.
 * Permissions are always loaded from IPermissionRepository (never from potentially stale Role state).
 */
export class GetRoleDetailUseCase {
  constructor(
    private readonly roleRepo: IRoleRepository,
    private readonly permissionRepo: IPermissionRepository,
  ) {}

  public async execute(query: GetRoleDetailQuery): Promise<RoleDetailResult> {
    if (!query.actor.effectivePermissions.includes('roles.read')) {
      throw new PermissionDeniedException('roles.read');
    }

    const role = await this.roleRepo.findById(query.roleId);
    if (!role) {
      throw new EntityNotFoundException('Role', query.roleId);
    }

    const assignedPermissions = await this.permissionRepo.findByRoleIds([
      role.id,
    ]);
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
  }
}
