import {
  CanActivate,
  ExecutionContext,
  Inject,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type {
  AccessTokenClaims,
  IClockPort,
  ITokenService,
  IUserRepository,
  IUserSessionRepository,
} from '../../../application/ports';
import { DomainException } from '../../../common/domain';
import {
  CLOCK_PORT,
  TOKEN_SERVICE_PORT,
  USER_REPOSITORY_PORT,
  USER_SESSION_REPOSITORY_PORT,
} from '../../../infrastructure/di/port.tokens';
import {
  SessionExpiredException,
  SessionRevokedException,
} from '../../../modules/identity-access/domain';
import {
  ACCESS_TOKEN_COOKIE_NAME,
  IS_PUBLIC_KEY,
} from '../constants/http-auth.constants';
import { ActorContextBuilderService } from '../services/actor-context-builder.service';
import type {
  AuthenticatedRequest,
  AuthSource,
} from '../types/authenticated-request.interface';

interface ExtractedToken {
  readonly rawToken: string;
  readonly source: AuthSource;
}

/**
 * Authenticates incoming HTTP requests using RS256 access tokens and live
 * PostgreSQL session + user status validation.
 *
 * Token source precedence:
 * 1. HttpOnly `access_token` cookie (if present, never falls back to Bearer).
 * 2. `Authorization: Bearer <jwt>` fallback only when `access_token` cookie is absent.
 *
 * Security invariants:
 * - Valid JWT alone never implies an active session.
 * - Validates session existence, user ownership, revocation, and expiry via Domain UserSession.
 * - Validates live user eligibility via Domain User.ensureCanAuthenticate() (maps failures to ACCOUNT_UNAVAILABLE).
 * - Populates `request.actor` and `request.authSource` only after every check succeeds.
 */
@Injectable()
export class AccessTokenAuthGuard implements CanActivate {
  constructor(
    @Inject(Reflector)
    private readonly reflector: Reflector,
    @Inject(TOKEN_SERVICE_PORT)
    private readonly tokenService: ITokenService,
    @Inject(USER_SESSION_REPOSITORY_PORT)
    private readonly userSessionRepo: IUserSessionRepository,
    @Inject(USER_REPOSITORY_PORT)
    private readonly userRepo: IUserRepository,
    @Inject(CLOCK_PORT)
    private readonly clock: IClockPort,
    @Inject(ActorContextBuilderService)
    private readonly actorContextBuilder: ActorContextBuilderService,
  ) {}

  public async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();

    // Ensure no stale or untrusted context ever persists on the request
    delete request.actor;
    delete request.authSource;

    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic === true) {
      return true;
    }

    try {
      const { rawToken, source } = this.extractToken(request);
      const claims = await this.verifyAccessToken(rawToken);

      const session = await this.userSessionRepo.findById(claims.sid);
      if (!session || session.userId !== claims.sub) {
        throw new UnauthorizedException({
          code: 'INVALID_SESSION',
          message: 'Session is invalid or no longer active.',
        });
      }

      try {
        session.ensureValid(this.clock.now());
      } catch (error) {
        if (error instanceof SessionRevokedException) {
          throw new UnauthorizedException({
            code: 'SESSION_REVOKED',
            message: 'Session has been revoked.',
          });
        }
        if (error instanceof SessionExpiredException) {
          throw new UnauthorizedException({
            code: 'SESSION_EXPIRED',
            message: 'Session has expired.',
          });
        }
        throw new UnauthorizedException({
          code: 'INVALID_SESSION',
          message: 'Session is invalid or no longer active.',
        });
      }

      const user = await this.userRepo.findById(claims.sub);
      if (!user) {
        throw new UnauthorizedException({
          code: 'ACCOUNT_UNAVAILABLE',
          message: 'Account is not eligible for authentication.',
        });
      }

      try {
        user.ensureCanAuthenticate();
      } catch (error) {
        if (error instanceof DomainException) {
          throw new UnauthorizedException({
            code: 'ACCOUNT_UNAVAILABLE',
            message: 'Account is not eligible for authentication.',
          });
        }
        throw new UnauthorizedException({
          code: 'ACCOUNT_UNAVAILABLE',
          message: 'Account is not eligible for authentication.',
        });
      }

      const actor = await this.actorContextBuilder.build(user, session.id);

      request.actor = actor;
      request.authSource = source;
      return true;
    } catch (error) {
      delete request.actor;
      delete request.authSource;

      if (error instanceof UnauthorizedException) {
        throw error;
      }

      throw new UnauthorizedException({
        code: 'AUTHENTICATION_FAILED',
        message: 'Authentication failed.',
      });
    }
  }

  private extractToken(request: AuthenticatedRequest): ExtractedToken {
    const cookies = request.cookies;
    const hasAccessCookie =
      cookies !== undefined &&
      cookies !== null &&
      Object.prototype.hasOwnProperty.call(cookies, ACCESS_TOKEN_COOKIE_NAME) &&
      cookies[ACCESS_TOKEN_COOKIE_NAME] !== undefined;

    if (hasAccessCookie) {
      const cookieToken = cookies[ACCESS_TOKEN_COOKIE_NAME];
      if (typeof cookieToken !== 'string' || cookieToken.trim().length === 0) {
        throw new UnauthorizedException({
          code: 'INVALID_ACCESS_TOKEN',
          message: 'Access token is invalid or expired.',
        });
      }
      return {
        rawToken: cookieToken.trim(),
        source: 'cookie',
      };
    }

    const rawAuthHeader = request.headers?.authorization;
    const authHeader = Array.isArray(rawAuthHeader)
      ? rawAuthHeader[0]
      : rawAuthHeader;

    if (typeof authHeader === 'string') {
      const match = /^Bearer\s+(\S+)$/i.exec(authHeader.trim());
      if (match && match[1]) {
        return {
          rawToken: match[1],
          source: 'bearer',
        };
      }
    }

    throw new UnauthorizedException({
      code: 'UNAUTHORIZED',
      message: 'Authentication required.',
    });
  }

  private async verifyAccessToken(rawToken: string): Promise<AccessTokenClaims> {
    let claims: AccessTokenClaims;
    try {
      claims = await this.tokenService.verifyAccessToken(rawToken);
    } catch {
      throw new UnauthorizedException({
        code: 'INVALID_ACCESS_TOKEN',
        message: 'Access token is invalid or expired.',
      });
    }

    if (
      !claims ||
      claims.token_use !== 'access' ||
      typeof claims.sub !== 'string' ||
      claims.sub.trim().length === 0 ||
      typeof claims.sid !== 'string' ||
      claims.sid.trim().length === 0
    ) {
      throw new UnauthorizedException({
        code: 'INVALID_ACCESS_TOKEN',
        message: 'Access token is invalid or expired.',
      });
    }

    return claims;
  }
}
