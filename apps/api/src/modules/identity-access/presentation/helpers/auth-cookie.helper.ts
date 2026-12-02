import { Injectable, Optional } from '@nestjs/common';
import type { CookieOptions, Response } from 'express';
import {
  ACCESS_TOKEN_COOKIE_NAME,
  REFRESH_TOKEN_COOKIE_NAME,
} from '../../../../common/http';

export const ACCESS_TOKEN_COOKIE_PATH = '/api/v1';
export const REFRESH_TOKEN_COOKIE_PATH = '/api/v1/auth/refresh';
export const ACCESS_TOKEN_COOKIE_MAX_AGE_MS = 15 * 60 * 1000; // 15 minutes
export const REFRESH_TOKEN_COOKIE_MAX_AGE_MS = 14 * 24 * 60 * 60 * 1000; // 14 days

export interface AuthTokenCookiePayload {
  readonly accessToken: string;
  readonly refreshToken: string;
}

/**
 * Centralized helper for setting and clearing HttpOnly authentication cookies
 * according to the approved Stage 3C.1 / 3C.2-F.1 cookie policy:
 * - HttpOnly: true
 * - Secure: true only in production
 * - SameSite: 'lax'
 * - Host-only (domain explicitly omitted)
 * - Access cookie path: /api/v1 (Max-Age: 15m)
 * - Refresh cookie path: /api/v1/auth/refresh (Max-Age: 14d)
 *
 * Never logs token values.
 */
@Injectable()
export class AuthCookieHelper {
  constructor(
    @Optional() private readonly isProductionOverride?: boolean,
  ) {}

  private isProduction(): boolean {
    if (this.isProductionOverride !== undefined) {
      return this.isProductionOverride;
    }
    return process.env.NODE_ENV === 'production';
  }

  public getAccessCookieBaseOptions(): CookieOptions {
    return {
      httpOnly: true,
      secure: this.isProduction(),
      sameSite: 'lax',
      path: ACCESS_TOKEN_COOKIE_PATH,
    };
  }

  public getRefreshCookieBaseOptions(): CookieOptions {
    return {
      httpOnly: true,
      secure: this.isProduction(),
      sameSite: 'lax',
      path: REFRESH_TOKEN_COOKIE_PATH,
    };
  }

  public setAuthCookies(res: Response, tokens: AuthTokenCookiePayload): void {
    res.cookie(ACCESS_TOKEN_COOKIE_NAME, tokens.accessToken, {
      ...this.getAccessCookieBaseOptions(),
      maxAge: ACCESS_TOKEN_COOKIE_MAX_AGE_MS,
    });

    res.cookie(REFRESH_TOKEN_COOKIE_NAME, tokens.refreshToken, {
      ...this.getRefreshCookieBaseOptions(),
      maxAge: REFRESH_TOKEN_COOKIE_MAX_AGE_MS,
    });
  }

  public clearAuthCookies(res: Response): void {
    res.clearCookie(ACCESS_TOKEN_COOKIE_NAME, this.getAccessCookieBaseOptions());
    res.clearCookie(
      REFRESH_TOKEN_COOKIE_NAME,
      this.getRefreshCookieBaseOptions(),
    );
  }

  public applyNoStoreHeaders(res: Response): void {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Pragma', 'no-cache');
  }
}
