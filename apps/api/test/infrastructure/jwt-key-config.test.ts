import { describe, it } from 'node:test';
import assert from 'node:assert';
import { generateKeyPairSync } from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  JwtKeyConfigurationException,
  loadRsaJwtConfig,
} from '../../src/common/config/jwt-key.config';

function generateEphemeralRsaPemPair() {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
  return { privatePem: privateKey, publicPem: publicKey };
}

describe('Stage 3C.2-C — RSA JWT Key Configuration Verification', () => {
  const pairA = generateEphemeralRsaPemPair();
  const pairB = generateEphemeralRsaPemPair();

  it('should load valid RSA keypair from environment variables (Method A)', () => {
    const cfg = loadRsaJwtConfig({
      JWT_PRIVATE_KEY: pairA.privatePem,
      JWT_PUBLIC_KEY: pairA.publicPem,
      JWT_KEY_ID: 'test-kid-1',
      JWT_ISSUER: 'rms-api',
      JWT_AUDIENCE: 'rms-web',
    });

    assert.strictEqual(cfg.keyId, 'test-kid-1');
    assert.strictEqual(cfg.issuer, 'rms-api');
    assert.strictEqual(cfg.audience, 'rms-web');
    assert.strictEqual(cfg.privateKey.asymmetricKeyType, 'rsa');
    assert.strictEqual(cfg.publicKey.asymmetricKeyType, 'rsa');
  });

  it('should normalize escaped \\n newlines in PEM environment variables', () => {
    const escapedPrivate = pairA.privatePem.replace(/\n/g, '\\n');
    const escapedPublic = pairA.publicPem.replace(/\n/g, '\\n');

    const cfg = loadRsaJwtConfig({
      JWT_PRIVATE_KEY: escapedPrivate,
      JWT_PUBLIC_KEY: escapedPublic,
      JWT_KEY_ID: 'test-kid-escaped',
      JWT_ISSUER: 'rms-api',
      JWT_AUDIENCE: 'rms-web',
    });

    assert.strictEqual(cfg.keyId, 'test-kid-escaped');
    assert.strictEqual(cfg.privateKey.asymmetricKeyType, 'rsa');
  });

  it('should load valid RSA keypair from PEM file paths (Method B)', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rms-jwt-test-'));
    const privPath = path.join(tmpDir, 'private.pem');
    const pubPath = path.join(tmpDir, 'public.pem');

    try {
      fs.writeFileSync(privPath, pairA.privatePem, 'utf8');
      fs.writeFileSync(pubPath, pairA.publicPem, 'utf8');

      const cfg = loadRsaJwtConfig({
        JWT_PRIVATE_KEY_PATH: privPath,
        JWT_PUBLIC_KEY_PATH: pubPath,
        JWT_KEY_ID: 'test-kid-path',
        JWT_ISSUER: 'rms-api',
        JWT_AUDIENCE: 'rms-web',
      });

      assert.strictEqual(cfg.keyId, 'test-kid-path');
      assert.strictEqual(cfg.publicKey.asymmetricKeyType, 'rsa');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('should reject ambiguous configuration mixing env PEM and file path methods', () => {
    assert.throws(
      () =>
        loadRsaJwtConfig({
          JWT_PRIVATE_KEY: pairA.privatePem,
          JWT_PUBLIC_KEY_PATH: '/nonexistent/public.pem',
          JWT_KEY_ID: 'kid',
          JWT_ISSUER: 'rms-api',
          JWT_AUDIENCE: 'rms-web',
        }),
      (err: unknown) =>
        err instanceof JwtKeyConfigurationException &&
        err.message.includes('Ambiguous'),
    );
  });

  it('should reject mismatched public/private RSA keypairs without leaking private key text', () => {
    let caughtError: Error | null = null;
    try {
      loadRsaJwtConfig({
        JWT_PRIVATE_KEY: pairA.privatePem,
        JWT_PUBLIC_KEY: pairB.publicPem,
        JWT_KEY_ID: 'kid',
        JWT_ISSUER: 'rms-api',
        JWT_AUDIENCE: 'rms-web',
      });
    } catch (err) {
      caughtError = err as Error;
    }

    assert.ok(caughtError instanceof JwtKeyConfigurationException);
    assert.ok(caughtError.message.includes('mismatch'));
    assert.strictEqual(caughtError.message.includes('BEGIN PRIVATE KEY'), false);
    assert.strictEqual(
      caughtError.message.includes(pairA.privatePem.slice(30, 60)),
      false,
    );
  });

  it('should reject invalid PEM and non-RSA (EC) keys without leaking secret content', () => {
    const fakeSecret = 'SUPER-SECRET-PRIVATE-KEY-MATERIAL-12345';
    let caughtInvalid: Error | null = null;
    try {
      loadRsaJwtConfig({
        JWT_PRIVATE_KEY: fakeSecret,
        JWT_PUBLIC_KEY: pairA.publicPem,
        JWT_KEY_ID: 'kid',
        JWT_ISSUER: 'rms-api',
        JWT_AUDIENCE: 'rms-web',
      });
    } catch (err) {
      caughtInvalid = err as Error;
    }
    assert.ok(caughtInvalid instanceof JwtKeyConfigurationException);
    assert.strictEqual(caughtInvalid.message.includes(fakeSecret), false);

    // Non-RSA EC keypair rejected
    const ecPair = generateKeyPairSync('ec', {
      namedCurve: 'P-256',
      publicKeyEncoding: { type: 'spki', format: 'pem' },
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    });
    assert.throws(
      () =>
        loadRsaJwtConfig({
          JWT_PRIVATE_KEY: ecPair.privateKey,
          JWT_PUBLIC_KEY: ecPair.publicKey,
          JWT_KEY_ID: 'kid',
          JWT_ISSUER: 'rms-api',
          JWT_AUDIENCE: 'rms-web',
        }),
      (err: unknown) =>
        err instanceof JwtKeyConfigurationException &&
        err.message.includes('RSA'),
    );
  });

  it('should reject incomplete configuration (missing keys, kid, issuer, or audience)', () => {
    assert.throws(
      () => loadRsaJwtConfig({}),
      JwtKeyConfigurationException,
    );
    assert.throws(
      () =>
        loadRsaJwtConfig({
          JWT_PRIVATE_KEY: pairA.privatePem,
          JWT_KEY_ID: 'kid',
          JWT_ISSUER: 'rms-api',
          JWT_AUDIENCE: 'rms-web',
        }),
      JwtKeyConfigurationException,
    );
    assert.throws(
      () =>
        loadRsaJwtConfig({
          JWT_PRIVATE_KEY: pairA.privatePem,
          JWT_PUBLIC_KEY: pairA.publicPem,
          JWT_ISSUER: 'rms-api',
          JWT_AUDIENCE: 'rms-web',
        }),
      JwtKeyConfigurationException,
    );
  });
});
