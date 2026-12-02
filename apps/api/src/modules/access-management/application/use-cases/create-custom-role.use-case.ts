import {
  DuplicateResourceException,
  EntityNotFoundException,
  IBusinessAuditLogRepository,
  IClockPort,
  IIdGenerator,
  IPermissionRepository,
  IRoleRepository,
  IUnitOfWork,
} from '../../../../application/ports';
import { PermissionDeniedException, Role } from '../../domain';
import {
  CreateCustomRoleCommand,
  PermissionDto,
  RoleDetailResult,
} from '../dtos/access-management.dtos';
import { InvalidRoleInputException } from '../exceptions/access-management.application.exceptions';

const ROLE_SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const MAX_ROLE_NAME_LENGTH = 100;
const MAX_ROLE_SLUG_LENGTH = 50;
const MAX_ROLE_DESCRIPTION_LENGTH = 255;

/**
 * Creates a new custom role (isSystem = false) with initial canonical permission mappings
 * inside a single atomic transaction.
 */
export class CreateCustomRoleUseCase {
  constructor(
    private readonly unitOfWork: IUnitOfWork,
    private readonly roleRepo: IRoleRepository,
    private readonly permissionRepo: IPermissionRepository,
    private readonly businessAuditLogger: IBusinessAuditLogRepository,
    private readonly idGenerator: IIdGenerator,
    private readonly clock: IClockPort,
  ) {}

  public async execute(
    command: CreateCustomRoleCommand,
  ): Promise<RoleDetailResult> {
    if (!command.actor.effectivePermissions.includes('roles.manage')) {
      throw new PermissionDeniedException('roles.manage');
    }

    const name = command.name.trim();
    if (!name || name.length > MAX_ROLE_NAME_LENGTH) {
      throw new InvalidRoleInputException(
        `Role name must be between 1 and ${MAX_ROLE_NAME_LENGTH} characters.`,
      );
    }

    const slug = command.slug.trim().toLowerCase();
    if (
      !slug ||
      slug.length > MAX_ROLE_SLUG_LENGTH ||
      !ROLE_SLUG_PATTERN.test(slug)
    ) {
      throw new InvalidRoleInputException(
        `Role slug must be lowercase alphanumeric with hyphens and at most ${MAX_ROLE_SLUG_LENGTH} characters.`,
      );
    }

    const description =
      command.description !== null && command.description !== undefined
        ? command.description.trim() || null
        : null;
    if (description && description.length > MAX_ROLE_DESCRIPTION_LENGTH) {
      throw new InvalidRoleInputException(
        `Role description must not exceed ${MAX_ROLE_DESCRIPTION_LENGTH} characters.`,
      );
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
      const existing = await this.roleRepo.findBySlug(slug, tx);
      if (existing) {
        throw new DuplicateResourceException(
          'DUPLICATE_ROLE_SLUG',
          `Role with slug "${slug}" already exists.`,
        );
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

      const now = this.clock.now();
      const role = new Role({
        id: this.idGenerator.generateUuid(),
        name,
        slug,
        description,
        isSystem: false,
        isActive: true,
        permissions: resolvedPermissions,
        createdAt: now,
        updatedAt: now,
      });

      await this.roleRepo.save(role, tx);
      await this.roleRepo.syncRolePermissions(
        role.id,
        resolvedPermissions.map((p) => p.id),
        tx,
      );

      const sortedPermissions: PermissionDto[] = [...resolvedPermissions]
        .sort((a, b) => a.key.localeCompare(b.key))
        .map((p) => ({
          id: p.id,
          resource: p.resource,
          action: p.action,
          key: p.key,
          description: p.description,
        }));

      await this.businessAuditLogger.append(
        {
          actorId: command.actor.userId,
          action: 'ROLE_CREATED',
          resourceType: 'Role',
          resourceId: role.id,
          payloadAfter: {
            name: role.name,
            slug: role.slug,
            description: role.description,
            isSystem: false,
            isActive: true,
            permissionKeys: sortedPermissions.map((p) => p.key),
          },
          ipAddress: command.ipAddress ?? null,
          userAgent: command.userAgent ?? null,
        },
        tx,
      );

      return {
        id: role.id,
        name: role.name,
        slug: role.slug,
        description: role.description,
        isSystem: role.isSystem,
        isActive: role.isActive,
        createdAt: role.createdAt,
        updatedAt: role.updatedAt,
        permissions: sortedPermissions,
      };
    });
  }
}
