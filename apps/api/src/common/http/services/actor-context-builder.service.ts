import { Inject, Injectable } from '@nestjs/common';
import type {
  ActorContext,
  IPermissionRepository,
  IRoleRepository,
} from '../../../application/ports';
import {
  PERMISSION_REPOSITORY_PORT,
  ROLE_REPOSITORY_PORT,
} from '../../../infrastructure/di/port.tokens';
import { RoleAssignmentAggregate } from '../../../modules/access-management/domain';
import type { User } from '../../../modules/identity-access/domain';

/**
 * Constructs a fresh, trusted ActorContext per authenticated request using live
 * PostgreSQL role assignments and canonical permissions.
 *
 * Security invariants:
 * - Reads roles via IRoleRepository.findRolesByUserId(user.id).
 * - Filters strictly to active roles via RoleAssignmentAggregate.activeRoles.
 * - Loads canonical effective permissions via IPermissionRepository.findByRoleIds(...)
 *   (never relies on cached Role.permissions or JWT claims).
 * - Inactive roles contribute zero permissions.
 */
@Injectable()
export class ActorContextBuilderService {
  constructor(
    @Inject(ROLE_REPOSITORY_PORT)
    private readonly roleRepo: IRoleRepository,
    @Inject(PERMISSION_REPOSITORY_PORT)
    private readonly permissionRepo: IPermissionRepository,
  ) {}

  public async build(user: User, sessionId: string): Promise<ActorContext> {
    const assignedRoles = await this.roleRepo.findRolesByUserId(user.id);
    const aggregate = new RoleAssignmentAggregate({
      userId: user.id,
      roles: assignedRoles,
    });

    const activeRoles = aggregate.activeRoles;
    const activeRoleIds = activeRoles.map((role) => role.id);

    const permissions =
      activeRoleIds.length > 0
        ? await this.permissionRepo.findByRoleIds(activeRoleIds)
        : [];

    const activeRoleSlugs = Array.from(
      new Set(activeRoles.map((role) => role.slug)),
    ).sort();

    const effectivePermissionKeys = Array.from(
      new Set(permissions.map((permission) => permission.key)),
    ).sort();

    return Object.freeze({
      userId: user.id,
      sessionId,
      activeRoles: Object.freeze(activeRoleSlugs),
      effectivePermissions: Object.freeze(effectivePermissionKeys),
    });
  }
}
