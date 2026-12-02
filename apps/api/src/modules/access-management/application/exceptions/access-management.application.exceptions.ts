import { ApplicationException } from '../../../../application/ports';

export class InvalidRoleInputException extends ApplicationException {
  constructor(message: string) {
    super('INVALID_ROLE_INPUT', message);
  }
}

export class RoleInUseException extends ApplicationException {
  constructor(roleSlug: string, assignedCount: number) {
    super(
      'ROLE_IN_USE',
      `Custom role "${roleSlug}" cannot be deleted because it is still assigned to ${assignedCount} user(s).`,
    );
  }
}

export class InactiveRoleAssignmentException extends ApplicationException {
  constructor(roleSlug: string) {
    super(
      'INACTIVE_ROLE_ASSIGNMENT',
      `Inactive role "${roleSlug}" cannot be assigned to a user.`,
    );
  }
}

export class LastSuperAdminProtectedException extends ApplicationException {
  constructor() {
    super(
      'LAST_SUPER_ADMIN_PROTECTED',
      'Cannot remove the Super Admin role from the last active Super Admin.',
    );
  }
}
