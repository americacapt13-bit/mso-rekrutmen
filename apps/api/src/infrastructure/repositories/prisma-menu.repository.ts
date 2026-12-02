import { Inject, Injectable } from '@nestjs/common';
import {
  EntityNotFoundException,
  IMenuRepository,
  ITransactionContext,
  MenuRecord,
} from '../../application/ports';
import {
  mapPrismaDatabaseError,
  PrismaService,
  resolvePrismaClient,
} from '../database';

interface PrismaMenuWithPermissions {
  readonly id: string;
  readonly parentId: string | null;
  readonly label: string;
  readonly routeName: string | null;
  readonly icon: string | null;
  readonly sortOrder: number;
  readonly isVisible: boolean;
  readonly isActive: boolean;
  readonly menuPermissions: ReadonlyArray<{
    readonly permission: { readonly key: string };
  }>;
}

function compareMenuRecords(a: MenuRecord, b: MenuRecord): number {
  if (a.sortOrder !== b.sortOrder) {
    return a.sortOrder - b.sortOrder;
  }
  const labelCmp = a.label.localeCompare(b.label);
  if (labelCmp !== 0) {
    return labelCmp;
  }
  return a.id.localeCompare(b.id);
}

function toMenuRecord(row: PrismaMenuWithPermissions): MenuRecord {
  const requiredPermissionKeys = Array.from(
    new Set(row.menuPermissions.map((mp) => mp.permission.key)),
  ).sort();

  return {
    id: row.id,
    parentId: row.parentId,
    label: row.label,
    routeName: row.routeName,
    icon: row.icon,
    sortOrder: row.sortOrder,
    isVisible: row.isVisible,
    isActive: row.isActive,
    requiredPermissionKeys,
  };
}

/**
 * Pure tree-filtering resolver for `findAccessibleMenus`:
 * - Traverses strictly from valid roots (`parentId === null`) downward so orphans
 *   and grandchildren under inactive/hidden/missing ancestors are never returned.
 * - Uses OR semantics on `requiredPermissionKeys`.
 * - Menus with empty `requiredPermissionKeys`:
 *     - Routable leaf (`routeName !== null`): directly accessible to all authenticated users.
 *     - Container (`routeName === null`): shown only if >= 1 descendant is accessible.
 * - Guards against circular hierarchy via `visiting` Set.
 * - Output is deterministically ordered: `sortOrder ASC, label ASC, id ASC`.
 */
export function filterAccessibleMenuRecords(
  activeVisibleMenus: readonly MenuRecord[],
  permissionKeys: readonly string[],
): MenuRecord[] {
  const permSet = new Set(
    permissionKeys
      .map((k) => k.trim().toLowerCase())
      .filter((k) => k.length > 0),
  );

  const validById = new Map<string, MenuRecord>();
  for (const menu of activeVisibleMenus) {
    if (menu.isActive && menu.isVisible) {
      validById.set(menu.id, menu);
    }
  }

  const childrenByParentId = new Map<string, MenuRecord[]>();
  const validRoots: MenuRecord[] = [];

  for (const menu of validById.values()) {
    if (menu.parentId === null) {
      validRoots.push(menu);
    } else if (validById.has(menu.parentId) && menu.parentId !== menu.id) {
      const list = childrenByParentId.get(menu.parentId);
      if (list) {
        list.push(menu);
      } else {
        childrenByParentId.set(menu.parentId, [menu]);
      }
    }
    // Nodes whose parentId is missing/inactive/hidden are intentionally omitted (orphan pruning)
  }

  validRoots.sort(compareMenuRecords);
  for (const children of childrenByParentId.values()) {
    children.sort(compareMenuRecords);
  }

  const includedIds = new Set<string>();
  const visiting = new Set<string>();

  const hasDirectAccess = (menu: MenuRecord): boolean => {
    if (menu.requiredPermissionKeys.length === 0) {
      return menu.routeName !== null;
    }
    return menu.requiredPermissionKeys.some((key) =>
      permSet.has(key.trim().toLowerCase()),
    );
  };

  const evaluateNode = (node: MenuRecord): boolean => {
    if (visiting.has(node.id)) {
      return false;
    }
    visiting.add(node.id);

    const children = childrenByParentId.get(node.id) ?? [];
    let hasAccessibleChild = false;
    for (const child of children) {
      if (evaluateNode(child)) {
        hasAccessibleChild = true;
      }
    }

    visiting.delete(node.id);

    const accessible = hasDirectAccess(node) || hasAccessibleChild;
    if (accessible) {
      includedIds.add(node.id);
    }
    return accessible;
  };

  for (const root of validRoots) {
    evaluateNode(root);
  }

  const result: MenuRecord[] = [];
  for (const id of includedIds) {
    const record = validById.get(id);
    if (record) {
      result.push(record);
    }
  }

  return result.sort(compareMenuRecords);
}

