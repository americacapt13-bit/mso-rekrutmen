import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
  Inject,
  Optional,
} from '@nestjs/common';
import type { ApiErrorResponse } from '@repo/shared-types';
import type { Request, Response } from 'express';
import { ZodError } from 'zod';
import {
  ApplicationException,
  DocumentNotAccessibleException,
  DuplicateResourceException,
  EntityNotFoundException,
  IClockPort,
  IdempotencyLockTimeoutException,
  IdempotencyPayloadConflictException,
  InvalidCredentialsException,
  TokenReuseDetectedException,
} from '../../../application/ports';
import { DomainException } from '../../../common/domain';
import {
  InfrastructureLockNotAvailableException,
  InfrastructureTransientDatabaseException,
  InvalidTransactionContextException,
} from '../../../infrastructure/database';
import { CLOCK_PORT } from '../../../infrastructure/di/port.tokens';
import { InvalidAccessTokenException } from '../../../infrastructure/services';
import {
  InactiveRoleAssignmentException,
  LastSuperAdminProtectedException,
  RoleInUseException,
} from '../../../modules/access-management/application';
import {
  CannotAssignSuperAdminException,
  PermissionDeniedException,
  RoleAssignmentUnauthorizedException,
  SystemRoleModificationException,
} from '../../../modules/access-management/domain';
import {
  ApplicationAlreadyActiveException,
  ApplicationCannotBeReappliedException,
  ApplicationTerminalStatusException,
  StageTransitionUnauthorizedException,
} from '../../../modules/application/domain';
import {
  CandidateDeletionNotAllowedException,
  DuplicateCandidateEmailException,
} from '../../../modules/candidate/domain';
import {
  FeedbackAlreadySubmittedException,
  FeedbackRevisionNotAllowedException,
} from '../../../modules/evaluation/domain';
import {
  SessionExpiredException,
  SessionRevokedException,
  UserDeactivatedException,
  UserDeletedException,
  UserNotActiveException,
  UserPendingVerificationException,
  UserSuspendedException,
} from '../../../modules/identity-access/domain';
import {
  InterviewAlreadyCancelledException,
  InterviewAlreadyCompletedException,
  InterviewCannotBeCompletedException,
} from '../../../modules/interview/domain';
import {
  VacancyAlreadyClosedException,
  VacancyNotOpenForApplicationException,
} from '../../../modules/vacancy/domain';
import { formatZodIssues } from '../pipes/zod-validation.pipe';

interface ResolvedHttpError {
  readonly statusCode: number;
  readonly error: string;
  readonly message: string;
  readonly errors?: Record<string, string[]>;
}

const DEFAULT_HTTP_ERROR_CODES: Readonly<Record<number, string>> = {
  [HttpStatus.BAD_REQUEST]: 'BAD_REQUEST',
  [HttpStatus.UNAUTHORIZED]: 'UNAUTHORIZED',
  [HttpStatus.FORBIDDEN]: 'FORBIDDEN',
  [HttpStatus.NOT_FOUND]: 'NOT_FOUND',
  [HttpStatus.CONFLICT]: 'CONFLICT',
  [HttpStatus.UNPROCESSABLE_ENTITY]: 'UNPROCESSABLE_ENTITY',
  [HttpStatus.TOO_MANY_REQUESTS]: 'TOO_MANY_REQUESTS',
  [HttpStatus.INTERNAL_SERVER_ERROR]: 'INTERNAL_SERVER_ERROR',
  [HttpStatus.SERVICE_UNAVAILABLE]: 'SERVICE_UNAVAILABLE',
};

function isFieldErrorsRecord(value: unknown): value is Record<string, string[]> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  return Object.values(value).every(
    (entry) =>
      Array.isArray(entry) && entry.every((item) => typeof item === 'string'),
  );
}

/**
 * Global HTTP exception filter mapping Domain, Application, Infrastructure, Zod,
 * NestJS HttpException, and unexpected errors into the standard @repo/shared-types
 * ApiErrorResponse envelope without leaking stack traces, SQL, or sensitive data.
 */
