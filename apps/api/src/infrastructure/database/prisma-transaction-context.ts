import { Prisma } from '@prisma/client';
import { ITransactionContext } from '../../application/ports';
import { InvalidTransactionContextException } from './database.exceptions';
import { PrismaService } from './prisma.service';

export type PrismaClientOrTx = PrismaService | Prisma.TransactionClient;

/**
 * Opaque Infrastructure wrapper around Prisma.TransactionClient.
 * Keeps Prisma internals encapsulated from the Application Layer.
 */
export class PrismaTransactionContext implements ITransactionContext {
  constructor(
    public readonly transactionId: string,
    public readonly client: Prisma.TransactionClient,
  ) {}
}

/**
 * Resolves the active Prisma client for repository operations.
 * Never falls back silently to the global PrismaService when an invalid
 * or foreign ITransactionContext is supplied.
 */
export function resolvePrismaClient(
  prisma: PrismaService,
  tx?: ITransactionContext,
): PrismaClientOrTx {
  if (tx === undefined) {
    return prisma;
  }
  if (!(tx instanceof PrismaTransactionContext)) {
    throw new InvalidTransactionContextException();
  }
  return tx.client;
}
