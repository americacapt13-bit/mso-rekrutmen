/**
 * Minimal identity and session claims embedded in RS256 JWT Access Tokens.
 * Permissions and role authorizations are NEVER stored inside JWTs.
 */
export interface AccessTokenClaims {
  readonly sub: string; // User ID
  readonly sid: string; // Session ID
  readonly token_use: 'access';
}

export interface AccessTokenResult {
  readonly token: string;
  readonly expiresAt: Date;
}

export interface GeneratedOpaqueToken {
  readonly rawToken: string;
  readonly tokenHash: string;
}

/**
 * Cryptographic token generation, verification, and hashing port.
 */
export interface ITokenService {
  generateAccessToken(claims: AccessTokenClaims): Promise<AccessTokenResult>;
  verifyAccessToken(token: string): Promise<AccessTokenClaims>;

  /**
   * Generates a 32-byte cryptographically secure random opaque token
   * along with its SHA-256 hex digest.
   */
  generateRefreshToken(): Promise<GeneratedOpaqueToken>;

  /**
   * Generates a 32-byte cryptographically secure random reset token
   * along with its SHA-256 hex digest.
   */
  generatePasswordResetToken(): Promise<GeneratedOpaqueToken>;

  /**
   * Computes SHA-256 hex digest of an opaque raw token.
   */
  hashToken(rawToken: string): string;
}
