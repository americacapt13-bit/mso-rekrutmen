import { describe, it } from 'node:test';
import assert from 'node:assert';

import {
  ActorContext,
  BusinessAuditLogEntry,
  DuplicateResourceException,
  EntityNotFoundException,
  IBusinessAuditLogRepository,
  IClockPort,
  IIdGenerator,
  IPermissionRepository,
  IRoleRepository,
  ISecurityEventLogRepository,
  ITransactionContext,
  IUnitOfWork,
  IUserRepository,
  PaginatedResult,
  RoleFilterParams,
  SecurityEventLogEntry,
} from '../../src/application/ports';
import {
  CannotAssignSuperAdminException,
  Permission,
  PermissionDeniedException,
  Role,
  RoleAssignmentUnauthorizedException,
  SystemRoleModificationException,
} from '../../src/modules/access-management/domain';
import {
  EmailAddress,
  User,
  USER_STATUS,
  UserSuspendedException,
} from '../../src/modules/identity-access/domain';
import {
  AssignUserRolesUseCase,
  CreateCustomRoleUseCase,
  DeactivateCustomRoleUseCase,
  DeleteCustomRoleUseCase,
  GetRoleDetailUseCase,
  GetUserEffectivePermissionsUseCase,
  GetUserRolesUseCase,
  InactiveRoleAssignmentException,
  InvalidRoleInputException,
  LastSuperAdminProtectedException,
  ListPermissionsUseCase,
  ListRolesUseCase,
  RBAC_LOCK_NAMESPACE,
  RevokeUserRoleUseCase,
  RoleInUseException,
  SUPER_ADMIN_MEMBERSHIP_LOCK_KEY,
  UpdateCustomRoleUseCase,
  UpdateRolePermissionsUseCase,
} from '../../src/modules/access-management/application';

// --- Transaction-Safe Deep-Cloned Fake Repositories for Access Management ---

interface FakeTxContext extends ITransactionContext {
  readonly commitCallbacks: Array<() => void>;
  readonly stagedData: Map<symbol, unknown>;
  readonly lockEvents: string[];
}

class FakeAccessUnitOfWork implements IUnitOfWork {
  public rolledBackCount = 0;
  public readonly acquiredLocks: Array<{ key1: number; key2: number }> = [];
  public readonly lastLockEvents: string[] = [];
  private counter = 0;

  async execute<T>(work: (tx: ITransactionContext) => Promise<T>): Promise<T> {
    this.counter += 1;
    const tx: FakeTxContext = {
      transactionId: `am-tx-${this.counter}`,
      commitCallbacks: [],
      stagedData: new Map<symbol, unknown>(),
      lockEvents: [],
    };
    try {
      const result = await work(tx);
      for (const cb of tx.commitCallbacks) {
        cb();
      }
      this.lastLockEvents.splice(0, this.lastLockEvents.length, ...tx.lockEvents);
      tx.stagedData.clear();
      return result;
    } catch (err) {
      this.lastLockEvents.splice(0, this.lastLockEvents.length, ...tx.lockEvents);
      tx.commitCallbacks.length = 0;
      tx.stagedData.clear();
      this.rolledBackCount += 1;
      throw err;
    }
  }

  async acquireAdvisoryLock(
    key1: number,
    key2: number,
    tx: ITransactionContext,
  ): Promise<void> {
    this.acquiredLocks.push({ key1, key2 });
    if ('lockEvents' in tx) {
      (tx as FakeTxContext).lockEvents.push(`ADVISORY_LOCK:${key1}:${key2}`);
    }
  }
}

class FakeAccessSecurityEventLogger implements ISecurityEventLogRepository {
  public readonly entries: SecurityEventLogEntry[] = [];
  public failNextAppend = false;

  async append(
    entry: SecurityEventLogEntry,
    tx?: ITransactionContext,
  ): Promise<void> {
    if (this.failNextAppend) {
      this.failNextAppend = false;
      throw new Error('Simulated security event logger failure');
    }
    if (tx && 'commitCallbacks' in tx) {
      (tx as FakeTxContext).commitCallbacks.push(() => {
        this.entries.push(entry);
      });
    } else {
      this.entries.push(entry);
    }
  }
}

class FakeAccessUserRepository implements IUserRepository {
  public readonly users = new Map<string, User>();
  public readonly txIdsSeen: string[] = [];

  async findById(id: string): Promise<User | null> {
    return this.users.get(id) ?? null;
  }
  async findByIdForUpdate(
    id: string,
    tx: ITransactionContext,
  ): Promise<User | null> {
    this.txIdsSeen.push(tx.transactionId);
    if ('lockEvents' in tx) {
      (tx as FakeTxContext).lockEvents.push(`USER_FOR_UPDATE:${id}`);
    }
    return this.users.get(id) ?? null;
  }
  async findByEmail(): Promise<User | null> {
    return null;
  }
  async findByUsername(): Promise<User | null> {
    return null;
  }
  async save(user: User): Promise<void> {
    this.users.set(user.id, user);
  }
  async updateLastLogin(): Promise<void> {}
  async findPaginated() {
    return { items: [], totalCount: 0 };
  }
}

class FakeAccessAuditLogger implements IBusinessAuditLogRepository {
  public readonly entries: BusinessAuditLogEntry[] = [];
  public failNextAppend = false;

  async append(
    entry: BusinessAuditLogEntry,
    tx?: ITransactionContext,
  ): Promise<void> {
    if (this.failNextAppend) {
      this.failNextAppend = false;
      throw new Error('Simulated audit logger failure');
    }
    if (tx && 'commitCallbacks' in tx) {
      (tx as FakeTxContext).commitCallbacks.push(() => {
        this.entries.push(entry);
      });
    } else {
      this.entries.push(entry);
    }
  }
}

class FakeClock implements IClockPort {
  constructor(private current = new Date('2026-11-17T10:00:00.000Z')) {}
  now(): Date {
    return new Date(this.current.getTime());
  }
  advanceMinutes(mins: number): void {
    this.current = new Date(this.current.getTime() + mins * 60_000);
  }
}

class FakeIdGenerator implements IIdGenerator {
  private seq = 0;
  generateUuid(): string {
    this.seq += 1;
    return `00000000-0000-4000-8000-${String(this.seq).padStart(12, '0')}`;
  }
}

interface FakeAccessRoleState {
  readonly roles: Map<string, Role>;
  readonly userRoles: Map<string, Role[]>;
  readonly rolePermissions: Map<string, string[]>;
}

class FakeAccessRoleRepository implements IRoleRepository {
  public readonly roles = new Map<string, Role>();
  public readonly userRoles = new Map<string, Role[]>();
  public readonly rolePermissions = new Map<string, string[]>();
  public lastFindPaginatedParams: RoleFilterParams | null = null;
  public saveCalls = 0;
  public deleteCalls = 0;
  public findByIdForUpdateCalls = 0;
  public syncRolePermissionsCalls = 0;
  public assignUserRolesCalls = 0;
  public revokeUserRoleCalls = 0;
  public countActiveUsersByRoleSlugCalls = 0;
  public failNextSync = false;
  public readonly txIdsSeen: string[] = [];
  private readonly txStateKey = Symbol('FakeAccessRoleState');

  constructor(private readonly linkedUserRepo?: FakeAccessUserRepository) {}

  private clonePermission(p: Permission): Permission {
    return new Permission({
      id: p.id,
      resource: p.resource,
      action: p.action,
      description: p.description,
      createdAt: new Date(p.createdAt.getTime()),
    });
  }

  private cloneRole(role: Role): Role {
    return new Role({
      id: role.id,
      name: role.name,
      slug: role.slug,
      description: role.description,
      isSystem: role.isSystem,
      isActive: role.isActive,
      permissions: role.permissions.map((p) => this.clonePermission(p)),
      createdAt: new Date(role.createdAt.getTime()),
      updatedAt: new Date(role.updatedAt.getTime()),
    });
  }

  private getState(tx?: ITransactionContext): FakeAccessRoleState {
    if (tx && 'stagedData' in tx) {
      const fakeTx = tx as FakeTxContext;
      const existing = fakeTx.stagedData.get(this.txStateKey) as
        | FakeAccessRoleState
        | undefined;
      if (existing) return existing;

      const clonedRoles = new Map<string, Role>();
      for (const [k, v] of this.roles.entries()) {
        clonedRoles.set(k, this.cloneRole(v));
      }
      const clonedUserRoles = new Map<string, Role[]>();
      for (const [k, v] of this.userRoles.entries()) {
        clonedUserRoles.set(
          k,
          v.map((r) => clonedRoles.get(r.id) ?? this.cloneRole(r)),
        );
      }
      const staged: FakeAccessRoleState = {
        roles: clonedRoles,
        userRoles: clonedUserRoles,
        rolePermissions: new Map(
          Array.from(this.rolePermissions.entries()).map(([k, v]) => [
            k,
            [...v],
          ]),
        ),
      };
      fakeTx.stagedData.set(this.txStateKey, staged);
      fakeTx.commitCallbacks.push(() => {
        this.roles.clear();
        for (const [k, v] of staged.roles.entries()) {
          this.roles.set(k, this.cloneRole(v));
        }
        this.userRoles.clear();
        for (const [k, v] of staged.userRoles.entries()) {
          this.userRoles.set(
            k,
            v.map((r) => this.roles.get(r.id) ?? this.cloneRole(r)),
          );
        }
        this.rolePermissions.clear();
        for (const [k, v] of staged.rolePermissions.entries()) {
          this.rolePermissions.set(k, [...v]);
        }
      });
      return staged;
    }
    return {
      roles: this.roles,
      userRoles: this.userRoles,
      rolePermissions: this.rolePermissions,
    };
  }

