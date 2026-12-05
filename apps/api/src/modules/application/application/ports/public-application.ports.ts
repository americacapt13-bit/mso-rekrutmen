import {
  DocumentScanStatus,
  ITransactionContext,
} from '../../../../application/ports';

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
 * Fail-closed provider for the currently active privacy policy version (Stage 4B.6 Phase A).
 * Returns `null` when no active privacy policy version has been approved/configured,
 * preventing new public submissions until Product Owner configuration is supplied.
 */
export interface IPrivacyPolicyProvider {
  getActivePolicyVersion(): string | null;
}

export interface ActivePrivacyPolicyRef {
  readonly id: string;
  readonly version: string;
}

/**
 * Future-facing asynchronous, transaction-aware provider contract for database-backed
 * Privacy Policy resolution (`Stage 4B.6A.4` / `Stage 4B.6A.5` cutover, `PO-4B.6A-08`, `PO-4B.6A-10`).
 *
 * - `getActivePolicy()`: unlocked fail-closed availability check upfront.
 * - `getActivePolicyForSubmission(tx)`: authoritative transaction-bound lookup that
 *   acquires the shared 64-bit policy-stream advisory lock (`PRIVACY_POLICY_STREAM_LOCK_KEY`)
 *   inside `tx` before reading the currently ACTIVE policy row.
 *
 * Not activated in Stage 4B.6A.3; synchronous `IPrivacyPolicyProvider` remains active until Stage 4B.6A.5.
 */
export interface IActivePrivacyPolicyProvider {
  getActivePolicy(): Promise<ActivePrivacyPolicyRef | null>;

  getActivePolicyForSubmission(
    tx: ITransactionContext,
  ): Promise<ActivePrivacyPolicyRef | null>;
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
