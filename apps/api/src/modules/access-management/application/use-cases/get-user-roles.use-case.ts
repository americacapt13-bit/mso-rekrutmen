import {
  EntityNotFoundException,
  IRoleRepository,
  IUserRepository,
} from '../../../../application/ports';
import { PermissionDeniedException } from '../../domain';
import {
  GetUserRolesQuery,
  RoleSummaryDto,
  UserRolesResult,
} from '../dtos/access-management.dtos';

/**
 * Retrieves the roles currently assigned to a target internal user.
 * Follows OD-04: includes inactive role assignments by default unless includeInactive === false.
 * Does not compute effective permissions or emit audit logs.
 */
export class GetUserRolesUseCase {
  constructor(
    private readonly userRepo: IUserRepository,
    private readonly roleRepo: IRoleRepository,
  ) {}

  public async execute(query: GetUserRolesQuery): Promise<UserRolesResult> {
    const perms = query.actor.effectivePermissions;
    const isAuthorized =
      perms.includes('roles.read') ||
      perms.includes('roles.assign') ||
      perms.includes('users.read');

    if (!isAuthorized) {
      throw new PermissionDeniedException('roles.read');
    }

    const user = await this.userRepo.findById(query.targetUserId);
    if (!user) {
      throw new EntityNotFoundException('User', query.targetUserId);
    }

    const assignedRoles =
      query.includeInactive === false
        ? await this.roleRepo.findActiveRolesByUserId(user.id)
        : await this.roleRepo.findRolesByUserId(user.id);

    const roles: RoleSummaryDto[] = [...assignedRoles]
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

    return {
      userId: user.id,
      roles,
    };
  }
}
