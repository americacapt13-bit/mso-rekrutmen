import { createHash } from 'node:crypto';
import { EmailAddress } from '../../modules/identity-access/domain';

export interface AdvisoryLockKeyPair {
  readonly key1: number;
  readonly key2: number;
}

/**
 * Deterministically derives a signed 32-bit integer pair for PostgreSQL
 * transaction-scoped advisory locking (`pg_advisory_xact_lock(int4, int4)`)
 * keyed by normalized candidate email and vacancy ID.
 */
export function derivePublicApplicationAdvisoryLockKeys(
  rawOrNormalizedEmail: string,
  vacancyId: string,
): AdvisoryLockKeyPair {
  const canonicalEmail = EmailAddress.create(rawOrNormalizedEmail).getValue();
  const canonicalVacancyId = vacancyId.trim().toLowerCase();

  const emailDigest = createHash('sha256')
    .update(`rms:apply:email:${canonicalEmail}`, 'utf8')
    .digest();
  const vacancyDigest = createHash('sha256')
    .update(`rms:apply:vacancy:${canonicalVacancyId}`, 'utf8')
    .digest();

  return {
    key1: emailDigest.readInt32BE(0),
    key2: vacancyDigest.readInt32BE(0),
  };
}
