import { Controller, Get, Inject, Param, Query } from '@nestjs/common';

import { ApiResponseHelper, Public } from '../../../../common/http';
import { ZodValidationPipe } from '../../../../common/http/pipes';
import { ListPublicVacanciesUseCase, GetPublicVacancyDetailUseCase } from '../../application';
import {
  ListPublicVacanciesQueryDto,
  ListPublicVacanciesQuerySchema,
} from '../dtos/vacancy.http-dto';

@Public()
@Controller('public/vacancies')
export class PublicVacanciesController {
  constructor(
    @Inject(ListPublicVacanciesUseCase)
    private readonly listPublicVacancies: ListPublicVacanciesUseCase,
    @Inject(GetPublicVacancyDetailUseCase)
    private readonly getPublicVacancyDetail: GetPublicVacancyDetailUseCase
  ) {}

  @Get()
  public async list(
    @Query(new ZodValidationPipe(ListPublicVacanciesQuerySchema)) query: ListPublicVacanciesQueryDto
  ) {
    const result = await this.listPublicVacancies.execute({ ...query });
    return ApiResponseHelper.paginated({
      items: result.items,
      total: result.totalCount,
      page: query.page,
      limit: query.limit,
      message: 'Vacancies retrieved',
    });
  }

  @Get(':slug')
  public async detail(@Param('slug') slug: string) {
    const result = await this.getPublicVacancyDetail.execute({ slug });
    return ApiResponseHelper.ok(result, 'Vacancy detail retrieved');
  }
}
