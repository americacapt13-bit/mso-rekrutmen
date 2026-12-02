import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Inject,
  Param,
  Patch,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import type { ApiResponse, PaginatedResponse } from '@repo/shared-types';
import type { ActorContext } from '../../../../application/ports';
import {
  ApiResponseHelper,
  CurrentActor,
  RequestMetadata,
  RequestMetadataContext,
  RequireAnyPermission,
  RequirePermissions,
} from '../../../../common/http';
import { ZodValidationPipe } from '../../../../common/http/pipes';
import {
  CreateCustomRoleUseCase,
  DeactivateCustomRoleResult,
  DeactivateCustomRoleUseCase,
  DeleteCustomRoleResult,
  DeleteCustomRoleUseCase,
  GetRoleDetailUseCase,
  ListRolesUseCase,
  RoleDetailResult,
  RoleSummaryDto,
  UpdateCustomRoleUseCase,
  UpdateRolePermissionsUseCase,
} from '../../application';
import {
  CreateCustomRoleRequestDto,
  CreateCustomRoleRequestSchema,
  DeactivateCustomRoleRequestDto,
  DeactivateCustomRoleRequestSchema,
  ListRolesQueryDto,
  ListRolesQuerySchema,
  RoleIdParamSchema,
  UpdateCustomRoleRequestDto,
  UpdateCustomRoleRequestSchema,
  UpdateRolePermissionsRequestDto,
  UpdateRolePermissionsRequestSchema,
} from '../dtos/access-management.http-dto';

/**
 * HTTP Presentation Controller for role management endpoints under `/api/v1/roles`.
 * Delegates all authorization policies, locking, and persistence to Stage 2.2 Use Cases.
 */
@Controller('roles')
export class RolesController {
  constructor(
    @Inject(ListRolesUseCase)
    private readonly listRolesUseCase: ListRolesUseCase,
    @Inject(GetRoleDetailUseCase)
    private readonly getRoleDetailUseCase: GetRoleDetailUseCase,
    @Inject(CreateCustomRoleUseCase)
    private readonly createCustomRoleUseCase: CreateCustomRoleUseCase,
    @Inject(UpdateCustomRoleUseCase)
    private readonly updateCustomRoleUseCase: UpdateCustomRoleUseCase,
    @Inject(DeactivateCustomRoleUseCase)
    private readonly deactivateCustomRoleUseCase: DeactivateCustomRoleUseCase,
    @Inject(DeleteCustomRoleUseCase)
    private readonly deleteCustomRoleUseCase: DeleteCustomRoleUseCase,
    @Inject(UpdateRolePermissionsUseCase)
    private readonly updateRolePermissionsUseCase: UpdateRolePermissionsUseCase,
  ) {}

  @RequireAnyPermission('roles.read', 'roles.assign')
  @Get()
  @HttpCode(HttpStatus.OK)
  public async listRoles(
    @Query(new ZodValidationPipe(ListRolesQuerySchema))
    query: ListRolesQueryDto,
    @CurrentActor() actor: ActorContext,
  ): Promise<ApiResponse<PaginatedResponse<RoleSummaryDto>>> {
    const skip = (query.page - 1) * query.limit;
    const result = await this.listRolesUseCase.execute({
      actor,
      includeInactive: query.includeInactive,
      isSystem: query.isSystem,
      search: query.search,
      skip,
      take: query.limit,
    });

    return ApiResponseHelper.paginated<RoleSummaryDto>({
      items: result.items,
      page: query.page,
      limit: query.limit,
      total: result.totalCount,
      message: 'Roles retrieved',
    });
  }

  @RequirePermissions('roles.read')
  @Get(':roleId')
  @HttpCode(HttpStatus.OK)
  public async getRoleDetail(
    @Param('roleId', new ZodValidationPipe(RoleIdParamSchema)) roleId: string,
    @CurrentActor() actor: ActorContext,
  ): Promise<ApiResponse<RoleDetailResult>> {
    const result = await this.getRoleDetailUseCase.execute({
      actor,
      roleId,
    });

    return ApiResponseHelper.ok<RoleDetailResult>(
      result,
      'Role detail retrieved',
    );
  }

