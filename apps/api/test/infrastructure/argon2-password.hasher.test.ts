import { describe, it } from 'node:test';
import assert from 'node:assert';
import { Argon2PasswordHasher } from '../../src/infrastructure/services';

describe('Stage 3C.2-C — Argon2PasswordHasher Verification', () => {
  const hasher = new Argon2PasswordHasher();

  it('should hash password using Argon2id with unique random salt and differ from plaintext', async () => {
    const plain = 'Str0ng!Recruitment#Pass2026';
    const hash1 = await hasher.hash(plain);
    const hash2 = await hasher.hash(plain);

    assert.notStrictEqual(hash1, plain);
    assert.strictEqual(hash1.includes(plain), false);
    assert.ok(hash1.startsWith('$argon2id$'), `Expected $argon2id$ prefix, got: ${hash1.slice(0, 15)}`);
    assert.notStrictEqual(hash1, hash2, 'Salts must be randomly generated per hash');
  });

  it('should verify matching password and reject wrong password', async () => {
    const plain = 'CorrectHorseBatteryStaple!99';
    const hash = await hasher.hash(plain);

    assert.strictEqual(await hasher.verify(plain, hash), true);
    assert.strictEqual(await hasher.verify('WrongPassword!99', hash), false);
    assert.strictEqual(await hasher.verify('', hash), false);
  });

  it('should handle malformed, non-Argon2, or empty hashes safely by returning false', async () => {
    assert.strictEqual(await hasher.verify('any-password', ''), false);
    assert.strictEqual(await hasher.verify('any-password', 'not-a-valid-hash'), false);
    assert.strictEqual(await hasher.verify('any-password', '$2b$10$invalidbcrypt'), false);
    assert.strictEqual(await hasher.verify('any-password', '$argon2id$corrupted'), false);
  });

  it('should reject empty plaintext password on hash()', async () => {
    await assert.rejects(() => hasher.hash(''), /non-empty/);
  });
});
