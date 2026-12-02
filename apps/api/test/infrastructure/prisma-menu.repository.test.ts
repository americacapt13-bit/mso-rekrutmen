import 'reflect-metadata';
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert';
import { randomUUID } from 'node:crypto';
import { Test } from '@nestjs/testing';
import { AppModule } from '../../src/app.module';
import type { MenuRecord } from '../../src/application/ports';
import {
  PrismaService,
  PrismaUnitOfWork,
} from '../../src/infrastructure/database';
import { MENU_REPOSITORY_PORT } from '../../src/infrastructure/di/port.tokens';
import {
  filterAccessibleMenuRecords,
  PrismaMenuRepository,
} from '../../src/infrastructure/repositories';
import {
  FixtureTracker,
  verifyTargetDatabase,
} from '../integration/postgres-test-harness';

function mkMenu(
  overrides: Partial<MenuRecord> & Pick<MenuRecord, 'id' | 'label'>,
): MenuRecord {
  return {
    parentId: null,
    routeName: null,
    icon: null,
    sortOrder: 0,
    isVisible: true,
    isActive: true,
    requiredPermissionKeys: [],
    ...overrides,
  };
}

describe('Stage 3C.5-B — filterAccessibleMenuRecords Pure Tree Unit Tests', () => {
  it('enforces OR semantics, leaf vs container no-permission rules, and zero-permission user behavior', () => {
    const menus: MenuRecord[] = [
      mkMenu({ id: 'm-public-leaf', label: 'Home', routeName: 'home', sortOrder: 10 }),
      mkMenu({ id: 'm-container-empty', label: 'Empty Group', routeName: null, sortOrder: 20 }),
      mkMenu({
        id: 'm-or-leaf',
        label: 'Roles',
        parentId: 'm-container-empty',
        routeName: 'admin.roles',
        sortOrder: 10,
        requiredPermissionKeys: ['roles.read', 'roles.assign'],
      }),
    ];

    // User with 0 permissions sees ONLY routable no-permission leaf; container without accessible children is hidden
    const zeroPerm = filterAccessibleMenuRecords(menus, []);
    assert.deepStrictEqual(
      zeroPerm.map((m) => m.id),
      ['m-public-leaf'],
    );

    // User with ONLY 'roles.assign' (OR semantics) sees m-public-leaf + container + m-or-leaf
    const orPerm = filterAccessibleMenuRecords(menus, ['ROLES.ASSIGN']);
    assert.deepStrictEqual(
      orPerm.map((m) => m.id),
      ['m-public-leaf', 'm-or-leaf', 'm-container-empty'],
    );
  });

  it('prunes entire subtree when parent is inactive or hidden, prunes inactive/hidden submenus, prunes orphans & orphan grandchildren, and handles cycles safely', () => {
    const menus: MenuRecord[] = [
      // Inactive parent + active child + active grandchild
      mkMenu({ id: 'p-inactive', label: 'Inactive Root', isActive: false, sortOrder: 1 }),
      mkMenu({ id: 'c-under-inactive', parentId: 'p-inactive', label: 'Child', routeName: 'x', sortOrder: 1 }),
      mkMenu({ id: 'gc-under-inactive', parentId: 'c-under-inactive', label: 'Grandchild', routeName: 'y', sortOrder: 1 }),

      // Hidden parent + visible child
      mkMenu({ id: 'p-hidden', label: 'Hidden Root', isVisible: false, sortOrder: 2 }),
      mkMenu({ id: 'c-under-hidden', parentId: 'p-hidden', label: 'Visible Child', routeName: 'z', sortOrder: 1 }),

      // Active visible root -> inactive submenu -> active grandchild
      mkMenu({ id: 'p-valid', label: 'Valid Root', sortOrder: 3 }),
      mkMenu({ id: 'sub-inactive', parentId: 'p-valid', label: 'Sub Inactive', isActive: false, sortOrder: 1 }),
      mkMenu({ id: 'gc-under-sub-inactive', parentId: 'sub-inactive', label: 'GC', routeName: 'gc', sortOrder: 1 }),
      mkMenu({ id: 'sub-hidden', parentId: 'p-valid', label: 'Sub Hidden', isVisible: false, routeName: 'sh', sortOrder: 2 }),
      mkMenu({ id: 'sub-ok', parentId: 'p-valid', label: 'Sub OK', routeName: 'ok', sortOrder: 3, requiredPermissionKeys: ['vacancies.read'] }),

      // Orphan menu (missing parent) + grandchild of orphan
      mkMenu({ id: 'orphan-1', parentId: 'non-existent-parent', label: 'Orphan', routeName: 'o1', sortOrder: 4 }),
      mkMenu({ id: 'orphan-gc', parentId: 'orphan-1', label: 'Orphan GC', routeName: 'o2', sortOrder: 5 }),

      // Circular hierarchy (A -> B -> A, neither is root)
      mkMenu({ id: 'cyc-a', parentId: 'cyc-b', label: 'Cycle A', routeName: 'ca', sortOrder: 6 }),
      mkMenu({ id: 'cyc-b', parentId: 'cyc-a', label: 'Cycle B', routeName: 'cb', sortOrder: 7 }),
    ];

    const accessible = filterAccessibleMenuRecords(menus, ['vacancies.read']);
    // Both have sortOrder=3; 'Sub OK' < 'Valid Root' by label ASC
    assert.deepStrictEqual(
      accessible.map((m) => m.id),
      ['sub-ok', 'p-valid'],
    );
  });

  it('returns deterministic ordering: sortOrder ASC, label ASC, id ASC', () => {
    const menus: MenuRecord[] = [
      mkMenu({ id: 'b-id', label: 'Alpha', routeName: 'a2', sortOrder: 10 }),
      mkMenu({ id: 'a-id', label: 'Alpha', routeName: 'a1', sortOrder: 10 }),
      mkMenu({ id: 'c-id', label: 'Beta', routeName: 'b1', sortOrder: 10 }),
      mkMenu({ id: 'd-id', label: 'Zeta', routeName: 'z1', sortOrder: 5 }),
    ];

    const res = filterAccessibleMenuRecords(menus, []);
    assert.deepStrictEqual(
      res.map((m) => m.id),
      ['d-id', 'a-id', 'b-id', 'c-id'],
    );
  });
});

