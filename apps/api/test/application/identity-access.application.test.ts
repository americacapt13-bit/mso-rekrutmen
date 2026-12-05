import { describe, it } from 'node:test';
import assert from 'node:assert';
import * as fs from 'node:fs';
import * as path from 'node:path';
import ts from 'typescript';

import {
  ActorContext,
  BusinessAuditLogEntry,
  EntityNotFoundException,
  IBusinessAuditLogRepository,
  IClockPort,
  IEmailOutboxRepository,
  IMenuRepository,
  IPasswordResetTokenRepository,
  IPermissionRepository,
  IRoleRepository,
  ISecurityEventLogRepository,
  ITokenService,
  ITransactionContext,
  IUnitOfWork,
  IUserRepository,
  IUserSessionRepository,
  MenuRecord,
  PaginatedResult,
  PasswordResetTokenRecord,
  RoleFilterParams,
  SecurityEventLogEntry,
} from '../../src/application/ports';
import {
  EmailAddress,
  User,
  UserSession,
} from '../../src/modules/identity-access/domain';
import {
  Permission,
  PermissionDeniedException,
  Role,
} from '../../src/modules/access-management/domain';
import {
  AdminRevokeUserSessionsUseCase,
  GetCurrentUserUseCase,
  InvalidRevocationReasonException,
  LogoutAllOwnSessionsUseCase,
  LogoutCurrentSessionUseCase,
  RequestPasswordResetUseCase,
} from '../../src/modules/identity-access/application';

// --- Fake / In-Memory Implementations ---

interface FakeTxContext extends ITransactionContext {
  readonly commitCallbacks: Array<() => void>;
  readonly stagedData: Map<symbol, unknown>;
}

class FakeUnitOfWork implements IUnitOfWork {
  public rolledBackCount = 0;
  private counter = 0;

  async execute<T>(work: (tx: ITransactionContext) => Promise<T>): Promise<T> {
    this.counter += 1;
    const tx: FakeTxContext = {
      transactionId: `tx-${this.counter}`,
      commitCallbacks: [],
      stagedData: new Map<symbol, unknown>(),
    };
    try {
      const result = await work(tx);
      for (const commitCb of tx.commitCallbacks) {
        commitCb();
      }
      tx.stagedData.clear();
      return result;
    } catch (err) {
      // Discard staged commit callbacks and staged state on rollback
      tx.commitCallbacks.length = 0;
      tx.stagedData.clear();
      this.rolledBackCount += 1;
      throw err;
    }
  }

  async acquireAdvisoryLock(): Promise<void> {
    // no-op for in-memory fake
  }
}

class FakeUserRepository implements IUserRepository {
  public readonly users = new Map<string, User>();

