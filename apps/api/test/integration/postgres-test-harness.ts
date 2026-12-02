import assert from 'node:assert';
import { randomUUID } from 'node:crypto';
import { UserStatus } from '@prisma/client';
import {
  PrismaService,
  PrismaUnitOfWork,
} from '../../src/infrastructure/database';
import {
  PrismaBusinessAuditLogRepository,
  PrismaPermissionRepository,
  PrismaRoleRepository,
  PrismaSecurityEventLogRepository,
  PrismaUserRepository,
} from '../../src/infrastructure/repositories';
import {
  CryptoIdGenerator,
  SystemClockAdapter,
} from '../../src/infrastructure/services';
import {
  AssignUserRolesUseCase,
  CreateCustomRoleUseCase,
  DeactivateCustomRoleUseCase,
  DeleteCustomRoleUseCase,
  GetRoleDetailUseCase,
  GetUserEffectivePermissionsUseCase,
  GetUserRolesUseCase,
  ListPermissionsUseCase,
  ListRolesUseCase,
  RevokeUserRoleUseCase,
  UpdateCustomRoleUseCase,
  UpdateRolePermissionsUseCase,
} from '../../src/modules/access-management/application';

export interface Deferred<T = void> {
  readonly promise: Promise<T>;
  readonly resolve: (value: T | PromiseLike<T>) => void;
  readonly reject: (reason?: unknown) => void;
}

export function createDeferred<T = void>(): Deferred<T> {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

export async function withTimeout<T>(
  promise: Promise<T>,
  ms: number,
  label: string,
): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          reject(new Error(`Timeout after ${ms}ms waiting for: ${label}`));
        }, ms);
      }),
    ]);
  } finally {
    if (timer) {
      clearTimeout(timer);
    }
  }
}

export interface IndependentAdapterContext {
  readonly prisma: PrismaService;
  readonly unitOfWork: PrismaUnitOfWork;
  readonly userRepo: PrismaUserRepository;
  readonly roleRepo: PrismaRoleRepository;
  readonly permissionRepo: PrismaPermissionRepository;
  readonly businessAuditRepo: PrismaBusinessAuditLogRepository;
  readonly securityEventRepo: PrismaSecurityEventLogRepository;
  readonly idGenerator: CryptoIdGenerator;
  readonly clock: SystemClockAdapter;
  readonly useCases: {
    readonly listPermissions: ListPermissionsUseCase;
    readonly getRoleDetail: GetRoleDetailUseCase;
    readonly listRoles: ListRolesUseCase;
    readonly createCustomRole: CreateCustomRoleUseCase;
    readonly updateCustomRole: UpdateCustomRoleUseCase;
    readonly deactivateCustomRole: DeactivateCustomRoleUseCase;
    readonly deleteCustomRole: DeleteCustomRoleUseCase;
    readonly updateRolePermissions: UpdateRolePermissionsUseCase;
    readonly getUserRoles: GetUserRolesUseCase;
    readonly getUserEffectivePermissions: GetUserEffectivePermissionsUseCase;
    readonly assignUserRoles: AssignUserRolesUseCase;
    readonly revokeUserRole: RevokeUserRoleUseCase;
  };
  disconnect(): Promise<void>;
}

