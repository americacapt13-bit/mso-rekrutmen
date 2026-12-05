import { Prisma } from '@prisma/client';
import { ApplicationException } from '../../application/ports';
import { DomainException } from '../../common/domain';
import {
  InvalidPrivacyPolicyTransitionException,
  PublishedPolicyImmutableException,
} from '../../modules/privacy-policy/domain';
import {
  InfrastructureLockNotAvailableException,
  InfrastructureTransientDatabaseException,
} from './database.exceptions';

function extractRawSqlState(error: unknown): string | null {
  if (error instanceof Prisma.PrismaClientKnownRequestError) {
    const meta = error.meta as Record<string, unknown> | undefined;
    if (meta && typeof meta.code === 'string') {
      return meta.code;
    }
    return null;
  }
  if (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    typeof (error as { code?: unknown }).code === 'string'
  ) {
    const code = (error as { code: string }).code;
    if (code === '40P01' || code === '55P03') {
      return code;
    }
  }
  return null;
}

/**
 * Maps PostgreSQL transient deadlock (40P01), Prisma write conflict/deadlock (P2034),
 * and lock-not-available (55P03) errors into Infrastructure exceptions while preserving
 * the original error as cause and retaining accurate source/SQLSTATE codes.
 * Domain, Application, and unrelated errors are returned untouched.
 */
export function mapPrismaDatabaseError(error: unknown): unknown {
  if (
    error instanceof DomainException ||
    error instanceof ApplicationException
  ) {
    return error;
  }

  const sqlState = extractRawSqlState(error);
  if (sqlState === '40P01') {
    return new InfrastructureTransientDatabaseException(
      'PostgreSQL deadlock detected (SQLSTATE 40P01).',
      '40P01',
      error,
      '40P01',
    );
  }

  if (sqlState === '55P03') {
    return new InfrastructureLockNotAvailableException(
      'PostgreSQL lock not available or lock wait timeout (SQLSTATE 55P03).',
      '55P03',
      error,
    );
  }

  if (
    error instanceof Prisma.PrismaClientKnownRequestError &&
    error.code === 'P2034'
  ) {
    return new InfrastructureTransientDatabaseException(
      'Prisma transaction failed due to a write conflict or deadlock (P2034).',
      null,
      error,
      'P2034',
    );
  }

  if (
    error instanceof Prisma.PrismaClientKnownRequestError &&
    error.code === 'P2028'
  ) {
    return new InfrastructureTransientDatabaseException(
      'Prisma interactive transaction expired or timed out (P2028).',
      null,
      error,
      'P2028',
    );
  }

  // Commit-time deferred constraint trigger errors surface as PrismaClientUnknownRequestError
  if (error instanceof Prisma.PrismaClientUnknownRequestError) {
    if (error.message.includes('LIFECYCLE VIOLATION')) {
      return new InvalidPrivacyPolicyTransitionException(
        'Privacy policy lifecycle invariant violated at transaction commit.',
      );
    }
    if (error.message.includes('IMMUTABILITY VIOLATION')) {
      return new PublishedPolicyImmutableException(
        'Published or archived privacy policy cannot be modified or deleted.',
      );
    }
  }

  return error;
}
