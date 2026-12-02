import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';

@Injectable()
export class PrismaService extends PrismaClient implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(PrismaService.name);

  constructor() {
    super({
      log:
        process.env.NODE_ENV === 'development'
          ? [
              { emit: 'event', level: 'query' },
              { emit: 'stdout', level: 'info' },
              { emit: 'stdout', level: 'warn' },
              { emit: 'stdout', level: 'error' },
            ]
          : [{ emit: 'stdout', level: 'error' }],
    });
  }

  async onModuleInit(): Promise<void> {
    this.logger.log('Initializing PostgreSQL database connection...');
    try {
      await this.$connect();
      this.logger.log('PostgreSQL database connection established successfully.');
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown connection error';
      this.logger.warn(
        `Initial PostgreSQL connection attempt failed: ${message}. Readiness checks will report database availability.`
      );
    }
  }

  async onModuleDestroy(): Promise<void> {
    this.logger.log('Disconnecting from PostgreSQL database...');
    try {
      await this.$disconnect();
      this.logger.log('PostgreSQL database disconnected cleanly.');
    } catch (error) {
      this.logger.error(
        'Error during PostgreSQL disconnect:',
        error instanceof Error ? error.message : String(error)
      );
    }
  }

  /**
   * Health ping helper executing `SELECT 1` without exposing connection internals.
   */
  async ping(): Promise<boolean> {
    try {
      await this.$queryRaw`SELECT 1`;
      return true;
    } catch (error) {
      this.logger.error(
        'Database ping failed:',
        error instanceof Error ? error.message : String(error)
      );
      return false;
    }
  }
}