  async findById(id: string, tx?: ITransactionContext): Promise<Role | null> {
    const found = this.getState(tx).roles.get(id);
    return found ? this.cloneRole(found) : null;
  }
  async findByIdForUpdate(
    id: string,
    tx: ITransactionContext,
  ): Promise<Role | null> {
    this.findByIdForUpdateCalls += 1;
    this.txIdsSeen.push(tx.transactionId);
    return this.findById(id, tx);
  }
  async findBySlug(
    slug: string,
    tx?: ITransactionContext,
  ): Promise<Role | null> {
    const norm = slug.trim().toLowerCase();
    for (const r of this.getState(tx).roles.values()) {
      if (r.slug === norm) return this.cloneRole(r);
    }
    return null;
  }
  async findBySlugForShare(
    slug: string,
    tx: ITransactionContext,
  ): Promise<Role | null> {
    this.txIdsSeen.push(tx.transactionId);
    if ('lockEvents' in tx) {
      (tx as FakeTxContext).lockEvents.push(`ROLE_FOR_SHARE:${slug}`);
    }
    return this.findBySlug(slug, tx);
  }
  async findBySlugsForShare(
    slugs: readonly string[],
    tx: ITransactionContext,
  ): Promise<Role[]> {
    this.txIdsSeen.push(tx.transactionId);
    const normSet = new Set(slugs.map((s) => s.trim().toLowerCase()));
    const matched = Array.from(this.getState(tx).roles.values())
      .filter((r) => normSet.has(r.slug))
      .map((r) => this.cloneRole(r))
      .sort((a, b) => a.id.localeCompare(b.id));
    if ('lockEvents' in tx) {
      (tx as FakeTxContext).lockEvents.push(
        `ROLES_FOR_SHARE_ASC:${matched.map((r) => r.id).join(',')}`,
      );
    }
    return matched;
  }
  async findAll(includeInactive = false): Promise<Role[]> {
    return Array.from(this.roles.values())
      .filter((r) => includeInactive || r.isActive)
      .map((r) => this.cloneRole(r));
  }
  async findPaginated(params: RoleFilterParams): Promise<PaginatedResult<Role>> {
    this.lastFindPaginatedParams = params;
    const excluded = new Set(
      (params.excludeSlugs ?? []).map((s) => s.trim().toLowerCase()),
    );
    const search = params.search?.trim().toLowerCase();
    const filtered = Array.from(this.roles.values())
      .filter((r) => {
        if (!params.includeInactive && !r.isActive) return false;
        if (params.isSystem !== undefined && r.isSystem !== params.isSystem) {
          return false;
        }
        if (excluded.has(r.slug)) return false;
        if (
          search &&
          !r.name.toLowerCase().includes(search) &&
          !r.slug.includes(search)
        ) {
          return false;
        }
        return true;
      })
      .sort((a, b) => a.slug.localeCompare(b.slug));

    return {
      items: filtered
        .slice(params.skip, params.skip + params.take)
        .map((r) => this.cloneRole(r)),
      totalCount: filtered.length,
    };
  }
  async findActiveRolesByUserId(
    userId: string,
    tx?: ITransactionContext,
  ): Promise<Role[]> {
    return (this.getState(tx).userRoles.get(userId) ?? [])
      .filter((r) => r.isActive)
      .map((r) => this.cloneRole(r));
  }
  async findRolesByUserId(
    userId: string,
    tx?: ITransactionContext,
  ): Promise<Role[]> {
    if (tx && 'lockEvents' in tx) {
      (tx as FakeTxContext).lockEvents.push(`READ_USER_ROLES:${userId}`);
    }
    return (this.getState(tx).userRoles.get(userId) ?? []).map((r) =>
      this.cloneRole(r),
    );
  }
  async save(role: Role, tx?: ITransactionContext): Promise<void> {
    this.saveCalls += 1;
    this.getState(tx).roles.set(role.id, this.cloneRole(role));
  }
  async syncRolePermissions(
    roleId: string,
    permissionIds: readonly string[],
    tx: ITransactionContext,
  ): Promise<void> {
    this.syncRolePermissionsCalls += 1;
    this.txIdsSeen.push(tx.transactionId);
    if (this.failNextSync) {
      this.failNextSync = false;
      throw new Error('Simulated syncRolePermissions failure');
    }
    this.getState(tx).rolePermissions.set(roleId, [...permissionIds]);
  }
  public getRolePermissionIds(
    roleId: string,
    tx?: ITransactionContext,
  ): string[] {
    return [...(this.getState(tx).rolePermissions.get(roleId) ?? [])];
  }
  async delete(id: string, tx?: ITransactionContext): Promise<void> {
    this.deleteCalls += 1;
    this.getState(tx).roles.delete(id);
  }
  async countUsersByRoleId(
    roleId: string,
    tx?: ITransactionContext,
  ): Promise<number> {
    let count = 0;
    for (const assigned of this.getState(tx).userRoles.values()) {
      if (assigned.some((r) => r.id === roleId)) count += 1;
    }
    return count;
  }
  async countActiveUsersByRoleSlug(
    slug: string,
    tx: ITransactionContext,
  ): Promise<number> {
    this.countActiveUsersByRoleSlugCalls += 1;
    this.txIdsSeen.push(tx.transactionId);
    const norm = slug.trim().toLowerCase();
    let count = 0;
    for (const [userId, assigned] of this.getState(tx).userRoles.entries()) {
      if (this.linkedUserRepo) {
        const u = this.linkedUserRepo.users.get(userId);
        if (!u || !u.isActive()) continue;
      }
      if (assigned.some((r) => r.slug === norm && r.isActive)) count += 1;
    }
    return count;
  }
  async assignUserRoles(
    userId: string,
    roleIds: readonly string[],
    tx?: ITransactionContext,
  ): Promise<void> {
    this.assignUserRolesCalls += 1;
    if (tx) this.txIdsSeen.push(tx.transactionId);
    const state = this.getState(tx);
    const next: Role[] = [];
    for (const rid of roleIds) {
      const r = state.roles.get(rid);
      if (r) next.push(r);
    }
    state.userRoles.set(userId, next);
  }
  async revokeUserRole(
    userId: string,
    roleId: string,
    tx: ITransactionContext,
  ): Promise<boolean> {
    this.revokeUserRoleCalls += 1;
    this.txIdsSeen.push(tx.transactionId);
    const state = this.getState(tx);
    const current = state.userRoles.get(userId) ?? [];
    const next = current.filter((r) => r.id !== roleId);
    if (next.length === current.length) return false;
    state.userRoles.set(userId, next);
    return true;
  }
}

class FakeAccessPermissionRepository implements IPermissionRepository {
  public readonly catalog = new Map<string, Permission>();
  public readonly rolePermissions = new Map<string, Permission[]>();
  public findByKeysCalls = 0;
  public readonly txIdsSeen: string[] = [];

  constructor(private readonly linkedRoleRepo?: FakeAccessRoleRepository) {}

  async findById(id: string): Promise<Permission | null> {
    for (const p of this.catalog.values()) {
      if (p.id === id) return p;
    }
    return null;
  }
  async findByKey(canonicalKey: string): Promise<Permission | null> {
    return this.catalog.get(canonicalKey.trim().toLowerCase()) ?? null;
  }
  async findByKeys(
    canonicalKeys: readonly string[],
    tx?: ITransactionContext,
  ): Promise<Permission[]> {
    this.findByKeysCalls += 1;
    if (tx) this.txIdsSeen.push(tx.transactionId);
    const out: Permission[] = [];
    const seen = new Set<string>();
    for (const key of canonicalKeys) {
      const norm = key.trim().toLowerCase();
      if (seen.has(norm)) continue;
      seen.add(norm);
      const p = this.catalog.get(norm);
      if (p) out.push(p);
    }
    return out;
  }
  async findAll(): Promise<Permission[]> {
    return Array.from(this.catalog.values());
  }
  async findByRoleIds(
    roleIds: readonly string[],
    tx?: ITransactionContext,
  ): Promise<Permission[]> {
    if (this.linkedRoleRepo) {
      const byId = new Map<string, Permission>();
      for (const p of this.catalog.values()) byId.set(p.id, p);
      const out: Permission[] = [];
      for (const rid of roleIds) {
        for (const pid of this.linkedRoleRepo.getRolePermissionIds(rid, tx)) {
          const perm = byId.get(pid);
          if (perm) out.push(perm);
        }
      }
      return out;
    }
    const out: Permission[] = [];
    for (const rid of roleIds) {
      out.push(...(this.rolePermissions.get(rid) ?? []));
    }
    return out;
  }
}

function makeActor(
  permissions: readonly string[],
  roles: readonly string[] = ['super-admin'],
): ActorContext {
  return {
    userId: 'actor-1',
    sessionId: 'sess-1',
    activeRoles: roles,
    effectivePermissions: permissions,
  };
}

