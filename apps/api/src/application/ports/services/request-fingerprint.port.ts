export interface FileDigestInput {
  readonly fieldName: string;
  readonly originalFilename: string;
  readonly mimeType: string;
  readonly sizeBytes: number;
  readonly content: Uint8Array;
}

/**
 * Request fingerprinting port using RFC 8785 JSON Canonicalization Scheme (JCS)
 * and SHA-256 byte hashing for idempotency verification.
 */
export interface IRequestFingerprintService {
  computeFingerprint(
    normalizedPayload: Record<string, unknown>,
    files: readonly FileDigestInput[],
  ): Promise<string>;
}
