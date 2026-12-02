import 'reflect-metadata';
import { describe, it } from 'node:test';
import assert from 'node:assert';
import { Prisma } from '@prisma/client';
import {
  ActorContext,
  BusinessAuditLogEntry,
  DuplicateResourceException,
  EntityNotFoundException,
  IBusinessAuditLogRepository,
  IClockPort,
  IIdGenerator,
  IPasswordHasher,
  IRoleRepository,
  ISecurityEventLogRepository,
  ITransactionContext,
  IUnitOfWork,
  IUserCredentialRepository,
  IUserRepository,
  IUserSessionRepository,
  SecurityEventLogEntry,
} from '../../src/application/ports';
import {
  InvalidTransactionContextException,
  PrismaService,
  PrismaTransactionContext,
} from '../../src/infrastructure/database';
import {
  PrismaUserCredentialRepository,
  PrismaUserRepository,
} from '../../src/infrastructure/repositories';
import {
  LastSuperAdminProtectedException,
  RBAC_LOCK_NAMESPACE,
  SUPER_ADMIN_MEMBERSHIP_LOCK_KEY,
} from '../../src/modules/access-management/application';
import {
  PermissionDeniedException,
  Role,
} from '../../src/modules/access-management/domain';
import {
  ActivateUserUseCase,
  CreateUserUseCase,
  DeactivateUserUseCase,
  GetUserDetailUseCase,
  InvalidUserInputException,
  ListUsersUseCase,
  SuspendUserUseCase,
  UpdateUserUseCase,
} from '../../src/modules/identity-access/application';
import {
  EmailAddress,
  InvalidEmailException,
  User,
  USER_STATUS,
  UserStatus,
} from '../../src/modules/identity-access/domain';

const NOW = new Date('2026-11-23T09:00:00.000Z');
const CREATED_AT = new Date('2026-11-01T08:00:00.000Z');

const SUPER_ADMIN_ACTOR: ActorContext = Object.freeze({
  userId: 'actor-sa-1',
  sessionId: 'sess-sa-1',
  activeRoles: Object.freeze(['super-admin']),
  effectivePermissions: Object.freeze([
    'users.read',
    'users.manage',
    'users.suspend',
    'users.deactivate',
  ]),
});

const NON_SA_ADMIN_ACTOR: ActorContext = Object.freeze({
  userId: 'actor-hrm-1',
  sessionId: 'sess-hrm-1',
  activeRoles: Object.freeze(['hr-manager']),
  effectivePermissions: Object.freeze([
    'users.read',
    'users.manage',
    'users.suspend',
    'users.deactivate',
  ]),
});

const RECRUITER_ACTOR: ActorContext = Object.freeze({
  userId: 'actor-rec-1',
  sessionId: 'sess-rec-1',
  activeRoles: Object.freeze(['recruiter']),
  effectivePermissions: Object.freeze(['vacancies.read']),
});

function makeUser(overrides?: {
  id?: string;
  email?: string;
  name?: string;
  status?: UserStatus;
  deletedAt?: Date | null;
}): User {
  return new User({
    id: overrides?.id ?? 'user-1',
    email: EmailAddress.create(overrides?.email ?? 'staff.one@rms.test'),
    name: overrides?.name ?? 'Staff One',
    status: overrides?.status ?? USER_STATUS.ACTIVE,
    emailVerifiedAt: CREATED_AT,
    passwordChangedAt: CREATED_AT,
    lastLoginAt: null,
    createdAt: CREATED_AT,
    updatedAt: CREATED_AT,
    deletedAt: overrides?.deletedAt ?? null,
  });
}

function makeRole(slug: string): Role {
  return new Role({
    id: `role-${slug}`,
    name: slug,
    slug,
    isSystem: true,
    isActive: true,
    createdAt: CREATED_AT,
    updatedAt: CREATED_AT,
  });
}

class RecordingUnitOfWork implements IUnitOfWork {
  public commitCount = 0;
  public rollbackCount = 0;
  public activeTx: ITransactionContext | null = null;
  public lastTx: ITransactionContext | null = null;
  public readonly events: string[] = [];
  public readonly lockCalls: Array<{
    key1: number;
    key2: number;
    tx: ITransactionContext;
  }> = [];
  private seq = 0;