describe('Access Management Application Use Cases — Stage 2.2 Batch 1', () => {
  describe('ListPermissionsUseCase', () => {
    it('should return sorted canonical permissions when authorized', async () => {
      const permRepo = new FakeAccessPermissionRepository();
      const p1 = Permission.fromKey('p-1', 'vacancies.read', 'Read vacancies');
      const p2 = Permission.fromKey('p-2', 'roles.read', 'Read roles');
      const p3 = Permission.fromKey('p-3', 'vacancies.create', 'Create vacancy');
      permRepo.catalog.set(p1.key, p1);
      permRepo.catalog.set(p2.key, p2);
      permRepo.catalog.set(p3.key, p3);

      const useCase = new ListPermissionsUseCase(permRepo);
      const result = await useCase.execute({
        actor: makeActor(['permissions.read']),
      });

      assert.deepStrictEqual(
        result.items.map((p) => p.key),
        ['roles.read', 'vacancies.create', 'vacancies.read'],
      );
      assert.strictEqual(result.items[0].description, 'Read roles');
    });

    it('should filter permissions by normalized resource', async () => {
      const permRepo = new FakeAccessPermissionRepository();
      const p1 = Permission.fromKey('p-1', 'vacancies.read');
      const p2 = Permission.fromKey('p-2', 'roles.read');
      const p3 = Permission.fromKey('p-3', 'vacancies.create');
      permRepo.catalog.set(p1.key, p1);
      permRepo.catalog.set(p2.key, p2);
      permRepo.catalog.set(p3.key, p3);

      const useCase = new ListPermissionsUseCase(permRepo);
      const result = await useCase.execute({
        actor: makeActor(['permissions.read']),
        resource: '  VACANCIES ',
      });

      assert.deepStrictEqual(
        result.items.map((p) => p.key),
        ['vacancies.create', 'vacancies.read'],
      );
    });

    it('should throw PermissionDeniedException without permissions.read', async () => {
      const permRepo = new FakeAccessPermissionRepository();
      const useCase = new ListPermissionsUseCase(permRepo);

      await assert.rejects(
        () => useCase.execute({ actor: makeActor(['roles.read']) }),
        (err: unknown) => err instanceof PermissionDeniedException,
      );
    });
  });

  describe('GetRoleDetailUseCase', () => {
    it('should return role details with permissions loaded from IPermissionRepository (ignoring stale Role permissions)', async () => {
      const roleRepo = new FakeAccessRoleRepository();
      const permRepo = new FakeAccessPermissionRepository();

      const stalePerm = Permission.fromKey('p-stale', 'vacancies.read');
      const freshPerm1 = Permission.fromKey('p-1', 'candidates.read');
      const freshPerm2 = Permission.fromKey('p-2', 'applications.read');

      const role = new Role({
        id: 'role-rec',
        name: 'Recruiter',
        slug: 'recruiter',
        description: 'Handles recruitment',
        isSystem: true,
        isActive: true,
        permissions: [stalePerm],
      });
      await roleRepo.save(role);
      permRepo.rolePermissions.set('role-rec', [freshPerm1, freshPerm2]);

      const useCase = new GetRoleDetailUseCase(roleRepo, permRepo);
      const detail = await useCase.execute({
        actor: makeActor(['roles.read']),
        roleId: 'role-rec',
      });

      assert.strictEqual(detail.id, 'role-rec');
      assert.strictEqual(detail.slug, 'recruiter');
      assert.strictEqual(detail.isSystem, true);
      assert.deepStrictEqual(
        detail.permissions.map((p) => p.key),
        ['applications.read', 'candidates.read'],
      );
    });

    it('should throw EntityNotFoundException when role does not exist', async () => {
      const roleRepo = new FakeAccessRoleRepository();
      const permRepo = new FakeAccessPermissionRepository();
      const useCase = new GetRoleDetailUseCase(roleRepo, permRepo);

      await assert.rejects(
        () =>
          useCase.execute({
            actor: makeActor(['roles.read']),
            roleId: 'missing-role',
          }),
        (err: unknown) => err instanceof EntityNotFoundException,
      );
    });

    it('should throw PermissionDeniedException without roles.read', async () => {
      const roleRepo = new FakeAccessRoleRepository();
      const permRepo = new FakeAccessPermissionRepository();
      const useCase = new GetRoleDetailUseCase(roleRepo, permRepo);

      await assert.rejects(
        () =>
          useCase.execute({
            actor: makeActor(['roles.assign'], ['hr-manager']),
            roleId: 'role-rec',
          }),
        (err: unknown) => err instanceof PermissionDeniedException,
      );
    });
  });

  describe('ListRolesUseCase', () => {
    function seedRoles(roleRepo: FakeAccessRoleRepository): Promise<void[]> {
      return Promise.all([
        roleRepo.save(
          new Role({
            id: 'r-1',
            name: 'Super Admin',
            slug: 'super-admin',
            isSystem: true,
            isActive: true,
          }),
        ),
        roleRepo.save(
          new Role({
            id: 'r-2',
            name: 'HR Manager',
            slug: 'hr-manager',
            isSystem: true,
            isActive: true,
          }),
        ),
        roleRepo.save(
          new Role({
            id: 'r-3',
            name: 'Recruiter',
            slug: 'recruiter',
            isSystem: true,
            isActive: true,
          }),
        ),
        roleRepo.save(
          new Role({
            id: 'r-4',
            name: 'Talent Sourcer',
            slug: 'talent-sourcer',
            isSystem: false,
            isActive: true,
          }),
        ),
        roleRepo.save(
          new Role({
            id: 'r-5',
            name: 'Archived Reviewer',
            slug: 'archived-reviewer',
            isSystem: false,
            isActive: false,
          }),
        ),
      ]);
    }

    it('should return all matching roles including super-admin for caller with roles.read', async () => {
      const roleRepo = new FakeAccessRoleRepository();
      await seedRoles(roleRepo);
      const useCase = new ListRolesUseCase(roleRepo);

      const result = await useCase.execute({
        actor: makeActor(['roles.read'], ['super-admin']),
        includeInactive: false,
      });

      assert.strictEqual(result.totalCount, 4);
      assert.strictEqual(
        result.items.some((r) => r.slug === 'super-admin'),
        true,
      );
      assert.strictEqual(roleRepo.lastFindPaginatedParams?.excludeSlugs, undefined);
    });

    it('should exclude super-admin at repository query level and adjust totalCount for HR Manager with only roles.assign (OD-01)', async () => {
      const roleRepo = new FakeAccessRoleRepository();
      await seedRoles(roleRepo);
      const useCase = new ListRolesUseCase(roleRepo);

      const result = await useCase.execute({
        actor: makeActor(['roles.assign'], ['hr-manager']),
        skip: 0,
        take: 2,
      });

      assert.strictEqual(result.totalCount, 3);
      assert.strictEqual(result.items.length, 2);
      assert.strictEqual(
        result.items.some((r) => r.slug === 'super-admin'),
        false,
      );
      assert.deepStrictEqual(roleRepo.lastFindPaginatedParams?.excludeSlugs, [
        'super-admin',
      ]);
    });

    it('should support search, isSystem, includeInactive, and pagination bounds clamping', async () => {
      const roleRepo = new FakeAccessRoleRepository();
      await seedRoles(roleRepo);
      const useCase = new ListRolesUseCase(roleRepo);

      const customOnly = await useCase.execute({
        actor: makeActor(['roles.read']),
        includeInactive: true,
        isSystem: false,
        search: '  reviewer ',
        skip: -5,
        take: 500,
      });

      assert.strictEqual(customOnly.totalCount, 1);
      assert.strictEqual(customOnly.items[0].slug, 'archived-reviewer');
      assert.strictEqual(roleRepo.lastFindPaginatedParams?.skip, 0);
      assert.strictEqual(roleRepo.lastFindPaginatedParams?.take, 100);
    });

    it('should throw PermissionDeniedException when caller lacks both roles.read and roles.assign', async () => {
      const roleRepo = new FakeAccessRoleRepository();
      const useCase = new ListRolesUseCase(roleRepo);

      await assert.rejects(
        () =>
          useCase.execute({
            actor: makeActor(['users.read'], ['recruiter']),
          }),
        (err: unknown) => err instanceof PermissionDeniedException,
      );
    });
  });
});

