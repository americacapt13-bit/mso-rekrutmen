import { IRoleRepository, PaginatedResult } from '../../../../application/ports';
import { PermissionDeniedException, Role } from '../../domain';
import {
  ListRolesQuery,
  RoleSummaryDto,
} from '../dtos/access-management.dtos';

const DEFAULT_PAGE_SIZE = 20;
const MAX_PAGE_SIZE = 100;

/**
 * Lists and searches roles with pagination and filtering.
 * Enforces OD-01: callers holding only 'roles.assign' (without 'roles.read')
 * are restricted from seeing the 'super-admin' role at the repository query level.
 */
export class ListRolesUseCase {
  constructor(private readonly roleRepo: IRoleRepository) {}

  public async execute(
    query: ListRolesQuery,
  ): Promise<PaginatedResult<RoleSummaryDto>> {
    const hasRolesRead =
      query.actor.effectivePermissions.includes('roles.read');
    const hasRolesAssign =
      query.actor.effectivePermissions.includes('roles.assign');

    if (!hasRolesRead && !hasRolesAssign) {
      throw new PermissionDeniedException('roles.read');
    }

    const skip =
      query.skip !== undefined && Number.isFinite(query.skip) && query.skip >= 0
        ? Math.floor(query.skip)
        : 0;
    const rawTake =
      query.take !== undefined &&
      Number.isFinite(query.take) &&
      query.take >= 1
        ? Math.floor(query.take)
        : DEFAULT_PAGE_SIZE;
    const take = Math.min(rawTake, MAX_PAGE_SIZE);

    const search = query.search?.trim();
    const excludeSlugs = hasRolesRead ? undefined : [Role.SUPER_ADMIN_SLUG];

    const result = await this.roleRepo.findPaginated({
      skip,
      take,
      includeInactive: query.includeInactive ?? false,
      isSystem: query.isSystem,
      search: search || undefined,
      excludeSlugs,
    });

    const items: RoleSummaryDto[] = result.items.map((r) => ({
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
      items,
      totalCount: result.totalCount,
    };
  }
}
