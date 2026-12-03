import { Body, Controller, Get, HttpCode, Inject, Param, Patch, Post, Query } from '@nestjs/common';
import type { ActorContext } from '../../../../application/ports';
import {
  ApiResponseHelper,
  CurrentActor,
  RequestMetadata,
  RequestMetadataContext,
  RequirePermissions,
} from '../../../../common/http';
import { ZodValidationPipe } from '../../../../common/http/pipes';
import {
  ListInternalVacanciesUseCase,
  GetVacancyDetailUseCase,
  CreateVacancyUseCase,
  UpdateVacancyUseCase,
  PublishVacancyUseCase,
  CloseVacancyUseCase,
  ArchiveVacancyUseCase,
} from '../../application';
import {
  ListInternalVacanciesQueryDto,
  ListInternalVacanciesQuerySchema,
  CreateVacancyRequestDto,
  CreateVacancyRequestSchema,
  UpdateVacancyRequestDto,
  UpdateVacancyRequestSchema,
  PublishVacancyRequestDto,
  PublishVacancyRequestSchema,
  CloseVacancyRequestDto,
  CloseVacancyRequestSchema,
  ArchiveVacancyRequestDto,
  ArchiveVacancyRequestSchema,
  VacancyIdParamSchema,
} from '../dtos/vacancy.http-dto';

@Controller('vacancies')
export class VacanciesController {
  constructor(
    @Inject(ListInternalVacanciesUseCase)
    private readonly listInternalVacancies: ListInternalVacanciesUseCase,
    @Inject(GetVacancyDetailUseCase) private readonly getVacancyDetail: GetVacancyDetailUseCase,
    @Inject(CreateVacancyUseCase) private readonly createVacancy: CreateVacancyUseCase,
    @Inject(UpdateVacancyUseCase) private readonly updateVacancy: UpdateVacancyUseCase,
    @Inject(PublishVacancyUseCase) private readonly publishVacancy: PublishVacancyUseCase,
    @Inject(CloseVacancyUseCase) private readonly closeVacancy: CloseVacancyUseCase,
    @Inject(ArchiveVacancyUseCase) private readonly archiveVacancy: ArchiveVacancyUseCase
  ) {}

  @RequirePermissions('vacancies.read')
  @Get()
  public async list(
    @Query(new ZodValidationPipe(ListInternalVacanciesQuerySchema))
    query: ListInternalVacanciesQueryDto,
    @CurrentActor() actor: ActorContext
  ) {
    const result = await this.listInternalVacancies.execute({ ...query, actor });
    return ApiResponseHelper.paginated({
      items: result.items,
      total: result.totalCount,
      page: query.page,
      limit: query.limit,
      message: 'Vacancies retrieved',
    });
  }

  @RequirePermissions('vacancies.read')
  @Get(':vacancyId')
  public async detail(
    @Param('vacancyId', new ZodValidationPipe(VacancyIdParamSchema)) vacancyId: string,
    @CurrentActor() actor: ActorContext
  ) {
    const result = await this.getVacancyDetail.execute({ vacancyId, actor });
    return ApiResponseHelper.ok(result, 'Vacancy detail retrieved');
  }

  @RequirePermissions('vacancies.create')
  @Post()
  @HttpCode(201)
  public async create(
    @Body(new ZodValidationPipe(CreateVacancyRequestSchema)) body: CreateVacancyRequestDto,
    @CurrentActor() actor: ActorContext,
    @RequestMetadata() meta: RequestMetadataContext
  ) {
    const result = await this.createVacancy.execute({
      ...body,
      actor,
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
    });
    return ApiResponseHelper.created(result, 'Vacancy created');
  }

  @RequirePermissions('vacancies.update')
  @Patch(':vacancyId')
  @HttpCode(200)
  public async update(
    @Param('vacancyId', new ZodValidationPipe(VacancyIdParamSchema)) vacancyId: string,
    @Body(new ZodValidationPipe(UpdateVacancyRequestSchema)) body: UpdateVacancyRequestDto,
    @CurrentActor() actor: ActorContext,
    @RequestMetadata() meta: RequestMetadataContext
  ) {
    const result = await this.updateVacancy.execute({
      ...body,
      vacancyId,
      actor,
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
    });
    return ApiResponseHelper.ok(result, 'Vacancy updated');
  }

  @RequirePermissions('vacancies.publish')
  @Post(':vacancyId/publish')
  @HttpCode(200)
  public async publish(
    @Param('vacancyId', new ZodValidationPipe(VacancyIdParamSchema)) vacancyId: string,
    @Body(new ZodValidationPipe(PublishVacancyRequestSchema)) body: PublishVacancyRequestDto,
    @CurrentActor() actor: ActorContext,
    @RequestMetadata() meta: RequestMetadataContext
  ) {
    const result = await this.publishVacancy.execute({
      ...body,
      vacancyId,
      actor,
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
    });
    return ApiResponseHelper.ok(result, 'Vacancy publishd');
  }

  @RequirePermissions('vacancies.close')
  @Post(':vacancyId/close')
  @HttpCode(200)
  public async close(
    @Param('vacancyId', new ZodValidationPipe(VacancyIdParamSchema)) vacancyId: string,
    @Body(new ZodValidationPipe(CloseVacancyRequestSchema)) body: CloseVacancyRequestDto,
    @CurrentActor() actor: ActorContext,
    @RequestMetadata() meta: RequestMetadataContext
  ) {
    const result = await this.closeVacancy.execute({
      ...body,
      vacancyId,
      actor,
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
    });
    return ApiResponseHelper.ok(result, 'Vacancy closed');
  }

  @RequirePermissions('vacancies.archive')
  @Post(':vacancyId/archive')
  @HttpCode(200)
  public async archive(
    @Param('vacancyId', new ZodValidationPipe(VacancyIdParamSchema)) vacancyId: string,
    @Body(new ZodValidationPipe(ArchiveVacancyRequestSchema)) body: ArchiveVacancyRequestDto,
    @CurrentActor() actor: ActorContext,
    @RequestMetadata() meta: RequestMetadataContext
  ) {
    const result = await this.archiveVacancy.execute({
      ...body,
      vacancyId,
      actor,
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
    });
    return ApiResponseHelper.ok(result, 'Vacancy archived');
  }
}
