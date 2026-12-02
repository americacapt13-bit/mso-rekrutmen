import {
  EntityNotFoundException,
  IRoleRepository,
  IUserRepository,
} from '../../../../application/ports';
import { PermissionDeniedException } from '../../../access-management/domain';
import {
  GetUserDetailQuery,
  UserDetailResult,
} from '../dtos/user-management.dtos';

/**
 * Retrieves detailed profile information and active role slugs for a single internal user.
 * Soft-deleted users are treated as not found. Never exposes credentials or password hashes.
 */
export class GetUserDetailUseCase {
  constructor(
    private readonly userRepo: IUserRepository,
    private readonly roleRepo: IRoleRepository,
  ) {}

  public async execute(query: GetUserDetailQuery): Promise<UserDetailResult> {
    if (!query.actor.effectivePermissions.includes('users.read')) {
      throw new PermissionDeniedException('users.read');
    }

    const user = await this.userRepo.findById(query.targetUserId);
    if (!user || user.isDeleted()) {
      throw new EntityNotFoundException('User', query.targetUserId);
    }

    const activeRoles = await this.roleRepo.findActiveRolesByUserId(user.id);
    const activeRoleSlugs = Array.from(
      new Set(activeRoles.map((r) => r.slug)),
    ).sort();

    return {
      id: user.id,
      email: user.email.getValue(),
      name: user.name,
      status: user.status,
      emailVerifiedAt: user.emailVerifiedAt,
      passwordChangedAt: user.passwordChangedAt,
      lastLoginAt: user.lastLoginAt,
      createdAt: user.createdAt,
      updatedAt: user.updatedAt,
      activeRoleSlugs,
    };
  }
}
