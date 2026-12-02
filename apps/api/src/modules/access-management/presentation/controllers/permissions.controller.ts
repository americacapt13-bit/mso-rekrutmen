import { Controller, Get, HttpCode, HttpStatus, Inject, Query } from '@nestjs/common';
import type { ApiResponse } from '@repo/shared-types';
import type { ActorContext } from '../../../../application/ports';
import {
  ApiResponseHelper,
  CurrentActor,
  RequirePermissions,
} from '../../../../common/http';
import { ZodValidationPipe } from '../../../../common/http/pipes';
import {
  ListPermissionsResult,
  ListPermissionsUseCase,
} from '../../application';
import {
  ListPermissionsQueryDto,
  ListPermissionsQuerySchema,
} from '../dtos/access-management.http-dto';

/**
 * HTTP Presentation Controller for canonical permission catalog queries under `/api/v1/permissions`.
 */
@Controller('permissions')
export class PermissionsController {
  constructor(
    @Inject(ListPermissionsUseCase)
    private readonly listPermissionsUseCase: ListPermissionsUseCase,
  ) {}

  @RequirePermissions('permissions.read')
  @Get()
  @HttpCode(HttpStatus.OK)
  public async listPermissions(
    @Query(new ZodValidationPipe(ListPermissionsQuerySchema))
    query: ListPermissionsQueryDto,
    @CurrentActor() actor: ActorContext,
  ): Promise<ApiResponse<ListPermissionsResult>> {
    const result = await this.listPermissionsUseCase.execute({
      actor,
      resource: query.resource,
    });

    return ApiResponseHelper.ok<ListPermissionsResult>(
      result,
      'Permissions retrieved',
    );
  }
}
