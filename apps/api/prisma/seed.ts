import { PrismaClient } from '@prisma/client';
import {
  seedPermissions,
  seedRolePermissions,
} from './seeds/canonical-permissions.seed';
import { seedDefaultMenus } from './seeds/default-menus.seed';

const prisma = new PrismaClient();

export interface SystemRoleDefinition {
  name: string;
  slug: string;
  description: string;
  isSystem: boolean;
  isActive: boolean;
}

/**
 * Initial 5 Internal System Roles for MVP.
 * Candidate is explicitly excluded (candidates do not have accounts/roles).
 */
export const INITIAL_SYSTEM_ROLES: readonly SystemRoleDefinition[] = [
  {
    name: 'Super Admin',
    slug: 'super-admin',
    description: 'Full system administration, security, and access control',
    isSystem: true,
    isActive: true,
  },
  {
    name: 'HR Manager',
    slug: 'hr-manager',
    description: 'Recruitment workflow oversight, stage decisions, and department coordination',
    isSystem: true,
    isActive: true,
  },
  {
    name: 'Recruiter',
    slug: 'recruiter',
    description: 'Candidate screening, application pipeline management, and interview coordination',
    isSystem: true,
    isActive: true,
  },
  {
    name: 'Interviewer',
    slug: 'interviewer',
    description: 'Conducting candidate interviews and submitting structured evaluation feedback',
    isSystem: true,
    isActive: true,
  },
  {
    name: 'Management',
    slug: 'management',
    description: 'Executive reporting, recruitment analytics, and hiring overview',
    isSystem: true,
    isActive: true,
  },
] as const;

export async function seedRoles(): Promise<{ createdCount: number; updatedCount: number }> {
  console.log('[Seed] Seeding initial system roles...');
  let createdCount = 0;
  let updatedCount = 0;

  for (const roleDef of INITIAL_SYSTEM_ROLES) {
    const existing = await prisma.role.findUnique({
      where: { slug: roleDef.slug },
    });

    if (existing) {
      await prisma.role.update({
        where: { slug: roleDef.slug },
        data: {
          name: roleDef.name,
          description: roleDef.description,
          isSystem: true,
        },
      });
      updatedCount++;
    } else {
      await prisma.role.create({
        data: {
          name: roleDef.name,
          slug: roleDef.slug,
          description: roleDef.description,
          isSystem: true,
          isActive: true,
        },
      });
      createdCount++;
    }
  }

  console.log(
    `[Seed] System roles seeded successfully. Created: ${createdCount}, Updated: ${updatedCount}`
  );
  return { createdCount, updatedCount };
}

async function main() {
  try {
    await seedRoles();
    const permResult = await seedPermissions(prisma);
    console.log(
      `[Seed] Canonical permissions seeded. Upserted: ${permResult.upsertedCount}`,
    );
    const rpResult = await seedRolePermissions(prisma);
    for (const outcome of rpResult.outcomes) {
      console.log(
        `[Seed] Role "${outcome.roleSlug}": inserted=${outcome.insertedCount}, skipped=${outcome.skippedBecauseAlreadyConfigured}`,
      );
    }
    const menuResult = await seedDefaultMenus(prisma);
    console.log(
      `[Seed] Default menus: seeded=${menuResult.seeded}, menusCreated=${menuResult.menusCreated}, menuPermissionsCreated=${menuResult.menuPermissionsCreated}`,
    );
  } catch (error) {
    console.error('[Seed] Error during database seeding:', error);
    process.exit(1);
  } finally {
    await prisma.$disconnect();
  }
}

if (require.main === module) {
  main();
}
