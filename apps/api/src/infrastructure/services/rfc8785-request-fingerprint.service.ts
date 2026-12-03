import { Injectable } from '@nestjs/common';
import {
  FileDigestInput,
  IRequestFingerprintService,
} from '../../application/ports';
import { CandidateIdentity } from '../../modules/candidate/domain';
import { computeSha256Hex } from './file-checksum.util';
import { canonicalizeRfc8785 } from './rfc8785-canonical-json.util';

export interface PublicApplicationFingerprintInput {
  readonly vacancyId: string;
  readonly candidateName: string;
  readonly candidateEmail: string;
  readonly candidatePhone?: string | null;
  readonly coverLetter?: string | null;
  readonly privacyConsent: boolean;
  readonly privacyPolicyVersion: string;
  readonly resumeSha256?: string;
  readonly resumeContent?: Uint8Array;
}

interface CanonicalFileDigest {
  readonly fieldName: string;
  readonly sha256: string;
}

const SHA256_HEX_REGEX = /^[0-9a-f]{64}$/;

function normalizeOptionalCoverLetter(value?: string | null): string | null {
  if (value === undefined || value === null) {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/**
 * RFC 8785 (JCS) + SHA-256 request fingerprint adapter.
 * Produces a deterministic 64-character lowercase hexadecimal hash compatible with
 * `idempotency_records.request_hash`. Excludes volatile transport/storage metadata
 * and original filenames that do not alter semantic request identity.
 */
@Injectable()
export class Rfc8785RequestFingerprintService
  implements IRequestFingerprintService
{
  public async computeFingerprint(
    normalizedPayload: Record<string, unknown>,
    files: readonly FileDigestInput[],
  ): Promise<string> {
    const fileDigests: CanonicalFileDigest[] = files
      .map((file) => ({
        fieldName: file.fieldName,
        sha256: computeSha256Hex(file.content),
      }))
      .sort((a, b) => {
        if (a.fieldName < b.fieldName) return -1;
        if (a.fieldName > b.fieldName) return 1;
        if (a.sha256 < b.sha256) return -1;
        if (a.sha256 > b.sha256) return 1;
        return 0;
      });

    const canonicalJson = canonicalizeRfc8785({
      payload: normalizedPayload,
      files: fileDigests,
    });

    return computeSha256Hex(Buffer.from(canonicalJson, 'utf8'));
  }

  /**
   * Computes the canonical SHA-256 fingerprint for a public job application submission
   * using the approved Stage 4B.5 semantic field contract.
   * Accepts a pre-computed `resumeSha256` to avoid re-hashing verified bytes.
   */
  public computePublicApplicationFingerprint(
    input: PublicApplicationFingerprintInput,
  ): string {
    const vacancyId = input.vacancyId.trim().toLowerCase();
    if (vacancyId.length === 0) {
      throw new Error('vacancyId is required for request fingerprinting.');
    }

    const identity = CandidateIdentity.create({
      name: input.candidateName,
      email: input.candidateEmail,
      phone: input.candidatePhone,
    });

    const privacyPolicyVersion = input.privacyPolicyVersion.trim();
    if (privacyPolicyVersion.length === 0) {
      throw new Error(
        'privacyPolicyVersion is required for request fingerprinting.',
      );
    }

    let resumeSha256: string;
    if (input.resumeSha256 !== undefined) {
      if (!SHA256_HEX_REGEX.test(input.resumeSha256)) {
        throw new Error(
          'resumeSha256 must be a 64-character lowercase hexadecimal SHA-256 digest.',
        );
      }
      resumeSha256 = input.resumeSha256;
    } else if (input.resumeContent !== undefined) {
      resumeSha256 = computeSha256Hex(input.resumeContent);
    } else {
      throw new Error(
        'Either resumeSha256 or resumeContent is required for request fingerprinting.',
      );
    }

    const canonicalPayload = {
      vacancyId,
      candidateName: identity.name,
      candidateEmail: identity.email.getValue(),
      candidatePhone: identity.phone,
      coverLetter: normalizeOptionalCoverLetter(input.coverLetter),
      privacyConsent: Boolean(input.privacyConsent),
      privacyPolicyVersion,
    };

    const canonicalJson = canonicalizeRfc8785({
      payload: canonicalPayload,
      files: [{ fieldName: 'resume', sha256: resumeSha256 }],
    });

    return computeSha256Hex(Buffer.from(canonicalJson, 'utf8'));
  }
}
