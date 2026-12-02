import { Permission, Role } from '../../../modules/access-management/domain';
import {
  ITransactionContext,
  PaginatedResult,
  PaginationParams,
} from '../common';

export interface RoleFilterParams extends PaginationParams {
  readonly includeInactive?: boolean;
  readonly isSystem?: boolean;
  readonly search?: string;
  readonly excludeSlugs?: readonly string[];
}

export interface MenuRecord {
  readonly id: string;
  readonly parentId: string | null;
  readonly label: string;
  readonly routeName: string | null;
  readonly icon: string | null;
  readonly sortOrder: number;
  readonly isVisible: boolean;
  readonly isActive: boolean;
  readonly requiredPermissionKeys: readonly string[];
}

export interface IRoleRepository {
  findById(id: string, tx?: ITransactionContext): Promise<Role | null>;
  findByIdForUpdate(
    id: string,
    tx: ITransactionContext,
  ): Promise<Role | null>;
  findBySlug(slug: string, tx?: ITransactionContext): Promise<Role | null>;
  findBySlugForShare(
    slug: string,
    tx: ITransactionContext,
  ): Promise<Role | null>;
  /**
   * Acquires shared row locks (FOR SHARE) on target roles in deterministic
   * ascending ID order (ORDER BY id ASC) to avoid circular wait.
   */
  findBySlugsForShare(
    slugs: readonly string[],
    tx: ITransactionContext,
  ): Promise<Role[]>;
  findAll(includeInactive?: boolean): Promise<Role[]>;
  findPaginated(params: RoleFilterParams): Promise<PaginatedResult<Role>>;
  findActiveRolesByUserId(
    userId: string,
    tx?: ITransactionContext,
  ): Promise<Role[]>;
  findRolesByUserId(
    userId: string,
    tx?: ITransactionContext,
  ): Promise<Role[]>;
  save(role: Role, tx?: ITransactionContext): Promise<void>;
  syncRolePermissions(
    roleId: string,
    permissionIds: readonly string[],
    tx: ITransactionContext,
  ): Promise<void>;
  delete(id: string, tx?: ITransactionContext): Promise<void>;
  countUsersByRoleId(
    roleId: string,
    tx?: ITransactionContext,
  ): Promise<number>;
  countActiveUsersByRoleSlug(
    slug: string,
    tx: ITransactionContext,
  ): Promise<number>;

  /**
   * Replaces role assignments for the given internal user (user_roles).
   */
  assignUserRoles(
    userId: string,
    roleIds: readonly string[],
    tx?: ITransactionContext,
  ): Promise<void>;

  revokeUserRole(
    userId: string,
    roleId: string,
    tx: ITransactionContext,
  ): Promise<boolean>;
}

export interface IPermissionRepository {
  findById(id: string): Promise<Permission | null>;
  findByKey(canonicalKey: string): Promise<Permission | null>;
  findByKeys(
    canonicalKeys: readonly string[],
    tx?: ITransactionContext,
  ): Promise<Permission[]>;
  findAll(): Promise<Permission[]>;
  findByRoleIds(
    roleIds: readonly string[],
    tx?: ITransactionContext,
  ): Promise<Permission[]>;
}

export interface IMenuRepository {
  findAllActive(): Promise<MenuRecord[]>;
  findAccessibleMenus(permissionKeys: readonly string[]): Promise<MenuRecord[]>;
  saveHierarchy(
    menus: readonly MenuRecord[],
    tx?: ITransactionContext,
  ): Promise<void>;
}
