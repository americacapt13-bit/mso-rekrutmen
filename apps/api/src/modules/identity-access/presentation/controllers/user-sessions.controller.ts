import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Inject,
  Param,
  Post,
} from '@nestjs/common';
import type { ApiResponse } from '@repo/shared-types';
import type { ActorContext } from '../../../../application/ports';
import {
  ApiResponseHelper,
  CurrentActor,
  RequestMetadata,
  RequestMetadataContext,
  RequireAnyPermission,
} from '../../../../common/http';
import { ZodValidationPipe } from '../../../../common/http/pipes';
import { AdminRevokeUserSessionsUseCase } from '../../application';
import {
  AdminRevokeUserSessionsRequestDto,
  AdminRevokeUserSessionsRequestSchema,
  UserIdParamSchema,
} from '../dtos/auth.http-dto';

export interface AdminRevokeUserSessionsHttpResponseData {
  readonly targetUserId: string;
  readonly revokedCount: number;
}

/**
 * Administrative session management controller under `/api/v1/users`.
 * Delegates permission hierarchy checks and atomic revocation to AdminRevokeUserSessionsUseCase.
 * Never clears cookies belonging to the calling administrator.
 */
@Controller('users')
export class UserSessionsController {
  constructor(
    @Inject(AdminRevokeUserSessionsUseCase)
    private readonly adminRevokeUserSessionsUseCase: AdminRevokeUserSessionsUseCase,
  ) {}

  @RequireAnyPermission('users.manage', 'users.deactivate')
  @Post(':userId/sessions/revoke')
  @HttpCode(HttpStatus.OK)
  public async revokeUserSessions(
    @Param('userId', new ZodValidationPipe(UserIdParamSchema)) userId: string,
    @Body(new ZodValidationPipe(AdminRevokeUserSessionsRequestSchema))
    body: AdminRevokeUserSessionsRequestDto,
    @CurrentActor() actor: ActorContext,
    @RequestMetadata() meta: RequestMetadataContext,
  ): Promise<ApiResponse<AdminRevokeUserSessionsHttpResponseData>> {
    const result = await this.adminRevokeUserSessionsUseCase.execute({
      actor,
      targetUserId: userId,
      reason: body.reason,
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
    });

    return ApiResponseHelper.ok<AdminRevokeUserSessionsHttpResponseData>(
      {
        targetUserId: userId,
        revokedCount: result.revokedCount,
      },
      'User sessions revoked',
    );
  }
}
