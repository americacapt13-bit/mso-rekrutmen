import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Inject,
  Param,
  Put,
  Query,
} from '@nestjs/common';
import type { ApiResponse } from '@repo/shared-types';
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
  AssignUserRolesUseCase,
  GetUserEffectivePermissionsUseCase,
  GetUserRolesUseCase,
  RevokeUserRoleUseCase,
  UserEffectivePermissionsResult,
  UserRolesResult,
} from '../../application';
import {
  AssignUserRolesRequestDto,
  AssignUserRolesRequestSchema,
  GetUserRolesQueryDto,
  GetUserRolesQuerySchema,
  RoleSlugSchema,
  UserIdParamSchema,
} from '../dtos/access-management.http-dto';

/**
 * HTTP Presentation Controller for user role assignments and effective permission queries
 * under `/api/v1/users`. Coexists without route collision with `UserSessionsController`.
 */
@Controller('users')
export class UserAccessController {
  constructor(
    @Inject(GetUserRolesUseCase)
    private readonly getUserRolesUseCase: GetUserRolesUseCase,
    @Inject(GetUserEffectivePermissionsUseCase)
    private readonly getUserEffectivePermissionsUseCase: GetUserEffectivePermissionsUseCase,
    @Inject(AssignUserRolesUseCase)
    private readonly assignUserRolesUseCase: AssignUserRolesUseCase,
    @Inject(RevokeUserRoleUseCase)
    private readonly revokeUserRoleUseCase: RevokeUserRoleUseCase,
  ) {}

  @RequireAnyPermission('roles.read', 'roles.assign', 'users.read')
  @Get(':userId/roles')
  @HttpCode(HttpStatus.OK)
  public async getUserRoles(
    @Param('userId', new ZodValidationPipe(UserIdParamSchema)) userId: string,
    @Query(new ZodValidationPipe(GetUserRolesQuerySchema))
    query: GetUserRolesQueryDto,
    @CurrentActor() actor: ActorContext,
  ): Promise<ApiResponse<UserRolesResult>> {
    const result = await this.getUserRolesUseCase.execute({
      actor,
      targetUserId: userId,
      includeInactive: query.includeInactive,
    });

    return ApiResponseHelper.ok<UserRolesResult>(
      result,
      'User roles retrieved',
    );
  }

  @RequireAnyPermission('roles.read', 'users.read')
  @Get(':userId/effective-permissions')
  @HttpCode(HttpStatus.OK)
  public async getUserEffectivePermissions(
    @Param('userId', new ZodValidationPipe(UserIdParamSchema)) userId: string,
    @CurrentActor() actor: ActorContext,
  ): Promise<ApiResponse<UserEffectivePermissionsResult>> {
    const result = await this.getUserEffectivePermissionsUseCase.execute({
      actor,
      targetUserId: userId,
    });

    return ApiResponseHelper.ok<UserEffectivePermissionsResult>(
      result,
      'User effective permissions retrieved',
    );
  }

  @RequirePermissions('roles.assign')
  @Put(':userId/roles')
  @HttpCode(HttpStatus.OK)
  public async assignUserRoles(
    @Param('userId', new ZodValidationPipe(UserIdParamSchema)) userId: string,
    @Body(new ZodValidationPipe(AssignUserRolesRequestSchema))
    body: AssignUserRolesRequestDto,
    @CurrentActor() actor: ActorContext,
    @RequestMetadata() meta: RequestMetadataContext,
  ): Promise<ApiResponse<UserRolesResult>> {
    const result = await this.assignUserRolesUseCase.execute({
      actor,
      targetUserId: userId,
      roleSlugs: body.roleSlugs,
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
    });

    return ApiResponseHelper.ok<UserRolesResult>(result, 'User roles updated');
  }

  @RequirePermissions('roles.assign')
  @Delete(':userId/roles/:roleSlug')
  @HttpCode(HttpStatus.OK)
  public async revokeUserRole(
    @Param('userId', new ZodValidationPipe(UserIdParamSchema)) userId: string,
    @Param('roleSlug', new ZodValidationPipe(RoleSlugSchema)) roleSlug: string,
    @CurrentActor() actor: ActorContext,
    @RequestMetadata() meta: RequestMetadataContext,
  ): Promise<ApiResponse<UserRolesResult>> {
    const result = await this.revokeUserRoleUseCase.execute({
      actor,
      targetUserId: userId,
      roleSlug,
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
    });

    return ApiResponseHelper.ok<UserRolesResult>(result, 'User role revoked');
  }
}
