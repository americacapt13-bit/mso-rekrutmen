import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Inject,
  Param,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import type { ApiResponse, PaginatedResponse } from '@repo/shared-types';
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
  ActivateDepartmentUseCase,
  CreateDepartmentUseCase,
  DeactivateDepartmentUseCase,
  DepartmentDto,
  GetDepartmentDetailUseCase,
  ListDepartmentsUseCase,
  UpdateDepartmentUseCase,
} from '../../application';
import {
  ActivateDepartmentRequestDto,
  ActivateDepartmentRequestSchema,
  CreateDepartmentRequestDto,
  CreateDepartmentRequestSchema,
  DeactivateDepartmentRequestDto,
  DeactivateDepartmentRequestSchema,
  DepartmentIdParamSchema,
  ListDepartmentsQueryDto,
  ListDepartmentsQuerySchema,
  UpdateDepartmentRequestDto,
  UpdateDepartmentRequestSchema,
} from '../dtos/department.http-dto';

/**
 * HTTP Presentation Controller for internal Department Management under `/api/v1/departments`.
 * Delegates all business rules, locking, audit logging, and persistence to Application Use Cases.
 */
@Controller('departments')
export class DepartmentsController {
  constructor(
    @Inject(ListDepartmentsUseCase)
    private readonly listDepartmentsUseCase: ListDepartmentsUseCase,
    @Inject(GetDepartmentDetailUseCase)
    private readonly getDepartmentDetailUseCase: GetDepartmentDetailUseCase,
    @Inject(CreateDepartmentUseCase)
    private readonly createDepartmentUseCase: CreateDepartmentUseCase,
    @Inject(UpdateDepartmentUseCase)
    private readonly updateDepartmentUseCase: UpdateDepartmentUseCase,
    @Inject(ActivateDepartmentUseCase)
    private readonly activateDepartmentUseCase: ActivateDepartmentUseCase,
    @Inject(DeactivateDepartmentUseCase)
    private readonly deactivateDepartmentUseCase: DeactivateDepartmentUseCase,
  ) {}

  @RequirePermissions('departments.read')
  @Get()
  @HttpCode(HttpStatus.OK)
  public async listDepartments(
    @Query(new ZodValidationPipe(ListDepartmentsQuerySchema))
    query: ListDepartmentsQueryDto,
    @CurrentActor() actor: ActorContext,
  ): Promise<ApiResponse<PaginatedResponse<DepartmentDto>>> {
    const result = await this.listDepartmentsUseCase.execute({
      actor,
      page: query.page,
      limit: query.limit,
      includeInactive: query.includeInactive,
      search: query.search,
    });

    return ApiResponseHelper.paginated<DepartmentDto>({
      items: result.items,
      page: query.page,
      limit: query.limit,
      total: result.totalCount,
      message: 'Departments retrieved',
    });
  }

  @RequirePermissions('departments.read')
  @Get(':departmentId')
  @HttpCode(HttpStatus.OK)
  public async getDepartmentDetail(
    @Param('departmentId', new ZodValidationPipe(DepartmentIdParamSchema))
    departmentId: string,
    @CurrentActor() actor: ActorContext,
  ): Promise<ApiResponse<DepartmentDto>> {
    const result = await this.getDepartmentDetailUseCase.execute({
      actor,
      departmentId,
    });

    return ApiResponseHelper.ok<DepartmentDto>(
      result,
      'Department detail retrieved',
    );
  }

  @RequirePermissions('departments.manage')
  @Post()
  @HttpCode(HttpStatus.CREATED)
  public async createDepartment(
    @Body(new ZodValidationPipe(CreateDepartmentRequestSchema))
    body: CreateDepartmentRequestDto,
    @CurrentActor() actor: ActorContext,
    @RequestMetadata() meta: RequestMetadataContext,
  ): Promise<ApiResponse<DepartmentDto>> {
    const result = await this.createDepartmentUseCase.execute({
      actor,
      name: body.name,
      code: body.code,
      description: body.description,
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
    });

    return ApiResponseHelper.created<DepartmentDto>(
      result,
      'Department created',
    );
  }

  @RequirePermissions('departments.manage')
  @Patch(':departmentId')
  @HttpCode(HttpStatus.OK)
  public async updateDepartment(
    @Param('departmentId', new ZodValidationPipe(DepartmentIdParamSchema))
    departmentId: string,
    @Body(new ZodValidationPipe(UpdateDepartmentRequestSchema))
    body: UpdateDepartmentRequestDto,
    @CurrentActor() actor: ActorContext,
    @RequestMetadata() meta: RequestMetadataContext,
  ): Promise<ApiResponse<DepartmentDto>> {
    const result = await this.updateDepartmentUseCase.execute({
      actor,
      departmentId,
      name: body.name,
      code: body.code,
      description: body.description,
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
    });

    return ApiResponseHelper.ok<DepartmentDto>(result, 'Department updated');
  }

  @RequirePermissions('departments.manage')
  @Post(':departmentId/activate')
  @HttpCode(HttpStatus.OK)
  public async activateDepartment(
    @Param('departmentId', new ZodValidationPipe(DepartmentIdParamSchema))
    departmentId: string,
    @Body(new ZodValidationPipe(ActivateDepartmentRequestSchema))
    _body: ActivateDepartmentRequestDto,
    @CurrentActor() actor: ActorContext,
    @RequestMetadata() meta: RequestMetadataContext,
  ): Promise<ApiResponse<DepartmentDto>> {
    const result = await this.activateDepartmentUseCase.execute({
      actor,
      departmentId,
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
    });

    return ApiResponseHelper.ok<DepartmentDto>(result, 'Department activated');
  }

  @RequirePermissions('departments.manage')
  @Post(':departmentId/deactivate')
  @HttpCode(HttpStatus.OK)
  public async deactivateDepartment(
    @Param('departmentId', new ZodValidationPipe(DepartmentIdParamSchema))
    departmentId: string,
    @Body(new ZodValidationPipe(DeactivateDepartmentRequestSchema))
    body: DeactivateDepartmentRequestDto,
    @CurrentActor() actor: ActorContext,
    @RequestMetadata() meta: RequestMetadataContext,
  ): Promise<ApiResponse<DepartmentDto>> {
    const result = await this.deactivateDepartmentUseCase.execute({
      actor,
      departmentId,
      reason: body.reason ?? null,
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
    });

    return ApiResponseHelper.ok<DepartmentDto>(
      result,
      'Department deactivated',
    );
  }
}
