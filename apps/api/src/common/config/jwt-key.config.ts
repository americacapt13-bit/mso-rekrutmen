import { createPrivateKey, createPublicKey, KeyObject, sign, verify } from 'node:crypto';
import * as fs from 'node:fs';

export const MIN_RSA_MODULUS_BITS = 2048;

export interface RsaJwtConfig {
  readonly privateKey: KeyObject;
  readonly publicKey: KeyObject;
  readonly keyId: string;
  readonly issuer: string;
  readonly audience: string;
}

export class JwtKeyConfigurationException extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'JwtKeyConfigurationException';
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

function normalizePem(raw: string): string {
  return raw.trim().replace(/\\r\\n/g, '\n').replace(/\\n/g, '\n');
}

function readRequiredNonEmpty(
  env: NodeJS.ProcessEnv,
  name: string,
): string {
  const value = env[name]?.trim();
  if (!value) {
    throw new JwtKeyConfigurationException(
      `Missing required JWT configuration variable: ${name}.`,
    );
  }
  return value;
}

function readPemFromPath(filePath: string, label: string): string {
  try {
    const content = fs.readFileSync(filePath, 'utf8');
    const normalized = content.trim();
    if (!normalized) {
      throw new JwtKeyConfigurationException(
        `JWT ${label} key file is empty.`,
      );
    }
    return normalized;
  } catch (error) {
    if (error instanceof JwtKeyConfigurationException) {
      throw error;
    }
    throw new JwtKeyConfigurationException(
      `Failed to read JWT ${label} key file from configured path.`,
    );
  }
}

function resolveKeyPems(env: NodeJS.ProcessEnv): {
  readonly privatePem: string;
  readonly publicPem: string;
} {
  const hasEnvPrivate = Boolean(env.JWT_PRIVATE_KEY?.trim());
  const hasEnvPublic = Boolean(env.JWT_PUBLIC_KEY?.trim());
  const hasPathPrivate = Boolean(env.JWT_PRIVATE_KEY_PATH?.trim());
  const hasPathPublic = Boolean(env.JWT_PUBLIC_KEY_PATH?.trim());

  const usesEnvMethod = hasEnvPrivate || hasEnvPublic;
  const usesPathMethod = hasPathPrivate || hasPathPublic;

  if (usesEnvMethod && usesPathMethod) {
    throw new JwtKeyConfigurationException(
      'Ambiguous JWT RSA key configuration: specify either (JWT_PRIVATE_KEY and JWT_PUBLIC_KEY) or (JWT_PRIVATE_KEY_PATH and JWT_PUBLIC_KEY_PATH), not both.',
    );
  }

  if (!usesEnvMethod && !usesPathMethod) {
    throw new JwtKeyConfigurationException(
      'Missing JWT RSA key configuration: provide either (JWT_PRIVATE_KEY and JWT_PUBLIC_KEY) or (JWT_PRIVATE_KEY_PATH and JWT_PUBLIC_KEY_PATH).',
    );
  }

  if (usesEnvMethod) {
    if (!hasEnvPrivate || !hasEnvPublic) {
      throw new JwtKeyConfigurationException(
        'Incomplete JWT RSA key configuration: both JWT_PRIVATE_KEY and JWT_PUBLIC_KEY are required when using environment variables.',
      );
    }
    return {
      privatePem: normalizePem(env.JWT_PRIVATE_KEY!),
      publicPem: normalizePem(env.JWT_PUBLIC_KEY!),
    };
  }

  if (!hasPathPrivate || !hasPathPublic) {
    throw new JwtKeyConfigurationException(
      'Incomplete JWT RSA key configuration: both JWT_PRIVATE_KEY_PATH and JWT_PUBLIC_KEY_PATH are required when using file paths.',
    );
  }

  return {
    privatePem: readPemFromPath(env.JWT_PRIVATE_KEY_PATH!.trim(), 'private'),
    publicPem: readPemFromPath(env.JWT_PUBLIC_KEY_PATH!.trim(), 'public'),
  };
}

function parseAndValidateRsaKeyPair(
  privatePem: string,
  publicPem: string,
): { readonly privateKey: KeyObject; readonly publicKey: KeyObject } {
  let privateKey: KeyObject;
  let publicKey: KeyObject;

  try {
    privateKey = createPrivateKey({ key: privatePem, format: 'pem' });
  } catch {
    throw new JwtKeyConfigurationException(
      'Invalid JWT private key: unable to parse PEM private key.',
    );
  }

  try {
    publicKey = createPublicKey({ key: publicPem, format: 'pem' });
  } catch {
    throw new JwtKeyConfigurationException(
      'Invalid JWT public key: unable to parse PEM public key.',
    );
  }

  if (
    privateKey.asymmetricKeyType !== 'rsa' ||
    publicKey.asymmetricKeyType !== 'rsa'
  ) {
    throw new JwtKeyConfigurationException(
      'Invalid JWT key algorithm: RS256 requires RSA asymmetric keys.',
    );
  }

  const privateBits = privateKey.asymmetricKeyDetails?.modulusLength ?? 0;
  const publicBits = publicKey.asymmetricKeyDetails?.modulusLength ?? 0;
  if (
    privateBits < MIN_RSA_MODULUS_BITS ||
    publicBits < MIN_RSA_MODULUS_BITS
  ) {
    throw new JwtKeyConfigurationException(
      `Invalid JWT RSA key size: RS256 requires at least ${MIN_RSA_MODULUS_BITS}-bit RSA keys.`,
    );
  }

  // Cryptographically verify that publicKey matches privateKey for RS256 (RSA-SHA256)
  const probe = Buffer.from('rms-rs256-keypair-validation-probe', 'utf8');
  let signature: Buffer;
  try {
    signature = sign('RSA-SHA256', probe, privateKey);
  } catch {
    throw new JwtKeyConfigurationException(
      'Configured JWT private key cannot sign RS256 payloads.',
    );
  }

  const isMatched = verify('RSA-SHA256', probe, publicKey, signature);
  if (!isMatched) {
    throw new JwtKeyConfigurationException(
      'JWT RSA key pair mismatch: configured public key does not match private key.',
    );
  }

  return { privateKey, publicKey };
}

/**
 * Loads and cryptographically validates RS256 JWT configuration from environment variables.
 * Never logs or exposes private key material in error messages.
 */
export function loadRsaJwtConfig(
  env: NodeJS.ProcessEnv = process.env,
): RsaJwtConfig {
  const keyId = readRequiredNonEmpty(env, 'JWT_KEY_ID');
  const issuer = readRequiredNonEmpty(env, 'JWT_ISSUER');
  const audience = readRequiredNonEmpty(env, 'JWT_AUDIENCE');

  const { privatePem, publicPem } = resolveKeyPems(env);
  const { privateKey, publicKey } = parseAndValidateRsaKeyPair(
    privatePem,
    publicPem,
  );

  return Object.freeze({
    privateKey,
    publicKey,
    keyId,
    issuer,
    audience,
  });
}
