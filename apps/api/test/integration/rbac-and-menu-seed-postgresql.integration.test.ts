import 'reflect-metadata';
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert';
import { randomUUID } from 'node:crypto';
import { Prisma, type PrismaClient } from '@prisma/client';
import { PrismaService } from '../../src/infrastructure/database';
import {
  CANONICAL_PERMISSIONS,
  DEFAULT_ROLE_PERMISSION_MATRIX,
  seedPermissions,
  seedRolePermissions,
  SYSTEM_ROLE_SLUGS,
} from '../../prisma/seeds/canonical-permissions.seed';
import {
  DEFAULT_MENUS,
  seedDefaultMenus,
} from '../../prisma/seeds/default-menus.seed';
import {
  FixtureTracker,
  verifyTargetDatabase,
} from './postgres-test-harness';

interface OwnershipRecorder {
  readonly createdPermissionIds: Set<string>;
  readonly createdRolePermissionPairs: Map<
    string,
    { roleId: string; permissionId: string }
  >;
  readonly createdMenuIds: Set<string>;
}

/**
 * Wraps a real PrismaClient with a test-only transactional Proxy that proves exact
 * row ownership directly from PostgreSQL write-path results (NO before/after snapshot diffing):
 * - `permission.upsert` -> `INSERT ... ON CONFLICT (key) DO UPDATE ... RETURNING id, (xmax = 0) AS inserted`
 *   Records `id` ONLY when `inserted === true` (MVCC proof that THIS statement created the row).
 * - `rolePermission.createMany` -> `INSERT ... ON CONFLICT (role_id, permission_id) DO NOTHING RETURNING role_id, permission_id`
 *   Records ONLY pairs returned by `RETURNING` (proof that THIS statement inserted the pair).
 * - `menu.create` -> records `created.id` directly from the returned created row.
 */
function createOwnershipTrackingPrisma(
  basePrisma: PrismaClient,
  recorder: OwnershipRecorder,
): PrismaClient {
  return new Proxy(basePrisma, {
    get(target, prop, receiver) {
      if (prop === '$transaction') {
        return (fn: (tx: unknown) => Promise<unknown>, options?: unknown) =>
          target.$transaction(
            async (realTx) => {
              const trackedTx = new Proxy(realTx, {
                get(txTarget, txProp, txReceiver) {
                  if (txProp === 'permission') {
                    return new Proxy(txTarget.permission, {
                      get(pTarget, pProp, pReceiver) {
                        if (pProp === 'upsert') {
                          return async (args: {
                            create: {
                              resource: string;
                              action: string;
                              key: string;
                              description?: string | null;
                            };
                            update: { description?: string | null };
                          }) => {
                            const rows = await txTarget.$queryRaw<
                              Array<{ id: string; inserted: boolean }>
                            >(Prisma.sql`
                              INSERT INTO permissions (resource, action, key, description, created_at, updated_at)
                              VALUES (
                                ${args.create.resource},
                                ${args.create.action},
                                ${args.create.key},
                                ${args.create.description ?? null},
                                NOW(),
                                NOW()
                              )
                              ON CONFLICT (key) DO UPDATE
                              SET description = EXCLUDED.description,
                                  updated_at = NOW()
                              RETURNING id, (xmax = 0) AS inserted
                            `);
                            const row = rows[0];
                            if (row?.inserted) {
                              recorder.createdPermissionIds.add(row.id);
                            }
                            return row;
                          };
                        }
                        return Reflect.get(pTarget, pProp, pReceiver);
                      },
                    });
                  }

                  if (txProp === 'rolePermission') {
                    return new Proxy(txTarget.rolePermission, {
                      get(rpTarget, rpProp, rpReceiver) {
                        if (rpProp === 'createMany') {
                          return async (args: {
                            data: Array<{
                              roleId: string;
                              permissionId: string;
                            }>;
                            skipDuplicates?: boolean;
                          }) => {
                            if (!args.data || args.data.length === 0) {
                              return { count: 0 };
                            }
                            const values = Prisma.join(
                              args.data.map(
                                (item) =>
                                  Prisma.sql`(${item.roleId}::uuid, ${item.permissionId}::uuid, NOW())`,
                              ),
                            );
                            const inserted = await txTarget.$queryRaw<
                              Array<{ roleId: string; permissionId: string }>
                            >(Prisma.sql`
                              INSERT INTO role_permissions (role_id, permission_id, created_at)
                              VALUES ${values}
                              ON CONFLICT (role_id, permission_id) DO NOTHING
                              RETURNING role_id AS "roleId", permission_id AS "permissionId"
                            `);
                            for (const pair of inserted) {
                              recorder.createdRolePermissionPairs.set(
                                `${pair.roleId}:${pair.permissionId}`,
                                pair,
                              );
                            }
                            return { count: inserted.length };
                          };
                        }
                        return Reflect.get(rpTarget, rpProp, rpReceiver);
                      },
                    });
                  }

                  if (txProp === 'menu') {
                    return new Proxy(txTarget.menu, {
                      get(mTarget, mProp, mReceiver) {
                        if (mProp === 'create') {
                          return async (
                            args: Parameters<typeof mTarget.create>[0],
                          ) => {
                            const created = await mTarget.create(args);
                            recorder.createdMenuIds.add(created.id);
                            return created;
                          };
                        }
                        return Reflect.get(mTarget, mProp, mReceiver);
                      },
                    });
                  }

                  return Reflect.get(txTarget, txProp, txReceiver);
                },
              });
              return fn(trackedTx);
            },
            options as Parameters<typeof target.$transaction>[1],
          );
      }
      return Reflect.get(target, prop, receiver);
    },
  }) as unknown as PrismaClient;
}

