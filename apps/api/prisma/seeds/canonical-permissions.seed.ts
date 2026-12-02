import { Prisma, PrismaClient } from '@prisma/client';

export interface CanonicalPermissionDefinition {
  readonly resource: string;
  readonly action: string;
  readonly key: string;
  readonly description: string;
}

/**
 * Official 41 Canonical Permissions Catalog from docs/RBAC.md Section 3.A.
 */
export const CANONICAL_PERMISSIONS: readonly CanonicalPermissionDefinition[] = [
  // dashboard (1)
  {
    resource: 'dashboard',
    action: 'read',
    key: 'dashboard.read',
    description: 'Melihat dashboard metrik dan ringkasan KPI',
  },
  // departments (2)
  {
    resource: 'departments',
    action: 'read',
    key: 'departments.read',
    description: 'Melihat daftar dan detail departemen',
  },
  {
    resource: 'departments',
    action: 'manage',
    key: 'departments.manage',
    description:
      'Membuat, mengubah, dan mengaktifkan/menonaktifkan departemen',
  },
  // vacancies (7)
  {
    resource: 'vacancies',
    action: 'read',
    key: 'vacancies.read',
    description: 'Melihat daftar dan detail lowongan internal',
  },
  {
    resource: 'vacancies',
    action: 'create',
    key: 'vacancies.create',
    description: 'Membuat draft lowongan baru',
  },
  {
    resource: 'vacancies',
    action: 'update',
    key: 'vacancies.update',
    description: 'Memperbarui informasi umum lowongan',
  },
  {
    resource: 'vacancies',
    action: 'publish',
    key: 'vacancies.publish',
    description: 'Memublikasikan draft lowongan (DRAFT -> PUBLISHED)',
  },
  {
    resource: 'vacancies',
    action: 'unpublish',
    key: 'vacancies.unpublish',
    description: 'Mengembalikan lowongan aktif ke draft (PUBLISHED -> DRAFT)',
  },
  {
    resource: 'vacancies',
    action: 'close',
    key: 'vacancies.close',
    description: 'Menutup lowongan secara manual (PUBLISHED -> CLOSED)',
  },
  {
    resource: 'vacancies',
    action: 'archive',
    key: 'vacancies.archive',
    description: 'Mengarsipkan lowongan yang telah ditutup (CLOSED -> ARCHIVED)',
  },
  // candidates (4)
  {
    resource: 'candidates',
    action: 'read',
    key: 'candidates.read',
    description:
      'Melihat daftar dan ringkasan profil kandidat (tanpa data sensitif PII)',
  },
  {
    resource: 'candidates',
    action: 'read_pii',
    key: 'candidates.read_pii',
    description:
      'Mengakses data pribadi sensitif kandidat (telepon, tanggal lahir, alamat, unduh CV)',
  },
  {
    resource: 'candidates',
    action: 'update_email',
    key: 'candidates.update_email',
    description: 'Mengoreksi email kandidat dengan pencatatan audit log',
  },
  {
    resource: 'candidates',
    action: 'export',
    key: 'candidates.export',
    description: 'Mengekspor data profil kandidat',
  },
  // applications (5)
  {
    resource: 'applications',
    action: 'read',
    key: 'applications.read',
    description: 'Melihat berkas dan riwayat lamaran masuk',
  },
  {
    resource: 'applications',
    action: 'screening',
    key: 'applications.screening',
    description: 'Melakukan screening awal berkas lamaran',
  },
  {
    resource: 'applications',
    action: 'assign_recruiter',
    key: 'applications.assign_recruiter',
    description: 'Menugaskan recruiter penanggung jawab lamaran',
  },
  {
    resource: 'applications',
    action: 'update_stage',
    key: 'applications.update_stage',
    description: 'Mengubah tahapan seleksi lamaran (SUBMITTED s.d. HIRED)',
  },
  {
    resource: 'applications',
    action: 'reject',
    key: 'applications.reject',
    description: 'Menolak lamaran kandidat (transisi ke status terminal REJECTED)',
  },
  // interviews (7)
  {
    resource: 'interviews',
    action: 'read',
    key: 'interviews.read',
    description: 'Melihat jadwal dan agenda interview',
  },
  {
    resource: 'interviews',
    action: 'schedule',
    key: 'interviews.schedule',
    description: 'Menjadwalkan sesi interview dan menugaskan interviewer',
  },
  {
    resource: 'interviews',
    action: 'reschedule',
    key: 'interviews.reschedule',
    description: 'Menjadwalkan ulang waktu/lokasi sesi interview',
  },
  {
    resource: 'interviews',
    action: 'cancel',
    key: 'interviews.cancel',
    description: 'Membatalkan sesi interview dengan menyertakan alasan resmi',
  },
  {
    resource: 'interviews',
    action: 'read_feedback',
    key: 'interviews.read_feedback',
    description: 'Melihat lembar penilaian/evaluasi interview',
  },
  {
    resource: 'interviews',
    action: 'submit_feedback',
    key: 'interviews.submit_feedback',
    description:
      'Mengirimkan lembar penilaian feedback interview yang ditugaskan',
  },
  {
    resource: 'interviews',
    action: 'revise_feedback',
    key: 'interviews.revise_feedback',
    description: 'Mengajukan revisi evaluasi melalui append-only revision ledger',
  },
  // reports (2)
  {
    resource: 'reports',
    action: 'read',
    key: 'reports.read',
    description: 'Melihat laporan analitik rekrutmen dan funnel konversi',
  },
  {
    resource: 'reports',
    action: 'export',
    key: 'reports.export',
    description: 'Mengunduh file laporan rekrutmen (CSV/Excel/PDF)',
  },
  // users (4)
  {
    resource: 'users',
    action: 'read',
    key: 'users.read',
    description: 'Melihat daftar akun pengguna internal',
  },
  {
    resource: 'users',
    action: 'manage',
    key: 'users.manage',
    description: 'Membuat dan memperbarui akun pengguna internal',
  },
  {
    resource: 'users',
    action: 'deactivate',
    key: 'users.deactivate',
    description: 'Menonaktifkan akun pengguna internal dan mencabut sesi',
  },
  {
    resource: 'users',
    action: 'suspend',
    key: 'users.suspend',
    description: 'Membekukan akun pengguna internal atas alasan keamanan',
  },
  // roles (3)
  {
    resource: 'roles',
    action: 'read',
    key: 'roles.read',
    description: 'Melihat daftar role dan pemetaan permission',
  },
  {
    resource: 'roles',
    action: 'manage',
    key: 'roles.manage',
    description: 'Mengelola definisi custom roles dan pemetaan permission katalog',
  },
  {
    resource: 'roles',
    action: 'assign',
    key: 'roles.assign',
    description: 'Menetapkan atau mencabut role pada akun pengguna internal',
  },
  // permissions (1)
  {
    resource: 'permissions',
    action: 'read',
    key: 'permissions.read',
    description: 'Melihat katalog seluruh permission sistem',
  },
  // menus (2)
  {
    resource: 'menus',
    action: 'read',
    key: 'menus.read',
    description: 'Melihat struktur hierarki menu navigasi',
  },
  {
    resource: 'menus',
    action: 'manage',
    key: 'menus.manage',
    description:
      'Mengatur konfigurasi label, ikon, urutan, dan visibilitas menu',
  },
  // audit_logs (1)
  {
    resource: 'audit_logs',
    action: 'read',
    key: 'audit_logs.read',
    description: 'Membaca riwayat Business Audit Log',
  },
  // security_logs (1)
  {
    resource: 'security_logs',
    action: 'read',
    key: 'security_logs.read',
    description: 'Membaca riwayat Security Event Log',
  },
  // system_settings (1)
  {
    resource: 'system_settings',
    action: 'manage',
    key: 'system_settings.manage',
    description: 'Mengatur konfigurasi global sistem',
  },
] as const;

