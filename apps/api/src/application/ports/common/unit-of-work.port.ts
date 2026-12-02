/**
 * Opaque database transaction context abstraction.
 * Implemented by Infrastructure Layer (e.g., Prisma Transaction Client) without
 * leaking ORM or database driver details into the Application Layer.
 */
export interface ITransactionContext {
  readonly transactionId: string;
}

/**
 * Unit of Work port for coordinating atomic database transactions and
 * transaction-scoped advisory locks across multiple repositories.
 */
export interface IUnitOfWork {
  /**
   * Executes a unit of work inside a single interactive database transaction.
   * Automatically rolls back if an uncaught exception is thrown.
   */
  execute<T>(work: (tx: ITransactionContext) => Promise<T>): Promise<T>;

  /**
   * Acquires a PostgreSQL transaction-scoped advisory lock using two 32-bit integers.
   * The lock is automatically released when the transaction commits or rolls back.
   */
  acquireAdvisoryLock(
    key1: number,
    key2: number,
    tx: ITransactionContext,
  ): Promise<void>;
}