describe('Access Management Application Use Cases — Stage 2.2 Batch 2', () => {
  describe('CreateCustomRoleUseCase', () => {
    it('should create custom role (isSystem: false), sync permissions, and record ROLE_CREATED audit', async () => {
      const uow = new FakeAccessUnitOfWork();
      const roleRepo = new FakeAccessRoleRepository();
      const permRepo = new FakeAccessPermissionRepository();
      const audit = new FakeAccessAuditLogger();
      const idGen = new FakeIdGenerator();
      const clock = new FakeClock();

      const p1 = Permission.fromKey('p-1', 'candidates.read');
      const p2 = Permission.fromKey('p-2', 'vacancies.read');
      permRepo.catalog.set(p1.key, p1);
      permRepo.catalog.set(p2.key, p2);

      const useCase = new CreateCustomRoleUseCase(
        uow,
        roleRepo,
        permRepo,
        audit,
        idGen,
        clock,
      );

      const created = await useCase.execute({
        actor: makeActor(['roles.manage']),
        name: '  Talent Sourcer ',
        slug: ' Talent-Sourcer ',
        description: '  Sources candidates ',
        permissionKeys: ['VACANCIES.READ', 'candidates.read', 'vacancies.read'],
        ipAddress: '127.0.0.1',
      });

      assert.strictEqual(created.isSystem, false);
      assert.strictEqual(created.isActive, true);
      assert.strictEqual(created.name, 'Talent Sourcer');
      assert.strictEqual(created.slug, 'talent-sourcer');
      assert.deepStrictEqual(
        created.permissions.map((p) => p.key),
        ['candidates.read', 'vacancies.read'],
      );
      assert.deepStrictEqual(roleRepo.rolePermissions.get(created.id), [
        'p-2',
        'p-1',
      ]);
      assert.strictEqual(audit.entries.length, 1);
      assert.strictEqual(audit.entries[0].action, 'ROLE_CREATED');
      assert.strictEqual(audit.entries[0].resourceId, created.id);
    });

    it('should reject without roles.manage and emit no audit', async () => {
      const uow = new FakeAccessUnitOfWork();
      const roleRepo = new FakeAccessRoleRepository();
      const permRepo = new FakeAccessPermissionRepository();
      const audit = new FakeAccessAuditLogger();
      const useCase = new CreateCustomRoleUseCase(
        uow,
        roleRepo,
        permRepo,
        audit,
        new FakeIdGenerator(),
        new FakeClock(),
      );

      await assert.rejects(
        () =>
          useCase.execute({
            actor: makeActor(['roles.read']),
            name: 'Reviewer',
            slug: 'reviewer',
            description: null,
            permissionKeys: [],
          }),
        (err: unknown) => err instanceof PermissionDeniedException,
      );
      assert.strictEqual(audit.entries.length, 0);
    });

    it('should reject duplicate slug with DuplicateResourceException and emit no audit', async () => {
      const uow = new FakeAccessUnitOfWork();
      const roleRepo = new FakeAccessRoleRepository();
      const permRepo = new FakeAccessPermissionRepository();
      const audit = new FakeAccessAuditLogger();

      await roleRepo.save(
        new Role({
          id: 'r-existing',
          name: 'Recruiter',
          slug: 'recruiter',
          isSystem: true,
          isActive: true,
        }),
      );

      const useCase = new CreateCustomRoleUseCase(
        uow,
        roleRepo,
        permRepo,
        audit,
        new FakeIdGenerator(),
        new FakeClock(),
      );

      await assert.rejects(
        () =>
          useCase.execute({
            actor: makeActor(['roles.manage']),
            name: 'Custom Recruiter',
            slug: 'RECRUITER',
            description: null,
            permissionKeys: [],
          }),
        (err: unknown) =>
          err instanceof DuplicateResourceException &&
          err.code === 'DUPLICATE_ROLE_SLUG',
      );
      assert.strictEqual(audit.entries.length, 0);
    });

    it('should reject unknown permission key and invalid slug/name', async () => {
      const uow = new FakeAccessUnitOfWork();
      const roleRepo = new FakeAccessRoleRepository();
      const permRepo = new FakeAccessPermissionRepository();
      const audit = new FakeAccessAuditLogger();
      const useCase = new CreateCustomRoleUseCase(
        uow,
        roleRepo,
        permRepo,
        audit,
        new FakeIdGenerator(),
        new FakeClock(),
      );

      await assert.rejects(
        () =>
          useCase.execute({
            actor: makeActor(['roles.manage']),
            name: '   ',
            slug: 'valid-slug',
            description: null,
            permissionKeys: [],
          }),
        (err: unknown) => err instanceof InvalidRoleInputException,
      );

      await assert.rejects(
        () =>
          useCase.execute({
            actor: makeActor(['roles.manage']),
            name: 'Valid Name',
            slug: 'bad slug!',
            description: null,
            permissionKeys: [],
          }),
        (err: unknown) => err instanceof InvalidRoleInputException,
      );

      await assert.rejects(
        () =>
          useCase.execute({
            actor: makeActor(['roles.manage']),
            name: 'Valid Name',
            slug: 'valid-slug',
            description: null,
            permissionKeys: ['nonexistent.perm'],
          }),
        (err: unknown) => err instanceof EntityNotFoundException,
      );
      assert.strictEqual(roleRepo.roles.size, 0);
      assert.strictEqual(audit.entries.length, 0);
    });

    it('should discard created role and permissions on rollback', async () => {
      const uow = new FakeAccessUnitOfWork();
      const roleRepo = new FakeAccessRoleRepository();
      const permRepo = new FakeAccessPermissionRepository();
      const audit = new FakeAccessAuditLogger();
      audit.failNextAppend = true;

      const useCase = new CreateCustomRoleUseCase(
        uow,
        roleRepo,
        permRepo,
        audit,
        new FakeIdGenerator(),
        new FakeClock(),
      );

      await assert.rejects(() =>
        useCase.execute({
          actor: makeActor(['roles.manage']),
          name: 'Rollback Role',
          slug: 'rollback-role',
          description: null,
          permissionKeys: [],
        }),
      );

      assert.strictEqual(uow.rolledBackCount, 1);
      assert.strictEqual(roleRepo.roles.size, 0);
      assert.strictEqual(audit.entries.length, 0);
    });
  });

  describe('UpdateCustomRoleUseCase', () => {
    it('should update custom role details and record ROLE_UPDATED audit', async () => {
      const uow = new FakeAccessUnitOfWork();
      const roleRepo = new FakeAccessRoleRepository();
      const permRepo = new FakeAccessPermissionRepository();
      const audit = new FakeAccessAuditLogger();
      const clock = new FakeClock();

      await roleRepo.save(
        new Role({
          id: 'role-c1',
          name: 'Old Name',
          slug: 'custom-one',
          description: 'Old Desc',
          isSystem: false,
          isActive: true,
        }),
      );
      clock.advanceMinutes(10);

      const useCase = new UpdateCustomRoleUseCase(
        uow,
        roleRepo,
        permRepo,
        audit,
        clock,
      );
      const updated = await useCase.execute({
        actor: makeActor(['roles.manage']),
        roleId: 'role-c1',
        name: '  New Name ',
        description: ' New Desc ',
      });

      assert.strictEqual(updated.name, 'New Name');
      assert.strictEqual(updated.description, 'New Desc');
      assert.strictEqual(updated.slug, 'custom-one');
      assert.strictEqual(audit.entries.length, 1);
      assert.strictEqual(audit.entries[0].action, 'ROLE_UPDATED');
      assert.deepStrictEqual(audit.entries[0].payloadBefore, {
        name: 'Old Name',
        description: 'Old Desc',
      });
      assert.deepStrictEqual(audit.entries[0].payloadAfter, {
        name: 'New Name',
        description: 'New Desc',
      });
    });

    it('should throw EntityNotFoundException when role does not exist', async () => {
      const useCase = new UpdateCustomRoleUseCase(
        new FakeAccessUnitOfWork(),
        new FakeAccessRoleRepository(),
        new FakeAccessPermissionRepository(),
        new FakeAccessAuditLogger(),
        new FakeClock(),
      );

      await assert.rejects(
        () =>
          useCase.execute({
            actor: makeActor(['roles.manage']),
            roleId: 'missing',
            name: 'Name',
            description: null,
          }),
        (err: unknown) => err instanceof EntityNotFoundException,
      );
    });

    it('should throw PermissionDeniedException without roles.manage', async () => {
      const useCase = new UpdateCustomRoleUseCase(
        new FakeAccessUnitOfWork(),
        new FakeAccessRoleRepository(),
        new FakeAccessPermissionRepository(),
        new FakeAccessAuditLogger(),
        new FakeClock(),
      );

      await assert.rejects(
        () =>
          useCase.execute({
            actor: makeActor(['roles.read']),
            roleId: 'role-c1',
            name: 'Name',
            description: null,
          }),
        (err: unknown) => err instanceof PermissionDeniedException,
      );
    });

    it('should forbid modifying system roles with SystemRoleModificationException', async () => {
      const roleRepo = new FakeAccessRoleRepository();
      const audit = new FakeAccessAuditLogger();
      await roleRepo.save(
        new Role({
          id: 'role-sys',
          name: 'HR Manager',
          slug: 'hr-manager',
          isSystem: true,
          isActive: true,
        }),
      );

      const useCase = new UpdateCustomRoleUseCase(
        new FakeAccessUnitOfWork(),
        roleRepo,
        new FakeAccessPermissionRepository(),
        audit,
        new FakeClock(),
      );

      await assert.rejects(
        () =>
          useCase.execute({
            actor: makeActor(['roles.manage']),
            roleId: 'role-sys',
            name: 'Renamed HRM',
            description: null,
          }),
        (err: unknown) => err instanceof SystemRoleModificationException,
      );
      assert.strictEqual(audit.entries.length, 0);
    });

    it('should skip save and audit when no details changed (no-op)', async () => {
      const roleRepo = new FakeAccessRoleRepository();
      const audit = new FakeAccessAuditLogger();
      await roleRepo.save(
        new Role({
          id: 'role-c1',
          name: 'Same Name',
          slug: 'custom-one',
          description: 'Same Desc',
          isSystem: false,
          isActive: true,
        }),
      );
      const saveCallsBefore = roleRepo.saveCalls;

      const useCase = new UpdateCustomRoleUseCase(
        new FakeAccessUnitOfWork(),
        roleRepo,
        new FakeAccessPermissionRepository(),
        audit,
        new FakeClock(),
      );

      const result = await useCase.execute({
        actor: makeActor(['roles.manage']),
        roleId: 'role-c1',
        name: '  Same Name ',
        description: ' Same Desc ',
      });

      assert.strictEqual(result.name, 'Same Name');
      assert.strictEqual(roleRepo.saveCalls, saveCallsBefore);
      assert.strictEqual(audit.entries.length, 0);
    });

    it('should leave persistent state unchanged on rollback', async () => {
      const uow = new FakeAccessUnitOfWork();
      const roleRepo = new FakeAccessRoleRepository();
      const audit = new FakeAccessAuditLogger();
      await roleRepo.save(
        new Role({
          id: 'role-c1',
          name: 'Original Name',
          slug: 'custom-one',
          description: 'Original Desc',
          isSystem: false,
          isActive: true,
        }),
      );
      audit.failNextAppend = true;

      const useCase = new UpdateCustomRoleUseCase(
        uow,
        roleRepo,
        new FakeAccessPermissionRepository(),
        audit,
        new FakeClock(),
      );

      await assert.rejects(() =>
        useCase.execute({
          actor: makeActor(['roles.manage']),
          roleId: 'role-c1',
          name: 'Changed Name',
          description: 'Changed Desc',
        }),
      );

      assert.strictEqual(uow.rolledBackCount, 1);
      const persisted = await roleRepo.findById('role-c1');
      assert.strictEqual(persisted?.name, 'Original Name');
      assert.strictEqual(persisted?.description, 'Original Desc');
    });
  });

  describe('DeactivateCustomRoleUseCase', () => {
    it('should deactivate active custom role and record ROLE_DEACTIVATED audit', async () => {
      const uow = new FakeAccessUnitOfWork();
      const roleRepo = new FakeAccessRoleRepository();
      const audit = new FakeAccessAuditLogger();
      await roleRepo.save(
        new Role({
          id: 'role-c1',
          name: 'Custom Reviewer',
          slug: 'custom-reviewer',
          isSystem: false,
          isActive: true,
        }),
      );

      const useCase = new DeactivateCustomRoleUseCase(
        uow,
        roleRepo,
        audit,
        new FakeClock(),
      );
      const res = await useCase.execute({
        actor: makeActor(['roles.manage']),
        roleId: 'role-c1',
        reason: 'No longer needed',
      });

      assert.strictEqual(res.isActive, false);
      assert.strictEqual((await roleRepo.findById('role-c1'))?.isActive, false);
      assert.strictEqual(audit.entries.length, 1);
      assert.strictEqual(audit.entries[0].action, 'ROLE_DEACTIVATED');
      assert.deepStrictEqual(audit.entries[0].payloadAfter, {
        isActive: false,
        reason: 'No longer needed',
      });
    });

    it('should be idempotent when custom role is already inactive without duplicate save or audit', async () => {
      const roleRepo = new FakeAccessRoleRepository();
      const audit = new FakeAccessAuditLogger();
      await roleRepo.save(
        new Role({
          id: 'role-c1',
          name: 'Custom Reviewer',
          slug: 'custom-reviewer',
          isSystem: false,
          isActive: false,
        }),
      );
      const saveCallsBefore = roleRepo.saveCalls;

      const useCase = new DeactivateCustomRoleUseCase(
        new FakeAccessUnitOfWork(),
        roleRepo,
        audit,
        new FakeClock(),
      );
      const res = await useCase.execute({
        actor: makeActor(['roles.manage']),
        roleId: 'role-c1',
      });

      assert.strictEqual(res.isActive, false);
      assert.strictEqual(roleRepo.saveCalls, saveCallsBefore);
      assert.strictEqual(audit.entries.length, 0);
    });

    it('should throw EntityNotFoundException, PermissionDeniedException, and SystemRoleModificationException appropriately', async () => {
      const roleRepo = new FakeAccessRoleRepository();
      await roleRepo.save(
        new Role({
          id: 'role-sys',
          name: 'Recruiter',
          slug: 'recruiter',
          isSystem: true,
          isActive: true,
        }),
      );
      const useCase = new DeactivateCustomRoleUseCase(
        new FakeAccessUnitOfWork(),
        roleRepo,
        new FakeAccessAuditLogger(),
        new FakeClock(),
      );

      await assert.rejects(
        () =>
          useCase.execute({
            actor: makeActor(['roles.read']),
            roleId: 'role-sys',
          }),
        (err: unknown) => err instanceof PermissionDeniedException,
      );

      await assert.rejects(
        () =>
          useCase.execute({
            actor: makeActor(['roles.manage']),
            roleId: 'missing',
          }),
        (err: unknown) => err instanceof EntityNotFoundException,
      );

      await assert.rejects(
        () =>
          useCase.execute({
            actor: makeActor(['roles.manage']),
            roleId: 'role-sys',
          }),
        (err: unknown) => err instanceof SystemRoleModificationException,
      );
    });

    it('should restore active state on rollback', async () => {
      const uow = new FakeAccessUnitOfWork();
      const roleRepo = new FakeAccessRoleRepository();
      const audit = new FakeAccessAuditLogger();
      await roleRepo.save(
        new Role({
          id: 'role-c1',
          name: 'Custom Reviewer',
          slug: 'custom-reviewer',
          isSystem: false,
          isActive: true,
        }),
      );
      audit.failNextAppend = true;

      const useCase = new DeactivateCustomRoleUseCase(
        uow,
        roleRepo,
        audit,
        new FakeClock(),
      );

      await assert.rejects(() =>
        useCase.execute({
          actor: makeActor(['roles.manage']),
          roleId: 'role-c1',
        }),
      );

      assert.strictEqual(uow.rolledBackCount, 1);
      assert.strictEqual((await roleRepo.findById('role-c1'))?.isActive, true);
      assert.strictEqual(audit.entries.length, 0);
    });
  });

  describe('DeleteCustomRoleUseCase', () => {
    it('should delete unused custom role and record ROLE_DELETED audit', async () => {
      const uow = new FakeAccessUnitOfWork();
      const roleRepo = new FakeAccessRoleRepository();
      const audit = new FakeAccessAuditLogger();
      await roleRepo.save(
        new Role({
          id: 'role-c1',
          name: 'Unused Role',
          slug: 'unused-role',
          isSystem: false,
          isActive: true,
        }),
      );

      const useCase = new DeleteCustomRoleUseCase(uow, roleRepo, audit);
      const res = await useCase.execute({
        actor: makeActor(['roles.manage']),
        roleId: 'role-c1',
      });

      assert.strictEqual(res.deletedRoleId, 'role-c1');
      assert.strictEqual(res.slug, 'unused-role');
      assert.strictEqual(await roleRepo.findById('role-c1'), null);
      assert.strictEqual(audit.entries.length, 1);
      assert.strictEqual(audit.entries[0].action, 'ROLE_DELETED');
    });

    it('should reject deletion when role still has assigned users (including inactive users)', async () => {
      const roleRepo = new FakeAccessRoleRepository();
      const audit = new FakeAccessAuditLogger();
      const customRole = new Role({
        id: 'role-c1',
        name: 'Assigned Role',
        slug: 'assigned-role',
        isSystem: false,
        isActive: true,
      });
      await roleRepo.save(customRole);
      // Simulates assignment to an inactive/suspended user in user_roles
      roleRepo.userRoles.set('inactive-user-1', [customRole]);

      const useCase = new DeleteCustomRoleUseCase(
        new FakeAccessUnitOfWork(),
        roleRepo,
        audit,
      );

      await assert.rejects(
        () =>
          useCase.execute({
            actor: makeActor(['roles.manage']),
            roleId: 'role-c1',
          }),
        (err: unknown) => err instanceof RoleInUseException,
      );
      assert.notStrictEqual(await roleRepo.findById('role-c1'), null);
      assert.strictEqual(audit.entries.length, 0);
    });

    it('should throw EntityNotFoundException, PermissionDeniedException, and SystemRoleModificationException appropriately', async () => {
      const roleRepo = new FakeAccessRoleRepository();
      await roleRepo.save(
        new Role({
          id: 'role-sys',
          name: 'Super Admin',
          slug: 'super-admin',
          isSystem: true,
          isActive: true,
        }),
      );
      const useCase = new DeleteCustomRoleUseCase(
        new FakeAccessUnitOfWork(),
        roleRepo,
        new FakeAccessAuditLogger(),
      );

      await assert.rejects(
        () =>
          useCase.execute({
            actor: makeActor(['roles.read']),
            roleId: 'role-sys',
          }),
        (err: unknown) => err instanceof PermissionDeniedException,
      );

      await assert.rejects(
        () =>
          useCase.execute({
            actor: makeActor(['roles.manage']),
            roleId: 'missing',
          }),
        (err: unknown) => err instanceof EntityNotFoundException,
      );

      await assert.rejects(
        () =>
          useCase.execute({
            actor: makeActor(['roles.manage']),
            roleId: 'role-sys',
          }),
        (err: unknown) => err instanceof SystemRoleModificationException,
      );
    });

    it('should preserve role on rollback', async () => {
      const uow = new FakeAccessUnitOfWork();
      const roleRepo = new FakeAccessRoleRepository();
      const audit = new FakeAccessAuditLogger();
      await roleRepo.save(
        new Role({
          id: 'role-c1',
          name: 'Rollback Delete',
          slug: 'rollback-delete',
          isSystem: false,
          isActive: true,
        }),
      );
      audit.failNextAppend = true;

      const useCase = new DeleteCustomRoleUseCase(uow, roleRepo, audit);
      await assert.rejects(() =>
        useCase.execute({
          actor: makeActor(['roles.manage']),
          roleId: 'role-c1',
        }),
      );

      assert.strictEqual(uow.rolledBackCount, 1);
      assert.notStrictEqual(await roleRepo.findById('role-c1'), null);
      assert.strictEqual(audit.entries.length, 0);
    });
  });
});

