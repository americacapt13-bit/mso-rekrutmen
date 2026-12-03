import { DocumentScanStatus } from '../../../../application/ports';

export interface ResumeValidationRequest {
  readonly content: Uint8Array;
  readonly originalFilename: string;
  readonly declaredMimeType: string;
}

export interface ValidatedResumeResult {
  readonly extension: 'pdf' | 'docx';
  readonly mimeType: string;
  readonly sanitizedFilename: string;
  readonly sizeBytes: number;
  readonly sha256: string;
  readonly initialScanStatus: DocumentScanStatus;
}

/**
 * Application-layer contract for asynchronous resume byte validation.
 * Implemented in Infrastructure by `ResumeFileValidator`.
 */
export interface IResumeFileValidator {
  validate(input: ResumeValidationRequest): Promise<ValidatedResumeResult>;
}

/**
 * Fail-closed provider for the currently active privacy policy version.
 * Returns `null` when no active privacy policy version has been approved/configured,
 * preventing new public submissions until Product Owner configuration is supplied.
 */
export interface IPrivacyPolicyProvider {
  getActivePolicyVersion(): string | null;
}

export interface AdvisoryLockKeys {
  readonly key1: number;
  readonly key2: number;
}

/**
 * Deterministic advisory-lock key deriver for `(normalizedEmail, vacancyId)`.
 * Keeps cryptographic/database lock derivation behind a pure application contract.
 */
export interface IPublicApplicationLockKeyDeriver {
  derive(normalizedEmail: string, vacancyId: string): AdvisoryLockKeys;
}

export interface SanitizedDiagnosticsLogger {
  warn(message: string): void;
}
