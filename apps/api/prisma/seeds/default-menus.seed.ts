import { Prisma, PrismaClient } from '@prisma/client';

const MENU_SEED_LOCK_NAMESPACE = 1042;
const MENU_SEED_LOCK_KEY = 2;

export interface DefaultMenuDefinition {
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

/**
 * Default Menu Hierarchy strictly derived from docs/RBAC.md Section 5.
 * Uses stable deterministic UUIDs. Bootstrapped ONLY when `menus` table is completely empty (OQ-3C5-02 Option A).
 */
export const DEFAULT_MENUS: readonly DefaultMenuDefinition[] = [
  // 1. Dashboard
  {
    id: '00000000-0000-4000-a000-000000000001',
    parentId: null,
    label: 'Dashboard',
    routeName: 'dashboard',
    icon: 'layout-dashboard',
    sortOrder: 10,
    isVisible: true,
    isActive: true,
    requiredPermissionKeys: ['dashboard.read'],
  },
  // 2. Manajemen Lowongan
  {
    id: '00000000-0000-4000-a000-000000000002',
    parentId: null,
    label: 'Manajemen Lowongan',
    routeName: null,
    icon: 'briefcase',
    sortOrder: 20,
    isVisible: true,
    isActive: true,
    requiredPermissionKeys: [],
  },
  {
    id: '00000000-0000-4000-a000-000000000021',
    parentId: '00000000-0000-4000-a000-000000000002',
    label: 'Daftar Lowongan',
    routeName: 'vacancies.list',
    icon: 'list',
    sortOrder: 10,
    isVisible: true,
    isActive: true,
    requiredPermissionKeys: ['vacancies.read'],
  },
  {
    id: '00000000-0000-4000-a000-000000000022',
    parentId: '00000000-0000-4000-a000-000000000002',
    label: 'Buat Lowongan',
    routeName: 'vacancies.create',
    icon: 'plus-circle',
    sortOrder: 20,
    isVisible: true,
    isActive: true,
    requiredPermissionKeys: ['vacancies.create'],
  },
  {
    id: '00000000-0000-4000-a000-000000000023',
    parentId: '00000000-0000-4000-a000-000000000002',
    label: 'Departemen',
    routeName: 'departments.list',
    icon: 'building',
    sortOrder: 30,
    isVisible: true,
    isActive: true,
    requiredPermissionKeys: ['departments.read'],
  },
  // 3. Manajemen Kandidat
  {
    id: '00000000-0000-4000-a000-000000000003',
    parentId: null,
    label: 'Manajemen Kandidat',
    routeName: null,
    icon: 'users',
    sortOrder: 30,
    isVisible: true,
    isActive: true,
    requiredPermissionKeys: [],
  },
  {
    id: '00000000-0000-4000-a000-000000000031',
    parentId: '00000000-0000-4000-a000-000000000003',
    label: 'Daftar Kandidat',
    routeName: 'candidates.list',
    icon: 'user-check',
    sortOrder: 10,
    isVisible: true,
    isActive: true,
    requiredPermissionKeys: ['candidates.read'],
  },
  {
    id: '00000000-0000-4000-a000-000000000032',
    parentId: '00000000-0000-4000-a000-000000000003',
    label: 'Lamaran Masuk',
    routeName: 'applications.list',
    icon: 'inbox',
    sortOrder: 20,
    isVisible: true,
    isActive: true,
    requiredPermissionKeys: ['applications.read'],
  },
  {
    id: '00000000-0000-4000-a000-000000000033',
    parentId: '00000000-0000-4000-a000-000000000003',
    label: 'Pipeline Seleksi',
    routeName: 'applications.pipeline',
    icon: 'kanban',
    sortOrder: 30,
    isVisible: true,
    isActive: true,
    requiredPermissionKeys: ['applications.read'],
  },
  // 4. Interview
  {
    id: '00000000-0000-4000-a000-000000000004',
    parentId: null,
    label: 'Interview',
    routeName: null,
    icon: 'calendar',
    sortOrder: 40,
    isVisible: true,
    isActive: true,
    requiredPermissionKeys: [],
  },
  {
    id: '00000000-0000-4000-a000-000000000041',
    parentId: '00000000-0000-4000-a000-000000000004',
    label: 'Jadwal Interview',
    routeName: 'interviews.schedule',
    icon: 'clock',
    sortOrder: 10,
    isVisible: true,
    isActive: true,
    requiredPermissionKeys: ['interviews.read'],
  },
  {
    id: '00000000-0000-4000-a000-000000000042',
    parentId: '00000000-0000-4000-a000-000000000004',
    label: 'Evaluasi Interview',
    routeName: 'interviews.feedback',
    icon: 'clipboard-check',
    sortOrder: 20,
    isVisible: true,
    isActive: true,
    requiredPermissionKeys: [
      'interviews.read_feedback',
      'interviews.submit_feedback',
    ],
  },
  // 5. Laporan
  {
    id: '00000000-0000-4000-a000-000000000005',
    parentId: null,
    label: 'Laporan',
    routeName: 'reports.overview',
    icon: 'bar-chart-2',
    sortOrder: 50,
    isVisible: true,
    isActive: true,
    requiredPermissionKeys: ['reports.read'],
  },
  // 6. Pengaturan Sistem
  {
    id: '00000000-0000-4000-a000-000000000006',
    parentId: null,
    label: 'Pengaturan Sistem',
    routeName: null,
    icon: 'settings',
    sortOrder: 60,
    isVisible: true,
    isActive: true,
    requiredPermissionKeys: [],
  },
  {
    id: '00000000-0000-4000-a000-000000000061',
    parentId: '00000000-0000-4000-a000-000000000006',
    label: 'Manajemen User',
    routeName: 'admin.users',
    icon: 'user-cog',
    sortOrder: 10,
    isVisible: true,
    isActive: true,
    requiredPermissionKeys: ['users.read'],
  },
  {
    id: '00000000-0000-4000-a000-000000000062',
    parentId: '00000000-0000-4000-a000-000000000006',
    label: 'Role & Permission',
    routeName: 'admin.roles',
    icon: 'shield',
    sortOrder: 20,
    isVisible: true,
    isActive: true,
    requiredPermissionKeys: ['roles.read', 'roles.assign'],
  },
  {
    id: '00000000-0000-4000-a000-000000000063',
    parentId: '00000000-0000-4000-a000-000000000006',
    label: 'Manajemen Menu',
    routeName: 'admin.menus',
    icon: 'menu',
    sortOrder: 30,
    isVisible: true,
    isActive: true,
    requiredPermissionKeys: ['menus.read'],
  },
  {
    id: '00000000-0000-4000-a000-000000000064',
    parentId: '00000000-0000-4000-a000-000000000006',
    label: 'Audit Log',
    routeName: 'admin.audit-logs',
    icon: 'file-text',
    sortOrder: 40,
    isVisible: true,
    isActive: true,
    requiredPermissionKeys: ['audit_logs.read', 'security_logs.read'],
  },
] as const;

export interface SeedDefaultMenusResult {
  readonly seeded: boolean;
  readonly menusCreated: number;
  readonly menuPermissionsCreated: number;
}

/**
 * Bootstraps the default menu hierarchy atomically ONLY when the `menus` table is completely empty
 * (OQ-3C5-02 Option A).
 *
 * Concurrency note: `pg_advisory_xact_lock(1042, 2)` serializes concurrent bootstrap/seed
 * processes acquiring the same lock key `(1042, 2)`. Default menu seeding is an operational
 * bootstrap step intended to run during provisioning BEFORE the API serves administrative
 * Menu Management write traffic; any future admin menu write use case that could race with
 * bootstrap must either run strictly post-provisioning or coordinate on the same lock key.
 *
 * Never overwrites admin customizations and never resurrects deleted menus on re-run.
 */
export async function seedDefaultMenus(
  prisma: PrismaClient,
): Promise<SeedDefaultMenusResult> {
  return prisma.$transaction(
    async (tx) => {
      await tx.$queryRaw(
        Prisma.sql`SELECT pg_advisory_xact_lock(${MENU_SEED_LOCK_NAMESPACE}::int4, ${MENU_SEED_LOCK_KEY}::int4)::text AS lock_acquired`,
      );

      const existingCount = await tx.menu.count();
      if (existingCount > 0) {
        return {
          seeded: false,
          menusCreated: 0,
          menuPermissionsCreated: 0,
        };
      }

      const requiredKeys = Array.from(
        new Set(DEFAULT_MENUS.flatMap((m) => m.requiredPermissionKeys)),
      );
      const permissions = await tx.permission.findMany({
        where: { key: { in: requiredKeys } },
        select: { id: true, key: true },
      });

      const permissionIdByKey = new Map<string, string>();
      for (const p of permissions) {
        permissionIdByKey.set(p.key, p.id);
      }

      for (const key of requiredKeys) {
        if (!permissionIdByKey.has(key)) {
          throw new Error(
            `Canonical permission "${key}" not found while seeding default menus.`,
          );
        }
      }

      // Insert roots first, then children, to satisfy parent_id FK deterministically
      const roots = DEFAULT_MENUS.filter((m) => m.parentId === null);
      const children = DEFAULT_MENUS.filter((m) => m.parentId !== null);

      for (const menu of [...roots, ...children]) {
        await tx.menu.create({
          data: {
            id: menu.id,
            parentId: menu.parentId,
            label: menu.label,
            routeName: menu.routeName,
            icon: menu.icon,
            sortOrder: menu.sortOrder,
            isVisible: menu.isVisible,
            isActive: menu.isActive,
          },
        });
      }

      const menuPermissionRows: Array<{ menuId: string; permissionId: string }> =
        [];
      for (const menu of DEFAULT_MENUS) {
        for (const key of menu.requiredPermissionKeys) {
          const permissionId = permissionIdByKey.get(key);
          if (permissionId) {
            menuPermissionRows.push({ menuId: menu.id, permissionId });
          }
        }
      }

      const createdPerms =
        menuPermissionRows.length > 0
          ? await tx.menuPermission.createMany({
              data: menuPermissionRows,
              skipDuplicates: true,
            })
          : { count: 0 };

      return {
        seeded: true,
        menusCreated: DEFAULT_MENUS.length,
        menuPermissionsCreated: createdPerms.count,
      };
    },
    { maxWait: 5000, timeout: 10000 },
  );
}
