export class InvalidTransactionContextException extends Error {
  public readonly code = 'INVALID_TRANSACTION_CONTEXT';

  constructor(
    message = 'Invalid or foreign ITransactionContext provided to Prisma infrastructure.',
  ) {
    super(message);
    this.name = new.target.name;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export class InfrastructureTransientDatabaseException extends Error {
  public readonly code = 'TRANSIENT_DATABASE_ERROR';
  public readonly sqlState: string | null;
  public readonly sourceCode: string;
  public readonly cause?: unknown;

  constructor(
    message: string,
    sqlState: string | null,
    cause?: unknown,
    sourceCode?: string,
  ) {
    super(message);
    this.sqlState = sqlState;
    this.sourceCode = sourceCode ?? sqlState ?? 'UNKNOWN';
    this.cause = cause;
    this.name = new.target.name;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export class InfrastructureLockNotAvailableException extends Error {
  public readonly code = 'LOCK_NOT_AVAILABLE';
  public readonly sqlState: string;
  public readonly cause?: unknown;

  constructor(message: string, sqlState: string, cause?: unknown) {
    super(message);
    this.sqlState = sqlState;
    this.cause = cause;
    this.name = new.target.name;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}
