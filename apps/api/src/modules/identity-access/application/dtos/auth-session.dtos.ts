export interface LoginCommand {
  readonly email: string;
  readonly password: string;
  readonly ipAddress?: string | null;
  readonly userAgent?: string | null;
}

export interface AuthenticatedUserSummary {
  readonly id: string;
  readonly email: string;
  readonly name: string;
  readonly status: string;
  readonly lastLoginAt: Date;
}

export interface LoginResult {
  readonly accessToken: string;
  readonly accessTokenExpiresAt: Date;
  readonly refreshToken: string;
  readonly sessionId: string;
  readonly user: AuthenticatedUserSummary;
}

export interface RefreshSessionTokenCommand {
  readonly rawRefreshToken: string;
  readonly ipAddress?: string | null;
  readonly userAgent?: string | null;
}

export interface RefreshSessionTokenResult {
  readonly accessToken: string;
  readonly accessTokenExpiresAt: Date;
  readonly refreshToken: string;
  readonly sessionId: string;
}
