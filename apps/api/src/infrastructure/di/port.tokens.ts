export const UNIT_OF_WORK_PORT = Symbol.for('IUnitOfWork');
export const USER_REPOSITORY_PORT = Symbol.for('IUserRepository');
export const USER_CREDENTIAL_REPOSITORY_PORT = Symbol.for(
  'IUserCredentialRepository',
);
export const USER_SESSION_REPOSITORY_PORT = Symbol.for(
  'IUserSessionRepository',
);
export const ROLE_REPOSITORY_PORT = Symbol.for('IRoleRepository');
export const PERMISSION_REPOSITORY_PORT = Symbol.for('IPermissionRepository');
export const MENU_REPOSITORY_PORT = Symbol.for('IMenuRepository');
export const DEPARTMENT_REPOSITORY_PORT = Symbol.for('IDepartmentRepository');
export const BUSINESS_AUDIT_LOG_REPOSITORY_PORT = Symbol.for(
  'IBusinessAuditLogRepository',
);
export const SECURITY_EVENT_LOG_REPOSITORY_PORT = Symbol.for(
  'ISecurityEventLogRepository',
);
export const ID_GENERATOR_PORT = Symbol.for('IIdGenerator');
export const CLOCK_PORT = Symbol.for('IClockPort');
export const TOKEN_SERVICE_PORT = Symbol.for('ITokenService');
export const PASSWORD_HASHER_PORT = Symbol.for('IPasswordHasher');

export const JOB_VACANCY_REPOSITORY_PORT = Symbol.for('IJobVacancyRepository');
