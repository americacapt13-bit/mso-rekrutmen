import {
  createParamDecorator,
  ExecutionContext,
  UnauthorizedException,
} from '@nestjs/common';
import type { ActorContext } from '../../../application/ports';
import type {
  AuthenticatedRequest,
  RequestMetadataContext,
} from '../types/authenticated-request.interface';

export function extractCurrentActor(ctx: ExecutionContext): ActorContext {
  const request = ctx.switchToHttp().getRequest<AuthenticatedRequest>();
  if (!request?.actor) {
    throw new UnauthorizedException('Authenticated actor context is unavailable.');
  }
  return request.actor;
}

export function extractRequestMetadata(
  ctx: ExecutionContext,
): RequestMetadataContext {
  const request = ctx.switchToHttp().getRequest<AuthenticatedRequest>();

  const ipAddress =
    typeof request?.ip === 'string' && request.ip.trim().length > 0
      ? request.ip.trim()
      : null;

  const rawUserAgent = request?.headers?.['user-agent'];
  const firstUserAgent = Array.isArray(rawUserAgent)
    ? rawUserAgent[0]
    : rawUserAgent;
  const userAgent =
    typeof firstUserAgent === 'string' && firstUserAgent.trim().length > 0
      ? firstUserAgent.trim()
      : null;

  return {
    ipAddress,
    userAgent,
  };
}

/**
 * Extracts the trusted ActorContext populated by the authentication layer.
 * Fails closed with UnauthorizedException if no actor context is present on the request.
 */
export const CurrentActor = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): ActorContext =>
    extractCurrentActor(ctx),
);

/**
 * Extracts transport request metadata (IP address and User-Agent) for audit and session logging.
 * Never treated as trusted authentication identity.
 */
export const RequestMetadata = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): RequestMetadataContext =>
    extractRequestMetadata(ctx),
);