export const SYSTEM_ROLE_SLUGS = [
  'super-admin',
  'hr-manager',
  'recruiter',
  'interviewer',
  'management',
] as const;

export type SystemRoleSlug = (typeof SYSTEM_ROLE_SLUGS)[number];

/**
 * Default Role-Permission Matrix from docs/RBAC.md Section 3.B:
 * - super-admin: 41
 * - hr-manager: 30 (28 default + 2 conditional)
 * - recruiter: 22 (20 default + 2 conditional)
 * - interviewer: 7 (1 default + 6 scoped)
 * - management: 6
 */
export const DEFAULT_ROLE_PERMISSION_MATRIX: Readonly<
  Record<SystemRoleSlug, readonly string[]>
> = {
  'super-admin': CANONICAL_PERMISSIONS.map((p) => p.key),
  'hr-manager': [
    'dashboard.read',
    'departments.read',
    'departments.manage',
    'vacancies.read',
    'vacancies.create',
    'vacancies.update',
    'vacancies.publish',
    'vacancies.unpublish',
    'vacancies.close',
    'vacancies.archive',
    'candidates.read',
    'candidates.read_pii',
    'candidates.update_email',
    'candidates.export',
    'applications.read',
    'applications.screening',
    'applications.assign_recruiter',
    'applications.update_stage',
    'applications.reject',
    'interviews.read',
    'interviews.schedule',
    'interviews.reschedule',
    'interviews.cancel',
    'interviews.read_feedback',
    'interviews.submit_feedback',
    'reports.read',
    'reports.export',
    'users.read',
    'roles.assign',
    'audit_logs.read',
  ],
  recruiter: [
    'dashboard.read',
    'departments.read',
    'vacancies.read',
    'vacancies.create',
    'vacancies.update',
    'vacancies.publish',
    'vacancies.unpublish',
    'vacancies.close',
    'candidates.read',
    'candidates.read_pii',
    'candidates.update_email',
    'applications.read',
    'applications.screening',
    'applications.update_stage',
    'applications.reject',
    'interviews.read',
    'interviews.schedule',
    'interviews.reschedule',
    'interviews.cancel',
    'interviews.read_feedback',
    'interviews.submit_feedback',
    'reports.read',
  ],
  interviewer: [
    'dashboard.read',
    'candidates.read',
    'applications.read',
    'interviews.read',
    'interviews.read_feedback',
    'interviews.submit_feedback',
    'interviews.revise_feedback',
  ],
  management: [
    'dashboard.read',
    'departments.read',
    'vacancies.read',
    'applications.read',
    'reports.read',
    'reports.export',
  ],
};