describe('Stage 3C.5-B — Canonical Permissions & Default Menu Seed PostgreSQL Integration Tests', () => {
  const tracker = new FixtureTracker();
  const ownership: OwnershipRecorder = {
    createdPermissionIds: new Set<string>(),
    createdRolePermissionPairs: new Map(),
    createdMenuIds: new Set<string>(),
  };

  let prisma: PrismaService;
  let trackedPrisma: PrismaClient;

  before(async () => {
    prisma = new PrismaService();
    await prisma.$connect();
    await verifyTargetDatabase(prisma);
    trackedPrisma = createOwnershipTrackingPrisma(prisma, ownership);
  });

  after(async () => {
    try {
      // 1. Delete ONLY menus proven created by this test run
      if (ownership.createdMenuIds.size > 0) {
        const ids = Array.from(ownership.createdMenuIds);
        await prisma.menuPermission.deleteMany({
          where: { menuId: { in: ids } },
        });
        await prisma.menu.deleteMany({
          where: { id: { in: ids } },
        });
      }

      // 2. Delete ONLY (roleId, permissionId) pairs proven inserted by PostgreSQL RETURNING
      for (const pair of ownership.createdRolePermissionPairs.values()) {
        await prisma.rolePermission.deleteMany({
          where: {
            roleId: pair.roleId,
            permissionId: pair.permissionId,
          },
        });
      }

      // 3. Delete ONLY permissions proven inserted by PostgreSQL (xmax = 0)
      if (ownership.createdPermissionIds.size > 0) {
        await prisma.permission.deleteMany({
          where: { id: { in: Array.from(ownership.createdPermissionIds) } },
        });
      }

      // 4. Delete explicitly tracked custom fixtures
      await tracker.cleanup(prisma);
    } finally {
      await prisma.$disconnect();
    }
  });

  it('1. validates canonical catalog integrity (exact 41 unique permissions & matrix counts 41/30/22/7/6)', () => {
    assert.strictEqual(CANONICAL_PERMISSIONS.length, 41);
    assert.strictEqual(
      new Set(CANONICAL_PERMISSIONS.map((p) => p.key)).size,
      41,
    );
    assert.strictEqual(DEFAULT_ROLE_PERMISSION_MATRIX['super-admin'].length, 41);
    assert.strictEqual(DEFAULT_ROLE_PERMISSION_MATRIX['hr-manager'].length, 30);
    assert.strictEqual(DEFAULT_ROLE_PERMISSION_MATRIX.recruiter.length, 22);
    assert.strictEqual(DEFAULT_ROLE_PERMISSION_MATRIX.interviewer.length, 7);
    assert.strictEqual(DEFAULT_ROLE_PERMISSION_MATRIX.management.length, 6);
  });

  it('2. seedDefaultMenus() rejects and leaves zero partial menus when required canonical permissions are missing', async () => {
    assert.strictEqual(await prisma.menu.count(), 0);
    const existingCanonicalCount = await prisma.permission.count({
      where: { key: { in: CANONICAL_PERMISSIONS.map((p) => p.key) } },
    });
    assert.strictEqual(
      existingCanonicalCount,
      0,
      'Expected 0 pre-existing canonical permissions before seedPermissions() runs.',
    );

    await assert.rejects(
      () => seedDefaultMenus(trackedPrisma),
      /Canonical permission ".*" not found while seeding default menus\./,
    );

    assert.strictEqual(await prisma.menu.count(), 0);
    assert.strictEqual(await prisma.menuPermission.count(), 0);
    assert.strictEqual(ownership.createdMenuIds.size, 0);
  });

  it('3. seeds 41 canonical permissions atomically & role matrix idempotently with PostgreSQL RETURNING/xmax ownership proof, preserves custom fixtures & customizations, and handles concurrent seed safely', async () => {
    // Custom fixtures tracked separately by FixtureTracker
    const customPerm = await tracker.createTestPermission(prisma, {
      resource: `custom_res_${randomUUID().slice(0, 6)}`,
      action: 'execute',
    });
    const customRole = await tracker.createTestRole(prisma, {
      slug: `custom-role-${randomUUID().slice(0, 8)}`,
      name: 'Custom Seed Guard Role',
      isSystem: false,
      isActive: true,
    });
    await prisma.rolePermission.create({
      data: { roleId: customRole.id, permissionId: customPerm.id },
    });

    // First seedPermissions inserts 41 rows (xmax = 0 -> 41 tracked)
    const p1 = await seedPermissions(trackedPrisma);
    assert.strictEqual(p1.upsertedCount, 41);
    assert.strictEqual(ownership.createdPermissionIds.size, 41);

    // Second seedPermissions updates existing rows (xmax != 0 -> 0 new IDs added)
    const countBeforeSecondSeed = ownership.createdPermissionIds.size;
    const p2 = await seedPermissions(trackedPrisma);
    assert.strictEqual(p2.upsertedCount, 41);
    assert.strictEqual(
      ownership.createdPermissionIds.size,
      countBeforeSecondSeed,
    );

    // Custom permission is NEVER in canonical ownership set and stays intact
    assert.strictEqual(ownership.createdPermissionIds.has(customPerm.id), false);
    assert.ok(
      await prisma.permission.findUnique({ where: { id: customPerm.id } }),
    );

    // Run concurrent seedRolePermissions across two independent PrismaClients (both ownership-tracked)
    const prisma2 = new PrismaService();
    await prisma2.$connect();
    const trackedPrisma2 = createOwnershipTrackingPrisma(prisma2, ownership);
    try {
      const [res1, res2] = await Promise.all([
        seedRolePermissions(trackedPrisma),
        seedRolePermissions(trackedPrisma2),
      ]);
      const totalInsertedAcrossBoth = [
        ...res1.outcomes,
        ...res2.outcomes,
      ].reduce((sum, o) => sum + o.insertedCount, 0);
      // Exactly 41 + 30 + 22 + 7 + 6 = 106 pairs inserted across the two concurrent runs
      assert.strictEqual(totalInsertedAcrossBoth, 106);
      assert.strictEqual(ownership.createdRolePermissionPairs.size, 106);
    } finally {
      await prisma2.$disconnect();
    }

    // Verify exact counts for all 5 system roles
    const systemRoles = await prisma.role.findMany({
      where: { slug: { in: [...SYSTEM_ROLE_SLUGS] } },
      select: { id: true, slug: true },
    });
    const expectedCounts: Record<string, number> = {
      'super-admin': 41,
      'hr-manager': 30,
      recruiter: 22,
      interviewer: 7,
      management: 6,
    };
    for (const [slug, expected] of Object.entries(expectedCounts)) {
      const role = systemRoles.find((r) => r.slug === slug);
      assert.ok(role);
      const cnt = await prisma.rolePermission.count({
        where: { roleId: role.id },
      });
      assert.strictEqual(cnt, expected);
    }

    // Customize non-Super-Admin system role (recruiter): keep only 1 permission
    const recruiterRole = systemRoles.find((r) => r.slug === 'recruiter');
    assert.ok(recruiterRole);
    const allRecruiterRps = await prisma.rolePermission.findMany({
      where: { roleId: recruiterRole.id },
    });
    const toRemove = allRecruiterRps.slice(1).map((r) => r.permissionId);
    await prisma.rolePermission.deleteMany({
      where: { roleId: recruiterRole.id, permissionId: { in: toRemove } },
    });
    assert.strictEqual(
      await prisma.rolePermission.count({
        where: { roleId: recruiterRole.id },
      }),
      1,
    );

    // Re-run seedRolePermissions -> recruiter stays at 1 (OQ-3C5-01 Option A), custom role untouched
    const rerun = await seedRolePermissions(trackedPrisma);
    const recOutcome = rerun.outcomes.find((o) => o.roleSlug === 'recruiter');
    assert.strictEqual(recOutcome?.skippedBecauseAlreadyConfigured, true);
    assert.strictEqual(
      await prisma.rolePermission.count({
        where: { roleId: recruiterRole.id },
      }),
      1,
    );
    assert.strictEqual(
      await prisma.rolePermission.count({ where: { roleId: customRole.id } }),
      1,
    );
  });

  it('4. seedDefaultMenus() rolls back ALL 18 inserted menu rows atomically when menuPermission insert fails mid-transaction', async () => {
    assert.strictEqual(await prisma.menu.count(), 0);
    let menuCreatesExecuted = 0;

    const failingPrisma = new Proxy(prisma, {
      get(target, prop, receiver) {
        if (prop === '$transaction') {
          return (
            fn: (tx: unknown) => Promise<unknown>,
            options?: unknown,
          ) =>
            target.$transaction(
              async (realTx) => {
                const proxiedTx = new Proxy(realTx, {
                  get(txTarget, txProp, txReceiver) {
                    if (txProp === 'menu') {
                      return new Proxy(txTarget.menu, {
                        get(mTarget, mProp, mReceiver) {
                          if (mProp === 'create') {
                            return async (args: unknown) => {
                              menuCreatesExecuted += 1;
                              return mTarget.create(
                                args as Parameters<typeof mTarget.create>[0],
                              );
                            };
                          }
                          return Reflect.get(mTarget, mProp, mReceiver);
                        },
                      });
                    }
                    if (txProp === 'menuPermission') {
                      return new Proxy(txTarget.menuPermission, {
                        get(mpTarget, mpProp, mpReceiver) {
                          if (mpProp === 'createMany') {
                            return async () => {
                              throw new Error(
                                'SIMULATED_MID_TX_MENU_PERMISSION_FAILURE',
                              );
                            };
                          }
                          return Reflect.get(mpTarget, mpProp, mpReceiver);
                        },
                      });
                    }
                    return Reflect.get(txTarget, txProp, txReceiver);
                  },
                });
                return fn(proxiedTx);
              },
              options as Parameters<typeof target.$transaction>[1],
            );
        }
        return Reflect.get(target, prop, receiver);
      },
    }) as unknown as PrismaClient;

    await assert.rejects(
      () => seedDefaultMenus(failingPrisma),
      /SIMULATED_MID_TX_MENU_PERMISSION_FAILURE/,
    );

    assert.strictEqual(menuCreatesExecuted, DEFAULT_MENUS.length);
    assert.strictEqual(await prisma.menu.count(), 0);
    assert.strictEqual(await prisma.menuPermission.count(), 0);
    assert.strictEqual(ownership.createdMenuIds.size, 0);
  });

  it('5. bootstraps default menus atomically ONLY when empty, preserves admin edits, and NEVER resurrects deleted menus on re-seed (OQ-3C5-02 Option A)', async () => {
    assert.strictEqual(await prisma.menu.count(), 0);

    const first = await seedDefaultMenus(trackedPrisma);
    assert.strictEqual(first.seeded, true);
    assert.strictEqual(first.menusCreated, DEFAULT_MENUS.length);
    assert.ok(first.menuPermissionsCreated > 0);
    assert.strictEqual(ownership.createdMenuIds.size, DEFAULT_MENUS.length);
    assert.strictEqual(await prisma.menu.count(), DEFAULT_MENUS.length);

    // Second run is a no-op
    const second = await seedDefaultMenus(trackedPrisma);
    assert.strictEqual(second.seeded, false);
    assert.strictEqual(second.menusCreated, 0);

    // Admin renames a menu and deletes another menu
    const dashboardMenu = DEFAULT_MENUS[0];
    const lastChildMenu = DEFAULT_MENUS[DEFAULT_MENUS.length - 1];

    await prisma.menu.update({
      where: { id: dashboardMenu.id },
      data: { label: 'Executive Dashboard (Custom)' },
    });
    await prisma.menu.delete({ where: { id: lastChildMenu.id } });

    // Re-run seedDefaultMenus -> customization stays, deleted menu is NOT resurrected
    const third = await seedDefaultMenus(trackedPrisma);
    assert.strictEqual(third.seeded, false);

    const dbDashboard = await prisma.menu.findUnique({
      where: { id: dashboardMenu.id },
    });
    assert.strictEqual(dbDashboard?.label, 'Executive Dashboard (Custom)');

    const dbDeleted = await prisma.menu.findUnique({
      where: { id: lastChildMenu.id },
    });
    assert.strictEqual(dbDeleted, null);
    assert.strictEqual(await prisma.menu.count(), DEFAULT_MENUS.length - 1);
  });
});