export async function createIndependentAdapterContext(): Promise<IndependentAdapterContext> {
  const prisma = new PrismaService();
  await prisma.$connect();

  const unitOfWork = new PrismaUnitOfWork(prisma);
  const userRepo = new PrismaUserRepository(prisma);
  const roleRepo = new PrismaRoleRepository(prisma);
  const permissionRepo = new PrismaPermissionRepository(prisma);
  const businessAuditRepo = new PrismaBusinessAuditLogRepository(prisma);
  const securityEventRepo = new PrismaSecurityEventLogRepository(prisma);
  const idGenerator = new CryptoIdGenerator();
  const clock = new SystemClockAdapter();

  return {
    prisma,
    unitOfWork,
    userRepo,
    roleRepo,
    permissionRepo,
    businessAuditRepo,
    securityEventRepo,
    idGenerator,
    clock,
    useCases: {
      listPermissions: new ListPermissionsUseCase(permissionRepo),
      getRoleDetail: new GetRoleDetailUseCase(roleRepo, permissionRepo),
      listRoles: new ListRolesUseCase(roleRepo),
      createCustomRole: new CreateCustomRoleUseCase(
        unitOfWork,
        roleRepo,
        permissionRepo,
        businessAuditRepo,
        idGenerator,
        clock,
      ),
      updateCustomRole: new UpdateCustomRoleUseCase(
        unitOfWork,
        roleRepo,
        permissionRepo,
        businessAuditRepo,
        clock,
      ),
      deactivateCustomRole: new DeactivateCustomRoleUseCase(
        unitOfWork,
        roleRepo,
        businessAuditRepo,
        clock,
      ),
      deleteCustomRole: new DeleteCustomRoleUseCase(
        unitOfWork,
        roleRepo,
        businessAuditRepo,
      ),
      updateRolePermissions: new UpdateRolePermissionsUseCase(
        unitOfWork,
        roleRepo,
        permissionRepo,
        businessAuditRepo,
        clock,
      ),
      getUserRoles: new GetUserRolesUseCase(userRepo, roleRepo),
      getUserEffectivePermissions: new GetUserEffectivePermissionsUseCase(
        userRepo,
        roleRepo,
        permissionRepo,
      ),
      assignUserRoles: new AssignUserRolesUseCase(
        unitOfWork,
        userRepo,
        roleRepo,
        businessAuditRepo,
        securityEventRepo,
      ),
      revokeUserRole: new RevokeUserRoleUseCase(
        unitOfWork,
        userRepo,
        roleRepo,
        businessAuditRepo,
        securityEventRepo,
      ),
    },
    disconnect: async () => {
      await prisma.$disconnect();
    },
  };
}

export interface DatabaseIdentity {
  readonly db: string;
  readonly schema: string;
  readonly addr: string;
  readonly port: number;
}

const PERMITTED_LOCAL_SERVER_ADDRS = new Set([
  '127.0.0.1/32',
  '127.0.0.1',
  '::1/128',
  '::1',
]);

export async function verifyTargetDatabase(
  prisma: PrismaService,
): Promise<DatabaseIdentity> {
  const rows = await prisma.$queryRaw<
    Array<{
      db: string;
      schema: string;
      addr: string | null;
      port: number | null;
    }>
  >`
    SELECT
      current_database() AS db,
      current_schema() AS schema,
      inet_server_addr()::text AS addr,
      inet_server_port() AS port
  `;
  const row = rows[0];
  assert.ok(row, 'Database identity query must return one row.');
  assert.strictEqual(
    row.db,
    'mso_recruitment',
    `Expected target database "mso_recruitment", got "${row.db}".`,
  );
  assert.strictEqual(
    row.schema,
    'public',
    `Expected target schema "public", got "${row.schema}".`,
  );
  assert.ok(
    row.addr && PERMITTED_LOCAL_SERVER_ADDRS.has(row.addr),
    `Expected local development PostgreSQL server address (127.0.0.1 or ::1), got "${String(row.addr)}".`,
  );
  assert.strictEqual(
    Number(row.port),
    5432,
    `Expected PostgreSQL port 5432, got ${String(row.port)}.`,
  );

  return {
    db: row.db,
    schema: row.schema,
    addr: row.addr,
    port: Number(row.port),
  };
}

