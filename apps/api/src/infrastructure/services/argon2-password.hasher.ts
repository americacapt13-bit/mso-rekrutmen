import { Injectable } from '@nestjs/common';
import * as argon2 from 'argon2';
import { IPasswordHasher } from '../../application/ports';

/**
 * Argon2id password hashing adapter implementing frozen IPasswordHasher.
 * Parameters follow OWASP Argon2id recommendations (64 MiB memory, 3 iterations, parallelism 1).
 * Salt is generated automatically by argon2 using a CSPRNG.
 * Never logs plaintext passwords or password hashes.
 */
@Injectable()
export class Argon2PasswordHasher implements IPasswordHasher {
  private static readonly HASH_OPTIONS = {
    type: argon2.argon2id,
    memoryCost: 65536, // 64 MiB
    timeCost: 3,
    parallelism: 1,
    raw: false,
  } as const;

  public async hash(plainPassword: string): Promise<string> {
    if (typeof plainPassword !== 'string' || plainPassword.length === 0) {
      throw new Error('Password to hash must be a non-empty string.');
    }
    return argon2.hash(plainPassword, Argon2PasswordHasher.HASH_OPTIONS);
  }

  public async verify(
    plainPassword: string,
    passwordHash: string,
  ): Promise<boolean> {
    if (
      typeof plainPassword !== 'string' ||
      plainPassword.length === 0 ||
      typeof passwordHash !== 'string' ||
      passwordHash.length === 0
    ) {
      return false;
    }

    try {
      return await argon2.verify(passwordHash, plainPassword);
    } catch {
      // Malformed, corrupted, or non-Argon2 hash strings fail closed safely
      return false;
    }
  }
}
