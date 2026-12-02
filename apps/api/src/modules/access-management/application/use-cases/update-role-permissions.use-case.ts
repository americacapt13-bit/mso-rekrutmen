import {
  EntityNotFoundException,
  IBusinessAuditLogRepository,
  IClockPort,
  IPermissionRepository,
  IRoleRepository,
  IUnitOfWork,
} from '../../../../application/ports';
import { PermissionDeniedException } from '../../domain';
import {
  PermissionDto,
  RoleDetailResult,
  UpdateRolePermissionsCommand,
} from '../dtos/access-management.dtos';
import { InvalidRoleInputException } from '../exceptions/access-management.application.exceptions';

/**
 * Replaces/synchronizes canonical permission assignments for a custom role or
 * non-Super-Admin staff system role inside an atomic transaction.
 * Strictly protects 'super-admin' from permission modification via Role.updatePermissions().
 * Skips synchronization and audit logging when canonical permissions are unchanged (no-op).
 */
export class UpdateRolePermissionsUseCase {
  constructor(
    private readonly unitOfWork: IUnitOfWork,
    private readonly roleRepo: IRoleRepository,
    private readonly permissionRepo: IPermissionRepository,
    private readonly businessAuditLogger: IBusinessAuditLogRepository,
    private readonly clock: IClockPort,
  ) {}

  public async execute(
    command: UpdateRolePermissionsCommand,
  ): Promise<RoleDetailResult> {
    if (!command.actor.effectivePermissions.includes('roles.manage')) {
      throw new PermissionDeniedException('roles.manage');
    }

    const normalizedKeys: string[] = [];
    const seenKeys = new Set<string>();
    for (const rawKey of command.permissionKeys) {
      const norm = rawKey.trim().toLowerCase();
      if (!norm) {
        throw new InvalidRoleInputException(
          'Permission keys must not contain empty values.',
        );
      }
      if (!seenKeys.has(norm)) {
        seenKeys.add(norm);
        normalizedKeys.push(norm);
      }
    }

    return this.unitOfWork.execute(async (tx) => {
      const role = await this.roleRepo.findByIdForUpdate(command.roleId, tx);
      if (!role) {
        throw new EntityNotFoundException('Role', command.roleId);
      }

      if (role.isSystem && role.isSuperAdmin()) {
        role.updatePermissions([], this.clock.now());
      }

      const resolvedPermissions =
        normalizedKeys.length > 0
          ? await this.permissionRepo.findByKeys(normalizedKeys, tx)
          : [];

      if (resolvedPermissions.length !== normalizedKeys.length) {
        const foundSet = new Set(resolvedPermissions.map((p) => p.key));
        const missing = normalizedKeys.find((k) => !foundSet.has(k));
        throw new EntityNotFoundException('Permission', missing);
      }

      const currentPermissions = await this.permissionRepo.findByRoleIds(
        [role.id],
        tx,
      );

      const previousKeys = Array.from(
        new Set(currentPermissions.map((p) => p.key)),
      ).sort();
      const nextKeys = Array.from(
        new Set(resolvedPermissions.map((p) => p.key)),
      ).sort();

      const isIdentical =
        previousKeys.length === nextKeys.length &&
        previousKeys.every((key, idx) => key === nextKeys[idx]);

      if (isIdentical) {
        const currentSortedDtos: PermissionDto[] = [...currentPermissions]
          .sort((a, b) => a.key.localeCompare(b.key))
          .map((p) => ({
            id: p.id,
            resource: p.resource,
            action: p.action,
            key: p.key,
            description: p.description,
          }));

        return {
          id: role.id,
          name: role.name,
          slug: role.slug,
          description: role.description,
          isSystem: role.isSystem,
          isActive: role.isActive,
          createdAt: role.createdAt,
          updatedAt: role.updatedAt,
          permissions: currentSortedDtos,
        };
      }

      const now = this.clock.now();
      role.updatePermissions(resolvedPermissions, now);

      const sortedPermissions = [...resolvedPermissions].sort((a, b) =>
        a.key.localeCompare(b.key),
      );

      await this.roleRepo.syncRolePermissions(
        role.id,
        sortedPermissions.map((p) => p.id),
        tx,
      );
      await this.roleRepo.save(role, tx);

      await this.businessAuditLogger.append(
        {
          actorId: command.actor.userId,
          action: 'ROLE_PERMISSIONS_UPDATED',
          resourceType: 'Role',
          resourceId: role.id,
          payloadBefore: { permissionKeys: previousKeys },
          payloadAfter: { permissionKeys: nextKeys },
          ipAddress: command.ipAddress ?? null,
          userAgent: command.userAgent ?? null,
        },
        tx,
      );

      const permissionDtos: PermissionDto[] = sortedPermissions.map((p) => ({
        id: p.id,
        resource: p.resource,
        action: p.action,
        key: p.key,
        description: p.description,
      }));

      return {
        id: role.id,
        name: role.name,
        slug: role.slug,
        description: role.description,
        isSystem: role.isSystem,
        isActive: role.isActive,
        createdAt: role.createdAt,
        updatedAt: role.updatedAt,
        permissions: permissionDtos,
      };
    });
  }
}
