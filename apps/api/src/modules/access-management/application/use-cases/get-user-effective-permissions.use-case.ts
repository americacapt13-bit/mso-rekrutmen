import {
  EntityNotFoundException,
  IPermissionRepository,
  IRoleRepository,
  IUserRepository,
} from '../../../../application/ports';
import {
  PermissionDeniedException,
  RoleAssignmentAggregate,
} from '../../domain';
import {
  GetUserEffectivePermissionsQuery,
  UserEffectivePermissionsResult,
} from '../dtos/access-management.dtos';

/**
 * Computes the mathematical union of effective canonical permissions across all active roles
 * assigned to a target user.
 * Always loads permissions from IPermissionRepository (never from cached Role.permissions).
 */
export class GetUserEffectivePermissionsUseCase {
  constructor(
    private readonly userRepo: IUserRepository,
    private readonly roleRepo: IRoleRepository,
    private readonly permissionRepo: IPermissionRepository,
  ) {}

  public async execute(
    query: GetUserEffectivePermissionsQuery,
  ): Promise<UserEffectivePermissionsResult> {
    const perms = query.actor.effectivePermissions;
    const isAuthorized =
      perms.includes('roles.read') || perms.includes('users.read');

    if (!isAuthorized) {
      throw new PermissionDeniedException('roles.read');
    }

    const user = await this.userRepo.findById(query.targetUserId);
    if (!user) {
      throw new EntityNotFoundException('User', query.targetUserId);
    }

    const assignedRoles = await this.roleRepo.findActiveRolesByUserId(user.id);
    const assignment = new RoleAssignmentAggregate({
      userId: user.id,
      roles: assignedRoles,
    });

    const activeRoles = assignment.activeRoles;
    const activeRoleSlugs = activeRoles.map((r) => r.slug).sort();

    const permissionKeySet = new Set<string>();
    if (activeRoles.length > 0) {
      const repoPermissions = await this.permissionRepo.findByRoleIds(
        activeRoles.map((r) => r.id),
      );
      for (const perm of repoPermissions) {
        permissionKeySet.add(perm.key);
      }
    }

    return {
      userId: user.id,
      activeRoleSlugs,
      effectivePermissions: Array.from(permissionKeySet).sort(),
    };
  }
}