describe('Access Management Application Use Cases — Stage 2.2 Batch 3', () => {
  function setupCatalog(permRepo: FakeAccessPermissionRepository) {
    const p1 = Permission.fromKey('perm-1', 'candidates.read');
    const p2 = Permission.fromKey('perm-2', 'vacancies.read');
    const p3 = Permission.fromKey('perm-3', 'vacancies.create');
    permRepo.catalog.set(p1.key, p1);
    permRepo.catalog.set(p2.key, p2);
    permRepo.catalog.set(p3.key, p3);
    return { p1, p2, p3 };
  }

  describe('UpdateRolePermissionsUseCase', () => {
    it('should reject actor without roles.manage (even with roles.read or roles.assign)', async () => {
      const roleRepo = new FakeAccessRoleRepository();
      const permRepo = new FakeAccessPermissionRepository(roleRepo);
      const audit = new FakeAccessAuditLogger();
      const useCase = new UpdateRolePermissionsUseCase(
        new FakeAccessUnitOfWork(),
        roleRepo,
        permRepo,
        audit,
        new FakeClock(),
      );

      for (const perms of [['roles.read'], ['roles.assign'], []]) {
        await assert.rejects(
          () =>
            useCase.execute({
              actor: makeActor(perms, ['hr-manager']),
              roleId: 'role-rec',
              permissionKeys: ['vacancies.read'],
            }),
          (err: unknown) => err instanceof PermissionDeniedException,
        );
      }
      assert.strictEqual(audit.entries.length, 0);
    });

    it('should throw EntityNotFoundException when role does not exist', async () => {
      const roleRepo = new FakeAccessRoleRepository();
      const permRepo = new FakeAccessPermissionRepository(roleRepo);
      const useCase = new UpdateRolePermissionsUseCase(
        new FakeAccessUnitOfWork(),
        roleRepo,
        permRepo,
        new FakeAccessAuditLogger(),
        new FakeClock(),
      );

      await assert.rejects(
        () =>
          useCase.execute({
            actor: makeActor(['roles.manage']),
            roleId: 'missing-role',
            permissionKeys: ['vacancies.read'],
          }),
        (err: unknown) => err instanceof EntityNotFoundException,
      );
    });

    it('should forbid modifying super-admin permissions with SystemRoleModificationException', async () => {
      const roleRepo = new FakeAccessRoleRepository();
      const permRepo = new FakeAccessPermissionRepository(roleRepo);
      const audit = new FakeAccessAuditLogger();
      setupCatalog(permRepo);

      await roleRepo.save(
        new Role({
          id: 'role-sa',
          name: 'Super Admin',
          slug: 'super-admin',
          isSystem: true,
          isActive: true,
        }),
      );

      const useCase = new UpdateRolePermissionsUseCase(
        new FakeAccessUnitOfWork(),
        roleRepo,
        permRepo,
        audit,
        new FakeClock(),
      );

      await assert.rejects(
        () =>
          useCase.execute({
            actor: makeActor(['roles.manage']),
            roleId: 'role-sa',
            permissionKeys: ['vacancies.read'],
          }),
        (err: unknown) => err instanceof SystemRoleModificationException,
      );
      assert.strictEqual(roleRepo.syncRolePermissionsCalls, 0);
      assert.strictEqual(audit.entries.length, 0);
    });

    it('should update permissions on a staff system role (e.g. recruiter) using findByIdForUpdate, findByKeys, syncRolePermissions, and audit in the same transaction', async () => {
      const uow = new FakeAccessUnitOfWork();
      const roleRepo = new FakeAccessRoleRepository();
      const permRepo = new FakeAccessPermissionRepository(roleRepo);
      const audit = new FakeAccessAuditLogger();
      const { p1, p2, p3 } = setupCatalog(permRepo);

      // Attach a stale cached permission on Role aggregate to prove repo is source of truth
      await roleRepo.save(
        new Role({
          id: 'role-rec',
          name: 'Recruiter',
          slug: 'recruiter',
          isSystem: true,
          isActive: true,
          permissions: [p3],
        }),
      );
      roleRepo.rolePermissions.set('role-rec', [p1.id]);

      const useCase = new UpdateRolePermissionsUseCase(
        uow,
        roleRepo,
        permRepo,
        audit,
        new FakeClock(),
      );

      const result = await useCase.execute({
        actor: makeActor(['roles.manage']),
        roleId: 'role-rec',
        permissionKeys: ['  VACANCIES.CREATE ', 'vacancies.read', 'VACANCIES.READ'],
        ipAddress: '10.0.0.1',
      });

      assert.strictEqual(roleRepo.findByIdForUpdateCalls, 1);
      assert.strictEqual(permRepo.findByKeysCalls, 1);
      assert.strictEqual(roleRepo.syncRolePermissionsCalls, 1);
      // All operations ran inside the same transaction
      assert.strictEqual(new Set([...roleRepo.txIdsSeen, ...permRepo.txIdsSeen]).size, 1);

      // Canonical sorted order & deduplicated
      assert.deepStrictEqual(
        result.permissions.map((p) => p.key),
        ['vacancies.create', 'vacancies.read'],
      );
      assert.deepStrictEqual(roleRepo.rolePermissions.get('role-rec'), [
        p3.id,
        p2.id,
      ]);

      assert.strictEqual(audit.entries.length, 1);
      assert.strictEqual(audit.entries[0].action, 'ROLE_PERMISSIONS_UPDATED');
      assert.deepStrictEqual(audit.entries[0].payloadBefore, {
        permissionKeys: ['candidates.read'],
      });
      assert.deepStrictEqual(audit.entries[0].payloadAfter, {
        permissionKeys: ['vacancies.create', 'vacancies.read'],
      });
    });

    it('should update permissions on a custom role', async () => {
      const roleRepo = new FakeAccessRoleRepository();
      const permRepo = new FakeAccessPermissionRepository(roleRepo);
      const audit = new FakeAccessAuditLogger();
      const { p1, p2 } = setupCatalog(permRepo);

      await roleRepo.save(
        new Role({
          id: 'role-cust',
          name: 'Talent Sourcer',
          slug: 'talent-sourcer',
          isSystem: false,
          isActive: true,
        }),
      );

      const useCase = new UpdateRolePermissionsUseCase(
        new FakeAccessUnitOfWork(),
        roleRepo,
        permRepo,
        audit,
        new FakeClock(),
      );

      const result = await useCase.execute({
        actor: makeActor(['roles.manage']),
        roleId: 'role-cust',
        permissionKeys: ['vacancies.read', 'candidates.read'],
      });

      assert.deepStrictEqual(
        result.permissions.map((p) => p.key),
        ['candidates.read', 'vacancies.read'],
      );
      assert.deepStrictEqual(roleRepo.rolePermissions.get('role-cust'), [
        p1.id,
        p2.id,
      ]);
      assert.strictEqual(audit.entries.length, 1);
      assert.strictEqual(audit.entries[0].action, 'ROLE_PERMISSIONS_UPDATED');
    });

    it('should reject unknown or empty permission keys without modifying state or emitting audit', async () => {
      const roleRepo = new FakeAccessRoleRepository();
      const permRepo = new FakeAccessPermissionRepository(roleRepo);
      const audit = new FakeAccessAuditLogger();
      const { p1 } = setupCatalog(permRepo);

      await roleRepo.save(
        new Role({
          id: 'role-cust',
          name: 'Talent Sourcer',
          slug: 'talent-sourcer',
          isSystem: false,
          isActive: true,
        }),
      );
      roleRepo.rolePermissions.set('role-cust', [p1.id]);

      const useCase = new UpdateRolePermissionsUseCase(
        new FakeAccessUnitOfWork(),
        roleRepo,
        permRepo,
        audit,
        new FakeClock(),
      );

      await assert.rejects(
        () =>
          useCase.execute({
            actor: makeActor(['roles.manage']),
            roleId: 'role-cust',
            permissionKeys: ['candidates.read', 'unknown.action'],
          }),
        (err: unknown) => err instanceof EntityNotFoundException,
      );

      await assert.rejects(
        () =>
          useCase.execute({
            actor: makeActor(['roles.manage']),
            roleId: 'role-cust',
            permissionKeys: ['   '],
          }),
        (err: unknown) => err instanceof InvalidRoleInputException,
      );

      assert.deepStrictEqual(roleRepo.rolePermissions.get('role-cust'), [p1.id]);
      assert.strictEqual(roleRepo.syncRolePermissionsCalls, 0);
      assert.strictEqual(audit.entries.length, 0);
    });

    it('should treat identical permission set (regardless of order, casing, or duplicates) as no-op without calling syncRolePermissions or recording audit', async () => {
      const roleRepo = new FakeAccessRoleRepository();
      const permRepo = new FakeAccessPermissionRepository(roleRepo);
      const audit = new FakeAccessAuditLogger();
      const { p1, p2 } = setupCatalog(permRepo);

      // Even if Role aggregate has stale cached permissions, repo has [p1, p2]
      await roleRepo.save(
        new Role({
          id: 'role-cust',
          name: 'Talent Sourcer',
          slug: 'talent-sourcer',
          isSystem: false,
          isActive: true,
          permissions: [],
        }),
      );
      roleRepo.rolePermissions.set('role-cust', [p1.id, p2.id]);
      const saveCallsBefore = roleRepo.saveCalls;

      const useCase = new UpdateRolePermissionsUseCase(
        new FakeAccessUnitOfWork(),
        roleRepo,
        permRepo,
        audit,
        new FakeClock(),
      );

      const result = await useCase.execute({
        actor: makeActor(['roles.manage']),
        roleId: 'role-cust',
        permissionKeys: ['  VACANCIES.READ ', 'candidates.read', 'vacancies.read'],
      });

      assert.deepStrictEqual(
        result.permissions.map((p) => p.key),
        ['candidates.read', 'vacancies.read'],
      );
      assert.strictEqual(roleRepo.syncRolePermissionsCalls, 0);
      assert.strictEqual(roleRepo.saveCalls, saveCallsBefore);
      assert.strictEqual(audit.entries.length, 0);
    });

    it('should rollback syncRolePermissions and Role changes if audit fails', async () => {
      const uow = new FakeAccessUnitOfWork();
      const roleRepo = new FakeAccessRoleRepository();
      const permRepo = new FakeAccessPermissionRepository(roleRepo);
      const audit = new FakeAccessAuditLogger();
      const { p1, p2 } = setupCatalog(permRepo);

      await roleRepo.save(
        new Role({
          id: 'role-cust',
          name: 'Talent Sourcer',
          slug: 'talent-sourcer',
          isSystem: false,
          isActive: true,
        }),
      );
      roleRepo.rolePermissions.set('role-cust', [p1.id]);
      audit.failNextAppend = true;

      const useCase = new UpdateRolePermissionsUseCase(
        uow,
        roleRepo,
        permRepo,
        audit,
        new FakeClock(),
      );

      await assert.rejects(() =>
        useCase.execute({
          actor: makeActor(['roles.manage']),
          roleId: 'role-cust',
          permissionKeys: [p2.key],
        }),
      );

      assert.strictEqual(uow.rolledBackCount, 1);
      assert.deepStrictEqual(roleRepo.rolePermissions.get('role-cust'), [p1.id]);
      assert.strictEqual(audit.entries.length, 0);
    });

    it('should rollback transaction if syncRolePermissions fails', async () => {
      const uow = new FakeAccessUnitOfWork();
      const roleRepo = new FakeAccessRoleRepository();
      const permRepo = new FakeAccessPermissionRepository(roleRepo);
      const audit = new FakeAccessAuditLogger();
      const { p1, p2 } = setupCatalog(permRepo);

      await roleRepo.save(
        new Role({
          id: 'role-cust',
          name: 'Talent Sourcer',
          slug: 'talent-sourcer',
          isSystem: false,
          isActive: true,
        }),
      );
      roleRepo.rolePermissions.set('role-cust', [p1.id]);
      roleRepo.failNextSync = true;

      const useCase = new UpdateRolePermissionsUseCase(
        uow,
        roleRepo,
        permRepo,
        audit,
        new FakeClock(),
      );

      await assert.rejects(() =>
        useCase.execute({
          actor: makeActor(['roles.manage']),
          roleId: 'role-cust',
          permissionKeys: [p2.key],
        }),
      );

      assert.strictEqual(uow.rolledBackCount, 1);
      assert.deepStrictEqual(roleRepo.rolePermissions.get('role-cust'), [p1.id]);
      assert.strictEqual(audit.entries.length, 0);
    });
  });
});

