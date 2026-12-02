import { HttpStatus } from '@nestjs/common';
import type {
  ApiResponse,
  PaginatedResponse,
  PaginationMeta,
} from '@repo/shared-types';

export interface PaginatedApiResponseInput<T> {
  readonly items: readonly T[];
  readonly page: number;
  readonly limit: number;
  readonly total: number;
  readonly message?: string;
  readonly timestamp?: Date;
}

/**
 * Standard HTTP response builder strictly adhering to @repo/shared-types contracts.
 */
export class ApiResponseHelper {
  public static ok<T>(
    data: T,
    message = 'OK',
    timestamp: Date = new Date(),
  ): ApiResponse<T> {
    return {
      success: true,
      statusCode: HttpStatus.OK,
      message,
      data,
      timestamp: timestamp.toISOString(),
    };
  }

  public static created<T>(
    data: T,
    message = 'Created',
    timestamp: Date = new Date(),
  ): ApiResponse<T> {
    return {
      success: true,
      statusCode: HttpStatus.CREATED,
      message,
      data,
      timestamp: timestamp.toISOString(),
    };
  }

  public static paginated<T>(
    input: PaginatedApiResponseInput<T>,
  ): ApiResponse<PaginatedResponse<T>> {
    const safePage = Number.isInteger(input.page) && input.page > 0 ? input.page : 1;
    const safeLimit = Number.isInteger(input.limit) && input.limit > 0 ? input.limit : 1;
    const safeTotal = Number.isInteger(input.total) && input.total >= 0 ? input.total : 0;
    const totalPages = safeTotal === 0 ? 0 : Math.ceil(safeTotal / safeLimit);

    const meta: PaginationMeta = {
      page: safePage,
      limit: safeLimit,
      total: safeTotal,
      totalPages,
      hasNextPage: safePage < totalPages,
      hasPreviousPage: safePage > 1 && totalPages > 0,
    };

    return ApiResponseHelper.ok<PaginatedResponse<T>>(
      {
        items: [...input.items],
        meta,
      },
      input.message ?? 'OK',
      input.timestamp ?? new Date(),
    );
  }
}
