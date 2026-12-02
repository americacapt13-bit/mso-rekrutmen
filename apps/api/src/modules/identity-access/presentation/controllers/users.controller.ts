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
  ActivateUserUseCase,
  CreateUserUseCase,
  DeactivateUserUseCase,
  GetUserDetailUseCase,
  ListUsersUseCase,
  SuspendUserUseCase,
  UpdateUserUseCase,
  UserDetailResult,
  UserStatusChangeResult,
  UserSummaryDto,
} from '../../application';
import { UserIdParamSchema } from '../dtos/auth.http-dto';
import {
  ActivateUserRequestDto,
  ActivateUserRequestSchema,
  CreateUserRequestDto,
  CreateUserRequestSchema,
  DeactivateUserRequestDto,
  DeactivateUserRequestSchema,
  ListUsersQueryDto,
  ListUsersQuerySchema,
  SuspendUserRequestDto,
  SuspendUserRequestSchema,
  UpdateUserRequestDto,
  UpdateUserRequestSchema,
} from '../dtos/user-management.http-dto';

/**
 * HTTP Presentation Controller for internal user management under `/api/v1/users`.
 * Coexists without route collision with `UserSessionsController` and `UserAccessController`.
 * Delegates all business rules, locking, session revocation, and persistence to Stage 3C.4-B Use Cases.
 */
@Controller('users')
export class UsersController {
  constructor(
    @Inject(ListUsersUseCase)
    private readonly listUsersUseCase: ListUsersUseCase,
    @Inject(GetUserDetailUseCase)
    private readonly getUserDetailUseCase: GetUserDetailUseCase,
    @Inject(CreateUserUseCase)
    private readonly createUserUseCase: CreateUserUseCase,
    @Inject(UpdateUserUseCase)
    private readonly updateUserUseCase: UpdateUserUseCase,
    @Inject(ActivateUserUseCase)
    private readonly activateUserUseCase: ActivateUserUseCase,
    @Inject(SuspendUserUseCase)
    private readonly suspendUserUseCase: SuspendUserUseCase,
    @Inject(DeactivateUserUseCase)
    private readonly deactivateUserUseCase: DeactivateUserUseCase,
  ) {}

  @RequirePermissions('users.read')
  @Get()
  @HttpCode(HttpStatus.OK)
  public async listUsers(
    @Query(new ZodValidationPipe(ListUsersQuerySchema))
    query: ListUsersQueryDto,
    @CurrentActor() actor: ActorContext,
  ): Promise<ApiResponse<PaginatedResponse<UserSummaryDto>>> {
    const result = await this.listUsersUseCase.execute({
      actor,
      page: query.page,
      limit: query.limit,
      status: query.status,
      search: query.search,
    });

    return ApiResponseHelper.paginated<UserSummaryDto>({
      items: result.items,
      page: query.page,
      limit: query.limit,
      total: result.totalCount,
      message: 'Users retrieved',
    });
  }

  @RequirePermissions('users.read')
  @Get(':userId')
  @HttpCode(HttpStatus.OK)
  public async getUserDetail(
    @Param('userId', new ZodValidationPipe(UserIdParamSchema)) userId: string,
    @CurrentActor() actor: ActorContext,
  ): Promise<ApiResponse<UserDetailResult>> {
    const result = await this.getUserDetailUseCase.execute({
      actor,
      targetUserId: userId,
    });

    return ApiResponseHelper.ok<UserDetailResult>(
      result,
      'User detail retrieved',
    );
  }

  @RequirePermissions('users.manage')
  @Post()
  @HttpCode(HttpStatus.CREATED)
  public async createUser(
    @Body(new ZodValidationPipe(CreateUserRequestSchema))
    body: CreateUserRequestDto,
    @CurrentActor() actor: ActorContext,
    @RequestMetadata() meta: RequestMetadataContext,
  ): Promise<ApiResponse<UserDetailResult>> {
    const result = await this.createUserUseCase.execute({
      actor,
      name: body.name,
      email: body.email,
      initialPassword: body.initialPassword,
      status: body.status,
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
    });

    return ApiResponseHelper.created<UserDetailResult>(result, 'User created');
  }

  @RequirePermissions('users.manage')
  @Patch(':userId')
  @HttpCode(HttpStatus.OK)
  public async updateUser(
    @Param('userId', new ZodValidationPipe(UserIdParamSchema)) userId: string,
    @Body(new ZodValidationPipe(UpdateUserRequestSchema))
    body: UpdateUserRequestDto,
    @CurrentActor() actor: ActorContext,
    @RequestMetadata() meta: RequestMetadataContext,
  ): Promise<ApiResponse<UserDetailResult>> {
    const result = await this.updateUserUseCase.execute({
      actor,
      targetUserId: userId,
      name: body.name,
      email: body.email,
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
    });

    return ApiResponseHelper.ok<UserDetailResult>(result, 'User updated');
  }

  @RequirePermissions('users.manage')
  @Post(':userId/activate')
  @HttpCode(HttpStatus.OK)
  public async activateUser(
    @Param('userId', new ZodValidationPipe(UserIdParamSchema)) userId: string,
    @Body(new ZodValidationPipe(ActivateUserRequestSchema))
    body: ActivateUserRequestDto,
    @CurrentActor() actor: ActorContext,
    @RequestMetadata() meta: RequestMetadataContext,
  ): Promise<ApiResponse<UserStatusChangeResult>> {
    const result = await this.activateUserUseCase.execute({
      actor,
      targetUserId: userId,
      reason: body.reason,
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
    });

    return ApiResponseHelper.ok<UserStatusChangeResult>(
      result,
      'User activated',
    );
  }

  @RequirePermissions('users.suspend')
  @Post(':userId/suspend')
  @HttpCode(HttpStatus.OK)
  public async suspendUser(
    @Param('userId', new ZodValidationPipe(UserIdParamSchema)) userId: string,
    @Body(new ZodValidationPipe(SuspendUserRequestSchema))
    body: SuspendUserRequestDto,
    @CurrentActor() actor: ActorContext,
    @RequestMetadata() meta: RequestMetadataContext,
  ): Promise<ApiResponse<UserStatusChangeResult>> {
    const result = await this.suspendUserUseCase.execute({
      actor,
      targetUserId: userId,
      reason: body.reason,
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
    });

    return ApiResponseHelper.ok<UserStatusChangeResult>(
      result,
      'User suspended',
    );
  }

  @RequirePermissions('users.deactivate')
  @Post(':userId/deactivate')
  @HttpCode(HttpStatus.OK)
  public async deactivateUser(
    @Param('userId', new ZodValidationPipe(UserIdParamSchema)) userId: string,
    @Body(new ZodValidationPipe(DeactivateUserRequestSchema))
    body: DeactivateUserRequestDto,
    @CurrentActor() actor: ActorContext,
    @RequestMetadata() meta: RequestMetadataContext,
  ): Promise<ApiResponse<UserStatusChangeResult>> {
    const result = await this.deactivateUserUseCase.execute({
      actor,
      targetUserId: userId,
      reason: body.reason,
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
    });

    return ApiResponseHelper.ok<UserStatusChangeResult>(
      result,
      'User deactivated',
    );
  }
}
