import { IPermissionRepository } from '../../../../application/ports';
import { PermissionDeniedException } from '../../domain';
import {
  ListPermissionsQuery,
  ListPermissionsResult,
  PermissionDto,
} from '../dtos/access-management.dtos';

/**
 * Retrieves the canonical system permission catalog, optionally filtered by resource.
 * Enforces default-deny via canonical 'permissions.read' permission.
 */
export class ListPermissionsUseCase {
  constructor(private readonly permissionRepo: IPermissionRepository) {}

  public async execute(
    query: ListPermissionsQuery,
  ): Promise<ListPermissionsResult> {
    if (!query.actor.effectivePermissions.includes('permissions.read')) {
      throw new PermissionDeniedException('permissions.read');
    }

    const allPermissions = await this.permissionRepo.findAll();
    const normalizedResource = query.resource?.trim().toLowerCase();

    const filtered = normalizedResource
      ? allPermissions.filter((p) => p.resource === normalizedResource)
      : allPermissions;

    const items: PermissionDto[] = [...filtered]
      .sort((a, b) => a.key.localeCompare(b.key))
      .map((p) => ({
        id: p.id,
        resource: p.resource,
        action: p.action,
        key: p.key,
        description: p.description,
      }));

    return { items };
  }
}
