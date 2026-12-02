import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Inject,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { PermissionDeniedException } from '../../../modules/access-management/domain';
import {
  AUTHENTICATED_ONLY_KEY,
  IS_PUBLIC_KEY,
  REQUIRE_ANY_PERMISSION_KEY,
  REQUIRE_PERMISSIONS_KEY,
} from '../constants/http-auth.constants';
import type { AuthenticatedRequest } from '../types/authenticated-request.interface';

/**
 * Default-deny authorization guard evaluating live effective permissions on `request.actor`.
 *
 * Policy resolution:
 * - `@Public()`: bypasses authorization.
 * - `@RequirePermissions(...keys)`: ALL specified canonical permissions required.
 * - `@RequireAnyPermission(...keys)`: AT LEAST ONE specified canonical permission required.
 * - `@AuthenticatedOnly()`: valid authenticated actor required, no extra admin permissions.
 * - No access metadata declared: default-deny (403 Forbidden).
 */
@Injectable()
export class PermissionsGuard implements CanActivate {
  constructor(@Inject(Reflector) private readonly reflector: Reflector) {}

  public canActivate(context: ExecutionContext): boolean {
    const targets = [context.getHandler(), context.getClass()];

    const isPublic = this.reflector.getAllAndOverride<boolean>(
      IS_PUBLIC_KEY,
      targets,
    );
    if (isPublic === true) {
      return true;
    }

    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    if (!request?.actor) {
      throw new UnauthorizedException({
        code: 'UNAUTHORIZED',
        message: 'Authenticated actor context is unavailable.',
      });
    }

    const requiredAll = this.reflector.getAllAndOverride<readonly string[]>(
      REQUIRE_PERMISSIONS_KEY,
      targets,
    );
    const requiredAny = this.reflector.getAllAndOverride<readonly string[]>(
      REQUIRE_ANY_PERMISSION_KEY,
      targets,
    );
    const isAuthenticatedOnly = this.reflector.getAllAndOverride<boolean>(
      AUTHENTICATED_ONLY_KEY,
      targets,
    );

    const hasAllRequirement =
      Array.isArray(requiredAll) && requiredAll.length > 0;
    const hasAnyRequirement =
      Array.isArray(requiredAny) && requiredAny.length > 0;

    if (!hasAllRequirement && !hasAnyRequirement) {
      if (isAuthenticatedOnly === true) {
        return true;
      }

      throw new ForbiddenException({
        code: 'ACCESS_POLICY_NOT_DECLARED',
        message: 'Access denied: endpoint has no declared authorization policy.',
      });
    }

    const actorPermissions = new Set(
      request.actor.effectivePermissions.map((perm) =>
        perm.trim().toLowerCase(),
      ),
    );

    if (hasAllRequirement) {
      const missingPermission = requiredAll.find(
        (required) => !actorPermissions.has(required.trim().toLowerCase()),
      );
      if (missingPermission) {
        throw new PermissionDeniedException(missingPermission);
      }
    }

    if (hasAnyRequirement) {
      const hasAtLeastOne = requiredAny.some((required) =>
        actorPermissions.has(required.trim().toLowerCase()),
      );
      if (!hasAtLeastOne) {
        throw new PermissionDeniedException(requiredAny.join(' | '));
      }
    }

    return true;
  }
}