export async function waitForAdvisoryLockContention(
  prisma: PrismaService,
  classid: number,
  objid: number,
  maxAttempts = 40,
  intervalMs = 15,
): Promise<boolean> {
  for (let i = 0; i < maxAttempts; i++) {
    const waitingRows = await prisma.$queryRaw<Array<{ cnt: bigint }>>`
      SELECT COUNT(*) AS cnt
      FROM pg_locks
      WHERE locktype = 'advisory'
        AND granted = false
        AND classid = ${classid}
        AND objid = ${objid}
    `;
    if (Number(waitingRows[0]?.cnt ?? 0) > 0) {
      return true;
    }
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  return false;
}

export class FixtureTracker {
  public readonly userIds = new Set<string>();
  public readonly roleIds = new Set<string>();
  public readonly permissionIds = new Set<string>();
  public readonly auditResourceIds = new Set<string>();
  public readonly auditActorIds = new Set<string>();
  public readonly securityUserIds = new Set<string>();

  public async createTestUser(
    prisma: PrismaService,
    overrides?: {
      id?: string;
      status?: UserStatus;
      deletedAt?: Date | null;
      emailPrefix?: string;
      name?: string;
    },
  ): Promise<{ id: string; email: string; name: string; status: UserStatus }> {
    const id = overrides?.id ?? randomUUID();
    const short = id.slice(0, 8);
    const email = `${overrides?.emailPrefix ?? 'it-user'}-${short}-${randomUUID().slice(0, 6)}@mso-test.local`;
    const name = overrides?.name ?? `Integration User ${short}`;
    const status = overrides?.status ?? UserStatus.ACTIVE;

    await prisma.user.create({
      data: {
        id,
        email,
        username: `it_${id.replace(/-/g, '').slice(0, 20)}`,
        name,
        status,
        deletedAt: overrides?.deletedAt ?? null,
      },
    });

    this.userIds.add(id);
    this.auditActorIds.add(id);
    this.auditResourceIds.add(id);
    this.securityUserIds.add(id);

    return { id, email, name, status };
  }

  public async createTestRole(
    prisma: PrismaService,
    overrides?: {
      id?: string;
      slug?: string;
      name?: string;
      isSystem?: boolean;
      isActive?: boolean;
      description?: string | null;
    },
  ): Promise<{ id: string; slug: string; name: string }> {
    const id = overrides?.id ?? randomUUID();
    const short = id.replace(/-/g, '').slice(0, 12);
    const slug = overrides?.slug ?? `it-role-${short}`;
    const name = overrides?.name ?? `IT Role ${short}`;

    await prisma.role.create({
      data: {
        id,
        name,
        slug,
        description: overrides?.description ?? 'Integration test role',
        isSystem: overrides?.isSystem ?? false,
        isActive: overrides?.isActive ?? true,
      },
    });

    this.roleIds.add(id);
    this.auditResourceIds.add(id);

    return { id, slug, name };
  }

  public async createTestPermission(
    prisma: PrismaService,
    overrides?: {
      id?: string;
      resource?: string;
      action?: string;
      key?: string;
      description?: string | null;
    },
  ): Promise<{ id: string; key: string; resource: string; action: string }> {
    const id = overrides?.id ?? randomUUID();
    const short = id.replace(/-/g, '').slice(0, 10);
    const resource = overrides?.resource ?? `it_res_${short}`;
    const action = overrides?.action ?? 'read';
    const key = overrides?.key ?? `${resource}.${action}`;

    await prisma.permission.create({
      data: {
        id,
        resource,
        action,
        key,
        description: overrides?.description ?? 'Integration test permission',
      },
    });

    this.permissionIds.add(id);

    return { id, key, resource, action };
  }

  public trackRoleId(roleId: string): void {
    this.roleIds.add(roleId);
    this.auditResourceIds.add(roleId);
  }

  public trackAuditResourceId(resourceId: string): void {
    this.auditResourceIds.add(resourceId);
  }

  public async cleanup(prisma: PrismaService): Promise<void> {
    const userIds = Array.from(this.userIds);
    const roleIds = Array.from(this.roleIds);
    const permissionIds = Array.from(this.permissionIds);
    const auditResourceIds = Array.from(this.auditResourceIds);
    const auditActorIds = Array.from(this.auditActorIds);
    const securityUserIds = Array.from(this.securityUserIds);

    if (auditActorIds.length > 0 || auditResourceIds.length > 0) {
      await prisma.businessAuditLog.deleteMany({
        where: {
          OR: [
            ...(auditActorIds.length > 0
              ? [{ actorId: { in: auditActorIds } }]
              : []),
            ...(auditResourceIds.length > 0
              ? [{ resourceId: { in: auditResourceIds } }]
              : []),
          ],
        },
      });
    }

    if (securityUserIds.length > 0) {
      await prisma.securityEventLog.deleteMany({
        where: { userId: { in: securityUserIds } },
      });
    }

    if (userIds.length > 0 || roleIds.length > 0) {
      await prisma.userRole.deleteMany({
        where: {
          OR: [
            ...(userIds.length > 0 ? [{ userId: { in: userIds } }] : []),
            ...(roleIds.length > 0 ? [{ roleId: { in: roleIds } }] : []),
          ],
        },
      });
    }

    if (roleIds.length > 0 || permissionIds.length > 0) {
      await prisma.rolePermission.deleteMany({
        where: {
          OR: [
            ...(roleIds.length > 0 ? [{ roleId: { in: roleIds } }] : []),
            ...(permissionIds.length > 0
              ? [{ permissionId: { in: permissionIds } }]
              : []),
          ],
        },
      });
    }

    if (roleIds.length > 0) {
      await prisma.role.deleteMany({
        where: { id: { in: roleIds } },
      });
    }

    if (permissionIds.length > 0) {
      await prisma.permission.deleteMany({
        where: { id: { in: permissionIds } },
      });
    }

    if (userIds.length > 0) {
      await prisma.user.deleteMany({
        where: { id: { in: userIds } },
      });
    }
  }
}
