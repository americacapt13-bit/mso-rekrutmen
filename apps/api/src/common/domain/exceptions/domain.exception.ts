/**
 * Base class for all Domain Exceptions in Clean Architecture.
 * Domain Layer must remain completely independent of HTTP/presentation concerns.
 */
export abstract class DomainException extends Error {
  public readonly code: string;

  constructor(message: string, code?: string) {
    super(message);
    this.name = this.constructor.name;
    this.code = code || this.constructor.name;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

