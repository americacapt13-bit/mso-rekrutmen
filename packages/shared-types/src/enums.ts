/**
 * Application Lifecycle Statuses
 */
export const ActiveApplicationStatuses = [
  'SUBMITTED',
  'SCREENING',
  'SHORTLISTED',
  'INTERVIEW',
  'OFFER',
] as const;

export type ActiveApplicationStatus = (typeof ActiveApplicationStatuses)[number];

export const TerminalApplicationStatuses = ['REJECTED', 'WITHDRAWN', 'HIRED'] as const;

export type TerminalApplicationStatus = (typeof TerminalApplicationStatuses)[number];

export const ApplicationStatuses = [
  ...ActiveApplicationStatuses,
  ...TerminalApplicationStatuses,
] as const;

export type ApplicationStatus = (typeof ApplicationStatuses)[number];

/**
 * Job Vacancy Statuses (Canonical 4-status one-way lifecycle)
 */
export const VacancyStatuses = ['DRAFT', 'PUBLISHED', 'CLOSED', 'ARCHIVED'] as const;

export type VacancyStatus = (typeof VacancyStatuses)[number];

/**
 * User Account Statuses
 */
export const UserStatuses = ['ACTIVE', 'PENDING_VERIFICATION', 'SUSPENDED', 'DEACTIVATED'] as const;

export type UserStatus = (typeof UserStatuses)[number];
