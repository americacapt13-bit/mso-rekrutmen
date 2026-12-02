import { Role } from './role.entity';
import { Permission } from './permission.entity';
import { PermissionDeniedException } from '../exceptions/access-management.exceptions';

export interface UserRoleAssignmentProps {
  userId: string;
  roles: Role[];
}

/**
 * Domain Aggregate representing the set of Roles and Permissions assigned to a User.
 * Computes the effective permissions as the mathematical union across all active roles.
 * Implements strict Default-Deny evaluation.
 */
export class RoleAssignmentAggregate {
  private readonly _userId: string;
  private readonly _roles: Map<string, Role>;

  constructor(props: UserRoleAssignmentProps) {
    this._userId = props.userId;
    this._roles = new Map();
    for (const r of props.roles) {
      this._roles.set(r.slug, r);
    }
  }

  public get userId(): string {
    return this._userId;
  }

  public get roles(): Role[] {
    return Array.from(this._roles.values());
  }

  public get activeRoles(): Role[] {
    return this.roles.filter((r) => r.isActive);
  }

  public hasRole(roleSlug: string): boolean {
    const role = this._roles.get(roleSlug.trim().toLowerCase());
    return Boolean(role && role.isActive);
  }

  public isSuperAdmin(): boolean {
    return this.hasRole(Role.SUPER_ADMIN_SLUG);
  }

  public isHRManager(): boolean {
    return this.hasRole(Role.HR_MANAGER_SLUG);
  }

  public isRecruiter(): boolean {
    return this.hasRole(Role.RECRUITER_SLUG);
  }

  public isInterviewer(): boolean {
    return this.hasRole(Role.INTERVIEWER_SLUG);
  }

  public isManagement(): boolean {
    return this.hasRole(Role.MANAGEMENT_SLUG);
  }

  /**
   * Computes the mathematical union of all permissions granted across all active roles.
   * Duplicate permissions across roles are deduplicated by permission key.
   */
  public getEffectivePermissions(): Permission[] {
    const permissionsMap = new Map<string, Permission>();

    for (const role of this.activeRoles) {
      for (const perm of role.permissions) {
        permissionsMap.set(perm.key, perm);
      }
    }

    return Array.from(permissionsMap.values());
  }

  public getEffectivePermissionKeys(): Set<string> {
    const keys = new Set<string>();
    for (const role of this.activeRoles) {
      for (const key of role.permissionKeys) {
        keys.add(key);
      }
    }
    return keys;
  }

  /**
   * Evaluates authorization using Default-Deny.
   * Returns true only if at least one active role grants the permission.
   */
  public hasPermission(permissionKey: string): boolean {
    const key = permissionKey.trim().toLowerCase();
    for (const role of this.activeRoles) {
      if (role.hasPermission(key)) {
        return true;
      }
    }
    return false;
  }

  public assertPermission(permissionKey: string): void {
    if (!this.hasPermission(permissionKey)) {
      throw new PermissionDeniedException(permissionKey);
    }
  }

  public assignRole(role: Role): void {
    this._roles.set(role.slug, role);
  }

  public removeRole(roleSlug: string): void {
    this._roles.delete(roleSlug.trim().toLowerCase());
  }
}

