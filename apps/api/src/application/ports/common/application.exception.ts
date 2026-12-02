/**
 * Base Application Layer exception.
 * Decoupled from HTTP transport and framework-specific exceptions.
 */
export abstract class ApplicationException extends Error {
  public readonly code: string;

  protected constructor(code: string, message: string) {
    super(message);
    this.code = code;
    this.name = new.target.name;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export class EntityNotFoundException extends ApplicationException {
  constructor(resourceName: string, identifier?: string) {
    super(
      'RESOURCE_NOT_FOUND',
      identifier
        ? `${resourceName} with identifier "${identifier}" was not found.`
        : `${resourceName} was not found.`,
    );
  }
}

export class InvalidCredentialsException extends ApplicationException {
  constructor(message = 'Invalid email or password.') {
    super('INVALID_CREDENTIALS', message);
  }
}

export class TokenReuseDetectedException extends ApplicationException {
  constructor(
    message = 'Refresh token reuse detected. Token family has been revoked.',
  ) {
    super('TOKEN_REUSE_DETECTED', message);
  }
}

export class IdempotencyPayloadConflictException extends ApplicationException {
  constructor(
    message = 'Idempotency key reuse with different request payload is forbidden.',
  ) {
    super('IDEMPOTENCY_KEY_PAYLOAD_MISMATCH', message);
  }
}

export class IdempotencyLockTimeoutException extends ApplicationException {
  constructor(
    message = 'Concurrent idempotent request timed out waiting for lock.',
  ) {
    super('IDEMPOTENCY_LOCK_TIMEOUT', message);
  }
}

export class DocumentNotAccessibleException extends ApplicationException {
  constructor(
    message = 'Document cannot be accessed because it has not passed malware scanning.',
  ) {
    super('DOCUMENT_NOT_ACCESSIBLE', message);
  }
}

export class DuplicateResourceException extends ApplicationException {
  constructor(code: string, message: string) {
    super(code, message);
  }
}
