import { ApplicationException } from '../../../../application/ports';

export class InvalidPublicApplicationInputException extends ApplicationException {
  constructor(message: string) {
    super('INVALID_PUBLIC_APPLICATION_INPUT', message);
  }
}

export class InactivePrivacyPolicyException extends ApplicationException {
  constructor(
    message = 'Privacy policy version is not configured or not currently active.',
  ) {
    super('INACTIVE_PRIVACY_POLICY', message);
  }
}

export class ApplicationNumberGenerationExhaustedException extends ApplicationException {
  constructor(
    message = 'Unable to allocate a unique application number after maximum retry attempts.',
  ) {
    super('APPLICATION_NUMBER_GENERATION_EXHAUSTED', message);
  }
}

export class CorruptedIdempotencyResponseException extends ApplicationException {
  constructor(
    message = 'Stored idempotent response failed integrity validation.',
  ) {
    super('CORRUPTED_IDEMPOTENCY_RESPONSE', message);
  }
}

export interface SubmitPublicApplicationResumeInput {
  readonly content: Uint8Array;
  readonly originalFilename: string;
  readonly declaredMimeType: string;
}

export interface SubmitPublicApplicationCommand {
  readonly vacancySlug: string;
  readonly candidateName: string;
  readonly candidateEmail: string;
  readonly candidatePhone?: string | null;
  readonly coverLetter?: string | null;
  readonly privacyConsent: boolean;
  readonly privacyPolicyVersion: string;
  readonly idempotencyKey: string;
  readonly resume: SubmitPublicApplicationResumeInput;
  readonly ipAddress?: string | null;
  readonly userAgent?: string | null;
}

/**
 * Approved minimal public response persisted in `idempotency_records.response_body` (code 201).
 * Intentionally excludes candidate PII (name, email, phone, coverLetter), resume metadata,
 * storage keys, checksums, request fingerprints, and internal audit/outbox payloads.
 */
export interface PublicApplicationResponseDto {
  readonly applicationId: string;
  readonly applicationNumber: string;
  readonly candidateId: string;
  readonly status: 'SUBMITTED';
  readonly appliedAt: string;
}

export interface SubmitPublicApplicationResult {
  readonly response: PublicApplicationResponseDto;
  readonly replayed: boolean;
}