  async findById(id: string): Promise<User | null> {
    return this.users.get(id) ?? null;
  }
  async findByIdForUpdate(
    id: string,
    _tx: ITransactionContext,
  ): Promise<User | null> {
    return this.users.get(id) ?? null;
  }
  async findByEmail(normalizedEmail: string): Promise<User | null> {
    for (const u of this.users.values()) {
      if (u.email.getValue() === normalizedEmail) return u;
    }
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

class FakeUserSessionRepository implements IUserSessionRepository {
  public readonly sessions = new Map<string, UserSession>();

  private cloneSession(s: UserSession): UserSession {
    return new UserSession({
      id: s.id,
      userId: s.userId,
      tokenFamilyId: s.tokenFamilyId,
      refreshTokenHash: s.refreshTokenHash,
      userAgent: s.userAgent,
      ipAddress: s.ipAddress,
      expiresAt: new Date(s.expiresAt.getTime()),
      absoluteExpiresAt: new Date(s.absoluteExpiresAt.getTime()),
      revokedAt: s.revokedAt ? new Date(s.revokedAt.getTime()) : null,
      revokeReason: s.revokeReason,
      lastUsedAt: new Date(s.lastUsedAt.getTime()),
      createdAt: new Date(s.createdAt.getTime()),
    });
  }

  async create(session: UserSession, tx?: ITransactionContext): Promise<void> {
    if (tx && 'commitCallbacks' in tx) {
      (tx as FakeTxContext).commitCallbacks.push(() => {
        this.sessions.set(session.id, session);
      });
    } else {
      this.sessions.set(session.id, session);
    }
  }
  async findById(sessionId: string): Promise<UserSession | null> {
    const s = this.sessions.get(sessionId);
    return s ? this.cloneSession(s) : null;
  }
  async findByTokenHash(hash: string): Promise<UserSession | null> {
    for (const s of this.sessions.values()) {
      if (s.refreshTokenHash === hash) return this.cloneSession(s);
    }
    return null;
  }
  async findByTokenHashForUpdate(hash: string): Promise<UserSession | null> {
    return this.findByTokenHash(hash);
  }
  async update(session: UserSession, tx?: ITransactionContext): Promise<void> {
    if (tx && 'commitCallbacks' in tx) {
      (tx as FakeTxContext).commitCallbacks.push(() => {
        this.sessions.set(session.id, session);
      });
    } else {
      this.sessions.set(session.id, session);
    }
  }
  async revokeSession(
    sessionId: string,
    reason: string,
    tx?: ITransactionContext,
  ): Promise<void> {
    const apply = () => {
      const s = this.sessions.get(sessionId);
      if (s) {
        s.revoke(reason as UserSession['revokeReason'] & string);
      }
    };
    if (tx && 'commitCallbacks' in tx) {
      (tx as FakeTxContext).commitCallbacks.push(apply);
    } else {
      apply();
    }
  }
  async revokeTokenFamily(
    tokenFamilyId: string,
    reason: string,
    tx?: ITransactionContext,
  ): Promise<number> {
    let count = 0;
    for (const s of this.sessions.values()) {
      if (s.tokenFamilyId === tokenFamilyId && !s.isRevoked()) count += 1;
    }
    const apply = () => {
      for (const s of this.sessions.values()) {
        if (s.tokenFamilyId === tokenFamilyId && !s.isRevoked()) {
          s.revoke(reason as UserSession['revokeReason'] & string);
        }
      }
    };
    if (tx && 'commitCallbacks' in tx) {
      (tx as FakeTxContext).commitCallbacks.push(apply);
    } else {
      apply();
    }
    return count;
  }
  async revokeAllUserSessions(
    userId: string,
    reason: string,
    tx?: ITransactionContext,
  ): Promise<number> {
    let count = 0;
    for (const s of this.sessions.values()) {
      if (s.userId === userId && !s.isRevoked()) count += 1;
    }
    const apply = () => {
      for (const s of this.sessions.values()) {
        if (s.userId === userId && !s.isRevoked()) {
          s.revoke(reason as UserSession['revokeReason'] & string);
        }
      }
    };
    if (tx && 'commitCallbacks' in tx) {
      (tx as FakeTxContext).commitCallbacks.push(apply);
    } else {
      apply();
    }
    return count;
  }
  async deleteExpiredSessions(): Promise<number> {
    return 0;
  }
}

interface FakeRoleState {
  readonly roles: Map<string, Role>;
  readonly userRoles: Map<string, Role[]>;
  readonly rolePermissions: Map<string, string[]>;
}

class FakeRoleRepository implements IRoleRepository {
  public readonly roles = new Map<string, Role>();
  public readonly userRoles = new Map<string, Role[]>();
  public readonly rolePermissions = new Map<string, string[]>();
  public isUserActiveFn: (userId: string) => boolean = () => true;
  private readonly txStateKey = Symbol('FakeRoleRepositoryState');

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

  private getState(tx?: ITransactionContext): FakeRoleState {
    if (tx && 'stagedData' in tx) {
      const fakeTx = tx as FakeTxContext;
      const existing = fakeTx.stagedData.get(this.txStateKey) as
        | FakeRoleState
        | undefined;
      if (existing) {
        return existing;
      }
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
      const staged: FakeRoleState = {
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
    const found = this.getState(tx).roles.get(id);
    return found ? this.cloneRole(found) : null;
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
    return this.findBySlug(slug, tx);
  }
  async findBySlugsForShare(
    slugs: readonly string[],
    tx: ITransactionContext,
  ): Promise<Role[]> {
    const normSet = new Set(slugs.map((s) => s.trim().toLowerCase()));
    const matched: Role[] = [];
    for (const r of this.getState(tx).roles.values()) {
      if (normSet.has(r.slug)) matched.push(this.cloneRole(r));
    }
    return matched.sort((a, b) => a.id.localeCompare(b.id));
  }
  async findAll(includeInactive = false): Promise<Role[]> {
    return Array.from(this.roles.values())
      .filter((r) => includeInactive || r.isActive)
      .map((r) => this.cloneRole(r));
  }
  async findPaginated(params: RoleFilterParams): Promise<PaginatedResult<Role>> {
    const excluded = new Set(
      (params.excludeSlugs ?? []).map((s) => s.trim().toLowerCase()),
    );
    const search = params.search?.trim().toLowerCase();
    const filtered = Array.from(this.roles.values()).filter((r) => {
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
    });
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
    return (this.getState(tx).userRoles.get(userId) ?? []).map((r) =>
      this.cloneRole(r),
    );
  }
  async save(role: Role, tx?: ITransactionContext): Promise<void> {
    this.getState(tx).roles.set(role.id, this.cloneRole(role));
  }
  async syncRolePermissions(
    roleId: string,
    permissionIds: readonly string[],
    tx: ITransactionContext,
  ): Promise<void> {
    this.getState(tx).rolePermissions.set(roleId, [...permissionIds]);
  }
  async delete(id: string, tx?: ITransactionContext): Promise<void> {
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
    const norm = slug.trim().toLowerCase();
    let count = 0;
    for (const [userId, assigned] of this.getState(tx).userRoles.entries()) {
      if (!this.isUserActiveFn(userId)) continue;
      if (assigned.some((r) => r.slug === norm && r.isActive)) count += 1;
    }
    return count;
  }
  async assignUserRoles(
    userId: string,
    roleIds: readonly string[],
    tx?: ITransactionContext,
  ): Promise<void> {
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
    const state = this.getState(tx);
    const current = state.userRoles.get(userId) ?? [];
    const next = current.filter((r) => r.id !== roleId);
    if (next.length === current.length) return false;
    state.userRoles.set(userId, next);
    return true;
  }
}

class FakePermissionRepository implements IPermissionRepository {
  public readonly catalog = new Map<string, Permission>();
  public readonly rolePermissions = new Map<string, Permission[]>();

  async findById(id: string): Promise<Permission | null> {
    for (const p of this.catalog.values()) {
      if (p.id === id) return p;
    }
    return null;
  }
  async findByKey(canonicalKey: string): Promise<Permission | null> {
    return this.catalog.get(canonicalKey.trim().toLowerCase()) ?? null;
  }
  async findByKeys(canonicalKeys: readonly string[]): Promise<Permission[]> {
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
  async findByRoleIds(roleIds: readonly string[]): Promise<Permission[]> {
    const out: Permission[] = [];
    for (const rid of roleIds) {
      out.push(...(this.rolePermissions.get(rid) ?? []));
    }
    return out;
  }
}

class FakeMenuRepository implements IMenuRepository {
  public readonly menus: MenuRecord[] = [];

  async findAllActive(): Promise<MenuRecord[]> {
    return this.menus.filter((m) => m.isActive);
  }
  async findAccessibleMenus(
    permissionKeys: readonly string[],
  ): Promise<MenuRecord[]> {
    const keySet = new Set(permissionKeys);
    return this.menus.filter(
      (m) =>
        m.isActive &&
        m.isVisible &&
        (m.requiredPermissionKeys.length === 0 ||
          m.requiredPermissionKeys.some((req) => keySet.has(req))),
    );
  }
  async saveHierarchy(): Promise<void> {}
}

class FakePasswordResetTokenRepository implements IPasswordResetTokenRepository {
  public readonly tokens: Array<{
    userId: string;
    tokenHash: string;
    expiresAt: Date;
    usedAt: Date | null;
  }> = [];

  async create(record: {
    userId: string;
    tokenHash: string;
    expiresAt: Date;
  }): Promise<void> {
    this.tokens.push({ ...record, usedAt: null });
  }
  async findByTokenHash(): Promise<PasswordResetTokenRecord | null> {
    return null;
  }
  async markAsUsed(): Promise<void> {}
  async deleteExpiredTokens(): Promise<number> {
    return 0;
  }
}

class FakeEmailOutboxRepository implements IEmailOutboxRepository {
  public readonly enqueued: Array<{
    recipient: string;
    subject: string;
    template: string;
    payload: Record<string, unknown>;
  }> = [];

  async enqueue(email: {
    recipient: string;
    subject: string;
    template: string;
    payload: Record<string, unknown>;
  }): Promise<void> {
    this.enqueued.push(email);
  }
  async claimPendingBatch() {
    return [];
  }
  async markAsSent(): Promise<void> {}
  async markAsFailed(): Promise<void> {}
}

class FakeBusinessAuditLogger implements IBusinessAuditLogRepository {
  public readonly logs: BusinessAuditLogEntry[] = [];
  async append(event: BusinessAuditLogEntry): Promise<void> {
    this.logs.push(event);
  }
}

class FakeSecurityEventLogger implements ISecurityEventLogRepository {
  public readonly logs: SecurityEventLogEntry[] = [];
  async append(event: SecurityEventLogEntry): Promise<void> {
    this.logs.push(event);
  }
}

class FakeTokenService implements ITokenService {
  async generateAccessToken() {
    return { token: 'fake-jwt', expiresAt: new Date() };
  }
  async verifyAccessToken() {
    return { sub: 'u', sid: 's', token_use: 'access' as const };
  }
  async generateRefreshToken() {
    return { rawToken: 'raw-refresh', tokenHash: 'hash-refresh' };
  }
  async generatePasswordResetToken() {
    return {
      rawToken: 'raw-reset-token-32bytes',
      tokenHash: 'sha256-reset-token-hash',
    };
  }
  hashToken(raw: string): string {
    return `sha256:${raw}`;
  }
}

class FakeClock implements IClockPort {
  constructor(private readonly fixedNow: Date) {}
  now(): Date {
    return new Date(this.fixedNow.getTime());
  }
}

// --- Helper Builders ---

function buildActiveUser(id: string, emailStr: string, name = 'Staff User'): User {
  const now = new Date('2026-11-17T08:00:00Z');
  return new User({
    id,
    email: EmailAddress.create(emailStr),
    name,
    status: 'ACTIVE',
    createdAt: now,
    updatedAt: now,
  });
}

function buildSession(id: string, userId: string, familyId: string): UserSession {
  return UserSession.createInitial({
    id,
    userId,
    tokenFamilyId: familyId,
    refreshTokenHash: `hash-${id}`,
    now: new Date('2026-11-17T08:00:00Z'),
  });
}

// --- Test Suites ---

describe('Identity & Access Application Use Cases — Stage 2.1', () => {
  function isNodeBufferReference(node: ts.Node): boolean {
    // 1. Computed property access: globalThis['Buffer'], globalThis["Buffer"], global['Buffer']
    if (ts.isElementAccessExpression(node)) {
      const isGlobalObj =
        ts.isIdentifier(node.expression) &&
        (node.expression.text === 'globalThis' ||
          node.expression.text === 'global');
      const isBufferLiteral =
        node.argumentExpression !== undefined &&
        (ts.isStringLiteral(node.argumentExpression) ||
          ts.isNoSubstitutionTemplateLiteral(node.argumentExpression)) &&
        node.argumentExpression.text === 'Buffer';
      return isGlobalObj && isBufferLiteral;
    }

    if (!ts.isIdentifier(node) || node.text !== 'Buffer') {
      return false;
    }
    const parent = node.parent;
    if (!parent) return false;

    // 2. Destructuring from globalThis / global: const { Buffer } = globalThis; const { Buffer: Buf } = globalThis;
    if (ts.isBindingElement(parent)) {
      const isDestructuredProp =
        parent.propertyName === node ||
        (!parent.propertyName && parent.name === node);
      if (!isDestructuredProp) {
        return false;
      }
      const bindingPattern = parent.parent;
      const decl = bindingPattern?.parent;
      if (
        decl &&
        (ts.isVariableDeclaration(decl) || ts.isParameter(decl)) &&
        decl.initializer &&
        ts.isIdentifier(decl.initializer) &&
        (decl.initializer.text === 'globalThis' ||
          decl.initializer.text === 'global')
      ) {
        return true;
      }
      return false;
    }

    // 3. Exclude declaration identifiers (interface property, class field, variable/param name, etc.)
    if (
      (ts.isPropertySignature(parent) && parent.name === node) ||
      (ts.isPropertyDeclaration(parent) && parent.name === node) ||
      (ts.isPropertyAssignment(parent) && parent.name === node) ||
      (ts.isShorthandPropertyAssignment(parent) && parent.name === node) ||
      (ts.isMethodDeclaration(parent) && parent.name === node) ||
      (ts.isMethodSignature(parent) && parent.name === node) ||
      (ts.isParameter(parent) && parent.name === node) ||
      (ts.isVariableDeclaration(parent) && parent.name === node) ||
      (ts.isFunctionDeclaration(parent) && parent.name === node) ||
      (ts.isClassDeclaration(parent) && parent.name === node) ||
      (ts.isInterfaceDeclaration(parent) && parent.name === node) ||
      (ts.isTypeAliasDeclaration(parent) && parent.name === node) ||
      (ts.isImportSpecifier(parent) && parent.name === node)
    ) {
      return false;
    }

    // 4. Exclude obj.Buffer unless obj is globalThis or global
    if (ts.isPropertyAccessExpression(parent) && parent.name === node) {
      return (
        ts.isIdentifier(parent.expression) &&
        (parent.expression.text === 'globalThis' ||
          parent.expression.text === 'global')
      );
    }

    if (ts.isQualifiedName(parent) && parent.right === node) {
      return (
        ts.isIdentifier(parent.left) &&
        (parent.left.text === 'globalThis' || parent.left.text === 'global')
      );
    }

    return true;
  }

  function auditApplicationSourceFile(
    filePath: string,
    content: string,
    rootDir: string,
  ): string[] {
    const forbiddenPackages = [
      '@prisma/',
      'prisma',
      '@nestjs/',
      'express',
      'fastify',
      'pg',
      'typeorm',
      'knex',
      'mysql',
      'mysql2',
      'sqlite3',
      'redis',
      'ioredis',
      'bullmq',
    ];
    const nodeBuiltins = [
      'buffer',
      'fs',
      'fs/promises',
      'http',
      'https',
      'net',
      'dgram',
      'child_process',
      'crypto',
      'path',
      'os',
      'process',
    ];
    const violations: string[] = [];
    const sf = ts.createSourceFile(filePath, content, ts.ScriptTarget.Latest, true);
    const rel = path.relative(rootDir, filePath).replace(/\\/g, '/');

    function checkSpec(spec: string, line: number) {
      for (const pkg of forbiddenPackages) {
        if (spec === pkg || spec.startsWith(pkg)) {
          violations.push(`${rel}:${line} -> Forbidden package "${spec}"`);
        }
      }
      const bare = spec.startsWith('node:') ? spec.slice(5) : spec;
      if (spec.startsWith('node:') || nodeBuiltins.includes(bare)) {
        violations.push(`${rel}:${line} -> Forbidden Node built-in "${spec}"`);
      }
      if (spec.startsWith('.')) {
        const resolved = path
          .normalize(path.resolve(path.dirname(filePath), spec))
          .toLowerCase();
        if (
          resolved.includes(`${path.sep}infrastructure${path.sep}`) ||
          resolved.includes(`${path.sep}presentation${path.sep}`)
        ) {
          violations.push(
            `${rel}:${line} -> Forbidden Infrastructure/Presentation import "${spec}"`,
          );
        }
      }
    }

    function walk(node: ts.Node) {
      const { line } = sf.getLineAndCharacterOfPosition(node.getStart());
      const lineNum = line + 1;

      if (
        ts.isImportDeclaration(node) &&
        node.moduleSpecifier &&
        ts.isStringLiteral(node.moduleSpecifier)
      ) {
        checkSpec(node.moduleSpecifier.text, lineNum);
      }

      if (
        ts.isExportDeclaration(node) &&
        node.moduleSpecifier &&
        ts.isStringLiteral(node.moduleSpecifier)
      ) {
        checkSpec(node.moduleSpecifier.text, lineNum);
      }

      if (ts.isImportTypeNode(node)) {
        if (
          ts.isLiteralTypeNode(node.argument) &&
          ts.isStringLiteral(node.argument.literal)
        ) {
          checkSpec(node.argument.literal.text, lineNum);
        } else {
          violations.push(`${rel}:${lineNum} -> Non-literal ImportTypeNode`);
        }
      }

      if (
        ts.isImportEqualsDeclaration(node) &&
        ts.isExternalModuleReference(node.moduleReference)
      ) {
        const expr = node.moduleReference.expression;
        if (expr && ts.isStringLiteral(expr)) {
          checkSpec(expr.text, lineNum);
        } else {
          violations.push(
            `${rel}:${lineNum} -> Non-literal ImportEqualsDeclaration`,
          );
        }
      }

      if (ts.isCallExpression(node)) {
        if (node.expression.kind === ts.SyntaxKind.ImportKeyword) {
          const arg = node.arguments[0];
          if (arg && ts.isStringLiteral(arg)) {
            checkSpec(arg.text, lineNum);
          } else {
            violations.push(`${rel}:${lineNum} -> Non-literal dynamic import()`);
          }
        } else if (
          ts.isIdentifier(node.expression) &&
          node.expression.escapedText === 'require'
        ) {
          const arg = node.arguments[0];
          if (arg && ts.isStringLiteral(arg)) {
            checkSpec(arg.text, lineNum);
          } else {
            violations.push(`${rel}:${lineNum} -> CommonJS require()`);
          }
        }
      }

      if (isNodeBufferReference(node)) {
        violations.push(`${rel}:${lineNum} -> Forbidden Node.js Buffer usage`);
      }

      ts.forEachChild(node, walk);
    }

    walk(sf);
    return violations;
  }

  it('should explicitly verify completeness of all required Application Layer files and ZERO forbidden imports/Buffer usage', () => {
    const rootDir = path.resolve(__dirname, '../../../..');
    const expectedApplicationFiles = [
      // Stage 1 + Stage 2.2 Stage 0 Core Ports (24 files)
      'apps/api/src/application/ports/common/unit-of-work.port.ts',
      'apps/api/src/application/ports/common/actor-context.port.ts',
      'apps/api/src/application/ports/common/pagination.types.ts',
      'apps/api/src/application/ports/common/application.exception.ts',
      'apps/api/src/application/ports/common/index.ts',
      'apps/api/src/application/ports/repositories/identity-access.repositories.ts',
      'apps/api/src/application/ports/repositories/access-management.repositories.ts',
      'apps/api/src/application/ports/repositories/candidate.repositories.ts',
      'apps/api/src/application/ports/repositories/vacancy.repositories.ts',
      'apps/api/src/application/ports/repositories/application.repositories.ts',
      'apps/api/src/application/ports/repositories/interview-evaluation.repositories.ts',
      'apps/api/src/application/ports/repositories/cross-cutting.repositories.ts',
      'apps/api/src/application/ports/repositories/index.ts',
      'apps/api/src/application/ports/services/token.service.port.ts',
      'apps/api/src/application/ports/services/password-hasher.port.ts',
      'apps/api/src/application/ports/services/file-storage.port.ts',
      'apps/api/src/application/ports/services/mailer.service.port.ts',
      'apps/api/src/application/ports/services/antivirus-scanner.port.ts',
      'apps/api/src/application/ports/services/clock.port.ts',
      'apps/api/src/application/ports/services/id-generator.port.ts',
      'apps/api/src/application/ports/services/application-number-generator.port.ts',
      'apps/api/src/application/ports/services/request-fingerprint.port.ts',
      'apps/api/src/application/ports/services/index.ts',
      'apps/api/src/application/ports/index.ts',
      // Stage 2.1 Identity & Access Application Layer (7 files)
      'apps/api/src/modules/identity-access/application/dtos/identity-access.dtos.ts',
      'apps/api/src/modules/identity-access/application/use-cases/logout-current-session.use-case.ts',
      'apps/api/src/modules/identity-access/application/use-cases/logout-all-own-sessions.use-case.ts',
      'apps/api/src/modules/identity-access/application/use-cases/admin-revoke-user-sessions.use-case.ts',
      'apps/api/src/modules/identity-access/application/use-cases/request-password-reset.use-case.ts',
      'apps/api/src/modules/identity-access/application/use-cases/get-current-user.use-case.ts',
      'apps/api/src/modules/identity-access/application/index.ts',
      // Stage 2.2 Access Management Application Layer — Batch 1..4 (16 files)
      'apps/api/src/modules/access-management/application/constants/access-management.constants.ts',
      'apps/api/src/modules/access-management/application/dtos/access-management.dtos.ts',
      'apps/api/src/modules/access-management/application/exceptions/access-management.application.exceptions.ts',
      'apps/api/src/modules/access-management/application/use-cases/list-permissions.use-case.ts',
      'apps/api/src/modules/access-management/application/use-cases/get-role-detail.use-case.ts',
      'apps/api/src/modules/access-management/application/use-cases/list-roles.use-case.ts',
      'apps/api/src/modules/access-management/application/use-cases/create-custom-role.use-case.ts',
      'apps/api/src/modules/access-management/application/use-cases/update-custom-role.use-case.ts',
      'apps/api/src/modules/access-management/application/use-cases/deactivate-custom-role.use-case.ts',
      'apps/api/src/modules/access-management/application/use-cases/delete-custom-role.use-case.ts',
      'apps/api/src/modules/access-management/application/use-cases/update-role-permissions.use-case.ts',
      'apps/api/src/modules/access-management/application/use-cases/get-user-roles.use-case.ts',
      'apps/api/src/modules/access-management/application/use-cases/get-user-effective-permissions.use-case.ts',
      'apps/api/src/modules/access-management/application/use-cases/assign-user-roles.use-case.ts',
      'apps/api/src/modules/access-management/application/use-cases/revoke-user-role.use-case.ts',
      'apps/api/src/modules/access-management/application/index.ts',
      'apps/api/src/application/ports/repositories/user-credential.repository.port.ts',
      'apps/api/src/modules/identity-access/application/dtos/auth-session.dtos.ts',
      'apps/api/src/modules/identity-access/application/dtos/user-management.dtos.ts',
      'apps/api/src/modules/identity-access/application/exceptions/user-management.application.exceptions.ts',
      'apps/api/src/modules/identity-access/application/use-cases/activate-user.use-case.ts',
      'apps/api/src/modules/identity-access/application/use-cases/create-user.use-case.ts',
      'apps/api/src/modules/identity-access/application/use-cases/deactivate-user.use-case.ts',
      'apps/api/src/modules/identity-access/application/use-cases/get-user-detail.use-case.ts',
      'apps/api/src/modules/identity-access/application/use-cases/list-users.use-case.ts',
      'apps/api/src/modules/identity-access/application/use-cases/login.use-case.ts',
      'apps/api/src/modules/identity-access/application/use-cases/refresh-session-token.use-case.ts',
      'apps/api/src/modules/identity-access/application/use-cases/suspend-user.use-case.ts',
      'apps/api/src/modules/identity-access/application/use-cases/update-user.use-case.ts',
      'apps/api/src/modules/vacancy/application/dtos/department.dtos.ts',
      'apps/api/src/modules/vacancy/application/dtos/vacancy.dtos.ts',
      'apps/api/src/modules/vacancy/application/index.ts',
      'apps/api/src/modules/vacancy/application/use-cases/department/activate-department.use-case.ts',
      'apps/api/src/modules/vacancy/application/use-cases/department/create-department.use-case.ts',
      'apps/api/src/modules/vacancy/application/use-cases/department/deactivate-department.use-case.ts',
      'apps/api/src/modules/vacancy/application/use-cases/department/get-department-detail.use-case.ts',
      'apps/api/src/modules/vacancy/application/use-cases/department/list-departments.use-case.ts',
      'apps/api/src/modules/vacancy/application/use-cases/department/update-department.use-case.ts',
      'apps/api/src/modules/vacancy/application/use-cases/vacancy/archive-vacancy.use-case.ts',
      'apps/api/src/modules/vacancy/application/use-cases/vacancy/close-vacancy.use-case.ts',
      'apps/api/src/modules/vacancy/application/use-cases/vacancy/create-vacancy.use-case.ts',
      'apps/api/src/modules/vacancy/application/use-cases/vacancy/get-public-vacancy-detail.use-case.ts',
      'apps/api/src/modules/vacancy/application/use-cases/vacancy/get-vacancy-detail.use-case.ts',
      'apps/api/src/modules/vacancy/application/use-cases/vacancy/list-internal-vacancies.use-case.ts',
      'apps/api/src/modules/vacancy/application/use-cases/vacancy/list-public-vacancies.use-case.ts',
      'apps/api/src/modules/vacancy/application/use-cases/vacancy/publish-vacancy.use-case.ts',
      'apps/api/src/modules/vacancy/application/use-cases/vacancy/update-vacancy.use-case.ts',
      'apps/api/src/modules/vacancy/application/use-cases/vacancy/vacancy-use-case-support.ts',
      // Stage 4B.6 — Candidate & Public Application Use Cases
      'apps/api/src/modules/candidate/application/index.ts',
      'apps/api/src/modules/candidate/application/dtos/candidate.dtos.ts',
      'apps/api/src/modules/candidate/application/policies/candidate-access-scope.policy.ts',
      'apps/api/src/modules/candidate/application/use-cases/list-candidates.use-case.ts',
      'apps/api/src/modules/candidate/application/use-cases/get-candidate-detail.use-case.ts',
      'apps/api/src/modules/application/application/index.ts',
      'apps/api/src/modules/application/application/dtos/submit-public-application.dtos.ts',
      'apps/api/src/modules/application/application/ports/public-application.ports.ts',
      'apps/api/src/modules/application/application/use-cases/submit-public-application.use-case.ts',
      // Stage 4B.6A.3 / 4B.6A.4 — Privacy Policy Application DTOs, Exceptions & Ports
      'apps/api/src/modules/privacy-policy/application/index.ts',
      'apps/api/src/modules/privacy-policy/application/dtos/privacy-policy.dtos.ts',
      'apps/api/src/modules/privacy-policy/application/exceptions/privacy-policy.application-exceptions.ts',
      'apps/api/src/modules/privacy-policy/application/ports/privacy-policy.ports.ts',
    ];

    const files: string[] = [];
    function collect(dir: string) {
      if (!fs.existsSync(dir)) return;
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) collect(full);
        else if (entry.isFile() && entry.name.endsWith('.ts')) files.push(full);
      }
    }

    collect(path.resolve(rootDir, 'apps/api/src/application'));
    const modulesDir = path.resolve(rootDir, 'apps/api/src/modules');
    if (fs.existsSync(modulesDir)) {
      for (const mod of fs.readdirSync(modulesDir, { withFileTypes: true })) {
        if (mod.isDirectory()) {
          collect(path.join(modulesDir, mod.name, 'application'));
        }
      }
    }

    const actualRelFiles = new Set(
      files.map((f) => path.relative(rootDir, f).replace(/\\/g, '/')),
    );
    for (const expected of expectedApplicationFiles) {
      assert.ok(
        actualRelFiles.has(expected),
        `Missing expected Application Layer file: ${expected}`,
      );
    }
    assert.strictEqual(
      actualRelFiles.size,
      expectedApplicationFiles.length,
      `Expected exactly ${expectedApplicationFiles.length} Application Layer files, found ${actualRelFiles.size}`,
    );

    const violations: string[] = [];
    for (const file of files) {
      violations.push(
        ...auditApplicationSourceFile(
          file,
          fs.readFileSync(file, 'utf-8'),
          rootDir,
        ),
      );
    }

    assert.strictEqual(violations.length, 0, violations.join('\n'));
  });

  it('should detect Node.js Buffer usages (including destructuring, computed property, and buffer imports) while avoiding false positives (AST Fixture)', () => {
    const rootDir = path.resolve(__dirname, '../../../..');
    const fakeFile = path.resolve(
      rootDir,
      'apps/api/src/modules/identity-access/application/fixture.ts',
    );

    const badSnippet = `
      import { Buffer as Buf1 } from 'buffer';
      import { Buffer as Buf2 } from 'node:buffer';
      const a = Buffer.from('hello');
      const b = new Buffer(8);
      const c = globalThis.Buffer.alloc(4);
      const isBuf = a instanceof Buffer;
      type Raw = Buffer;
      const { Buffer } = globalThis;
      const { Buffer: AliasedBuf } = global;
      const d = globalThis['Buffer'];
      const e = globalThis["Buffer"];
    `;
    const badViolations = auditApplicationSourceFile(fakeFile, badSnippet, rootDir);
    // 2 forbidden Node built-in imports + 2 Buffer import specifiers + 9 Buffer references (value, type, destructuring, computed property)
    assert.strictEqual(badViolations.length, 13, badViolations.join('\n'));

    const safeSnippet = `
      export interface SafeModel {
        Buffer: string;
        content: Uint8Array;
      }
      export function process(buffer: Uint8Array, obj: { Buffer: number }) {
        const localBuffer = buffer;
        const { Buffer: localProp } = obj;
        return obj.Buffer + localProp + localBuffer.byteLength;
      }
    `;
    const safeViolations = auditApplicationSourceFile(fakeFile, safeSnippet, rootDir);
    assert.strictEqual(safeViolations.length, 0, safeViolations.join('\n'));
  });

  describe('LogoutCurrentSessionUseCase', () => {
    it('should revoke ONLY actor.sessionId and leave other device sessions active', async () => {
      const uow = new FakeUnitOfWork();
      const sessionRepo = new FakeUserSessionRepository();
      const secLogger = new FakeSecurityEventLogger();

      await sessionRepo.create(buildSession('sess-1', 'user-1', 'fam-1'));
      await sessionRepo.create(buildSession('sess-2', 'user-1', 'fam-2'));

      const useCase = new LogoutCurrentSessionUseCase(
        uow,
        sessionRepo,
        secLogger,
      );
      const actor: ActorContext = {
        userId: 'user-1',
        sessionId: 'sess-1',
        activeRoles: ['recruiter'],
        effectivePermissions: [],
      };

      await useCase.execute({ actor, ipAddress: '127.0.0.1' });

      const s1 = await sessionRepo.findById('sess-1');
      const s2 = await sessionRepo.findById('sess-2');
      assert.strictEqual(s1?.isRevoked(), true);
      assert.strictEqual(s1?.revokeReason, 'USER_LOGOUT');
      assert.strictEqual(s2?.isRevoked(), false);
      assert.strictEqual(secLogger.logs.length, 1);
      assert.strictEqual(
        secLogger.logs[0].eventType,
        'AUTH_SESSION_REVOKED_CURRENT',
      );
    });

    it('should reject revoking a session that belongs to another user', async () => {
      const uow = new FakeUnitOfWork();
      const sessionRepo = new FakeUserSessionRepository();
      const secLogger = new FakeSecurityEventLogger();

      await sessionRepo.create(buildSession('sess-other', 'user-2', 'fam-2'));

      const useCase = new LogoutCurrentSessionUseCase(
        uow,
        sessionRepo,
        secLogger,
      );
      const actor: ActorContext = {
        userId: 'user-1',
        sessionId: 'sess-other',
        activeRoles: ['super-admin'],
        effectivePermissions: ['users.manage'],
      };

      await assert.rejects(
        () => useCase.execute({ actor }),
        (err: unknown) => err instanceof EntityNotFoundException,
      );
      const other = await sessionRepo.findById('sess-other');
      assert.strictEqual(other?.isRevoked(), false);
    });
  });

  describe('LogoutAllOwnSessionsUseCase', () => {
    it('should revoke ALL sessions belonging strictly to actor.userId', async () => {
      const uow = new FakeUnitOfWork();
      const sessionRepo = new FakeUserSessionRepository();
      const secLogger = new FakeSecurityEventLogger();

      await sessionRepo.create(buildSession('sess-1', 'user-1', 'fam-1'));
      await sessionRepo.create(buildSession('sess-2', 'user-1', 'fam-2'));
      await sessionRepo.create(buildSession('sess-3', 'user-2', 'fam-3'));

      const useCase = new LogoutAllOwnSessionsUseCase(
        uow,
        sessionRepo,
        secLogger,
      );
      const result = await useCase.execute({
        actor: {
          userId: 'user-1',
          sessionId: 'sess-1',
          activeRoles: ['recruiter'],
          effectivePermissions: [],
        },
      });

      assert.strictEqual(result.revokedCount, 2);
      assert.strictEqual((await sessionRepo.findById('sess-1'))?.isRevoked(), true);
      assert.strictEqual((await sessionRepo.findById('sess-2'))?.isRevoked(), true);
      assert.strictEqual((await sessionRepo.findById('sess-3'))?.isRevoked(), false);
      assert.strictEqual(secLogger.logs[0].eventType, 'AUTH_SESSION_REVOKED_ALL');
    });
  });

  describe('AdminRevokeUserSessionsUseCase', () => {
    it('should allow authorized admin to revoke target user sessions and emit audit + security logs', async () => {
      const uow = new FakeUnitOfWork();
      const userRepo = new FakeUserRepository();
      const roleRepo = new FakeRoleRepository();
      const sessionRepo = new FakeUserSessionRepository();
      const auditLogger = new FakeBusinessAuditLogger();
      const secLogger = new FakeSecurityEventLogger();

      await userRepo.save(buildActiveUser('target-1', 'recruiter@company.com'));
      await sessionRepo.create(buildSession('s1', 'target-1', 'f1'));
      await sessionRepo.create(buildSession('s2', 'target-1', 'f2'));

      const useCase = new AdminRevokeUserSessionsUseCase(
        uow,
        userRepo,
        roleRepo,
        sessionRepo,
        auditLogger,
        secLogger,
      );

      const res = await useCase.execute({
        actor: {
          userId: 'hrm-1',
          sessionId: 's-hrm',
          activeRoles: ['hr-manager'],
          effectivePermissions: ['users.manage'],
        },
        targetUserId: 'target-1',
        reason: 'Suspected account compromise',
      });

      assert.strictEqual(res.revokedCount, 2);
      assert.strictEqual(
        (await sessionRepo.findById('s1'))?.revokeReason,
        'ADMIN_REVOCATION',
      );
      assert.strictEqual(auditLogger.logs.length, 1);
      assert.strictEqual(
        auditLogger.logs[0].action,
        'USER_SESSIONS_REVOKED_BY_ADMIN',
      );
      assert.strictEqual(secLogger.logs.length, 1);
      assert.strictEqual(secLogger.logs[0].severity, 'WARN');
    });

    it('should forbid actor missing users.manage/users.deactivate permission', async () => {
      const useCase = new AdminRevokeUserSessionsUseCase(
        new FakeUnitOfWork(),
        new FakeUserRepository(),
        new FakeRoleRepository(),
        new FakeUserSessionRepository(),
        new FakeBusinessAuditLogger(),
        new FakeSecurityEventLogger(),
      );

      await assert.rejects(
        () =>
          useCase.execute({
            actor: {
              userId: 'rec-1',
              sessionId: 's-rec',
              activeRoles: ['recruiter'],
              effectivePermissions: ['applications.read'],
            },
            targetUserId: 'target-1',
            reason: 'Test',
          }),
        (err: unknown) => err instanceof PermissionDeniedException,
      );
    });

    it('should forbid non-Super Admin from revoking a Super Admin user sessions (resource scope)', async () => {
      const uow = new FakeUnitOfWork();
      const userRepo = new FakeUserRepository();
      const roleRepo = new FakeRoleRepository();
      const sessionRepo = new FakeUserSessionRepository();

      await userRepo.save(buildActiveUser('sa-1', 'sa@company.com'));
      roleRepo.userRoles.set('sa-1', [
        new Role({
          id: 'r-sa',
          name: 'Super Admin',
          slug: 'super-admin',
          isSystem: true,
          isActive: true,
        }),
      ]);
      await sessionRepo.create(buildSession('s-sa', 'sa-1', 'f-sa'));

      const useCase = new AdminRevokeUserSessionsUseCase(
        uow,
        userRepo,
        roleRepo,
        sessionRepo,
        new FakeBusinessAuditLogger(),
        new FakeSecurityEventLogger(),
      );

      await assert.rejects(
        () =>
          useCase.execute({
            actor: {
              userId: 'hrm-1',
              sessionId: 's-hrm',
              activeRoles: ['hr-manager'],
              effectivePermissions: ['users.manage'],
            },
            targetUserId: 'sa-1',
            reason: 'Unauthorized attempt',
          }),
        (err: unknown) => err instanceof PermissionDeniedException,
      );
      assert.strictEqual((await sessionRepo.findById('s-sa'))?.isRevoked(), false);
    });

    it('should reject empty reason', async () => {
      const useCase = new AdminRevokeUserSessionsUseCase(
        new FakeUnitOfWork(),
        new FakeUserRepository(),
        new FakeRoleRepository(),
        new FakeUserSessionRepository(),
        new FakeBusinessAuditLogger(),
        new FakeSecurityEventLogger(),
      );

      await assert.rejects(
        () =>
          useCase.execute({
            actor: {
              userId: 'sa-1',
              sessionId: 's-sa',
              activeRoles: ['super-admin'],
              effectivePermissions: ['users.manage'],
            },
            targetUserId: 'target-1',
            reason: '   ',
          }),
        (err: unknown) => err instanceof InvalidRevocationReasonException,
      );
    });
  });

  describe('RequestPasswordResetUseCase', () => {
    it('should create 15-min hashed token and enqueue email outbox without logging raw token', async () => {
      const uow = new FakeUnitOfWork();
      const userRepo = new FakeUserRepository();
      const resetRepo = new FakePasswordResetTokenRepository();
      const outbox = new FakeEmailOutboxRepository();
      const secLogger = new FakeSecurityEventLogger();
      const clock = new FakeClock(new Date('2026-11-17T10:00:00Z'));

      await userRepo.save(buildActiveUser('u-1', 'staff@company.com', 'Budi'));

      const useCase = new RequestPasswordResetUseCase(
        uow,
        userRepo,
        resetRepo,
        outbox,
        secLogger,
        new FakeTokenService(),
        clock,
      );

      await useCase.execute({ emailRaw: '  STAFF@company.com ' });

      assert.strictEqual(resetRepo.tokens.length, 1);
      assert.strictEqual(
        resetRepo.tokens[0].tokenHash,
        'sha256-reset-token-hash',
      );
      assert.strictEqual(
        resetRepo.tokens[0].expiresAt.toISOString(),
        '2026-11-17T10:15:00.000Z',
      );
      assert.strictEqual(outbox.enqueued.length, 1);
      assert.strictEqual(outbox.enqueued[0].recipient, 'staff@company.com');
      assert.strictEqual(
        outbox.enqueued[0].payload.resetToken,
        'raw-reset-token-32bytes',
      );
      assert.strictEqual(secLogger.logs.length, 1);
      assert.strictEqual(secLogger.logs[0].metadata, undefined);
    });

    it('should silently succeed without leaking existence when email is not found or user is inactive', async () => {
      const uow = new FakeUnitOfWork();
      const userRepo = new FakeUserRepository();
      const resetRepo = new FakePasswordResetTokenRepository();
      const outbox = new FakeEmailOutboxRepository();
      const secLogger = new FakeSecurityEventLogger();

      const suspended = buildActiveUser('u-2', 'suspended@company.com');
      suspended.suspend();
      await userRepo.save(suspended);

      const useCase = new RequestPasswordResetUseCase(
        uow,
        userRepo,
        resetRepo,
        outbox,
        secLogger,
        new FakeTokenService(),
        new FakeClock(new Date('2026-11-17T10:00:00Z')),
      );

      await useCase.execute({ emailRaw: 'unknown@company.com' });
      await useCase.execute({ emailRaw: 'suspended@company.com' });

      assert.strictEqual(resetRepo.tokens.length, 0);
      assert.strictEqual(outbox.enqueued.length, 0);
      assert.strictEqual(secLogger.logs.length, 0);
    });
  });

  describe('GetCurrentUserUseCase', () => {
    it('should return profile, active roles, backend-computed effective permissions union, and accessible menus', async () => {
      const userRepo = new FakeUserRepository();
      const roleRepo = new FakeRoleRepository();
      const permRepo = new FakePermissionRepository();
      const menuRepo = new FakeMenuRepository();

      await userRepo.save(buildActiveUser('u-1', 'rec@company.com', 'Siti'));

      const p1 = Permission.create('vacancies', 'read');
      const p2 = Permission.create('applications', 'read');

      const r1 = new Role({
        id: 'r1',
        name: 'Recruiter',
        slug: 'recruiter',
        isSystem: true,
        isActive: true,
        permissions: [p1],
      });
      const rInactive = new Role({
        id: 'r2',
        name: 'Old Role',
        slug: 'old-role',
        isSystem: false,
        isActive: false,
        permissions: [Permission.create('users', 'manage')],
      });

      roleRepo.userRoles.set('u-1', [r1, rInactive]);
      permRepo.rolePermissions.set('r1', [p1, p2]);

      menuRepo.menus.push(
        {
          id: 'm1',
          parentId: null,
          label: 'Vacancies',
          routeName: '/vacancies',
          icon: 'briefcase',
          sortOrder: 1,
          isVisible: true,
          isActive: true,
          requiredPermissionKeys: ['vacancies.read'],
        },
        {
          id: 'm2',
          parentId: null,
          label: 'User Management',
          routeName: '/users',
          icon: 'users',
          sortOrder: 2,
          isVisible: true,
          isActive: true,
          requiredPermissionKeys: ['users.manage'],
        },
      );

      const useCase = new GetCurrentUserUseCase(
        userRepo,
        roleRepo,
        permRepo,
        menuRepo,
      );

      // Even if actor.effectivePermissions in input is empty, backend computes truth from DB store
      const res = await useCase.execute({
        actor: {
          userId: 'u-1',
          sessionId: 's-1',
          activeRoles: [],
          effectivePermissions: [],
        },
      });

      assert.strictEqual(res.user.email, 'rec@company.com');
      assert.deepStrictEqual(res.activeRoles, ['recruiter']);
      assert.deepStrictEqual(res.effectivePermissions, [
        'applications.read',
        'vacancies.read',
      ]);
      assert.strictEqual(res.menus.length, 1);
      assert.strictEqual(res.menus[0].label, 'Vacancies');
    });

    it('should allow authenticated user to access active & visible menus without permission mapping', async () => {
      const userRepo = new FakeUserRepository();
      const roleRepo = new FakeRoleRepository();
      const permRepo = new FakePermissionRepository();
      const menuRepo = new FakeMenuRepository();

      await userRepo.save(buildActiveUser('u-2', 'staff2@company.com', 'Budi'));
      // User has NO roles and NO permissions
      roleRepo.userRoles.set('u-2', []);

      menuRepo.menus.push(
        {
          id: 'm-public-auth',
          parentId: null,
          label: 'My Profile',
          routeName: '/profile',
          icon: 'user',
          sortOrder: 1,
          isVisible: true,
          isActive: true,
          requiredPermissionKeys: [], // No permission mapping
        },
        {
          id: 'm-hidden',
          parentId: null,
          label: 'Hidden Menu',
          routeName: '/hidden',
          icon: 'eye-off',
          sortOrder: 2,
          isVisible: false,
          isActive: true,
          requiredPermissionKeys: [],
        },
        {
          id: 'm-restricted',
          parentId: null,
          label: 'Admin Settings',
          routeName: '/settings',
          icon: 'settings',
          sortOrder: 3,
          isVisible: true,
          isActive: true,
          requiredPermissionKeys: ['system_settings.manage'],
        },
      );

      const useCase = new GetCurrentUserUseCase(
        userRepo,
        roleRepo,
        permRepo,
        menuRepo,
      );

      const res = await useCase.execute({
        actor: {
          userId: 'u-2',
          sessionId: 's-2',
          activeRoles: [],
          effectivePermissions: [],
        },
      });

      assert.deepStrictEqual(res.effectivePermissions, []);
      assert.strictEqual(res.menus.length, 1);
      assert.strictEqual(res.menus[0].label, 'My Profile');
    });

    it('should exclude inactive role permissions and ignore stale permissions cached on Role objects when role permissions change', async () => {
      const userRepo = new FakeUserRepository();
      const roleRepo = new FakeRoleRepository();
      const permRepo = new FakePermissionRepository();
      const menuRepo = new FakeMenuRepository();

      await userRepo.save(buildActiveUser('u-3', 'rec3@company.com', 'Ani'));

      const stalePerm = Permission.create('applications', 'reject');
      const currentPerm = Permission.create('vacancies', 'read');
      const inactiveRolePerm = Permission.create('users', 'manage');

      // Role entity carries stale permission ('applications.reject') that was removed in backend repo
      const activeRoleWithStale = new Role({
        id: 'r-active',
        name: 'Recruiter',
        slug: 'recruiter',
        isSystem: true,
        isActive: true,
        permissions: [stalePerm, currentPerm],
      });

      // Inactive role still has permission record in repo, but role itself is inactive
      const inactiveRole = new Role({
        id: 'r-inactive',
        name: 'Former Admin',
        slug: 'former-admin',
        isSystem: false,
        isActive: false,
        permissions: [inactiveRolePerm],
      });

      roleRepo.userRoles.set('u-3', [activeRoleWithStale, inactiveRole]);
      // Backend permission store reflects updated state: only 'vacancies.read' on r-active
      permRepo.rolePermissions.set('r-active', [currentPerm]);
      permRepo.rolePermissions.set('r-inactive', [inactiveRolePerm]);

      const useCase = new GetCurrentUserUseCase(
        userRepo,
        roleRepo,
        permRepo,
        menuRepo,
      );

      const res = await useCase.execute({
        actor: {
          userId: 'u-3',
          sessionId: 's-3',
          activeRoles: [],
          effectivePermissions: [],
        },
      });

      assert.deepStrictEqual(res.activeRoles, ['recruiter']);
      // Must NOT include stale 'applications.reject' or inactive role's 'users.manage'
      assert.deepStrictEqual(res.effectivePermissions, ['vacancies.read']);
    });
  });

  describe('Transaction Rollback Integrity (FakeUnitOfWork)', () => {
    it('should roll back uncommitted session revocation if an error occurs mid-transaction', async () => {
      const uow = new FakeUnitOfWork();
      const sessionRepo = new FakeUserSessionRepository();
      const failingSecLogger: ISecurityEventLogRepository = {
        async append() {
          throw new Error('Simulated DB failure during security log insert');
        },
      };

      await sessionRepo.create(buildSession('sess-rb', 'user-rb', 'fam-rb'));

      const useCase = new LogoutCurrentSessionUseCase(
        uow,
        sessionRepo,
        failingSecLogger,
      );

      await assert.rejects(() =>
        useCase.execute({
          actor: {
            userId: 'user-rb',
            sessionId: 'sess-rb',
            activeRoles: ['recruiter'],
            effectivePermissions: [],
          },
        }),
      );

      // Verify rollback occurred and session state remained UNREVOKED
      assert.strictEqual(uow.rolledBackCount, 1);
      const sessionAfterRollback = await sessionRepo.findById('sess-rb');
      assert.strictEqual(sessionAfterRollback?.isRevoked(), false);
      assert.strictEqual(sessionAfterRollback?.revokeReason, null);
    });
  });

  describe('Stage 2.2 Stage 0 — Fake Repository Contract & Semantics Verification', () => {
    it('should verify FakeRoleRepository supports GAP-03..GAP-12 semantics cleanly', async () => {
      const uow = new FakeUnitOfWork();
      const roleRepo = new FakeRoleRepository();
      const permRepo = new FakePermissionRepository();

      const p1 = Permission.fromKey('perm-1', 'roles.read');
      const p2 = Permission.fromKey('perm-2', 'roles.assign');
      permRepo.catalog.set(p1.key, p1);
      permRepo.catalog.set(p2.key, p2);

      const matchedPerms = await permRepo.findByKeys([
        'ROLES.READ',
        'roles.assign',
        'roles.read',
      ]);
      assert.strictEqual(matchedPerms.length, 2);

      const saRole = new Role({
        id: 'role-b',
        name: 'Super Admin',
        slug: 'super-admin',
        isSystem: true,
        isActive: true,
      });
      const recRole = new Role({
        id: 'role-a',
        name: 'Recruiter',
        slug: 'recruiter',
        isSystem: true,
        isActive: true,
      });
      const inactiveCustom = new Role({
        id: 'role-c',
        name: 'Temp Auditor',
        slug: 'temp-auditor',
        isSystem: false,
        isActive: false,
      });
      await roleRepo.save(saRole);
      await roleRepo.save(recRole);
      await roleRepo.save(inactiveCustom);

      const pageForHr = await roleRepo.findPaginated({
        skip: 0,
        take: 10,
        includeInactive: false,
        excludeSlugs: ['super-admin'],
      });
      assert.strictEqual(pageForHr.totalCount, 1);
      assert.strictEqual(pageForHr.items[0].slug, 'recruiter');

      roleRepo.userRoles.set('u-active', [saRole, inactiveCustom]);
      roleRepo.userRoles.set('u-inactive', [saRole]);
      roleRepo.isUserActiveFn = (uid) => uid === 'u-active';

      await uow.execute(async (tx) => {
        const ordered = await roleRepo.findBySlugsForShare(
          ['super-admin', 'recruiter'],
          tx,
        );
        assert.deepStrictEqual(
          ordered.map((r) => r.id),
          ['role-a', 'role-b'],
        );

        assert.strictEqual(
          await roleRepo.countUsersByRoleId('role-c', tx),
          1,
        );
        assert.strictEqual(
          await roleRepo.countActiveUsersByRoleSlug('super-admin', tx),
          1,
        );

        await roleRepo.syncRolePermissions(
          'role-a',
          ['perm-1', 'perm-2'],
          tx,
        );
        // Not yet visible in persistent store before commit
        assert.strictEqual(roleRepo.rolePermissions.get('role-a'), undefined);

        // Intra-tx read sees staged user roles
        const allAssigned = await roleRepo.findRolesByUserId('u-active', tx);
        assert.strictEqual(allAssigned.length, 2);

        const removed = await roleRepo.revokeUserRole(
          'u-active',
          'role-c',
          tx,
        );
        assert.strictEqual(removed, true);
        assert.strictEqual(
          (await roleRepo.findRolesByUserId('u-active', tx)).length,
          1,
        );

        const missingNoOp = await roleRepo.revokeUserRole(
          'u-active',
          'role-c',
          tx,
        );
        assert.strictEqual(missingNoOp, false);
      });

      // After commit, staged mutations are persisted
      assert.deepStrictEqual(roleRepo.rolePermissions.get('role-a'), [
        'perm-1',
        'perm-2',
      ]);
      assert.strictEqual(
        (await roleRepo.findRolesByUserId('u-active')).length,
        1,
      );
    });

    it('should discard staged FakeRoleRepository mutations on rollback (syncRolePermissions, assignUserRoles, revokeUserRole, save, delete)', async () => {
      const uow = new FakeUnitOfWork();
      const roleRepo = new FakeRoleRepository();

      const roleA = new Role({
        id: 'role-a',
        name: 'Recruiter',
        slug: 'recruiter',
        isSystem: true,
        isActive: true,
      });
      const roleB = new Role({
        id: 'role-b',
        name: 'Custom Reviewer',
        slug: 'custom-reviewer',
        isSystem: false,
        isActive: true,
      });
      await roleRepo.save(roleA);
      await roleRepo.save(roleB);
      await roleRepo.assignUserRoles('user-1', ['role-a']);
      roleRepo.rolePermissions.set('role-a', ['vacancies.read']);

      await assert.rejects(() =>
        uow.execute(async (tx) => {
          await roleRepo.syncRolePermissions(
            'role-a',
            ['vacancies.read', 'vacancies.create'],
            tx,
          );
          await roleRepo.assignUserRoles('user-1', ['role-a', 'role-b'], tx);
          assert.strictEqual(
            (await roleRepo.findRolesByUserId('user-1', tx)).length,
            2,
          );

          await roleRepo.revokeUserRole('user-1', 'role-a', tx);
          await roleRepo.delete('role-b', tx);
          assert.strictEqual(await roleRepo.findById('role-b', tx), null);

          throw new Error('Simulated failure mid-transaction');
        }),
      );

      // Persistent state must be completely unchanged after rollback
      assert.strictEqual(uow.rolledBackCount, 1);
      assert.deepStrictEqual(roleRepo.rolePermissions.get('role-a'), [
        'vacancies.read',
      ]);
      assert.deepStrictEqual(
        (await roleRepo.findRolesByUserId('user-1')).map((r) => r.id),
        ['role-a'],
      );
      assert.notStrictEqual(await roleRepo.findById('role-b'), null);
    });

    it('should handle revokeUserRole no-op cleanly without altering persistent state', async () => {
      const uow = new FakeUnitOfWork();
      const roleRepo = new FakeRoleRepository();

      const roleA = new Role({
        id: 'role-a',
        name: 'Recruiter',
        slug: 'recruiter',
        isSystem: true,
        isActive: true,
      });
      await roleRepo.save(roleA);
      await roleRepo.assignUserRoles('user-1', ['role-a']);

      const result = await uow.execute(async (tx) => {
        return roleRepo.revokeUserRole('user-1', 'non-existent-role', tx);
      });

      assert.strictEqual(result, false);
      assert.deepStrictEqual(
        (await roleRepo.findRolesByUserId('user-1')).map((r) => r.id),
        ['role-a'],
      );
    });

    it('should deeply isolate mutable Role aggregates across pre-commit, rollback, and commit', async () => {
      const uow = new FakeUnitOfWork();
      const roleRepo = new FakeRoleRepository();
      const pInitial = Permission.fromKey('perm-1', 'vacancies.read');
      const pExtra = Permission.fromKey('perm-2', 'candidates.read');

      const originalRole = new Role({
        id: 'role-custom',
        name: 'Original Name',
        slug: 'custom-role',
        description: 'Original Desc',
        isSystem: false,
        isActive: true,
        permissions: [pInitial],
      });
      await roleRepo.save(originalRole);

      // 1. Mutating Role inside transaction must NOT leak before commit, and rollback restores original persistent state
      await assert.rejects(() =>
        uow.execute(async (tx) => {
          const loaded = await roleRepo.findByIdForUpdate('role-custom', tx);
          assert.ok(loaded);
          loaded.updateDetails('Mutated Name', 'Mutated Desc');
          loaded.deactivate();
          loaded.updatePermissions([pExtra]);
          await roleRepo.save(loaded, tx);

          // Intra-tx read sees mutated staged state
          const stagedRead = await roleRepo.findById('role-custom', tx);
          assert.strictEqual(stagedRead?.name, 'Mutated Name');
          assert.strictEqual(stagedRead?.isActive, false);

          // Persistent state must remain untouched before commit
          assert.strictEqual(
            roleRepo.roles.get('role-custom')?.name,
            'Original Name',
          );
          assert.strictEqual(
            roleRepo.roles.get('role-custom')?.isActive,
            true,
          );
          assert.deepStrictEqual(
            roleRepo.roles.get('role-custom')?.permissionKeys,
            ['vacancies.read'],
          );

          throw new Error('Force rollback after Role aggregate mutation');
        }),
      );

      // After rollback, persistent Role retains all original properties
      const afterRollback = await roleRepo.findById('role-custom');
      assert.strictEqual(afterRollback?.name, 'Original Name');
      assert.strictEqual(afterRollback?.description, 'Original Desc');
      assert.strictEqual(afterRollback?.isActive, true);
      assert.deepStrictEqual(afterRollback?.permissionKeys, ['vacancies.read']);

      // 2. Commit persists the modified Role aggregate state
      await uow.execute(async (tx) => {
        const loaded = await roleRepo.findByIdForUpdate('role-custom', tx);
        assert.ok(loaded);
        loaded.updateDetails('Committed Name', 'Committed Desc');
        loaded.deactivate();
        loaded.updatePermissions([pExtra]);
        await roleRepo.save(loaded, tx);
      });

      const afterCommit = await roleRepo.findById('role-custom');
      assert.strictEqual(afterCommit?.name, 'Committed Name');
      assert.strictEqual(afterCommit?.description, 'Committed Desc');
      assert.strictEqual(afterCommit?.isActive, false);
      assert.deepStrictEqual(afterCommit?.permissionKeys, ['candidates.read']);
    });

    it('should support explicit transactional save(newRole, tx) on rollback and commit', async () => {
      const uow = new FakeUnitOfWork();
      const roleRepo = new FakeRoleRepository();

      // 1. Save a new Role inside a transaction and force rollback
      await assert.rejects(() =>
        uow.execute(async (tx) => {
          const tempRole = new Role({
            id: 'role-new-rb',
            name: 'Rolled Back Role',
            slug: 'rolled-back-role',
            isSystem: false,
            isActive: true,
          });
          await roleRepo.save(tempRole, tx);
          assert.notStrictEqual(await roleRepo.findById('role-new-rb', tx), null);
          throw new Error('Rollback new role save');
        }),
      );

      assert.strictEqual(await roleRepo.findById('role-new-rb'), null);
      assert.strictEqual(await roleRepo.findBySlug('rolled-back-role'), null);

      // 2. Save a new Role inside a successful transaction and verify persistence after commit
      await uow.execute(async (tx) => {
        const createdRole = new Role({
          id: 'role-new-ok',
          name: 'Persisted Role',
          slug: 'persisted-role',
          isSystem: false,
          isActive: true,
        });
        await roleRepo.save(createdRole, tx);
        // Not yet in persistent store before commit
        assert.strictEqual(roleRepo.roles.get('role-new-ok'), undefined);
      });

      const persisted = await roleRepo.findById('role-new-ok');
      assert.strictEqual(persisted?.name, 'Persisted Role');
      assert.strictEqual(persisted?.slug, 'persisted-role');
    });
  });
});