@Catch()
export class GlobalExceptionFilter implements ExceptionFilter {
  constructor(
    @Optional()
    @Inject(CLOCK_PORT)
    private readonly clock?: IClockPort,
  ) {}

  public catch(exception: unknown, host: ArgumentsHost): void {
    const ctx = host.switchToHttp();
    const response = ctx.getResponse<Response>();
    const request = ctx.getRequest<Request | undefined>();

    const resolved = this.resolveException(exception);
    const now = this.clock ? this.clock.now() : new Date();

    const body: ApiErrorResponse = {
      success: false,
      statusCode: resolved.statusCode,
      message: resolved.message,
      error: resolved.error,
      ...(resolved.errors ? { errors: resolved.errors } : {}),
      timestamp: now.toISOString(),
      ...(request?.url ? { path: request.url } : {}),
    };

    response.status(resolved.statusCode).json(body);
  }

  private resolveException(exception: unknown): ResolvedHttpError {
    // 1. ZodError thrown outside ZodValidationPipe
    if (exception instanceof ZodError) {
      return {
        statusCode: HttpStatus.BAD_REQUEST,
        error: 'VALIDATION_ERROR',
        message: 'Request validation failed.',
        errors: formatZodIssues(exception),
      };
    }

    // 2. NestJS HttpException (includes ZodValidationPipe, Guards, HealthController)
    if (exception instanceof HttpException) {
      return this.resolveHttpException(exception);
    }

    // 3. Infrastructure & Token Service Exceptions
    if (exception instanceof InvalidAccessTokenException) {
      return {
        statusCode: HttpStatus.UNAUTHORIZED,
        error: exception.code,
        message: 'Access token is invalid or expired.',
      };
    }

    if (exception instanceof InfrastructureLockNotAvailableException) {
      return {
        statusCode: HttpStatus.CONFLICT,
        error: exception.code,
        message: 'Resource is currently locked. Please retry shortly.',
      };
    }

    if (exception instanceof InfrastructureTransientDatabaseException) {
      return {
        statusCode: HttpStatus.SERVICE_UNAVAILABLE,
        error: 'SERVICE_UNAVAILABLE',
        message: 'Service temporarily unavailable. Please retry shortly.',
      };
    }

    if (exception instanceof InvalidTransactionContextException) {
      return {
        statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
        error: 'INTERNAL_SERVER_ERROR',
        message: 'An unexpected internal error occurred.',
      };
    }

    // 4. Authentication Domain & Application Exceptions (401)
    if (exception instanceof InvalidCredentialsException) {
      return {
        statusCode: HttpStatus.UNAUTHORIZED,
        error: exception.code,
        message: exception.message,
      };
    }

    if (exception instanceof TokenReuseDetectedException) {
      return {
        statusCode: HttpStatus.UNAUTHORIZED,
        error: exception.code,
        message: exception.message,
      };
    }

    if (exception instanceof SessionRevokedException) {
      return {
        statusCode: HttpStatus.UNAUTHORIZED,
        error: exception.code,
        message: 'Session has been revoked.',
      };
    }

    if (exception instanceof SessionExpiredException) {
      return {
        statusCode: HttpStatus.UNAUTHORIZED,
        error: exception.code,
        message: 'Session has expired.',
      };
    }

    // Decision E3: all user account eligibility failures map to 401 ACCOUNT_UNAVAILABLE
    if (
      exception instanceof UserSuspendedException ||
      exception instanceof UserDeactivatedException ||
      exception instanceof UserPendingVerificationException ||
      exception instanceof UserDeletedException ||
      exception instanceof UserNotActiveException
    ) {
      return {
        statusCode: HttpStatus.UNAUTHORIZED,
        error: 'ACCOUNT_UNAVAILABLE',
        message: 'Account is not eligible for authentication.',
      };
    }

    // 5. Authorization Domain & Application Exceptions (403)
    if (
      exception instanceof PermissionDeniedException ||
      exception instanceof SystemRoleModificationException ||
      exception instanceof CannotAssignSuperAdminException ||
      exception instanceof RoleAssignmentUnauthorizedException ||
      exception instanceof StageTransitionUnauthorizedException ||
      exception instanceof FeedbackRevisionNotAllowedException ||
      exception instanceof CandidateDeletionNotAllowedException ||
      exception instanceof DocumentNotAccessibleException
    ) {
      return {
        statusCode: HttpStatus.FORBIDDEN,
        error: exception.code,
        message: exception.message,
      };
    }

    // 6. Not Found Exceptions (404)
    if (exception instanceof EntityNotFoundException) {
      return {
        statusCode: HttpStatus.NOT_FOUND,
        error: exception.code,
        message: exception.message,
      };
    }

    // 7. Conflict Exceptions (409)
    if (exception instanceof IdempotencyLockTimeoutException) {
      return {
        statusCode: HttpStatus.CONFLICT,
        error: exception.code,
        message: 'Resource is currently locked. Please retry shortly.',
      };
    }

    if (
      exception instanceof DuplicateResourceException ||
      exception instanceof RoleInUseException ||
      exception instanceof InactiveRoleAssignmentException ||
      exception instanceof LastSuperAdminProtectedException ||
      exception instanceof IdempotencyPayloadConflictException ||
      exception instanceof ApplicationAlreadyActiveException ||
      exception instanceof ApplicationCannotBeReappliedException ||
      exception instanceof ApplicationTerminalStatusException ||
      exception instanceof DuplicateCandidateEmailException ||
      exception instanceof FeedbackAlreadySubmittedException ||
      exception instanceof InterviewAlreadyCancelledException ||
      exception instanceof InterviewAlreadyCompletedException ||
      exception instanceof InterviewCannotBeCompletedException ||
      exception instanceof VacancyAlreadyClosedException ||
      exception instanceof VacancyNotOpenForApplicationException
    ) {
      return {
        statusCode: HttpStatus.CONFLICT,
        error: exception.code,
        message: exception.message,
      };
    }

    // 8. Remaining Domain & Application validation/business-rule exceptions (400 safe default)
    if (
      exception instanceof DomainException ||
      exception instanceof ApplicationException
    ) {
      return {
        statusCode: HttpStatus.BAD_REQUEST,
        error: exception.code,
        message: exception.message,
      };
    }

    // 9. Unknown / Unexpected errors & non-Error thrown values (500, fully sanitized)
    return {
      statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
      error: 'INTERNAL_SERVER_ERROR',
      message: 'An unexpected internal error occurred.',
    };
  }

