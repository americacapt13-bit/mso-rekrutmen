import type { NestExpressApplication } from '@nestjs/platform-express';
import cookieParser from 'cookie-parser';
import type { NextFunction, Request, Response } from 'express';

/**
 * Parses explicit CORS origin allowlist from configuration.
 * Wildcard '*' is always stripped to prevent insecure credentialed CORS.
 */
export function parseCorsAllowlist(rawCorsOrigin: string): string[] {
  return rawCorsOrigin
    .split(',')
    .map((origin) => origin.trim())
    .filter((origin) => origin.length > 0 && origin !== '*');
}

/**
 * Applies shared Express HTTP middleware, proxy trust, security headers, CORS,
 * and API prefix configuration to a NestExpressApplication instance.
 */
export function configureHttpApp(
  app: NestExpressApplication,
  corsOrigin: string,
): void {
  // Trust only loopback reverse proxies per approved deployment topology
  app.set('trust proxy', 'loopback');
  app.disable('x-powered-by');

  app.use(cookieParser());

  // Basic HTTP security headers on every response
  app.use((_req: Request, res: Response, next: NextFunction) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-DNS-Prefetch-Control', 'off');
    next();
  });

  const allowedOrigins = parseCorsAllowlist(corsOrigin);
  app.enableCors({
    origin: allowedOrigins,
    credentials: true,
  });

  app.setGlobalPrefix('api/v1');
}
