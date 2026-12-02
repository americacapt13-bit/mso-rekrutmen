import { ActorContext } from '../../../../application/ports';

export interface PermissionDto {
  readonly id: string;
  readonly resource: string;
  readonly action: string;
  readonly key: string;
  readonly description: string | null;
}

export interface RoleSummaryDto {
  readonly id: string;
  readonly name: string;
  readonly slug: string;
  readonly description: string | null;
  readonly isSystem: boolean;
  readonly isActive: boolean;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface RoleDetailResult extends RoleSummaryDto {
  readonly permissions: readonly PermissionDto[];
}

export interface ListPermissionsQuery {
  readonly actor: ActorContext;
  readonly resource?: string;
}

export interface ListPermissionsResult {
  readonly items: readonly PermissionDto[];
}

export interface GetRoleDetailQuery {
  readonly actor: ActorContext;
  readonly roleId: string;
}

export interface ListRolesQuery {
  readonly actor: ActorContext;
  readonly includeInactive?: boolean;
  readonly isSystem?: boolean;
  readonly search?: string;
  readonly skip?: number;
  readonly take?: number;
}

export interface CreateCustomRoleCommand {
  readonly actor: ActorContext;
  readonly name: string;
  readonly slug: string;
  readonly description: string | null;
  readonly permissionKeys: readonly string[];
  readonly ipAddress?: string | null;
  readonly userAgent?: string | null;
}

export interface UpdateCustomRoleCommand {
  readonly actor: ActorContext;
  readonly roleId: string;
  readonly name: string;
  readonly description: string | null;
  readonly ipAddress?: string | null;
  readonly userAgent?: string | null;
}

export interface DeactivateCustomRoleCommand {
  readonly actor: ActorContext;
  readonly roleId: string;
  readonly reason?: string | null;
  readonly ipAddress?: string | null;
  readonly userAgent?: string | null;
}

export interface DeactivateCustomRoleResult {
  readonly roleId: string;
  readonly slug: string;
  readonly isActive: false;
  readonly updatedAt: Date;
}

export interface DeleteCustomRoleCommand {
  readonly actor: ActorContext;
  readonly roleId: string;
  readonly ipAddress?: string | null;
  readonly userAgent?: string | null;
}

export interface DeleteCustomRoleResult {
  readonly deletedRoleId: string;
  readonly slug: string;
}

export interface UpdateRolePermissionsCommand {
  readonly actor: ActorContext;
  readonly roleId: string;
  readonly permissionKeys: readonly string[];
  readonly ipAddress?: string | null;
  readonly userAgent?: string | null;
}

export interface GetUserRolesQuery {
  readonly actor: ActorContext;
  readonly targetUserId: string;
  readonly includeInactive?: boolean;
}

export interface UserRolesResult {
  readonly userId: string;
  readonly roles: readonly RoleSummaryDto[];
}

export interface GetUserEffectivePermissionsQuery {
  readonly actor: ActorContext;
  readonly targetUserId: string;
}

export interface UserEffectivePermissionsResult {
  readonly userId: string;
  readonly activeRoleSlugs: readonly string[];
  readonly effectivePermissions: readonly string[];
}

export interface AssignUserRolesCommand {
  readonly actor: ActorContext;
  readonly targetUserId: string;
  readonly roleSlugs: readonly string[];
  readonly ipAddress?: string | null;
  readonly userAgent?: string | null;
}

export interface RevokeUserRoleCommand {
  readonly actor: ActorContext;
  readonly targetUserId: string;
  readonly roleSlug: string;
  readonly ipAddress?: string | null;
  readonly userAgent?: string | null;
}
