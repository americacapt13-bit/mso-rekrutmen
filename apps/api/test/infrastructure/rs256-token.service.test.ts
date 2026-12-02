import 'reflect-metadata';
import { describe, it } from 'node:test';
import assert from 'node:assert';
import { generateKeyPairSync, randomUUID } from 'node:crypto';
import { Test } from '@nestjs/testing';
import { decodeJwt, decodeProtectedHeader, SignJWT } from 'jose';
import { AppModule } from '../../src/app.module';
import { IClockPort } from '../../src/application/ports';
import {
  loadRsaJwtConfig,
  RsaJwtConfig,
} from '../../src/common/config/jwt-key.config';
import { PrismaService } from '../../src/infrastructure/database';
import {
  PASSWORD_HASHER_PORT,
  TOKEN_SERVICE_PORT,
} from '../../src/infrastructure/di/port.tokens';
import {
  ACCESS_TOKEN_TTL_SECONDS,
  Argon2PasswordHasher,
  InvalidAccessTokenException,
  Rs256TokenService,
} from '../../src/infrastructure/services';

function makeTestRsaConfig(
  overrides: Partial<{ keyId: string; issuer: string; audience: string }> = {},
): { config: RsaJwtConfig; privatePem: string; publicPem: string } {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
  const config = loadRsaJwtConfig({
    JWT_PRIVATE_KEY: privateKey,
    JWT_PUBLIC_KEY: publicKey,
    JWT_KEY_ID: overrides.keyId ?? 'rms-test-kid-1',
    JWT_ISSUER: overrides.issuer ?? 'rms-api-test',
    JWT_AUDIENCE: overrides.audience ?? 'rms-web-test',
  });
  return { config, privatePem: privateKey, publicPem: publicKey };
}

class MutableClock implements IClockPort {
  constructor(private current: Date) {}
  public now(): Date {
    return this.current;
  }
  public advanceMs(ms: number): void {
    this.current = new Date(this.current.getTime() + ms);
  }
}

