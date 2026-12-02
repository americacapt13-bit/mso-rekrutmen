import {
  EntityNotFoundException,
  IMenuRepository,
  IPermissionRepository,
  IRoleRepository,
  IUserRepository,
} from '../../../../application/ports';
import { RoleAssignmentAggregate } from '../../../access-management/domain';
import {
  GetCurrentUserQuery,
  GetCurrentUserResult,
} from '../dtos/identity-access.dtos';

/**
 * Retrieves the authenticated internal user's profile, active roles,
 * effective permissions computed from the backend authorization store (never JWT),
 * and accessible navigation menus.
 */
export class GetCurrentUserUseCase {
  constructor(
    private readonly userRepo: IUserRepository,
    private readonly roleRepo: IRoleRepository,
    private readonly permissionRepo: IPermissionRepository,
    private readonly menuRepo: IMenuRepository,
  ) {}

  public async execute(
    query: GetCurrentUserQuery,
  ): Promise<GetCurrentUserResult> {
    const user = await this.userRepo.findById(query.actor.userId);
    if (!user) {
      throw new EntityNotFoundException('User', query.actor.userId);
    }

    user.ensureCanAuthenticate();

    const assignedRoles = await this.roleRepo.findActiveRolesByUserId(user.id);
    const assignment = new RoleAssignmentAggregate({
      userId: user.id,
      roles: assignedRoles,
    });

    const activeRoles = assignment.activeRoles;
    const activeRoleSlugs = activeRoles.map((r) => r.slug);

    // Compute mathematical union of active effective permissions strictly from backend permission repository
    // for active roles only (never merging potentially stale permissions on Role objects).
    const permissionKeySet = new Set<string>();
    if (activeRoles.length > 0) {
      const repoPermissions = await this.permissionRepo.findByRoleIds(
        activeRoles.map((r) => r.id),
      );
      for (const perm of repoPermissions) {
        permissionKeySet.add(perm.key);
      }
    }

    const effectivePermissions = Array.from(permissionKeySet).sort();
    const menus = await this.menuRepo.findAccessibleMenus(effectivePermissions);

    return {
      user: {
        id: user.id,
        email: user.email.getValue(),
        name: user.name,
        status: user.status,
        lastLoginAt: user.lastLoginAt,
      },
      activeRoles: activeRoleSlugs,
      effectivePermissions,
      menus,
    };
  }
}
