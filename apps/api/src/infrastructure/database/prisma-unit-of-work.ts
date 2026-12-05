import { Inject, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { ITransactionContext, IUnitOfWork } from '../../application/ports';
import {
  acquireTransactionAdvisoryLock64Exclusive,
  acquireTransactionAdvisoryLock64Shared,
  PRIVACY_POLICY_LOCK_TIMEOUT_MS,
} from './advisory-lock.helper';
import { mapPrismaDatabaseError } from './database-error.mapper';
import { InvalidTransactionContextException } from './database.exceptions';
import { PrismaTransactionContext } from './prisma-transaction-context';
import { PrismaService } from './prisma.service';

export const PRISMA_TX_MAX_WAIT_MS = 5000;
export const PRISMA_TX_TIMEOUT_MS = 10000;
export const INT32_MIN = -2147483648;
export const INT32_MAX = 2147483647;

function assertValidInt32(value: number, label: string): void {
  if (
    typeof value !== 'number' ||
    !Number.isFinite(value) ||
    !Number.isInteger(value) ||
    value < INT32_MIN ||
    value > INT32_MAX
  ) {
    throw new InvalidTransactionContextException(
      `Advisory lock ${label} must be a finite signed 32-bit integer (${INT32_MIN} to ${INT32_MAX}).`,
    );
  }
}

@Injectable()
export class PrismaUnitOfWork implements IUnitOfWork {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  public async execute<T>(
    work: (tx: ITransactionContext) => Promise<T>,
  ): Promise<T> {
    try {
      return await this.prisma.$transaction(
        async (txClient) => {
          const txContext = new PrismaTransactionContext(
            randomUUID(),
            txClient,
          );
          return work(txContext);
        },
        {
          maxWait: PRISMA_TX_MAX_WAIT_MS,
          timeout: PRISMA_TX_TIMEOUT_MS,
        },
      );
    } catch (error) {
      throw mapPrismaDatabaseError(error);
    }
  }

  public async acquireAdvisoryLock(
    key1: number,
    key2: number,
    tx: ITransactionContext,
  ): Promise<void> {
    if (!(tx instanceof PrismaTransactionContext)) {
      throw new InvalidTransactionContextException();
    }
    assertValidInt32(key1, 'key1');
    assertValidInt32(key2, 'key2');

    try {
      await tx.client.$queryRaw(
        Prisma.sql`SELECT pg_advisory_xact_lock(${key1}::int4, ${key2}::int4)::text AS lock_acquired`,
      );
    } catch (error) {
      throw mapPrismaDatabaseError(error);
    }
  }

  public async acquireAdvisoryLock64Shared(
    key: bigint,
    tx: ITransactionContext,
    lockTimeoutMs: number = PRIVACY_POLICY_LOCK_TIMEOUT_MS,
  ): Promise<void> {
    await acquireTransactionAdvisoryLock64Shared(key, tx, lockTimeoutMs);
  }

  public async acquireAdvisoryLock64Exclusive(
    key: bigint,
    tx: ITransactionContext,
    lockTimeoutMs: number = PRIVACY_POLICY_LOCK_TIMEOUT_MS,
  ): Promise<void> {
    await acquireTransactionAdvisoryLock64Exclusive(key, tx, lockTimeoutMs);
  }
}