/**
 * Prisma adapter implementing frozen `IMenuRepository`.
 */
@Injectable()
export class PrismaMenuRepository implements IMenuRepository {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  public async findAllActive(): Promise<MenuRecord[]> {
    try {
      const rows = await this.prisma.menu.findMany({
        where: { isActive: true },
        include: {
          menuPermissions: {
            include: { permission: { select: { key: true } } },
          },
        },
        orderBy: [{ sortOrder: 'asc' }, { label: 'asc' }, { id: 'asc' }],
      });
      return rows.map(toMenuRecord).sort(compareMenuRecords);
    } catch (error) {
      throw mapPrismaDatabaseError(error);
    }
  }

  public async findAccessibleMenus(
    permissionKeys: readonly string[],
  ): Promise<MenuRecord[]> {
    try {
      const rows = await this.prisma.menu.findMany({
        where: { isActive: true, isVisible: true },
        include: {
          menuPermissions: {
            include: { permission: { select: { key: true } } },
          },
        },
        orderBy: [{ sortOrder: 'asc' }, { label: 'asc' }, { id: 'asc' }],
      });
      return filterAccessibleMenuRecords(rows.map(toMenuRecord), permissionKeys);
    } catch (error) {
      throw mapPrismaDatabaseError(error);
    }
  }

  public async saveHierarchy(
    menus: readonly MenuRecord[],
    tx?: ITransactionContext,
  ): Promise<void> {
    if (menus.length === 0) {
      return;
    }

    const executeSave = async (
      client: ReturnType<typeof resolvePrismaClient>,
    ): Promise<void> => {
      // Validate no direct self-references
      for (const menu of menus) {
        if (menu.parentId !== null && menu.parentId === menu.id) {
          throw new Error(
            `Menu "${menu.id}" cannot reference itself as parent.`,
          );
        }
      }

      // Resolve all required permission keys
      const normalizedKeys = Array.from(
        new Set(
          menus.flatMap((m) =>
            m.requiredPermissionKeys.map((k) => k.trim().toLowerCase()),
          ),
        ),
      );
      const permissionIdByKey = new Map<string, string>();
      if (normalizedKeys.length > 0) {
        const foundPerms = await client.permission.findMany({
          where: { key: { in: normalizedKeys } },
          select: { id: true, key: true },
        });
        for (const p of foundPerms) {
          permissionIdByKey.set(p.key, p.id);
        }
        for (const key of normalizedKeys) {
          if (!permissionIdByKey.has(key)) {
            throw new EntityNotFoundException('Permission', key);
          }
        }
      }

      // Topological ordering: upsert parents before children
      const remaining = new Map(menus.map((m) => [m.id, m]));
      const persisted = new Set<string>();
      const ordered: MenuRecord[] = [];

      while (remaining.size > 0) {
        let progressed = false;
        for (const [id, menu] of remaining.entries()) {
          if (
            menu.parentId === null ||
            persisted.has(menu.parentId) ||
            !remaining.has(menu.parentId)
          ) {
            ordered.push(menu);
            persisted.add(id);
            remaining.delete(id);
            progressed = true;
          }
        }
        if (!progressed) {
          throw new Error('Circular parent-child hierarchy detected in menus.');
        }
      }

      for (const menu of ordered) {
        await client.menu.upsert({
          where: { id: menu.id },
          create: {
            id: menu.id,
            parentId: menu.parentId,
            label: menu.label,
            routeName: menu.routeName,
            icon: menu.icon,
            sortOrder: menu.sortOrder,
            isVisible: menu.isVisible,
            isActive: menu.isActive,
          },
          update: {
            parentId: menu.parentId,
            label: menu.label,
            routeName: menu.routeName,
            icon: menu.icon,
            sortOrder: menu.sortOrder,
            isVisible: menu.isVisible,
            isActive: menu.isActive,
          },
        });

        await client.menuPermission.deleteMany({
          where: { menuId: menu.id },
        });

        const uniquePermIds = Array.from(
          new Set(
            menu.requiredPermissionKeys.map(
              (k) => permissionIdByKey.get(k.trim().toLowerCase()) as string,
            ),
          ),
        );

        if (uniquePermIds.length > 0) {
          await client.menuPermission.createMany({
            data: uniquePermIds.map((permissionId) => ({
              menuId: menu.id,
              permissionId,
            })),
            skipDuplicates: true,
          });
        }
      }
    };

    try {
      if (tx) {
        await executeSave(resolvePrismaClient(this.prisma, tx));
      } else {
        await this.prisma.$transaction(async (txClient) => {
          await executeSave(txClient);
        });
      }
    } catch (error) {
      throw mapPrismaDatabaseError(error);
    }
  }
}