describe('Stage 3C.2-C — Rs256TokenService & DI Integration Verification', () => {
  it('should sign RS256 access token (15m TTL, kid, minimal claims) and verify with public key', async () => {
    const { config } = makeTestRsaConfig({ keyId: 'kid-2026-01' });
    const startTime = new Date('2026-11-20T10:00:00.000Z');
    const clock = new MutableClock(startTime);
    const service = new Rs256TokenService(clock, config);

    const userId = randomUUID();
    const sessionId = randomUUID();
    const { token, expiresAt } = await service.generateAccessToken({
      sub: userId,
      sid: sessionId,
      token_use: 'access',
    });

    assert.strictEqual(
      expiresAt.getTime(),
      startTime.getTime() + ACCESS_TOKEN_TTL_SECONDS * 1000,
    );

    const header = decodeProtectedHeader(token);
    assert.strictEqual(header.alg, 'RS256');
    assert.strictEqual(header.typ, 'JWT');
    assert.strictEqual(header.kid, 'kid-2026-01');

    // Ensure no roles, permissions, or sensitive PII embedded in JWT payload
    const rawPayload = decodeJwt(token);
    assert.strictEqual(rawPayload.sub, userId);
    assert.strictEqual(rawPayload.sid, sessionId);
    assert.strictEqual(rawPayload.token_use, 'access');
    assert.strictEqual(rawPayload.iss, 'rms-api-test');
    assert.strictEqual(rawPayload.aud, 'rms-web-test');
    assert.strictEqual('roles' in rawPayload, false);
    assert.strictEqual('permissions' in rawPayload, false);
    assert.strictEqual('email' in rawPayload, false);

    const verified = await service.verifyAccessToken(token);
    assert.deepStrictEqual(verified, {
      sub: userId,
      sid: sessionId,
      token_use: 'access',
    });
  });

  it('should reject expired tokens deterministically via IClockPort', async () => {
    const { config } = makeTestRsaConfig();
    const startTime = new Date('2026-11-20T10:00:00.000Z');
    const clock = new MutableClock(startTime);
    const service = new Rs256TokenService(clock, config);

    const { token } = await service.generateAccessToken({
      sub: randomUUID(),
      sid: randomUUID(),
      token_use: 'access',
    });

    // Valid at 14m 59s
    clock.advanceMs((ACCESS_TOKEN_TTL_SECONDS - 1) * 1000);
    await service.verifyAccessToken(token);

    // Expired at 15m 01s
    clock.advanceMs(2000);
    await assert.rejects(
      () => service.verifyAccessToken(token),
      InvalidAccessTokenException,
    );
  });

  it('should reject wrong issuer, wrong audience, invalid signature, and non-access token_use', async () => {
    const { config: configA } = makeTestRsaConfig({
      issuer: 'rms-api',
      audience: 'rms-web',
    });
    const { config: configWrongIss } = makeTestRsaConfig({
      issuer: 'other-issuer',
      audience: 'rms-web',
    });
    const { config: configWrongAud } = makeTestRsaConfig({
      issuer: 'rms-api',
      audience: 'other-audience',
    });
    const { config: configOtherKey } = makeTestRsaConfig({
      issuer: 'rms-api',
      audience: 'rms-web',
    });

    const now = new Date('2026-11-20T10:00:00.000Z');
    const clock = new MutableClock(now);
    const verifier = new Rs256TokenService(clock, configA);

    const valid = await verifier.generateAccessToken({
      sub: randomUUID(),
      sid: randomUUID(),
      token_use: 'access',
    });

    // Tampered signature
    const parts = valid.token.split('.');
    const tampered = `${parts[0]}.${parts[1]}.${parts[2].slice(0, -4)}AAAA`;
    await assert.rejects(
      () => verifier.verifyAccessToken(tampered),
      InvalidAccessTokenException,
    );

    // Signed by a different RSA private key
    const otherKeyToken = await new Rs256TokenService(
      clock,
      configOtherKey,
    ).generateAccessToken({
      sub: randomUUID(),
      sid: randomUUID(),
      token_use: 'access',
    });
    await assert.rejects(
      () => verifier.verifyAccessToken(otherKeyToken.token),
      InvalidAccessTokenException,
    );

    // Wrong issuer (signed with same keypair)
    const nowSec = Math.floor(now.getTime() / 1000);
    const wrongIssToken = await new SignJWT({
      sid: randomUUID(),
      token_use: 'access',
    })
      .setProtectedHeader({ alg: 'RS256', kid: configA.keyId })
      .setSubject(randomUUID())
      .setIssuer(configWrongIss.issuer)
      .setAudience(configA.audience)
      .setIssuedAt(nowSec)
      .setExpirationTime(nowSec + 900)
      .sign(configA.privateKey);
    await assert.rejects(
      () => verifier.verifyAccessToken(wrongIssToken),
      InvalidAccessTokenException,
    );

    // Wrong audience (signed with same keypair)
    const wrongAudToken = await new SignJWT({
      sid: randomUUID(),
      token_use: 'access',
    })
      .setProtectedHeader({ alg: 'RS256', kid: configA.keyId })
      .setSubject(randomUUID())
      .setIssuer(configA.issuer)
      .setAudience(configWrongAud.audience)
      .setIssuedAt(nowSec)
      .setExpirationTime(nowSec + 900)
      .sign(configA.privateKey);
    await assert.rejects(
      () => verifier.verifyAccessToken(wrongAudToken),
      InvalidAccessTokenException,
    );

    // Wrong token_use ('refresh' instead of 'access')
    const wrongPurposeToken = await new SignJWT({
      sid: randomUUID(),
      token_use: 'refresh',
    })
      .setProtectedHeader({ alg: 'RS256', kid: configA.keyId })
      .setSubject(randomUUID())
      .setIssuer(configA.issuer)
      .setAudience(configA.audience)
      .setIssuedAt(nowSec)
      .setExpirationTime(nowSec + 900)
      .sign(configA.privateKey);
    await assert.rejects(
      () => verifier.verifyAccessToken(wrongPurposeToken),
      InvalidAccessTokenException,
    );
  });

  it('should generate 32-byte CSPRNG opaque refresh/reset tokens and deterministic lowercase SHA-256 hashes', async () => {
    const { config } = makeTestRsaConfig();
    const service = new Rs256TokenService(
      new MutableClock(new Date()),
      config,
    );

    const refreshA = await service.generateRefreshToken();
    const refreshB = await service.generateRefreshToken();
    const resetA = await service.generatePasswordResetToken();

    assert.strictEqual(refreshA.rawToken.length, 64); // 32 bytes hex
    assert.strictEqual(refreshA.tokenHash.length, 64); // SHA-256 hex
    assert.match(refreshA.tokenHash, /^[0-9a-f]{64}$/);
    assert.strictEqual(service.hashToken(refreshA.rawToken), refreshA.tokenHash);
    assert.notStrictEqual(refreshA.rawToken, refreshB.rawToken);
    assert.notStrictEqual(refreshA.tokenHash, refreshB.tokenHash);
    assert.match(resetA.tokenHash, /^[0-9a-f]{64}$/);
  });

  it('should resolve TOKEN_SERVICE_PORT and PASSWORD_HASHER_PORT via NestJS AppModule DI and initialize cleanly', async () => {
    const { privatePem, publicPem } = makeTestRsaConfig();
    const prevEnv = {
      JWT_PRIVATE_KEY: process.env.JWT_PRIVATE_KEY,
      JWT_PUBLIC_KEY: process.env.JWT_PUBLIC_KEY,
      JWT_PRIVATE_KEY_PATH: process.env.JWT_PRIVATE_KEY_PATH,
      JWT_PUBLIC_KEY_PATH: process.env.JWT_PUBLIC_KEY_PATH,
      JWT_KEY_ID: process.env.JWT_KEY_ID,
      JWT_ISSUER: process.env.JWT_ISSUER,
      JWT_AUDIENCE: process.env.JWT_AUDIENCE,
    };

    delete process.env.JWT_PRIVATE_KEY_PATH;
    delete process.env.JWT_PUBLIC_KEY_PATH;
    process.env.JWT_PRIVATE_KEY = privatePem;
    process.env.JWT_PUBLIC_KEY = publicPem;
    process.env.JWT_KEY_ID = 'di-test-kid';
    process.env.JWT_ISSUER = 'rms-di-test';
    process.env.JWT_AUDIENCE = 'rms-web-test';

    const stubPrisma = {
      ping: async () => true,
      $connect: async () => undefined,
      $disconnect: async () => undefined,
    };

    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(PrismaService)
      .useValue(stubPrisma)
      .compile();

    try {
      await moduleRef.init();

      const tokenService = moduleRef.get(TOKEN_SERVICE_PORT);
      const passwordHasher = moduleRef.get(PASSWORD_HASHER_PORT);

      assert.strictEqual(tokenService instanceof Rs256TokenService, true);
      assert.strictEqual(passwordHasher instanceof Argon2PasswordHasher, true);

      const issued = await tokenService.generateAccessToken({
        sub: randomUUID(),
        sid: randomUUID(),
        token_use: 'access',
      });
      const claims = await tokenService.verifyAccessToken(issued.token);
      assert.strictEqual(claims.token_use, 'access');
    } finally {
      await moduleRef.close();
      for (const [k, v] of Object.entries(prevEnv)) {
        if (v === undefined) {
          delete process.env[k];
        } else {
          process.env[k] = v;
        }
      }
    }
  });
});