  private resolveHttpException(exception: HttpException): ResolvedHttpError {
    const statusCode = exception.getStatus();
    const defaultCode =
      DEFAULT_HTTP_ERROR_CODES[statusCode] ?? 'HTTP_EXCEPTION';
    const rawResponse = exception.getResponse();

    if (statusCode >= HttpStatus.INTERNAL_SERVER_ERROR) {
      if (statusCode === HttpStatus.SERVICE_UNAVAILABLE) {
        return {
          statusCode: HttpStatus.SERVICE_UNAVAILABLE,
          error: 'SERVICE_UNAVAILABLE',
          message: 'Service temporarily unavailable. Please retry shortly.',
        };
      }

      return {
        statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
        error: 'INTERNAL_SERVER_ERROR',
        message: 'An unexpected internal error occurred.',
      };
    }

    if (typeof rawResponse === 'string') {
      return {
        statusCode,
        error: defaultCode,
        message: rawResponse,
      };
    }

    if (typeof rawResponse === 'object' && rawResponse !== null) {
      const payload = rawResponse as Record<string, unknown>;
      const code =
        typeof payload.code === 'string' && payload.code.trim().length > 0
          ? payload.code
          : typeof payload.error === 'string' && payload.error.trim().length > 0
            ? payload.error
            : defaultCode;

      const message =
        typeof payload.message === 'string' && payload.message.trim().length > 0
          ? payload.message
          : Array.isArray(payload.message)
            ? 'Request validation failed.'
            : exception.message;

      const errors = isFieldErrorsRecord(payload.errors)
        ? payload.errors
        : undefined;

      return {
        statusCode,
        error: code,
        message,
        ...(errors ? { errors } : {}),
      };
    }

    return {
      statusCode,
      error: defaultCode,
      message: exception.message,
    };
  }
}
