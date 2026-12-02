import { DomainException } from '../../../../common/domain/exceptions/domain.exception';

export class InvalidPermissionKeyException extends DomainException {
  constructor(key: string) {
    super(
      `Permission key "${key}" violates canonical format "resource.action"`,
      'INVALID_PERMISSION_KEY'
    );
  }
}

export class SystemRoleModificationException extends DomainException {
  constructor(roleSlug: string, action: string) {
    super(
      `System role "${roleSlug}" cannot be ${action}`,
      'SYSTEM_ROLE_MODIFICATION_FORBIDDEN'
    );
  }
}

export class CannotAssignSuperAdminException extends DomainException {
  constructor() {
    super(
      'HR Manager cannot assign or revoke the Super Admin role. Super Admin management is restricted to Super Admin only.',
      'CANNOT_ASSIGN_SUPER_ADMIN'
    );
  }
}

export class RoleAssignmentUnauthorizedException extends DomainException {
  constructor(actorRole: string) {
    super(
      `Role "${actorRole}" is not authorized to assign or revoke user roles`,
      'ROLE_ASSIGNMENT_UNAUTHORIZED'
    );
  }
}

export class PermissionDeniedException extends DomainException {
  constructor(requiredPermission: string) {
    super(
      `Permission denied: missing required canonical permission "${requiredPermission}"`,
      'PERMISSION_DENIED'
    );
  }
}

