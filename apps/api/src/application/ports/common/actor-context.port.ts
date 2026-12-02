/**
 * Trusted authenticated actor context constructed exclusively by the backend
 * authentication and authorization layer.
 * Never populated from client request body or untrusted claims.
 */
export interface ActorContext {
  readonly userId: string;
  readonly sessionId: string;
  readonly activeRoles: readonly string[];
  readonly effectivePermissions: readonly string[];
}