  public async execute<T>(
    work: (tx: ITransactionContext) => Promise<T>,
  ): Promise<T> {
    this.seq += 1;
    const tx: ITransactionContext = { transactionId: `tx-${this.seq}` };
    this.activeTx = tx;
    this.lastTx = tx;
    this.events.push(`tx:start:${tx.transactionId}`);
    try {
      const result = await work(tx);
      this.commitCount += 1;
      this.events.push(`tx:commit:${tx.transactionId}`);
      return result;
    } catch (err) {
      this.rollbackCount += 1;
      this.events.push(`tx:rollback:${tx.transactionId}`);
      throw err;
    } finally {
      this.activeTx = null;
    }
  }

  public async acquireAdvisoryLock(
    key1: number,
    key2: number,
    tx: ITransactionContext,
  ): Promise<void> {
    this.lockCalls.push({ key1, key2, tx });
    this.events.push(`advisoryLock:${key1}:${key2}:${tx.transactionId}`);
  }
}

const FIXED_CLOCK: IClockPort = { now: () => NOW };
const FIXED_ID_GEN: IIdGenerator = { generateUuid: () => 'generated-user-uuid' };

describe('Stage 3C.4-B — User Management Application Use Cases Unit Tests', () => {
  describe('1. ListUsersUseCase', () => {
    it('should apply default pagination, clamp max limit to 100, trim search, and never expose credentials', async () => {
      const calls: Array<{
        skip: number;
        take: number;
        status?: string;
        search?: string;
      }> = [];
      const activeUser = makeUser({ id: 'u-1', name: 'Alice' });
      const userRepo = {
        findPaginated: async (params: {
          skip: number;
          take: number;
          status?: string;
          search?: string;
        }) => {
          calls.push(params);
          return { items: [activeUser], totalCount: 1 };
        },
      } as unknown as IUserRepository;

      const uc = new ListUsersUseCase(userRepo);

      const defaultRes = await uc.execute({ actor: SUPER_ADMIN_ACTOR });
      assert.deepStrictEqual(calls[0], {
        skip: 0,
        take: 20,
        status: undefined,
        search: undefined,
      });
      assert.strictEqual(defaultRes.totalCount, 1);
      assert.strictEqual(defaultRes.items[0].id, 'u-1');
      assert.strictEqual('passwordHash' in defaultRes.items[0], false);

      await uc.execute({
        actor: SUPER_ADMIN_ACTOR,
        page: 3,
        limit: 500,
        status: USER_STATUS.ACTIVE,
        search: '  Alice  ',
      });
      assert.deepStrictEqual(calls[1], {
        skip: 200,
        take: 100,
        status: 'ACTIVE',
        search: 'Alice',
      });
    });

    it('should reject caller without users.read permission', async () => {
      const uc = new ListUsersUseCase({} as IUserRepository);
      await assert.rejects(
        () => uc.execute({ actor: RECRUITER_ACTOR }),
        PermissionDeniedException,
      );
    });
  });

  describe('2. GetUserDetailUseCase', () => {
    it('should return user detail with sorted activeRoleSlugs and zero credential leakage', async () => {
      const user = makeUser({ id: 'u-1' });
      const userRepo = {
        findById: async (id: string) => (id === 'u-1' ? user : null),
      } as unknown as IUserRepository;
      const roleRepo = {
        findActiveRolesByUserId: async () => [
          makeRole('recruiter'),
          makeRole('hr-manager'),
        ],
      } as unknown as IRoleRepository;

      const uc = new GetUserDetailUseCase(userRepo, roleRepo);
      const res = await uc.execute({
        actor: SUPER_ADMIN_ACTOR,
        targetUserId: 'u-1',
      });

      assert.strictEqual(res.id, 'u-1');
      assert.deepStrictEqual(res.activeRoleSlugs, ['hr-manager', 'recruiter']);
      assert.strictEqual('passwordHash' in res, false);
    });

    it('should throw EntityNotFoundException for missing or soft-deleted user, and PermissionDeniedException without users.read', async () => {
      const deletedUser = makeUser({ id: 'u-del', deletedAt: NOW });
      const userRepo = {
        findById: async (id: string) => (id === 'u-del' ? deletedUser : null),
      } as unknown as IUserRepository;
      const roleRepo = {} as IRoleRepository;
      const uc = new GetUserDetailUseCase(userRepo, roleRepo);

      await assert.rejects(
        () => uc.execute({ actor: SUPER_ADMIN_ACTOR, targetUserId: 'missing' }),
        EntityNotFoundException,
      );
      await assert.rejects(
        () => uc.execute({ actor: SUPER_ADMIN_ACTOR, targetUserId: 'u-del' }),
        EntityNotFoundException,
      );
      await assert.rejects(
        () => uc.execute({ actor: RECRUITER_ACTOR, targetUserId: 'u-del' }),
        PermissionDeniedException,
      );
    });
  });

  describe('3. CreateUserUseCase', () => {
    it('should hash password OUTSIDE tx (without trimming), normalize email preserving dots/plus, set ACTIVE + emailVerifiedAt, save user/credential/audit/security with identical tx, and leak zero credentials', async () => {
      const uow = new RecordingUnitOfWork();
      let hashedInput = '';
      let txActiveDuringHash: ITransactionContext | null = null;
      const txIds: string[] = [];
      let savedUser: User | null = null;
      let savedCred: {
        userId: string;
        hash: string;
        changedAt: Date;
        tx: ITransactionContext;
      } | null = null;
      const audits: BusinessAuditLogEntry[] = [];
      const secEvents: SecurityEventLogEntry[] = [];

      const userRepo = {
        findByEmail: async (_email: string, tx?: ITransactionContext) => {
          txIds.push(tx?.transactionId ?? 'NONE');
          return null;
        },
        save: async (user: User, tx?: ITransactionContext) => {
          txIds.push(tx?.transactionId ?? 'NONE');
          savedUser = user;
        },
      } as unknown as IUserRepository;

      const credRepo: IUserCredentialRepository = {
        findCredentialsByEmail: async () => null,
        setPasswordHash: async (userId, hash, changedAt, tx) => {
          txIds.push(tx.transactionId);
          savedCred = { userId, hash, changedAt, tx };
        },
      };

      const hasher: IPasswordHasher = {
        hash: async (plain) => {
          hashedInput = plain;
          txActiveDuringHash = uow.activeTx;
          return '$argon2id$hashed-secret';
        },
        verify: async () => false,
      };

      const auditRepo: IBusinessAuditLogRepository = {
        append: async (entry, tx) => {
          txIds.push(tx?.transactionId ?? 'NONE');
          audits.push(entry);
        },
      };

      const secRepo: ISecurityEventLogRepository = {
        append: async (entry, tx) => {
          txIds.push(tx?.transactionId ?? 'NONE');
          secEvents.push(entry);
        },
      };

      const uc = new CreateUserUseCase(
        uow,
        userRepo,
        credRepo,
        hasher,
        auditRepo,
        secRepo,
        FIXED_ID_GEN,
        FIXED_CLOCK,
      );

      // Leading/trailing space in password must NOT be trimmed; dots & plus in email preserved
      const rawPassword = '  StrongPass!2026  ';
      const result = await uc.execute({
        actor: SUPER_ADMIN_ACTOR,
        name: '  Jane Doe  ',
        email: '  Jane.Doe+hr@Company.COM  ',
        initialPassword: rawPassword,
        ipAddress: '10.0.0.1',
        userAgent: 'RMS-Test',
      });

      assert.strictEqual(hashedInput, rawPassword);
      assert.strictEqual(txActiveDuringHash, null);
      assert.strictEqual(uow.commitCount, 1);
      assert.strictEqual(uow.rollbackCount, 0);

      // Every participating repo call received the exact same transaction context
      assert.ok(uow.lastTx);
      assert.strictEqual(txIds.length, 5);
      assert.ok(txIds.every((id) => id === uow.lastTx?.transactionId));

      assert.strictEqual(result.id, 'generated-user-uuid');
      assert.strictEqual(result.email, 'jane.doe+hr@company.com');
      assert.strictEqual(result.name, 'Jane Doe');
      assert.strictEqual(result.status, USER_STATUS.ACTIVE);
      assert.deepStrictEqual(result.emailVerifiedAt, NOW);
      assert.deepStrictEqual(result.activeRoleSlugs, []);
      assert.ok(savedUser);
      assert.strictEqual(savedCred?.hash, '$argon2id$hashed-secret');

      // Zero credential leakage anywhere
      const serialized = JSON.stringify({ result, audits, secEvents });
      assert.strictEqual(serialized.includes(rawPassword), false);
      assert.strictEqual(serialized.includes('$argon2id$hashed-secret'), false);
      assert.strictEqual(audits[0].action, 'USER_CREATED');
      assert.strictEqual(secEvents[0].eventType, 'USER_ACCOUNT_CREATED');
    });

    it('should support optional PENDING_VERIFICATION with emailVerifiedAt = null', async () => {
      const uow = new RecordingUnitOfWork();
      const uc = new CreateUserUseCase(
        uow,
        {
          findByEmail: async () => null,
          save: async () => undefined,
        } as unknown as IUserRepository,
        {
          findCredentialsByEmail: async () => null,
          setPasswordHash: async () => undefined,
        },
        { hash: async () => '$argon2id$h', verify: async () => false },
        { append: async () => undefined },
        { append: async () => undefined },
        FIXED_ID_GEN,
        FIXED_CLOCK,
      );

      const res = await uc.execute({
        actor: SUPER_ADMIN_ACTOR,
        name: 'Pending User',
        email: 'pending@rms.test',
        initialPassword: 'ValidPassword!123',
        status: USER_STATUS.PENDING_VERIFICATION,
      });

      assert.strictEqual(res.status, USER_STATUS.PENDING_VERIFICATION);
      assert.strictEqual(res.emailVerifiedAt, null);
    });

    it('should reject weak passwords, invalid email, duplicate email, permission denied, and rollback on credential/audit failure', async () => {
      const uow = new RecordingUnitOfWork();
      let failCred = false;
      let failAudit = false;
      let existingEmail = false;

      const uc = new CreateUserUseCase(
        uow,
        {
          findByEmail: async () => (existingEmail ? makeUser() : null),
          save: async () => undefined,
        } as unknown as IUserRepository,
        {
          findCredentialsByEmail: async () => null,
          setPasswordHash: async () => {
            if (failCred) throw new Error('CRED_FAIL');
          },
        },
        { hash: async () => '$argon2id$h', verify: async () => false },
        {
          append: async () => {
            if (failAudit) throw new Error('AUDIT_FAIL');
          },
        },
        { append: async () => undefined },
        FIXED_ID_GEN,
        FIXED_CLOCK,
      );

      await assert.rejects(
        () =>
          uc.execute({
            actor: RECRUITER_ACTOR,
            name: 'X',
            email: 'x@rms.test',
            initialPassword: 'ValidPassword!123',
          }),
        PermissionDeniedException,
      );

      await assert.rejects(
        () =>
          uc.execute({
            actor: SUPER_ADMIN_ACTOR,
            name: 'X',
            email: 'not-an-email',
            initialPassword: 'ValidPassword!123',
          }),
        InvalidEmailException,
      );

      for (const badPwd of ['short!1A', 'alllowercase!123', 'NoSymbol123456', 'A'.repeat(129) + '!a1']) {
        await assert.rejects(
          () =>
            uc.execute({
              actor: SUPER_ADMIN_ACTOR,
              name: 'X',
              email: 'x@rms.test',
              initialPassword: badPwd,
            }),
          InvalidUserInputException,
        );
      }

      existingEmail = true;
      await assert.rejects(
        () =>
          uc.execute({
            actor: SUPER_ADMIN_ACTOR,
            name: 'X',
            email: 'staff.one@rms.test',
            initialPassword: 'ValidPassword!123',
          }),
        DuplicateResourceException,
      );
      existingEmail = false;

      failCred = true;
      await assert.rejects(() =>
        uc.execute({
          actor: SUPER_ADMIN_ACTOR,
          name: 'X',
          email: 'x@rms.test',
          initialPassword: 'ValidPassword!123',
        }),
      );
      failCred = false;

      failAudit = true;
      await assert.rejects(() =>
        uc.execute({
          actor: SUPER_ADMIN_ACTOR,
          name: 'X',
          email: 'x@rms.test',
          initialPassword: 'ValidPassword!123',
        }),
      );
      assert.strictEqual(uow.rollbackCount, 3);
    });
  });

  describe('4. UpdateUserUseCase', () => {
    it('should update name/email with identical tx, enforce Super Admin protection, handle duplicate email, and treat unchanged input as idempotent no-op', async () => {
      const uow = new RecordingUnitOfWork();
      let target = makeUser({ id: 'u-1', name: 'Old Name', email: 'old@rms.test' });
      let targetRoles: Role[] = [makeRole('recruiter')];
      let emailOwner: User | null = null;
      let saveCount = 0;
      const audits: BusinessAuditLogEntry[] = [];
      const txIds: string[] = [];

      const uc = new UpdateUserUseCase(
        uow,
        {
          findByIdForUpdate: async (id: string, tx: ITransactionContext) => {
            txIds.push(tx.transactionId);
            return id === target.id ? target : null;
          },
          findByEmail: async (_email: string, tx?: ITransactionContext) => {
            txIds.push(tx?.transactionId ?? 'NONE');
            return emailOwner;
          },
          save: async (_u: User, tx?: ITransactionContext) => {
            txIds.push(tx?.transactionId ?? 'NONE');
            saveCount += 1;
          },
        } as unknown as IUserRepository,
        {
          findActiveRolesByUserId: async (_id: string, tx?: ITransactionContext) => {
            txIds.push(tx?.transactionId ?? 'NONE');
            return targetRoles;
          },
        } as unknown as IRoleRepository,
        {
          append: async (entry, tx) => {
            txIds.push(tx?.transactionId ?? 'NONE');
            audits.push(entry);
          },
        },
        FIXED_CLOCK,
      );

      // Update name & email
      const updated = await uc.execute({
        actor: SUPER_ADMIN_ACTOR,
        targetUserId: 'u-1',
        name: 'New Name',
        email: 'New.Email@RMS.test',
      });
      assert.strictEqual(updated.name, 'New Name');
      assert.strictEqual(updated.email, 'new.email@rms.test');
      assert.strictEqual(saveCount, 1);
      assert.strictEqual(audits.length, 1);
      assert.strictEqual(audits[0].action, 'USER_UPDATED');
      assert.ok(txIds.every((id) => id === uow.lastTx?.transactionId));

      // Idempotent no-op (same name & email) -> zero additional save or audit
      await uc.execute({
        actor: SUPER_ADMIN_ACTOR,
        targetUserId: 'u-1',
        name: 'New Name',
        email: 'new.email@rms.test',
      });
      assert.strictEqual(saveCount, 1);
      assert.strictEqual(audits.length, 1);

      // Duplicate email owned by another user -> 409 DuplicateResourceException
      emailOwner = makeUser({ id: 'u-other', email: 'taken@rms.test' });
      await assert.rejects(
        () =>
          uc.execute({
            actor: SUPER_ADMIN_ACTOR,
            targetUserId: 'u-1',
            email: 'taken@rms.test',
          }),
        DuplicateResourceException,
      );
      emailOwner = null;

      // Non-SA cannot modify Super Admin -> 403 PermissionDeniedException
      targetRoles = [makeRole('super-admin')];
      await assert.rejects(
        () =>
          uc.execute({
            actor: NON_SA_ADMIN_ACTOR,
            targetUserId: 'u-1',
            name: 'Hacked',
          }),
        PermissionDeniedException,
      );

      // Soft-deleted user -> EntityNotFoundException
      target = makeUser({ id: 'u-1', deletedAt: NOW });
      await assert.rejects(
        () =>
          uc.execute({
            actor: SUPER_ADMIN_ACTOR,
            targetUserId: 'u-1',
            name: 'Nope',
          }),
        EntityNotFoundException,
      );
    });
  });

  describe('5. ActivateUserUseCase', () => {
    it('should activate SUSPENDED user, emit audit+security logs with same tx, be idempotent on ACTIVE, reject soft-deleted & non-SA modifying SA', async () => {
      const uow = new RecordingUnitOfWork();
      let target = makeUser({ id: 'u-act', status: USER_STATUS.SUSPENDED });
      let targetRoles: Role[] = [makeRole('recruiter')];
      let saveCount = 0;
      const audits: BusinessAuditLogEntry[] = [];
      const secEvents: SecurityEventLogEntry[] = [];

      const uc = new ActivateUserUseCase(
        uow,
        {
          findByIdForUpdate: async (id: string) => (id === target.id ? target : null),
          save: async () => {
            saveCount += 1;
          },
        } as unknown as IUserRepository,
        {
          findActiveRolesByUserId: async () => targetRoles,
        } as unknown as IRoleRepository,
        {
          append: async (e) => {
            audits.push(e);
          },
        },
        {
          append: async (e) => {
            secEvents.push(e);
          },
        },
        FIXED_CLOCK,
      );

      const res = await uc.execute({
        actor: SUPER_ADMIN_ACTOR,
        targetUserId: 'u-act',
        reason: 'Reinstated',
      });
      assert.strictEqual(res.status, USER_STATUS.ACTIVE);
      assert.strictEqual(res.revokedSessionsCount, 0);
      assert.strictEqual(saveCount, 1);
      assert.strictEqual(audits[0].action, 'USER_ACTIVATED');
      assert.strictEqual(secEvents[0].eventType, 'USER_ACCOUNT_ACTIVATED');

      // Idempotent when already ACTIVE
      await uc.execute({ actor: SUPER_ADMIN_ACTOR, targetUserId: 'u-act' });
      assert.strictEqual(saveCount, 1);
      assert.strictEqual(audits.length, 1);
      assert.strictEqual(secEvents.length, 1);

      // Non-SA cannot activate SA
      targetRoles = [makeRole('super-admin')];
      await assert.rejects(
        () => uc.execute({ actor: NON_SA_ADMIN_ACTOR, targetUserId: 'u-act' }),
        PermissionDeniedException,
      );

      // Soft-deleted -> EntityNotFoundException
      target = makeUser({ id: 'u-act', deletedAt: NOW });
      await assert.rejects(
        () => uc.execute({ actor: SUPER_ADMIN_ACTOR, targetUserId: 'u-act' }),
        EntityNotFoundException,
      );
    });
  });

  describe('6 & 7. SuspendUserUseCase & DeactivateUserUseCase', () => {
    it('SuspendUser: enforces required reason, lock order (1042,1) BEFORE findByIdForUpdate, Last Super Admin protection, atomic ADMIN_REVOCATION session revoke, rollback, and idempotency', async () => {
      const uow = new RecordingUnitOfWork();
      const target = makeUser({ id: 'u-susp', status: USER_STATUS.ACTIVE });
      let targetRoles: Role[] = [makeRole('super-admin')];
      let activeSaCount = 1;
      let failRevoke = false;
      const revokeCalls: Array<{
        userId: string;
        reason: string;
        tx?: ITransactionContext;
      }> = [];
      const audits: BusinessAuditLogEntry[] = [];
      const secEvents: SecurityEventLogEntry[] = [];

      const uc = new SuspendUserUseCase(
        uow,
        {
          findByIdForUpdate: async (_id: string, tx: ITransactionContext) => {
            uow.events.push(`findByIdForUpdate:${tx.transactionId}`);
            return target;
          },
          save: async (_u: User, tx?: ITransactionContext) => {
            uow.events.push(`save:${tx?.transactionId}`);
          },
        } as unknown as IUserRepository,
        {
          findActiveRolesByUserId: async () => targetRoles,
          countActiveUsersByRoleSlug: async () => activeSaCount,
        } as unknown as IRoleRepository,
        {
          revokeAllUserSessions: async (
            userId: string,
            reason: string,
            tx?: ITransactionContext,
          ) => {
            if (failRevoke) throw new Error('REVOKE_FAIL');
            revokeCalls.push({ userId, reason, tx });
            return 3;
          },
        } as unknown as IUserSessionRepository,
        {
          append: async (e) => {
            audits.push(e);
          },
        },
        {
          append: async (e) => {
            secEvents.push(e);
          },
        },
        FIXED_CLOCK,
      );

      // Missing/too-long reason rejected
      await assert.rejects(
        () =>
          uc.execute({
            actor: SUPER_ADMIN_ACTOR,
            targetUserId: 'u-susp',
            reason: '   ',
          }),
        InvalidUserInputException,
      );
      await assert.rejects(
        () =>
          uc.execute({
            actor: SUPER_ADMIN_ACTOR,
            targetUserId: 'u-susp',
            reason: 'x'.repeat(501),
          }),
        InvalidUserInputException,
      );

      // Last Active Super Admin protected (activeSaCount === 1)
      await assert.rejects(
        () =>
          uc.execute({
            actor: SUPER_ADMIN_ACTOR,
            targetUserId: 'u-susp',
            reason: 'Security incident',
          }),
        LastSuperAdminProtectedException,
      );
      assert.strictEqual(revokeCalls.length, 0);
      assert.strictEqual(audits.length, 0);

      // Verify strict lock ordering: advisoryLock(1042, 1) BEFORE findByIdForUpdate
      const lockIdx = uow.events.findIndex((e) =>
        e.startsWith(
          `advisoryLock:${RBAC_LOCK_NAMESPACE}:${SUPER_ADMIN_MEMBERSHIP_LOCK_KEY}:`,
        ),
      );
      const rowLockIdx = uow.events.findIndex((e) =>
        e.startsWith('findByIdForUpdate:'),
      );
      assert.ok(lockIdx >= 0 && rowLockIdx > lockIdx);

      // Non-SA cannot suspend SA
      await assert.rejects(
        () =>
          uc.execute({
            actor: NON_SA_ADMIN_ACTOR,
            targetUserId: 'u-susp',
            reason: 'Not allowed',
          }),
        PermissionDeniedException,
      );

      // When >= 2 active Super Admins exist: rollback if revoke fails
      activeSaCount = 2;
      failRevoke = true;
      await assert.rejects(() =>
        uc.execute({
          actor: SUPER_ADMIN_ACTOR,
          targetUserId: 'u-susp',
          reason: 'Incident',
        }),
      );
      failRevoke = false;
      // Reset entity status to ACTIVE after simulated rollback
      target.activate(CREATED_AT);

      // Succeeds when >= 2 active SAs
      const res = await uc.execute({
        actor: SUPER_ADMIN_ACTOR,
        targetUserId: 'u-susp',
        reason: 'Policy breach',
      });
      assert.strictEqual(res.status, USER_STATUS.SUSPENDED);
      assert.strictEqual(res.revokedSessionsCount, 3);
      assert.strictEqual(revokeCalls[0].reason, 'ADMIN_REVOCATION');
      assert.strictEqual(revokeCalls[0].tx?.transactionId, uow.lastTx?.transactionId);
      assert.strictEqual(audits.length, 1);
      assert.strictEqual(audits[0].action, 'USER_SUSPENDED');
      assert.strictEqual(secEvents[0].eventType, 'USER_ACCOUNT_SUSPENDED');

      // Idempotent repeat suspend -> 0 extra revocations/audits/security events
      const repeat = await uc.execute({
        actor: SUPER_ADMIN_ACTOR,
        targetUserId: 'u-susp',
        reason: 'Repeat',
      });
      assert.strictEqual(repeat.revokedSessionsCount, 0);
      assert.strictEqual(revokeCalls.length, 1);
      assert.strictEqual(audits.length, 1);
      assert.strictEqual(secEvents.length, 1);

      // Permission denied without users.suspend
      targetRoles = [makeRole('recruiter')];
      await assert.rejects(
        () =>
          uc.execute({
            actor: RECRUITER_ACTOR,
            targetUserId: 'u-susp',
            reason: 'No perm',
          }),
        PermissionDeniedException,
      );
    });

    it('DeactivateUser: allows optional reason, enforces lock order (1042,1) BEFORE findByIdForUpdate, Last SA protection, atomic session revoke, and idempotency', async () => {
      const uow = new RecordingUnitOfWork();
      const target = makeUser({ id: 'u-deact', status: USER_STATUS.ACTIVE });
      let activeSaCount = 1;
      const revokeCalls: Array<{ reason: string; tx?: ITransactionContext }> = [];
      const audits: BusinessAuditLogEntry[] = [];
      const secEvents: SecurityEventLogEntry[] = [];

      const uc = new DeactivateUserUseCase(
        uow,
        {
          findByIdForUpdate: async (_id: string, tx: ITransactionContext) => {
            uow.events.push(`findByIdForUpdate:${tx.transactionId}`);
            return target;
          },
          save: async () => undefined,
        } as unknown as IUserRepository,
        {
          findActiveRolesByUserId: async () => [makeRole('super-admin')],
          countActiveUsersByRoleSlug: async () => activeSaCount,
        } as unknown as IRoleRepository,
        {
          revokeAllUserSessions: async (
            _uid: string,
            reason: string,
            tx?: ITransactionContext,
          ) => {
            revokeCalls.push({ reason, tx });
            return 2;
          },
        } as unknown as IUserSessionRepository,
        {
          append: async (e) => {
            audits.push(e);
          },
        },
        {
          append: async (e) => {
            secEvents.push(e);
          },
        },
        FIXED_CLOCK,
      );

      // Last SA protected
      await assert.rejects(
        () =>
          uc.execute({
            actor: SUPER_ADMIN_ACTOR,
            targetUserId: 'u-deact',
          }),
        LastSuperAdminProtectedException,
      );

      const lockIdx = uow.events.findIndex((e) =>
        e.startsWith(
          `advisoryLock:${RBAC_LOCK_NAMESPACE}:${SUPER_ADMIN_MEMBERSHIP_LOCK_KEY}:`,
        ),
      );
      const rowLockIdx = uow.events.findIndex((e) =>
        e.startsWith('findByIdForUpdate:'),
      );
      assert.ok(lockIdx >= 0 && rowLockIdx > lockIdx);

      // Succeeds without reason when >= 2 active SAs
      activeSaCount = 2;
      const res = await uc.execute({
        actor: SUPER_ADMIN_ACTOR,
        targetUserId: 'u-deact',
      });
      assert.strictEqual(res.status, USER_STATUS.DEACTIVATED);
      assert.strictEqual(res.revokedSessionsCount, 2);
      assert.strictEqual(revokeCalls[0].reason, 'ADMIN_REVOCATION');
      assert.strictEqual(audits[0].action, 'USER_DEACTIVATED');
      assert.strictEqual(secEvents[0].eventType, 'USER_ACCOUNT_DEACTIVATED');

      // Idempotent no-op
      await uc.execute({ actor: SUPER_ADMIN_ACTOR, targetUserId: 'u-deact' });
      assert.strictEqual(revokeCalls.length, 1);
      assert.strictEqual(audits.length, 1);
    });
  });

  describe('8. Approved OQ-3C4-04 Additive Adapter Tests', () => {
    it('PrismaUserRepository.save() maps P2002 ONLY for users_email_key/email to DuplicateResourceException(DUPLICATE_USER_EMAIL)', async () => {
      const emailP2002 = new Prisma.PrismaClientKnownRequestError(
        'Unique constraint failed',
        { code: 'P2002', clientVersion: '6.19.3', meta: { target: ['email'] } },
      );
      const usernameP2002 = new Prisma.PrismaClientKnownRequestError(
        'Unique constraint failed',
        { code: 'P2002', clientVersion: '6.19.3', meta: { target: ['username'] } },
      );

      let thrownErr: unknown = emailP2002;
      const fakePrisma = {
        user: {
          upsert: async () => {
            throw thrownErr;
          },
        },
      } as unknown as PrismaService;

      const repo = new PrismaUserRepository(fakePrisma);
      const user = makeUser({ email: 'race@rms.test' });

      await assert.rejects(
        () => repo.save(user),
        (err: unknown) =>
          err instanceof DuplicateResourceException &&
          err.code === 'DUPLICATE_USER_EMAIL',
      );

      // Non-email P2002 must NOT be mapped to DUPLICATE_USER_EMAIL
      thrownErr = usernameP2002;
      await assert.rejects(
        () => repo.save(user),
        (err: unknown) => err === usernameP2002,
      );
    });

    it('PrismaUserCredentialRepository.setPasswordHash() requires active tx and uses tx client exclusively', async () => {
      let globalCalled = false;
      let txUpdatePayload: unknown = null;

      const fakeGlobalPrisma = {
        user: {
          update: async () => {
            globalCalled = true;
          },
        },
      } as unknown as PrismaService;

      const fakeTxClient = {
        user: {
          update: async (args: unknown) => {
            txUpdatePayload = args;
          },
        },
      } as unknown as Prisma.TransactionClient;

      const repo = new PrismaUserCredentialRepository(fakeGlobalPrisma);
      const tx = new PrismaTransactionContext('tx-cred-1', fakeTxClient);

      await assert.rejects(
        () =>
          repo.setPasswordHash(
            'u-1',
            '$argon2id$h',
            NOW,
            undefined as unknown as ITransactionContext,
          ),
        InvalidTransactionContextException,
      );

      await repo.setPasswordHash('u-1', '$argon2id$h', NOW, tx);
      assert.strictEqual(globalCalled, false);
      assert.deepStrictEqual(txUpdatePayload, {
        where: { id: 'u-1' },
        data: { passwordHash: '$argon2id$h', passwordChangedAt: NOW },
      });
    });
  });
});