export interface SeedPermissionsResult {
  readonly upsertedCount: number;
}

export interface RoleSeedOutcome {
  readonly roleSlug: SystemRoleSlug;
  readonly insertedCount: number;
  readonly skippedBecauseAlreadyConfigured: boolean;
}

export interface SeedRolePermissionsResult {
  readonly outcomes: readonly RoleSeedOutcome[];
}

/**
 * Idempotently upserts all 41 canonical permissions by unique key inside a single
 * atomic database transaction so a mid-seed failure never leaves a partial catalog.
 * Updates only description; never deletes existing or custom permissions.
 */
export async function seedPermissions(
  prisma: PrismaClient,
): Promise<SeedPermissionsResult> {
  await prisma.$transaction(
    async (tx) => {
      for (const perm of CANONICAL_PERMISSIONS) {
        await tx.permission.upsert({
          where: { key: perm.key },
          create: {
            resource: perm.resource,
            action: perm.action,
            key: perm.key,
            description: perm.description,
          },
          update: {
            description: perm.description,
          },
        });
      }
    },
    { maxWait: 5000, timeout: 15000 },
  );

  return { upsertedCount: CANONICAL_PERMISSIONS.length };
}

/**
 * Seeds default role_permissions atomically per system role (OQ-3C5-01 Option A):
 * - Acquires a FOR UPDATE row lock on each system role inside its own transaction
 *   to serialize concurrent seed executions safely.
 * - `super-admin`: always ensures all 41 canonical permissions via skipDuplicates.
 * - Non-Super-Admin system roles: seeds default matrix ONLY when existing count === 0.
 * - Never touches custom roles and never deletes existing assignments.
 */
export async function seedRolePermissions(
  prisma: PrismaClient,
): Promise<SeedRolePermissionsResult> {
  const outcomes: RoleSeedOutcome[] = [];

  for (const roleSlug of SYSTEM_ROLE_SLUGS) {
    const targetKeys = DEFAULT_ROLE_PERMISSION_MATRIX[roleSlug];

    const outcome = await prisma.$transaction(
      async (tx) => {
        const lockedRoles = await tx.$queryRaw<
          Array<{ id: string; slug: string }>
        >(
          Prisma.sql`
            SELECT id, slug
            FROM roles
            WHERE slug = ${roleSlug} AND is_system = true
            FOR UPDATE
          `,
        );

        const roleRow = lockedRoles[0];
        if (!roleRow) {
          throw new Error(
            `Required system role "${roleSlug}" was not found during role-permission seeding.`,
          );
        }

        if (roleSlug !== 'super-admin') {
          const existingCount = await tx.rolePermission.count({
            where: { roleId: roleRow.id },
          });
          if (existingCount > 0) {
            return {
              roleSlug,
              insertedCount: 0,
              skippedBecauseAlreadyConfigured: true,
            };
          }
        }

        const permissions = await tx.permission.findMany({
          where: { key: { in: [...targetKeys] } },
          select: { id: true, key: true },
        });

        if (permissions.length !== targetKeys.length) {
          const found = new Set(permissions.map((p) => p.key));
          const missing = targetKeys.find((k) => !found.has(k));
          throw new Error(
            `Canonical permission "${String(missing)}" not found while seeding role "${roleSlug}".`,
          );
        }

        const created = await tx.rolePermission.createMany({
          data: permissions.map((p) => ({
            roleId: roleRow.id,
            permissionId: p.id,
          })),
          skipDuplicates: true,
        });

        return {
          roleSlug,
          insertedCount: created.count,
          skippedBecauseAlreadyConfigured: false,
        };
      },
      { maxWait: 5000, timeout: 10000 },
    );

    outcomes.push(outcome);
  }

  return { outcomes };
}
