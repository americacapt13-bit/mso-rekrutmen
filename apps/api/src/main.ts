import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule } from './app.module';
import { validateEnvironment } from './common/config/env.validator';
import { configureHttpApp } from './common/http/configure-http-app';

async function bootstrap() {
  const env = validateEnvironment();
  const logger = new Logger('Bootstrap');

  const app = await NestFactory.create<NestExpressApplication>(AppModule);

  app.enableShutdownHooks();
  configureHttpApp(app, env.corsOrigin);

  await app.listen(env.port);
  logger.log(`Recruitment API listening on http://localhost:${env.port}/api/v1`);
}

bootstrap().catch((error) => {
  const logger = new Logger('Bootstrap');
  logger.error(
    'Failed to start NestJS API:',
    error instanceof Error ? error.message : String(error)
  );
  process.exit(1);
});
