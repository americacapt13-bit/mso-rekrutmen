import { CustomDecorator, SetMetadata } from '@nestjs/common';
import {
  AUTHENTICATED_ONLY_KEY,
  COOKIE_CSRF_REQUIRED_KEY,
  IS_PUBLIC_KEY,
  REQUIRE_ANY_PERMISSION_KEY,
  REQUIRE_PERMISSIONS_KEY,
} from '../constants/http-auth.constants';

const CANONICAL_PERMISSION_PATTERN = /^[a-z0-9_-]+\.[a-z0-9_-]+$/;

function normalizeAndValidatePermissions(
  permissions: readonly string[],
  decoratorName: string,
): readonly string[] {
  if (!Array.isArray(permissions) || permissions.length === 0) {
    throw new Error(
      `${decoratorName} requires at least one canonical permission key.`,
    );
  }

  const uniquePermissions = new Set<string>();

  for (const rawPermission of permissions) {
    if (typeof rawPermission !== 'string') {
      throw new Error(
        `${decoratorName} requires permission keys to be non-empty strings.`,
      );
    }

    const normalized = rawPermission.trim().toLowerCase();
    if (
      normalized.length === 0 ||
      !CANONICAL_PERMISSION_PATTERN.test(normalized)
    ) {
      throw new Error(
        `${decoratorName} received invalid permission key "${rawPermission}". Expected canonical format "resource.action".`,
      );
    }

    uniquePermissions.add(normalized);
  }

  return Object.freeze(Array.from(uniquePermissions));
}

/**
 * Marks a route handler or controller class as publicly accessible
 * (bypasses access token authentication and permission checks).
 */
export const Public = (): CustomDecorator<string> =>
  SetMetadata(IS_PUBLIC_KEY, true);

/**
 * Marks a route handler or controller class as requiring an authenticated session
 * without requiring additional administrative canonical permissions.
 */
export const AuthenticatedOnly = (): CustomDecorator<string> =>
  SetMetadata(AUTHENTICATED_ONLY_KEY, true);

/**
 * Marks a route handler or controller class as requiring ALL specified canonical permissions.
 * Deduplicates permission keys using Set semantics.
 */
export const RequirePermissions = (
  ...permissions: string[]
): CustomDecorator<string> =>
  SetMetadata(
    REQUIRE_PERMISSIONS_KEY,
    normalizeAndValidatePermissions(permissions, '@RequirePermissions'),
  );

/**
 * Marks a route handler or controller class as requiring AT LEAST ONE of the specified
 * canonical permissions. Deduplicates permission keys using Set semantics.
 */
export const RequireAnyPermission = (
  ...permissions: string[]
): CustomDecorator<string> =>
  SetMetadata(
    REQUIRE_ANY_PERMISSION_KEY,
    normalizeAndValidatePermissions(permissions, '@RequireAnyPermission'),
  );

/**
 * Metadata-only decorator indicating that a route (such as a @Public() cookie-based refresh
 * endpoint) still requires CSRF Origin + X-Requested-With validation when authenticated via cookie.
 */
export const RequireCookieCsrf = (): CustomDecorator<string> =>
  SetMetadata(COOKIE_CSRF_REQUIRED_KEY, true);
