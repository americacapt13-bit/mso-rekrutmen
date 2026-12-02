import { DomainException } from '../../../../common/domain/exceptions/domain.exception';

export class InvalidVacancyTransitionException extends DomainException {
  constructor(fromStatus: string, toStatus: string, reason?: string) {
    super(
      `Cannot transition vacancy status from "${fromStatus}" to "${toStatus}"${reason ? `: ${reason}` : ''}`,
      'INVALID_VACANCY_TRANSITION',
    );
  }
}

export class VacancyAlreadyClosedException extends DomainException {
  constructor(vacancyId: string) {
    super(
      `Vacancy "${vacancyId}" is already CLOSED. CLOSED is an absolute terminal state; a closed vacancy cannot be reopened, edited, or published. A new vacancy must be created.`,
      'VACANCY_ALREADY_CLOSED',
    );
  }
}

export class VacancyNotOpenForApplicationException extends DomainException {
  constructor(vacancyId: string, reason: string) {
    super(
      `Vacancy "${vacancyId}" is not open for public application: ${reason}`,
      'VACANCY_NOT_OPEN_FOR_APPLICATION',
    );
  }
}

export class InvalidVacancySlugException extends DomainException {
  constructor(slug: string, reason: string) {
    super(`Invalid vacancy slug "${slug}": ${reason}`, 'INVALID_VACANCY_SLUG');
  }
}

export class InvalidDateRangeException extends DomainException {
  constructor(reason: string) {
    super(`Invalid date range: ${reason}`, 'INVALID_DATE_RANGE');
  }
}

export class InvalidVacancyInputException extends DomainException {
  constructor(reason: string) {
    super(`Invalid vacancy input: ${reason}`, 'INVALID_VACANCY_INPUT');
  }
}

export class InvalidDepartmentCodeException extends DomainException {
  constructor(code: string, reason: string) {
    super(
      `Invalid department code "${code}": ${reason}`,
      'INVALID_DEPARTMENT_CODE',
    );
  }
}

export class InvalidDepartmentInputException extends DomainException {
  constructor(reason: string) {
    super(`Invalid department input: ${reason}`, 'INVALID_DEPARTMENT_INPUT');
  }
}

export class DepartmentInactiveException extends DomainException {
  constructor(departmentId: string) {
    super(
      `Department "${departmentId}" is inactive and cannot be used for this vacancy operation.`,
      'DEPARTMENT_INACTIVE',
    );
  }
}
