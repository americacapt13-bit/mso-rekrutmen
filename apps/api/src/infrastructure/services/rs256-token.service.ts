import { Inject, Injectable, OnModuleInit, Optional } from '@nestjs/common';
import { createHash, randomBytes } from 'node:crypto';
import { jwtVerify, SignJWT } from 'jose';
import {
  AccessTokenClaims,
  AccessTokenResult,
  GeneratedOpaqueToken,
  IClockPort,
  ITokenService,
} from '../../application/ports';
import {
  loadRsaJwtConfig,
  RsaJwtConfig,
} from '../../common/config/jwt-key.config';
import { CLOCK_PORT } from '../di/port.tokens';

export const ACCESS_TOKEN_TTL_SECONDS = 15 * 60; // 15 minutes
export const OPAQUE_TOKEN_BYTE_LENGTH = 32; // 256 bits

export class InvalidAccessTokenException extends Error {
  public readonly code = 'INVALID_ACCESS_TOKEN';

  constructor(message = 'Access token is invalid or expired.') {
    super(message);
    this.name = 'InvalidAccessTokenException';
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

/**
 * RS256 JWT + 32-byte CSPRNG opaque token adapter implementing frozen ITokenService.
 * - Signs access tokens with RSA private key (alg: RS256, kid: JWT_KEY_ID, 15m TTL).
 * - Verifies access tokens strictly with RSA public key (alg pinned to RS256, iss, aud, exp, token_use: 'access').
 * - Embeds only minimal identity/session claims (sub, sid, token_use) — never roles or permissions.
 */
@Injectable()
export class Rs256TokenService implements ITokenService, OnModuleInit {
  private resolvedConfig: RsaJwtConfig | null;

  constructor(
    @Inject(CLOCK_PORT) private readonly clock: IClockPort,
    @Optional() preconfigured?: RsaJwtConfig,
  ) {
    this.resolvedConfig = preconfigured ?? null;
  }

  public onModuleInit(): void {
    this.getConfig();
  }

  public async generateAccessToken(
    claims: AccessTokenClaims,
  ): Promise<AccessTokenResult> {
    if (
      !claims ||
      typeof claims.sub !== 'string' ||
      claims.sub.trim().length === 0 ||
      typeof claims.sid !== 'string' ||
      claims.sid.trim().length === 0 ||
      claims.token_use !== 'access'
    ) {
      throw new InvalidAccessTokenException(
        'Invalid access token claims: sub, sid, and token_use="access" are required.',
      );
    }

    const cfg = this.getConfig();
    const nowSeconds = Math.floor(this.clock.now().getTime() / 1000);
    const expiresAtSeconds = nowSeconds + ACCESS_TOKEN_TTL_SECONDS;

    const token = await new SignJWT({
      sid: claims.sid,
      token_use: 'access',
    })
      .setProtectedHeader({
        alg: 'RS256',
        typ: 'JWT',
        kid: cfg.keyId,
      })
      .setSubject(claims.sub)
      .setIssuer(cfg.issuer)
      .setAudience(cfg.audience)
      .setIssuedAt(nowSeconds)
      .setExpirationTime(expiresAtSeconds)
      .sign(cfg.privateKey);

    return {
      token,
      expiresAt: new Date(expiresAtSeconds * 1000),
    };
  }

  public async verifyAccessToken(token: string): Promise<AccessTokenClaims> {
    if (typeof token !== 'string' || token.trim().length === 0) {
      throw new InvalidAccessTokenException('Access token is missing.');
    }

    const cfg = this.getConfig();

    try {
      const { payload } = await jwtVerify(token, cfg.publicKey, {
        algorithms: ['RS256'],
        issuer: cfg.issuer,
        audience: cfg.audience,
        currentDate: this.clock.now(),
      });

      const sub = payload.sub;
      const sid = payload.sid;
      const tokenUse = payload.token_use;

      if (
        typeof sub !== 'string' ||
        sub.trim().length === 0 ||
        typeof sid !== 'string' ||
        sid.trim().length === 0 ||
        tokenUse !== 'access'
      ) {
        throw new InvalidAccessTokenException(
          'Access token payload does not match required claims.',
        );
      }

      return {
        sub,
        sid,
        token_use: 'access',
      };
    } catch (error) {
      if (error instanceof InvalidAccessTokenException) {
        throw error;
      }
      throw new InvalidAccessTokenException(
        'Access token verification failed.',
      );
    }
  }

  public async generateRefreshToken(): Promise<GeneratedOpaqueToken> {
    return this.generateOpaqueToken();
  }

  public async generatePasswordResetToken(): Promise<GeneratedOpaqueToken> {
    return this.generateOpaqueToken();
  }

  public hashToken(rawToken: string): string {
    if (typeof rawToken !== 'string' || rawToken.length === 0) {
      throw new Error('Token to hash must be a non-empty string.');
    }
    return createHash('sha256').update(rawToken, 'utf8').digest('hex');
  }

  private generateOpaqueToken(): GeneratedOpaqueToken {
    const rawToken = randomBytes(OPAQUE_TOKEN_BYTE_LENGTH).toString('hex');
    const tokenHash = this.hashToken(rawToken);
    return { rawToken, tokenHash };
  }

  private getConfig(): RsaJwtConfig {
    if (!this.resolvedConfig) {
      this.resolvedConfig = loadRsaJwtConfig(process.env);
    }
    return this.resolvedConfig;
  }
}
