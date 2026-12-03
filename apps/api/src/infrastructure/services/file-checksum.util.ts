import { createHash } from 'node:crypto';

/**
 * Computes a deterministic lowercase 64-character hexadecimal SHA-256 digest
 * over raw bytes, independent of filename, storage path, or filesystem metadata.
 */
export function computeSha256Hex(content: Uint8Array): string {
  if (!(content instanceof Uint8Array)) {
    throw new Error('Checksum input must be a Uint8Array.');
  }
  return createHash('sha256').update(content).digest('hex');
}
