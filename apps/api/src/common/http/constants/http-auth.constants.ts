/**
 * Reflector metadata keys for HTTP authentication, CSRF, and authorization decorators.
 * All keys are uniquely namespaced to prevent collisions across guards.
 */
export const IS_PUBLIC_KEY = 'http:auth:is_public';
export const AUTHENTICATED_ONLY_KEY = 'http:auth:authenticated_only';
export const REQUIRE_PERMISSIONS_KEY = 'http:auth:require_permissions';
export const REQUIRE_ANY_PERMISSION_KEY = 'http:auth:require_any_permission';
export const COOKIE_CSRF_REQUIRED_KEY = 'http:auth:cookie_csrf_required';

/**
 * HttpOnly authentication cookie names.
 */
export const ACCESS_TOKEN_COOKIE_NAME = 'access_token';
export const REFRESH_TOKEN_COOKIE_NAME = 'refresh_token';

export const AUTH_COOKIE_NAMES = {
  ACCESS_TOKEN: ACCESS_TOKEN_COOKIE_NAME,
  REFRESH_TOKEN: REFRESH_TOKEN_COOKIE_NAME,
} as const;

/**
 * CSRF protection header constants for cookie-authenticated mutations.
 * Per approved decision E1: Origin allowlist (CORS_ORIGIN) + X-Requested-With: XMLHttpRequest.
 */
export const CSRF_ORIGIN_HEADER = 'Origin';
export const CSRF_REQUESTED_WITH_HEADER = 'X-Requested-With';
export const CSRF_REQUESTED_WITH_VALUE = 'XMLHttpRequest';

export const CSRF_HEADERS = {
  ORIGIN: CSRF_ORIGIN_HEADER,
  REQUESTED_WITH: CSRF_REQUESTED_WITH_HEADER,
  EXPECTED_REQUESTED_WITH_VALUE: CSRF_REQUESTED_WITH_VALUE,
} as const;