describe('Stage 3C.5-B — PrismaMenuRepository PostgreSQL Integration & DI Tests', () => {
  const tracker = new FixtureTracker();
  const createdMenuIds: string[] = [];
  let prisma: PrismaService;
  let uow: PrismaUnitOfWork;
  let repo: PrismaMenuRepository;

  before(async () => {
    prisma = new PrismaService();
    await prisma.$connect();
    await verifyTargetDatabase(prisma);
    uow = new PrismaUnitOfWork(prisma);
    repo = new PrismaMenuRepository(prisma);
  });

  after(async () => {
    try {
      if (createdMenuIds.length > 0) {
        await prisma.menuPermission.deleteMany({
          where: { menuId: { in: createdMenuIds } },
        });
        await prisma.menu.deleteMany({
          where: { id: { in: createdMenuIds } },
        });
      }
      await tracker.cleanup(prisma);
    } finally {
      await prisma.$disconnect();
    }
  });

  it('wires MENU_REPOSITORY_PORT to PrismaMenuRepository singleton in NestJS AppModule', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(PrismaService)
      .useValue({
        ping: async () => true,
        $connect: async () => undefined,
        $disconnect: async () => undefined,
      })
      .compile();

    try {
      const byToken = moduleRef.get(MENU_REPOSITORY_PORT);
      const byClass = moduleRef.get(PrismaMenuRepository);
      assert.strictEqual(byToken instanceof PrismaMenuRepository, true);
      assert.strictEqual(byToken, byClass);
    } finally {
      await moduleRef.close();
    }
  });

  it('persists hierarchy via saveHierarchy (with and without tx), returns hidden active menus in findAllActive(), filters correctly in findAccessibleMenus(), and rolls back on tx error', async () => {
    const permA = await tracker.createTestPermission(prisma, {
      resource: `menu_res_${randomUUID().slice(0, 6)}`,
      action: 'read',
    });
    const permB = await tracker.createTestPermission(prisma, {
      resource: `menu_res_${randomUUID().slice(0, 6)}`,
      action: 'manage',
    });

    const rootId = randomUUID();
    const visibleChildId = randomUUID();
    const hiddenActiveChildId = randomUUID();
    const inactiveChildId = randomUUID();
    createdMenuIds.push(
      rootId,
      visibleChildId,
      hiddenActiveChildId,
      inactiveChildId,
    );

    const hierarchy: MenuRecord[] = [
      // Intentionally place child before parent to verify topological ordering in saveHierarchy
      {
        id: visibleChildId,
        parentId: rootId,
        label: 'Visible Child',
        routeName: 'test.visible',
        icon: 'list',
        sortOrder: 10,
        isVisible: true,
        isActive: true,
        requiredPermissionKeys: [permA.key, permB.key],
      },
      {
        id: hiddenActiveChildId,
        parentId: rootId,
        label: 'Hidden Active Child',
        routeName: 'test.hidden',
        icon: 'eye-off',
        sortOrder: 20,
        isVisible: false,
        isActive: true,
        requiredPermissionKeys: [permA.key],
      },
      {
        id: inactiveChildId,
        parentId: rootId,
        label: 'Inactive Child',
        routeName: 'test.inactive',
        icon: 'x',
        sortOrder: 30,
        isVisible: true,
        isActive: false,
        requiredPermissionKeys: [permA.key],
      },
      {
        id: rootId,
        parentId: null,
        label: 'Test Container Root',
        routeName: null,
        icon: 'folder',
        sortOrder: 5,
        isVisible: true,
        isActive: true,
        requiredPermissionKeys: [],
      },
    ];

    // Save without explicit tx (internal transaction)
    await repo.saveHierarchy(hierarchy);

    // findAllActive() includes hiddenActiveChildId, excludes inactiveChildId
    const allActive = await repo.findAllActive();
    const activeIds = new Set(allActive.map((m) => m.id));
    assert.strictEqual(activeIds.has(rootId), true);
    assert.strictEqual(activeIds.has(visibleChildId), true);
    assert.strictEqual(activeIds.has(hiddenActiveChildId), true);
    assert.strictEqual(activeIds.has(inactiveChildId), false);

    // findAccessibleMenus([permB.key]) returns rootId + visibleChildId (OR semantics), excludes hidden & inactive
    const accessible = await repo.findAccessibleMenus([permB.key]);
    const accIds = accessible.map((m) => m.id);
    assert.strictEqual(accIds.includes(rootId), true);
    assert.strictEqual(accIds.includes(visibleChildId), true);
    assert.strictEqual(accIds.includes(hiddenActiveChildId), false);
    assert.strictEqual(accIds.includes(inactiveChildId), false);

    // findAccessibleMenus([]) excludes container root because no children are accessible
    const noPermMenus = await repo.findAccessibleMenus([]);
    assert.strictEqual(noPermMenus.some((m) => m.id === rootId), false);

    // Save inside explicit UnitOfWork tx that rolls back -> zero persistence
    const rolledBackId = randomUUID();
    await assert.rejects(() =>
      uow.execute(async (tx) => {
        await repo.saveHierarchy(
          [
            {
              id: rolledBackId,
              parentId: null,
              label: 'Should Rollback',
              routeName: 'rb',
              icon: null,
              sortOrder: 99,
              isVisible: true,
              isActive: true,
              requiredPermissionKeys: [permA.key],
            },
          ],
          tx,
        );
        throw new Error('FORCE_ROLLBACK');
      }),
    );

    const dbRolledBack = await prisma.menu.findUnique({
      where: { id: rolledBackId },
    });
    assert.strictEqual(dbRolledBack, null);
  });
});
