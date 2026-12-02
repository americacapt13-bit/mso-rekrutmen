import { Permission } from './permission.entity';
import { SystemRoleModificationException } from '../exceptions/access-management.exceptions';

export interface RoleProps {
  id: string;
  name: string;
  slug: string;
  description?: string | null;
  isSystem: boolean;
  isActive: boolean;
  permissions?: Permission[];
  createdAt?: Date;
  updatedAt?: Date;
}

/**
 * Domain Entity representing an Internal User Role.
 * Initial 5 system roles: super-admin, hr-manager, recruiter, interviewer, management.
 */
export class Role {
  public static readonly SUPER_ADMIN_SLUG = 'super-admin';
  public static readonly HR_MANAGER_SLUG = 'hr-manager';
  public static readonly RECRUITER_SLUG = 'recruiter';
  public static readonly INTERVIEWER_SLUG = 'interviewer';
  public static readonly MANAGEMENT_SLUG = 'management';

  private readonly _id: string;
  private _name: string;
  private readonly _slug: string;
  private _description: string | null;
  private readonly _isSystem: boolean;
  private _isActive: boolean;
  private _permissions: Map<string, Permission>;
  private readonly _createdAt: Date;
  private _updatedAt: Date;

  constructor(props: RoleProps) {
    const slug = props.slug?.trim().toLowerCase();
    if (!slug) {
      throw new Error('Role slug cannot be empty');
    }

    this._id = props.id;
    this._name = props.name.trim();
    this._slug = slug;
    this._description = props.description ?? null;
    this._isSystem = props.isSystem;
    this._isActive = props.isActive;
    this._permissions = new Map();
    if (props.permissions) {
      for (const p of props.permissions) {
        this._permissions.set(p.key, p);
      }
    }
    this._createdAt = props.createdAt ?? new Date();
    this._updatedAt = props.updatedAt ?? new Date();
  }

  public get id(): string {
    return this._id;
  }

  public get name(): string {
    return this._name;
  }

  public get slug(): string {
    return this._slug;
  }

  public get description(): string | null {
    return this._description;
  }

  public get isSystem(): boolean {
    return this._isSystem;
  }

  public get isActive(): boolean {
    return this._isActive;
  }

  public get permissions(): Permission[] {
    return Array.from(this._permissions.values());
  }

  public get permissionKeys(): string[] {
    return Array.from(this._permissions.keys());
  }

  public get createdAt(): Date {
    return this._createdAt;
  }

  public get updatedAt(): Date {
    return this._updatedAt;
  }

  public isSuperAdmin(): boolean {
    return this._slug === Role.SUPER_ADMIN_SLUG;
  }

  public hasPermission(permissionKey: string): boolean {
    if (!this._isActive) {
      return false;
    }
    return this._permissions.has(permissionKey.trim().toLowerCase());
  }

  public assignPermission(permission: Permission, at: Date = new Date()): void {
    if (this._isSystem && this.isSuperAdmin()) {
      // Super Admin has all permissions by system design
    }
    this._permissions.set(permission.key, permission);
    this._updatedAt = at;
  }

  public revokePermission(permissionKey: string, at: Date = new Date()): void {
    if (this._isSystem && this.isSuperAdmin()) {
      throw new SystemRoleModificationException(this._slug, 'stripped of permissions');
    }
    this._permissions.delete(permissionKey.trim().toLowerCase());
    this._updatedAt = at;
  }

  /**
   * Replaces/synchronizes the permission set for this role (e.g., UpdateRolePermissions use case).
   * Super Admin cannot be stripped of permissions.
   */
  public updatePermissions(permissions: Permission[], at: Date = new Date()): void {
    if (this._isSystem && this.isSuperAdmin()) {
      throw new SystemRoleModificationException(this._slug, 'stripped of permissions');
    }
    this._permissions.clear();
    for (const p of permissions) {
      this._permissions.set(p.key, p);
    }
    this._updatedAt = at;
  }

  public deactivate(at: Date = new Date()): void {
    if (this._isSystem) {
      throw new SystemRoleModificationException(this._slug, 'deactivated');
    }
    this._isActive = false;
    this._updatedAt = at;
  }

  public activate(at: Date = new Date()): void {
    this._isActive = true;
    this._updatedAt = at;
  }

  public updateDetails(name: string, description?: string | null, at: Date = new Date()): void {
    if (this._isSystem) {
      throw new SystemRoleModificationException(this._slug, 'renamed or updated');
    }
    this._name = name.trim();
    this._description = description ?? null;
    this._updatedAt = at;
  }

  public delete(): void {
    if (this._isSystem) {
      throw new SystemRoleModificationException(this._slug, 'deleted');
    }
  }
}

