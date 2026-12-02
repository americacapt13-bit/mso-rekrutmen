import { Logger } from '@nestjs/common';
import { loadRsaJwtConfig, RsaJwtConfig } from './jwt-key.config';

export interface ValidatedEnvironment {
  port: number;
  databaseUrl: string;
  nodeEnv: string;
  corsOrigin: string;
  jwt: RsaJwtConfig;
}

export function validateEnvironment(
  env: NodeJS.ProcessEnv = process.env,
): ValidatedEnvironment {
  const logger = new Logger('EnvironmentValidator');

  const databaseUrl = env.DATABASE_URL;
  if (!databaseUrl) {
    logger.error('CRITICAL: DATABASE_URL environment variable is missing.');
    throw new Error('DATABASE_URL environment variable is required.');
  }

  if (!databaseUrl.startsWith('postgresql://') && !databaseUrl.startsWith('postgres://')) {
    logger.error('CRITICAL: DATABASE_URL must start with "postgresql://" or "postgres://".');
    throw new Error('Invalid DATABASE_URL protocol.');
  }

  const port = env.PORT_API ? parseInt(env.PORT_API, 10) : 4000;
  if (isNaN(port) || port <= 0) {
    logger.error(
      `CRITICAL: PORT_API must be a valid positive integer. Received: ${env.PORT_API}`
    );
    throw new Error('Invalid PORT_API.');
  }

  const nodeEnv = env.NODE_ENV || 'development';
  const corsOrigin = env.CORS_ORIGIN || 'http://localhost:3000';
  const jwt = loadRsaJwtConfig(env);

  logger.log(
    `Environment validated successfully (NODE_ENV: ${nodeEnv}, PORT: ${port}, JWT_KEY_ID: ${jwt.keyId}).`
  );

  return {
    port,
    databaseUrl,
    nodeEnv,
    corsOrigin,
    jwt,
  };
}
