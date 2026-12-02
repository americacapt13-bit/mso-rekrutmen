import {
  IUserRepository,
  PaginatedResult,
} from '../../../../application/ports';
import { PermissionDeniedException } from '../../../access-management/domain';
import {
  ListUsersQuery,
  UserSummaryDto,
} from '../dtos/user-management.dtos';

const DEFAULT_PAGE = 1;
const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 100;

/**
 * Lists non-deleted internal users with pagination, optional status filter, and search.
 * Requires canonical 'users.read' permission. Never exposes password hashes or credentials.
 */
export class ListUsersUseCase {
  constructor(private readonly userRepo: IUserRepository) {}

  public async execute(
    query: ListUsersQuery,
  ): Promise<PaginatedResult<UserSummaryDto>> {
    if (!query.actor.effectivePermissions.includes('users.read')) {
      throw new PermissionDeniedException('users.read');
    }

    const page =
      query.page !== undefined && Number.isFinite(query.page) && query.page >= 1
        ? Math.floor(query.page)
        : DEFAULT_PAGE;
    const rawLimit =
      query.limit !== undefined &&
      Number.isFinite(query.limit) &&
      query.limit >= 1
        ? Math.floor(query.limit)
        : DEFAULT_LIMIT;
    const limit = Math.min(rawLimit, MAX_LIMIT);
    const skip = (page - 1) * limit;

    const search = query.search?.trim();

    const result = await this.userRepo.findPaginated({
      skip,
      take: limit,
      status: query.status,
      search: search || undefined,
    });

    const items: UserSummaryDto[] = result.items.map((u) => ({
      id: u.id,
      email: u.email.getValue(),
      name: u.name,
      status: u.status,
      emailVerifiedAt: u.emailVerifiedAt,
      passwordChangedAt: u.passwordChangedAt,
      lastLoginAt: u.lastLoginAt,
      createdAt: u.createdAt,
      updatedAt: u.updatedAt,
    }));

    return {
      items,
      totalCount: result.totalCount,
    };
  }
}
