import {
  IClockPort,
  IJobVacancyRepository,
  PaginatedResult,
} from '../../../../../application/ports';
import {
  ListPublicVacanciesQuery,
  PublicVacancySummaryDto,
  toPublicVacancySummary,
} from '../../dtos/vacancy.dtos';
import { vacancyPagination } from './vacancy-use-case-support';

export class ListPublicVacanciesUseCase {
  constructor(
    private readonly vacancyRepo: IJobVacancyRepository,
    private readonly clock: IClockPort
  ) {}

  public async execute(
    query: ListPublicVacanciesQuery
  ): Promise<PaginatedResult<PublicVacancySummaryDto>> {
    const result = await this.vacancyRepo.findPublicOpenVacancies({
      ...vacancyPagination(query.page, query.limit),
      departmentId: query.departmentId,
      employmentType: query.employmentType,
      search: query.search,
      now: this.clock.now(),
    });
    return { items: result.items.map(toPublicVacancySummary), totalCount: result.totalCount };
  }
}
