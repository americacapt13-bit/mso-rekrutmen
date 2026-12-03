import { IJobVacancyRepository, PaginatedResult } from '../../../../../application/ports';
import { PermissionDeniedException } from '../../../../access-management/domain';
import {
  ListInternalVacanciesQuery,
  InternalVacancySummaryDto,
  toInternalVacancySummary,
} from '../../dtos/vacancy.dtos';
import { vacancyPagination } from './vacancy-use-case-support';

export class ListInternalVacanciesUseCase {
  constructor(private readonly vacancyRepo: IJobVacancyRepository) {}

  public async execute(
    query: ListInternalVacanciesQuery
  ): Promise<PaginatedResult<InternalVacancySummaryDto>> {
    if (!query.actor.effectivePermissions.includes('vacancies.read')) {
      throw new PermissionDeniedException('vacancies.read');
    }

    const result = await this.vacancyRepo.findInternalVacancies({
      ...vacancyPagination(query.page, query.limit),
      departmentId: query.departmentId,
      employmentType: query.employmentType,
      search: query.search,
      status: query.status,
    });
    return { items: result.items.map(toInternalVacancySummary), totalCount: result.totalCount };
  }
}
