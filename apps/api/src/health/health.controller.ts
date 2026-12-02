import { Controller, Get, HttpException, HttpStatus, Inject } from '@nestjs/common';
import type { HealthCheckResponseDto } from '@repo/api-contracts';
import type { ApiResponse } from '@repo/shared-types';
import { Public } from '../common/http';
import { PrismaService } from '../infrastructure/database/prisma.service';

@Public()
@Controller('health')
export class HealthController {
  constructor(
    @Inject(PrismaService) private readonly prismaService: PrismaService,
  ) {}

  /**
   * General health endpoint (Liveness)
   */
  @Get()
  getHealth(): ApiResponse<HealthCheckResponseDto> {
    return this.getLiveness();
  }

  /**
   * Liveness probe: verifies that the HTTP process is running.
   */
  @Get('liveness')
  getLiveness(): ApiResponse<HealthCheckResponseDto> {
    return {
      success: true,
      statusCode: HttpStatus.OK,
      message: 'Service is alive',
      data: {
        status: 'ok',
        service: 'recruitment-api',
        version: '0.0.1',
        timestamp: new Date().toISOString(),
        uptime: process.uptime(),
      },
      timestamp: new Date().toISOString(),
    };
  }

  /**
   * Readiness probe: verifies that PostgreSQL infrastructure is reachable and functional.
   */
  @Get('readiness')
  async getReadiness(): Promise<ApiResponse<HealthCheckResponseDto>> {
    const isDbConnected = await this.prismaService.ping();

    if (!isDbConnected) {
      throw new HttpException(
        {
          success: false,
          statusCode: HttpStatus.SERVICE_UNAVAILABLE,
          message: 'Database infrastructure is unavailable',
          error: 'Service Unavailable',
          data: {
            status: 'error',
            service: 'recruitment-api',
            version: '0.0.1',
            timestamp: new Date().toISOString(),
            uptime: process.uptime(),
            database: 'disconnected',
          },
          timestamp: new Date().toISOString(),
        },
        HttpStatus.SERVICE_UNAVAILABLE
      );
    }

    return {
      success: true,
      statusCode: HttpStatus.OK,
      message: 'Service and database are ready',
      data: {
        status: 'ok',
        service: 'recruitment-api',
        version: '0.0.1',
        timestamp: new Date().toISOString(),
        uptime: process.uptime(),
        database: 'connected',
      },
      timestamp: new Date().toISOString(),
    };
  }
}
