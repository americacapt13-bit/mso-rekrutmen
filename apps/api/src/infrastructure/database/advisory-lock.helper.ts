import { createHash } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { ITransactionContext } from '../../application/ports';
import { EmailAddress } from '../../modules/identity-access/domain';
import { PRIVACY_POLICY_STREAM_LOCK_KEY } from '../../modules/privacy-policy/application';
import { mapPrismaDatabaseError } from './database-error.mapper';
import { InvalidTransactionContextException } from './database.exceptions';
import { PrismaTransactionContext } from './prisma-transaction-context';

export const INT64_MIN = -9_223_372_036_854_775_808n;
export const INT64_MAX = 9_223_372_036_854_775_807n;
export const PRIVACY_POLICY_LOCK_TIMEOUT_MS = 5000;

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

function assertValidInt64(key: bigint, label = 'key'): void {
  if (typeof key !== 'bigint' || key < INT64_MIN || key > INT64_MAX) {
    throw new InvalidTransactionContextException(
      `Advisory lock ${label} must be a signed 64-bit bigint (${INT64_MIN.toString()} to ${INT64_MAX.toString()}).`,
    );
  }
}

async function acquireAdvisoryXactLock64(
  key: bigint,
  mode: 'SHARED' | 'EXCLUSIVE',
  tx: ITransactionContext,
  lockTimeoutMs: number = PRIVACY_POLICY_LOCK_TIMEOUT_MS,
): Promise<void> {
  if (!(tx instanceof PrismaTransactionContext)) {
    throw new InvalidTransactionContextException();
  }
  assertValidInt64(key);
  if (
    typeof lockTimeoutMs !== 'number' ||
    !Number.isInteger(lockTimeoutMs) ||
    lockTimeoutMs < 1 ||
    lockTimeoutMs > 60_000
  ) {
    throw new InvalidTransactionContextException(
      'Advisory lock timeout must be an integer between 1 and 60000 ms.',
    );
  }

  try {
    const [timeoutRow] = await tx.client.$queryRaw<
      Array<{ currentLockTimeout: string }>
    >(
      Prisma.sql`SELECT current_setting('lock_timeout') AS "currentLockTimeout"`,
    );
    const previousLockTimeout = timeoutRow?.currentLockTimeout ?? '0';

    await tx.client.$queryRaw(
      Prisma.sql`SELECT set_config('lock_timeout', ${`${lockTimeoutMs}ms`}, true)`,
    );

    if (mode === 'SHARED') {
      await tx.client.$queryRaw(
        Prisma.sql`SELECT pg_advisory_xact_lock_shared(${key}::bigint)::text AS lock_acquired`,
      );
    } else {
      await tx.client.$queryRaw(
        Prisma.sql`SELECT pg_advisory_xact_lock(${key}::bigint)::text AS lock_acquired`,
      );
    }

    await tx.client.$queryRaw(
      Prisma.sql`SELECT set_config('lock_timeout', ${previousLockTimeout}, true)`,
    );
  } catch (error) {
    throw mapPrismaDatabaseError(error);
  }
}

/**
 * Acquires a PostgreSQL transaction-scoped SHARED 64-bit advisory lock (`objsubid = 1`)
 * with bounded transaction-local `lock_timeout` (default 5000ms) and restoration on success.
 */
export async function acquireTransactionAdvisoryLock64Shared(
  key: bigint,
  tx: ITransactionContext,
  lockTimeoutMs: number = PRIVACY_POLICY_LOCK_TIMEOUT_MS,
): Promise<void> {
  await acquireAdvisoryXactLock64(key, 'SHARED', tx, lockTimeoutMs);
}

/**
 * Acquires a PostgreSQL transaction-scoped EXCLUSIVE 64-bit advisory lock (`objsubid = 1`)
 * with bounded transaction-local `lock_timeout` (default 5000ms) and restoration on success.
 */
export async function acquireTransactionAdvisoryLock64Exclusive(
  key: bigint,
  tx: ITransactionContext,
  lockTimeoutMs: number = PRIVACY_POLICY_LOCK_TIMEOUT_MS,
): Promise<void> {
  await acquireAdvisoryXactLock64(key, 'EXCLUSIVE', tx, lockTimeoutMs);
}

export async function acquirePrivacyPolicyStreamSharedLock(
  tx: ITransactionContext,
  lockTimeoutMs: number = PRIVACY_POLICY_LOCK_TIMEOUT_MS,
): Promise<void> {
  await acquireTransactionAdvisoryLock64Shared(
    PRIVACY_POLICY_STREAM_LOCK_KEY,
    tx,
    lockTimeoutMs,
  );
}

export async function acquirePrivacyPolicyStreamExclusiveLock(
  tx: ITransactionContext,
  lockTimeoutMs: number = PRIVACY_POLICY_LOCK_TIMEOUT_MS,
): Promise<void> {
  await acquireTransactionAdvisoryLock64Exclusive(
    PRIVACY_POLICY_STREAM_LOCK_KEY,
    tx,
    lockTimeoutMs,
  );
}
