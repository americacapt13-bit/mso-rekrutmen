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
export const CANDIDATE_REPOSITORY_PORT = Symbol.for('ICandidateRepository');
export const CANDIDATE_DOCUMENT_SUBMISSION_REPOSITORY_PORT = Symbol.for(
  'ICandidateDocumentSubmissionRepository',
);
export const JOB_APPLICATION_REPOSITORY_PORT = Symbol.for(
  'IJobApplicationRepository',
);
export const APPLICATION_STAGE_HISTORY_REPOSITORY_PORT = Symbol.for(
  'IApplicationStageHistoryRepository',
);
export const IDEMPOTENCY_REPOSITORY_PORT = Symbol.for('IIdempotencyRepository');
export const EMAIL_OUTBOX_ENQUEUER_PORT = Symbol.for('IEmailOutboxEnqueuer');
export const FILE_STORAGE_PORT = Symbol.for('IFileStoragePort');
export const REQUEST_FINGERPRINT_SERVICE_PORT = Symbol.for(
  'IRequestFingerprintService',
);
export const APPLICATION_NUMBER_GENERATOR_PORT = Symbol.for(
  'IApplicationNumberGenerator',
);
export const RESUME_FILE_VALIDATOR_PORT = Symbol.for('IResumeFileValidator');
export const PRIVACY_POLICY_PROVIDER_PORT = Symbol.for(
  'IPrivacyPolicyProvider',
);
export const PRIVACY_POLICY_REPOSITORY_PORT = Symbol.for(
  'IPrivacyPolicyRepository',
);
export const ACTIVE_PRIVACY_POLICY_PROVIDER_PORT = Symbol.for(
  'IActivePrivacyPolicyProvider',
);
export const PUBLIC_APPLICATION_LOCK_KEY_DERIVER_PORT = Symbol.for(
  'IPublicApplicationLockKeyDeriver',
);