  @RequirePermissions('roles.manage')
  @Post()
  @HttpCode(HttpStatus.CREATED)
  public async createCustomRole(
    @Body(new ZodValidationPipe(CreateCustomRoleRequestSchema))
    body: CreateCustomRoleRequestDto,
    @CurrentActor() actor: ActorContext,
    @RequestMetadata() meta: RequestMetadataContext,
  ): Promise<ApiResponse<RoleDetailResult>> {
    const result = await this.createCustomRoleUseCase.execute({
      actor,
      name: body.name,
      slug: body.slug,
      description: body.description,
      permissionKeys: body.permissionKeys,
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
    });

    return ApiResponseHelper.created<RoleDetailResult>(
      result,
      'Custom role created',
    );
  }

  @RequirePermissions('roles.manage')
  @Patch(':roleId')
  @HttpCode(HttpStatus.OK)
  public async updateCustomRole(
    @Param('roleId', new ZodValidationPipe(RoleIdParamSchema)) roleId: string,
    @Body(new ZodValidationPipe(UpdateCustomRoleRequestSchema))
    body: UpdateCustomRoleRequestDto,
    @CurrentActor() actor: ActorContext,
    @RequestMetadata() meta: RequestMetadataContext,
  ): Promise<ApiResponse<RoleDetailResult>> {
    const result = await this.updateCustomRoleUseCase.execute({
      actor,
      roleId,
      name: body.name,
      description: body.description,
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
    });

    return ApiResponseHelper.ok<RoleDetailResult>(
      result,
      'Custom role updated',
    );
  }

  @RequirePermissions('roles.manage')
  @Post(':roleId/deactivate')
  @HttpCode(HttpStatus.OK)
  public async deactivateCustomRole(
    @Param('roleId', new ZodValidationPipe(RoleIdParamSchema)) roleId: string,
    @Body(new ZodValidationPipe(DeactivateCustomRoleRequestSchema))
    body: DeactivateCustomRoleRequestDto,
    @CurrentActor() actor: ActorContext,
    @RequestMetadata() meta: RequestMetadataContext,
  ): Promise<ApiResponse<DeactivateCustomRoleResult>> {
    const result = await this.deactivateCustomRoleUseCase.execute({
      actor,
      roleId,
      reason: body.reason,
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
    });

    return ApiResponseHelper.ok<DeactivateCustomRoleResult>(
      result,
      'Custom role deactivated',
    );
  }

  @RequirePermissions('roles.manage')
  @Delete(':roleId')
  @HttpCode(HttpStatus.OK)
  public async deleteCustomRole(
    @Param('roleId', new ZodValidationPipe(RoleIdParamSchema)) roleId: string,
    @CurrentActor() actor: ActorContext,
    @RequestMetadata() meta: RequestMetadataContext,
  ): Promise<ApiResponse<DeleteCustomRoleResult>> {
    const result = await this.deleteCustomRoleUseCase.execute({
      actor,
      roleId,
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
    });

    return ApiResponseHelper.ok<DeleteCustomRoleResult>(
      result,
      'Custom role deleted',
    );
  }

  @RequirePermissions('roles.manage')
  @Put(':roleId/permissions')
  @HttpCode(HttpStatus.OK)
  public async updateRolePermissions(
    @Param('roleId', new ZodValidationPipe(RoleIdParamSchema)) roleId: string,
    @Body(new ZodValidationPipe(UpdateRolePermissionsRequestSchema))
    body: UpdateRolePermissionsRequestDto,
    @CurrentActor() actor: ActorContext,
    @RequestMetadata() meta: RequestMetadataContext,
  ): Promise<ApiResponse<RoleDetailResult>> {
    const result = await this.updateRolePermissionsUseCase.execute({
      actor,
      roleId,
      permissionKeys: body.permissionKeys,
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
    });

    return ApiResponseHelper.ok<RoleDetailResult>(
      result,
      'Role permissions updated',
    );
  }
}