describe('Access Management Application Use Cases — Stage 2.2 Batch 4', () => {
  function makeUser(
    id: string,
    status: (typeof USER_STATUS)[keyof typeof USER_STATUS] = USER_STATUS.ACTIVE,
  ): User {
    return new User({
      id,
      email: EmailAddress.create(`${id}@example.com`),
      name: `User ${id}`,
      status,
      createdAt: new Date('2026-11-17T00:00:00.000Z'),
      updatedAt: new Date('2026-11-17T00:00:00.000Z'),
    });
  }

  function seedStandardRoles(roleRepo: FakeAccessRoleRepository) {
    const sa = new Role({
      id: 'role-sa',
      name: 'Super Admin',
      slug: 'super-admin',
      isSystem: true,
      isActive: true,
    });
    const hrm = new Role({
      id: 'role-hrm',
      name: 'HR Manager',
      slug: 'hr-manager',
      isSystem: true,
      isActive: true,
    });
    const rec = new Role({
      id: 'role-rec',
      name: 'Recruiter',
      slug: 'recruiter',
      isSystem: true,
      isActive: true,
    });
    const intr = new Role({
      id: 'role-int',
      name: 'Interviewer',
      slug: 'interviewer',
      isSystem: true,
      isActive: true,
    });
    const inactiveCustom = new Role({
      id: 'role-cust-off',
      name: 'Archived Auditor',
      slug: 'archived-auditor',
      isSystem: false,
      isActive: false,
    });
    roleRepo.roles.set(sa.id, sa);
    roleRepo.roles.set(hrm.id, hrm);
    roleRepo.roles.set(rec.id, rec);
    roleRepo.roles.set(intr.id, intr);
    roleRepo.roles.set(inactiveCustom.id, inactiveCustom);
    return { sa, hrm, rec, intr, inactiveCustom };
  }

  describe('GetUserRolesUseCase', () => {
    it('should return deterministic user roles including inactive assignments (OD-04) without mutation or audit', async () => {
      const userRepo = new FakeAccessUserRepository();
      const roleRepo = new FakeAccessRoleRepository(userRepo);
      const { rec, inactiveCustom } = seedStandardRoles(roleRepo);
      await userRepo.save(makeUser('u-1'));
      roleRepo.userRoles.set('u-1', [rec, inactiveCustom]);

      const useCase = new GetUserRolesUseCase(userRepo, roleRepo);

      for (const perm of ['roles.read', 'roles.assign', 'users.read']) {
        const res = await useCase.execute({
          actor: makeActor([perm], ['hr-manager']),
          targetUserId: 'u-1',
        });
        assert.strictEqual(res.userId, 'u-1');
        assert.deepStrictEqual(
          res.roles.map((r) => r.slug),
          ['archived-auditor', 'recruiter'],
        );
      }
    });

    it('should reject unauthorized actor and missing user', async () => {
      const userRepo = new FakeAccessUserRepository();
      const roleRepo = new FakeAccessRoleRepository(userRepo);
      const useCase = new GetUserRolesUseCase(userRepo, roleRepo);

      await assert.rejects(
        () =>
          useCase.execute({
            actor: makeActor(['vacancies.read'], ['recruiter']),
            targetUserId: 'u-1',
          }),
        (err: unknown) => err instanceof PermissionDeniedException,
      );

      await assert.rejects(
        () =>
          useCase.execute({
            actor: makeActor(['roles.read']),
            targetUserId: 'missing-user',
          }),
        (err: unknown) => err instanceof EntityNotFoundException,
      );
    });
  });

  describe('GetUserEffectivePermissionsUseCase', () => {
    it('should compute deduplicated sorted union across active roles from IPermissionRepository (ignoring inactive roles & stale Role.permissions)', async () => {
      const userRepo = new FakeAccessUserRepository();
      const roleRepo = new FakeAccessRoleRepository(userRepo);
      const permRepo = new FakeAccessPermissionRepository(roleRepo);

      const p1 = Permission.fromKey('p-1', 'vacancies.read');
      const p2 = Permission.fromKey('p-2', 'candidates.read');
      const p3 = Permission.fromKey('p-3', 'interviews.read');
      const pStale = Permission.fromKey('p-stale', 'system_settings.manage');
      permRepo.catalog.set(p1.key, p1);
      permRepo.catalog.set(p2.key, p2);
      permRepo.catalog.set(p3.key, p3);

      const rec = new Role({
        id: 'role-rec',
        name: 'Recruiter',
        slug: 'recruiter',
        isSystem: true,
        isActive: true,
        permissions: [pStale], // stale cached permission on Role object
      });
      const intr = new Role({
        id: 'role-int',
        name: 'Interviewer',
        slug: 'interviewer',
        isSystem: true,
        isActive: true,
      });
      const inactiveCustom = new Role({
        id: 'role-off',
        name: 'Inactive Custom',
        slug: 'inactive-custom',
        isSystem: false,
        isActive: false,
      });

      roleRepo.roles.set(rec.id, rec);
      roleRepo.roles.set(intr.id, intr);
      roleRepo.roles.set(inactiveCustom.id, inactiveCustom);
      roleRepo.rolePermissions.set(rec.id, [p1.id, p2.id]);
      roleRepo.rolePermissions.set(intr.id, [p2.id, p3.id]); // p2 duplicated across roles
      roleRepo.rolePermissions.set(inactiveCustom.id, [pStale.id]);

      await userRepo.save(makeUser('u-1'));
      roleRepo.userRoles.set('u-1', [rec, intr, inactiveCustom]);

      const useCase = new GetUserEffectivePermissionsUseCase(
        userRepo,
        roleRepo,
        permRepo,
      );
      const res = await useCase.execute({
        actor: makeActor(['users.read'], ['hr-manager']),
        targetUserId: 'u-1',
      });

      assert.deepStrictEqual(res.activeRoleSlugs, ['interviewer', 'recruiter']);
      assert.deepStrictEqual(res.effectivePermissions, [
        'candidates.read',
        'interviews.read',
        'vacancies.read',
      ]);
    });

    it('should return empty permissions when user has no active roles, and reject unauthorized or missing user', async () => {
      const userRepo = new FakeAccessUserRepository();
      const roleRepo = new FakeAccessRoleRepository(userRepo);
      const permRepo = new FakeAccessPermissionRepository(roleRepo);
      await userRepo.save(makeUser('u-empty'));

      const useCase = new GetUserEffectivePermissionsUseCase(
        userRepo,
        roleRepo,
        permRepo,
      );

      const emptyRes = await useCase.execute({
        actor: makeActor(['roles.read']),
        targetUserId: 'u-empty',
      });
      assert.deepStrictEqual(emptyRes.activeRoleSlugs, []);
      assert.deepStrictEqual(emptyRes.effectivePermissions, []);

      await assert.rejects(
        () =>
          useCase.execute({
            actor: makeActor(['roles.assign'], ['hr-manager']),
            targetUserId: 'u-empty',
          }),
        (err: unknown) => err instanceof PermissionDeniedException,
      );

      await assert.rejects(
        () =>
          useCase.execute({
            actor: makeActor(['roles.read']),
            targetUserId: 'missing-user',
          }),
        (err: unknown) => err instanceof EntityNotFoundException,
      );
    });
  });

  describe('AssignUserRolesUseCase', () => {
    it('should enforce strict lock ordering (advisory lock always first -> user FOR UPDATE -> read current roles -> roles FOR SHARE ID ASC) and replace-all semantics', async () => {
      const uow = new FakeAccessUnitOfWork();
      const userRepo = new FakeAccessUserRepository();
      const roleRepo = new FakeAccessRoleRepository(userRepo);
      const audit = new FakeAccessAuditLogger();
      const secLog = new FakeAccessSecurityEventLogger();
      const { rec, intr } = seedStandardRoles(roleRepo);

      await userRepo.save(makeUser('u-1'));
      roleRepo.userRoles.set('u-1', [rec]);

      const useCase = new AssignUserRolesUseCase(
        uow,
        userRepo,
        roleRepo,
        audit,
        secLog,
      );

      // Even though target roleSlugs does NOT include super-admin, advisory lock MUST be acquired first
      const res = await useCase.execute({
        actor: makeActor(['roles.assign'], ['hr-manager']),
        targetUserId: 'u-1',
        roleSlugs: ['INTERVIEWER', 'recruiter', 'interviewer'],
      });

      assert.deepStrictEqual(uow.lastLockEvents, [
        `ADVISORY_LOCK:${RBAC_LOCK_NAMESPACE}:${SUPER_ADMIN_MEMBERSHIP_LOCK_KEY}`,
        'USER_FOR_UPDATE:u-1',
        'READ_USER_ROLES:u-1',
        `ROLES_FOR_SHARE_ASC:${intr.id},${rec.id}`,
      ]);
      assert.deepStrictEqual(
        res.roles.map((r) => r.slug),
        ['interviewer', 'recruiter'],
      );
      assert.strictEqual(audit.entries.length, 1);
      assert.strictEqual(audit.entries[0].action, 'USER_ROLES_MODIFIED');
      // Non-super-admin change must NOT emit PRIVILEGE_ROLE_MODIFIED security event
      assert.strictEqual(secLog.entries.length, 0);
      assert.strictEqual(roleRepo.countActiveUsersByRoleSlugCalls, 0);
    });

    it('should forbid actor without roles.assign, missing user, inactive user, missing role, inactive role, and non-privileged actor', async () => {
      const uow = new FakeAccessUnitOfWork();
      const userRepo = new FakeAccessUserRepository();
      const roleRepo = new FakeAccessRoleRepository(userRepo);
      const audit = new FakeAccessAuditLogger();
      const secLog = new FakeAccessSecurityEventLogger();
      seedStandardRoles(roleRepo);
      await userRepo.save(makeUser('u-active'));
      await userRepo.save(makeUser('u-susp', USER_STATUS.SUSPENDED));

      const useCase = new AssignUserRolesUseCase(
        uow,
        userRepo,
        roleRepo,
        audit,
        secLog,
      );

      await assert.rejects(
        () =>
          useCase.execute({
            actor: makeActor(['roles.manage'], ['super-admin']),
            targetUserId: 'u-active',
            roleSlugs: ['recruiter'],
          }),
        (err: unknown) => err instanceof PermissionDeniedException,
      );

      await assert.rejects(
        () =>
          useCase.execute({
            actor: makeActor(['roles.assign'], ['super-admin']),
            targetUserId: 'missing-user',
            roleSlugs: ['recruiter'],
          }),
        (err: unknown) => err instanceof EntityNotFoundException,
      );

      await assert.rejects(
        () =>
          useCase.execute({
            actor: makeActor(['roles.assign'], ['super-admin']),
            targetUserId: 'u-susp',
            roleSlugs: ['recruiter'],
          }),
        (err: unknown) => err instanceof UserSuspendedException,
      );

      await assert.rejects(
        () =>
          useCase.execute({
            actor: makeActor(['roles.assign'], ['super-admin']),
            targetUserId: 'u-active',
            roleSlugs: ['nonexistent-role'],
          }),
        (err: unknown) => err instanceof EntityNotFoundException,
      );

      await assert.rejects(
        () =>
          useCase.execute({
            actor: makeActor(['roles.assign'], ['super-admin']),
            targetUserId: 'u-active',
            roleSlugs: ['archived-auditor'],
          }),
        (err: unknown) => err instanceof InactiveRoleAssignmentException,
      );

      await assert.rejects(
        () =>
          useCase.execute({
            actor: makeActor(['roles.assign'], ['recruiter']),
            targetUserId: 'u-active',
            roleSlugs: ['recruiter'],
          }),
        (err: unknown) => err instanceof RoleAssignmentUnauthorizedException,
      );
      assert.strictEqual(audit.entries.length, 0);
    });

    it('should forbid HR Manager from assigning or removing super-admin', async () => {
      const uow = new FakeAccessUnitOfWork();
      const userRepo = new FakeAccessUserRepository();
      const roleRepo = new FakeAccessRoleRepository(userRepo);
      const audit = new FakeAccessAuditLogger();
      const secLog = new FakeAccessSecurityEventLogger();
      const { sa } = seedStandardRoles(roleRepo);
      await userRepo.save(makeUser('u-1'));
      await userRepo.save(makeUser('u-sa'));
      roleRepo.userRoles.set('u-sa', [sa]);

      const useCase = new AssignUserRolesUseCase(
        uow,
        userRepo,
        roleRepo,
        audit,
        secLog,
      );

      // HRM trying to assign super-admin
      await assert.rejects(
        () =>
          useCase.execute({
            actor: makeActor(['roles.assign'], ['hr-manager']),
            targetUserId: 'u-1',
            roleSlugs: ['super-admin'],
          }),
        (err: unknown) => err instanceof CannotAssignSuperAdminException,
      );

      // HRM trying to replace roles on an existing super-admin (which would remove super-admin)
      await assert.rejects(
        () =>
          useCase.execute({
            actor: makeActor(['roles.assign'], ['hr-manager']),
            targetUserId: 'u-sa',
            roleSlugs: ['recruiter'],
          }),
        (err: unknown) => err instanceof CannotAssignSuperAdminException,
      );

      assert.strictEqual(audit.entries.length, 0);
      assert.strictEqual(secLog.entries.length, 0);
    });

    it('should protect Last Active Super Admin on replace-all removal and emit security event when super-admin membership changes', async () => {
      const uow = new FakeAccessUnitOfWork();
      const userRepo = new FakeAccessUserRepository();
      const roleRepo = new FakeAccessRoleRepository(userRepo);
      const audit = new FakeAccessAuditLogger();
      const secLog = new FakeAccessSecurityEventLogger();
      const { sa } = seedStandardRoles(roleRepo);

      await userRepo.save(makeUser('u-sa-1'));
      await userRepo.save(makeUser('u-sa-2'));
      roleRepo.userRoles.set('u-sa-1', [sa]);

      const useCase = new AssignUserRolesUseCase(
        uow,
        userRepo,
        roleRepo,
        audit,
        secLog,
      );

      // Removing last active super-admin must fail
      await assert.rejects(
        () =>
          useCase.execute({
            actor: makeActor(['roles.assign'], ['super-admin']),
            targetUserId: 'u-sa-1',
            roleSlugs: ['recruiter'],
          }),
        (err: unknown) => err instanceof LastSuperAdminProtectedException,
      );

      // Assigning super-admin to second user succeeds and emits audit + security event
      await useCase.execute({
        actor: makeActor(['roles.assign'], ['super-admin']),
        targetUserId: 'u-sa-2',
        roleSlugs: ['super-admin'],
      });
      assert.strictEqual(audit.entries.length, 1);
      assert.strictEqual(secLog.entries.length, 1);
      assert.strictEqual(secLog.entries[0].eventType, 'PRIVILEGE_ROLE_MODIFIED');

      // Now removing super-admin from u-sa-1 succeeds because u-sa-2 is active
      await useCase.execute({
        actor: makeActor(['roles.assign'], ['super-admin']),
        targetUserId: 'u-sa-1',
        roleSlugs: ['recruiter'],
      });
      assert.strictEqual(audit.entries.length, 2);
      assert.strictEqual(secLog.entries.length, 2);
    });

    it('should treat identical role set as no-op and rollback assignment/audit/security event on failure', async () => {
      const uow = new FakeAccessUnitOfWork();
      const userRepo = new FakeAccessUserRepository();
      const roleRepo = new FakeAccessRoleRepository(userRepo);
      const audit = new FakeAccessAuditLogger();
      const secLog = new FakeAccessSecurityEventLogger();
      const { rec } = seedStandardRoles(roleRepo);

      await userRepo.save(makeUser('u-1'));
      roleRepo.userRoles.set('u-1', [rec]);

      const useCase = new AssignUserRolesUseCase(
        uow,
        userRepo,
        roleRepo,
        audit,
        secLog,
      );

      // No-op
      const noOpRes = await useCase.execute({
        actor: makeActor(['roles.assign'], ['super-admin']),
        targetUserId: 'u-1',
        roleSlugs: ['recruiter'],
      });
      assert.deepStrictEqual(
        noOpRes.roles.map((r) => r.slug),
        ['recruiter'],
      );
      assert.strictEqual(roleRepo.assignUserRolesCalls, 0);
      assert.strictEqual(audit.entries.length, 0);
      assert.strictEqual(secLog.entries.length, 0);

      // Rollback when audit fails
      audit.failNextAppend = true;
      await assert.rejects(() =>
        useCase.execute({
          actor: makeActor(['roles.assign'], ['super-admin']),
          targetUserId: 'u-1',
          roleSlugs: ['super-admin'],
        }),
      );
      assert.strictEqual(uow.rolledBackCount, 1);
      assert.deepStrictEqual(
        (await roleRepo.findRolesByUserId('u-1')).map((r) => r.slug),
        ['recruiter'],
      );
      assert.strictEqual(audit.entries.length, 0);
      assert.strictEqual(secLog.entries.length, 0);

      // Rollback when security event logger fails
      secLog.failNextAppend = true;
      await assert.rejects(() =>
        useCase.execute({
          actor: makeActor(['roles.assign'], ['super-admin']),
          targetUserId: 'u-1',
          roleSlugs: ['super-admin'],
        }),
      );
      assert.strictEqual(uow.rolledBackCount, 2);
      assert.deepStrictEqual(
        (await roleRepo.findRolesByUserId('u-1')).map((r) => r.slug),
        ['recruiter'],
      );
      assert.strictEqual(audit.entries.length, 0);
      assert.strictEqual(secLog.entries.length, 0);
    });
  });

  describe('RevokeUserRoleUseCase', () => {
    it('should acquire advisory lock ONLY for super-admin, enforce user->role lock order, and handle missing assignment as idempotent no-op', async () => {
      const uow = new FakeAccessUnitOfWork();
      const userRepo = new FakeAccessUserRepository();
      const roleRepo = new FakeAccessRoleRepository(userRepo);
      const audit = new FakeAccessAuditLogger();
      const secLog = new FakeAccessSecurityEventLogger();
      const { rec, intr } = seedStandardRoles(roleRepo);

      await userRepo.save(makeUser('u-1'));
      roleRepo.userRoles.set('u-1', [rec, intr]);

      const useCase = new RevokeUserRoleUseCase(
        uow,
        userRepo,
        roleRepo,
        audit,
        secLog,
      );

      // 1. Revoke non-super-admin: NO advisory lock, user FOR UPDATE -> read -> role FOR SHARE
      const res = await useCase.execute({
        actor: makeActor(['roles.assign'], ['hr-manager']),
        targetUserId: 'u-1',
        roleSlug: 'interviewer',
      });
      assert.deepStrictEqual(uow.lastLockEvents, [
        'USER_FOR_UPDATE:u-1',
        'READ_USER_ROLES:u-1',
        'ROLE_FOR_SHARE:interviewer',
      ]);
      assert.deepStrictEqual(
        res.roles.map((r) => r.slug),
        ['recruiter'],
      );
      assert.strictEqual(audit.entries.length, 1);
      assert.strictEqual(audit.entries[0].action, 'USER_ROLE_REVOKED');
      assert.strictEqual(secLog.entries.length, 0);
      assert.strictEqual(roleRepo.countActiveUsersByRoleSlugCalls, 0);

      // 2. Revoke missing assignment: idempotent no-op (no audit, no security event, no Last Super Admin check)
      const noOpRes = await useCase.execute({
        actor: makeActor(['roles.assign'], ['super-admin']),
        targetUserId: 'u-1',
        roleSlug: 'super-admin',
      });
      assert.deepStrictEqual(uow.lastLockEvents, [
        `ADVISORY_LOCK:${RBAC_LOCK_NAMESPACE}:${SUPER_ADMIN_MEMBERSHIP_LOCK_KEY}`,
        'USER_FOR_UPDATE:u-1',
        'READ_USER_ROLES:u-1',
        'ROLE_FOR_SHARE:super-admin',
      ]);
      assert.deepStrictEqual(
        noOpRes.roles.map((r) => r.slug),
        ['recruiter'],
      );
      assert.strictEqual(audit.entries.length, 1);
      assert.strictEqual(secLog.entries.length, 0);
      assert.strictEqual(roleRepo.countActiveUsersByRoleSlugCalls, 0);
    });

    it('should forbid HR Manager from revoking super-admin and protect Last Active Super Admin ONLY for active users', async () => {
      const uow = new FakeAccessUnitOfWork();
      const userRepo = new FakeAccessUserRepository();
      const roleRepo = new FakeAccessRoleRepository(userRepo);
      const audit = new FakeAccessAuditLogger();
      const secLog = new FakeAccessSecurityEventLogger();
      const { sa } = seedStandardRoles(roleRepo);

      await userRepo.save(makeUser('u-sa-active', USER_STATUS.ACTIVE));
      await userRepo.save(makeUser('u-sa-inactive', USER_STATUS.SUSPENDED));
      roleRepo.userRoles.set('u-sa-active', [sa]);
      roleRepo.userRoles.set('u-sa-inactive', [sa]);

      const useCase = new RevokeUserRoleUseCase(
        uow,
        userRepo,
        roleRepo,
        audit,
        secLog,
      );

      // HR Manager cannot revoke super-admin
      await assert.rejects(
        () =>
          useCase.execute({
            actor: makeActor(['roles.assign'], ['hr-manager']),
            targetUserId: 'u-sa-active',
            roleSlug: 'super-admin',
          }),
        (err: unknown) => err instanceof CannotAssignSuperAdminException,
      );

      // Last active super-admin cannot be revoked
      await assert.rejects(
        () =>
          useCase.execute({
            actor: makeActor(['roles.assign'], ['super-admin']),
            targetUserId: 'u-sa-active',
            roleSlug: 'super-admin',
          }),
        (err: unknown) => err instanceof LastSuperAdminProtectedException,
      );

      // Inactive/suspended user holding super-admin CAN have super-admin revoked without triggering Last Active Super Admin block
      const inactiveRevoke = await useCase.execute({
        actor: makeActor(['roles.assign'], ['super-admin']),
        targetUserId: 'u-sa-inactive',
        roleSlug: 'super-admin',
      });
      assert.deepStrictEqual(inactiveRevoke.roles, []);
      assert.strictEqual(audit.entries.length, 1);
      assert.strictEqual(secLog.entries.length, 1);
      assert.strictEqual(secLog.entries[0].eventType, 'PRIVILEGE_ROLE_MODIFIED');
    });

    it('should rollback revocation, audit, and security event on failure, and verify auth/missing user/role errors', async () => {
      const uow = new FakeAccessUnitOfWork();
      const userRepo = new FakeAccessUserRepository();
      const roleRepo = new FakeAccessRoleRepository(userRepo);
      const audit = new FakeAccessAuditLogger();
      const secLog = new FakeAccessSecurityEventLogger();
      const { sa } = seedStandardRoles(roleRepo);

      await userRepo.save(makeUser('u-sa-1'));
      await userRepo.save(makeUser('u-sa-2'));
      roleRepo.userRoles.set('u-sa-1', [sa]);
      roleRepo.userRoles.set('u-sa-2', [sa]);

      const useCase = new RevokeUserRoleUseCase(
        uow,
        userRepo,
        roleRepo,
        audit,
        secLog,
      );

      await assert.rejects(
        () =>
          useCase.execute({
            actor: makeActor(['roles.manage'], ['super-admin']),
            targetUserId: 'u-sa-1',
            roleSlug: 'super-admin',
          }),
        (err: unknown) => err instanceof PermissionDeniedException,
      );

      await assert.rejects(
        () =>
          useCase.execute({
            actor: makeActor(['roles.assign'], ['super-admin']),
            targetUserId: 'missing-user',
            roleSlug: 'recruiter',
          }),
        (err: unknown) => err instanceof EntityNotFoundException,
      );

      await assert.rejects(
        () =>
          useCase.execute({
            actor: makeActor(['roles.assign'], ['super-admin']),
            targetUserId: 'u-sa-1',
            roleSlug: 'missing-role',
          }),
        (err: unknown) => err instanceof EntityNotFoundException,
      );

      // Rollback on audit failure (3rd rollback after missing-user and missing-role)
      audit.failNextAppend = true;
      await assert.rejects(() =>
        useCase.execute({
          actor: makeActor(['roles.assign'], ['super-admin']),
          targetUserId: 'u-sa-1',
          roleSlug: 'super-admin',
        }),
      );
      assert.strictEqual(uow.rolledBackCount, 3);
      assert.strictEqual(
        (await roleRepo.findRolesByUserId('u-sa-1')).length,
        1,
      );
      assert.strictEqual(audit.entries.length, 0);
      assert.strictEqual(secLog.entries.length, 0);

      // Rollback on security event failure
      secLog.failNextAppend = true;
      await assert.rejects(() =>
        useCase.execute({
          actor: makeActor(['roles.assign'], ['super-admin']),
          targetUserId: 'u-sa-1',
          roleSlug: 'super-admin',
        }),
      );
      assert.strictEqual(uow.rolledBackCount, 4);
      assert.strictEqual(
        (await roleRepo.findRolesByUserId('u-sa-1')).length,
        1,
      );
      assert.strictEqual(audit.entries.length, 0);
      assert.strictEqual(secLog.entries.length, 0);

      // Consistent transaction ID across user/role operations
      assert.strictEqual(
        new Set([...userRepo.txIdsSeen, ...roleRepo.txIdsSeen]).size > 0,
        true,
      );
    });
  });
});
