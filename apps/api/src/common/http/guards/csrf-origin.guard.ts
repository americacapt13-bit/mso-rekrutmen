import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Inject,
  Injectable,
  Optional,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import {
  COOKIE_CSRF_REQUIRED_KEY,
  CSRF_REQUESTED_WITH_VALUE,
} from '../constants/http-auth.constants';
import type { AuthenticatedRequest } from '../types/authenticated-request.interface';

const SAFE_HTTP_METHODS: ReadonlySet<string> = new Set([
  'GET',
  'HEAD',
  'OPTIONS',
]);

function normalizeOrigin(rawOrigin: string): string | null {
  const trimmed = rawOrigin.trim();
  if (trimmed.length === 0 || trimmed === '*') {
    return null;
  }

  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    return parsed.origin.toLowerCase();
  } catch {
    return null;
  }
}

function buildAllowedOriginSet(origins: readonly string[]): ReadonlySet<string> {
  const allowed = new Set<string>();
  for (const rawOrigin of origins) {
    const normalized = normalizeOrigin(rawOrigin);
    if (normalized) {
      allowed.add(normalized);
    }
  }
  return allowed;
}

/**
 * Protects cookie-authenticated mutation requests against CSRF using approved decision E1/E2:
 * - Origin allowlist derived strictly from existing `CORS_ORIGIN` configuration (never wildcard).
 * - Required custom header `X-Requested-With: XMLHttpRequest`.
 * - Exempts safe HTTP methods (GET, HEAD, OPTIONS), Bearer-authenticated requests,
 *   and public non-cookie endpoints (such as POST /api/v1/auth/login).
 * - Enforces CSRF on `@RequireCookieCsrf()` routes (such as POST /api/v1/auth/refresh).
 */
@Injectable()
export class CsrfOriginGuard implements CanActivate {
  private readonly explicitAllowedOrigins: ReadonlySet<string> | null;

  constructor(
    @Inject(Reflector)
    private readonly reflector: Reflector,
    @Optional() allowedOrigins?: readonly string[],
  ) {
    this.explicitAllowedOrigins = allowedOrigins
      ? buildAllowedOriginSet(allowedOrigins)
      : null;
  }

  public canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const method = (request.method ?? '').toUpperCase();

    if (SAFE_HTTP_METHODS.has(method)) {
      return true;
    }

    const requireCookieCsrf = this.reflector.getAllAndOverride<boolean>(
      COOKIE_CSRF_REQUIRED_KEY,
      [context.getHandler(), context.getClass()],
    );

    if (requireCookieCsrf !== true && request.authSource === 'bearer') {
      return true;
    }

    const mustValidateCsrf =
      requireCookieCsrf === true || request.authSource === 'cookie';

    if (!mustValidateCsrf) {
      return true;
    }

    const rawOriginHeader = request.headers?.origin;
    if (typeof rawOriginHeader !== 'string') {
      throw new ForbiddenException({
        code: 'CSRF_VALIDATION_FAILED',
        message: 'CSRF validation failed: missing or invalid Origin header.',
      });
    }

    const normalizedRequestOrigin = normalizeOrigin(rawOriginHeader);
    const allowedOrigins = this.getAllowedOrigins();

    if (
      !normalizedRequestOrigin ||
      !allowedOrigins.has(normalizedRequestOrigin)
    ) {
      throw new ForbiddenException({
        code: 'CSRF_VALIDATION_FAILED',
        message: 'CSRF validation failed: Origin is not allowed.',
      });
    }

    const rawRequestedWith = request.headers?.['x-requested-with'];
    const requestedWith = Array.isArray(rawRequestedWith)
      ? rawRequestedWith[0]
      : rawRequestedWith;

    if (requestedWith !== CSRF_REQUESTED_WITH_VALUE) {
      throw new ForbiddenException({
        code: 'CSRF_VALIDATION_FAILED',
        message:
          'CSRF validation failed: missing or invalid X-Requested-With header.',
      });
    }

    return true;
  }

  private getAllowedOrigins(): ReadonlySet<string> {
    if (this.explicitAllowedOrigins) {
      return this.explicitAllowedOrigins;
    }

    const configured = process.env.CORS_ORIGIN || 'http://localhost:3000';
    return buildAllowedOriginSet(configured.split(','));
  }
}
