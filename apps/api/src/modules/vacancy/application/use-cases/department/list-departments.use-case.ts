import {
  IDepartmentRepository,
  PaginatedResult,
} from '../../../../../application/ports';
import { PermissionDeniedException } from '../../../../access-management/domain';
import {
  DepartmentDto,
  departmentToDto,
  ListDepartmentsQuery,
} from '../../dtos/department.dtos';

const DEFAULT_PAGE = 1;
const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 100;

export class ListDepartmentsUseCase {
  constructor(private readonly departmentRepo: IDepartmentRepository) {}

  public async execute(
    query: ListDepartmentsQuery,
  ): Promise<PaginatedResult<DepartmentDto>> {
    if (!query.actor.effectivePermissions.includes('departments.read')) {
      throw new PermissionDeniedException('departments.read');
    }

    const page = Math.max(DEFAULT_PAGE, Math.trunc(query.page ?? DEFAULT_PAGE));
    const limit = Math.min(
      MAX_LIMIT,
      Math.max(1, Math.trunc(query.limit ?? DEFAULT_LIMIT)),
    );
    const skip = (page - 1) * limit;

    const result = await this.departmentRepo.findPaginated({
      skip,
      take: limit,
      includeInactive: query.includeInactive ?? false,
      search: query.search,
    });

    return {
      items: result.items.map((record) => departmentToDto(record)),
      totalCount: result.totalCount,
    };
  }
}
