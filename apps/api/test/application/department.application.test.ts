import { describe, it } from 'node:test';
import assert from 'node:assert';
import type {
  ActorContext,
  BusinessAuditLogEntry,
  DepartmentFilterParams,
  DepartmentRecord,
  IBusinessAuditLogRepository,
  IClockPort,
  IDepartmentRepository,
  IIdGenerator,
  ITransactionContext,
  IUnitOfWork,
  PaginatedResult,
} from '../../src/application/ports';
import {
  DuplicateResourceException,
  EntityNotFoundException,
} from '../../src/application/ports';
import { PermissionDeniedException } from '../../src/modules/access-management/domain';
import {
  ActivateDepartmentUseCase,
  CreateDepartmentUseCase,
  DeactivateDepartmentUseCase,
  GetDepartmentDetailUseCase,
  ListDepartmentsUseCase,
  UpdateDepartmentUseCase,
} from '../../src/modules/vacancy/application';
import { InvalidDepartmentCodeException } from '../../src/modules/vacancy/domain';

function makeActor(permissions: readonly string[]): ActorContext {
  return {
    userId: 'actor-user-1',
    sessionId: 'session-1',
    activeRoles: ['hr-manager'],
    effectivePermissions: permissions,
  };
}

class InMemoryDepartmentHarness {
  public store = new Map<string, DepartmentRecord>();
  public audits: BusinessAuditLogEntry[] = [];
  public failAudit = false;
  public calls: Array<{ method: string; tx?: ITransactionContext }> = [];
  private seq = 1;
  public currentTime = new Date('2026-12-02T10:00:00.000Z');

  public readonly clock: IClockPort = {
    now: () => this.currentTime,
  };

  public readonly idGenerator: IIdGenerator = {
    generateUuid: () => `dept-uuid-${this.seq++}`,
  };

  public readonly unitOfWork: IUnitOfWork = {
    execute: async <T>(
      work: (tx: ITransactionContext) => Promise<T>,
    ): Promise<T> => {
      const snapshotStore = new Map(this.store);
      const snapshotAudits = [...this.audits];
      const tx: ITransactionContext = { txToken: `tx-${this.seq}` } as unknown as ITransactionContext;
      try {
        return await work(tx);
      } catch (err) {
        // Atomic rollback on failure
        this.store = snapshotStore;
        this.audits = snapshotAudits;
        throw err;
      }
    },
  };

  public readonly departmentRepo: IDepartmentRepository = {
    findById: async (id, tx) => {
      this.calls.push({ method: 'findById', tx });
      return this.store.get(id) ?? null;
    },
    findByIdForShare: async (id, tx) => {
      this.calls.push({ method: 'findByIdForShare', tx });
      return this.store.get(id) ?? null;
    },
    findByIdForUpdate: async (id, tx) => {
      this.calls.push({ method: 'findByIdForUpdate', tx });
      return this.store.get(id) ?? null;
    },
    findByCode: async (code, tx) => {
      this.calls.push({ method: 'findByCode', tx });
      const normalized = code.trim().toUpperCase();
      for (const rec of this.store.values()) {
        if (rec.code === normalized) {
          return rec;
        }
      }
      return null;
    },
    findAll: async (includeInactive = false, tx) => {
      this.calls.push({ method: 'findAll', tx });
      return Array.from(this.store.values())
        .filter((d) => includeInactive || d.isActive)
        .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
    },
    findPaginated: async (
      params: DepartmentFilterParams,
      tx,
    ): Promise<PaginatedResult<DepartmentRecord>> => {
      this.calls.push({ method: 'findPaginated', tx });
      const search = params.search?.trim().toLowerCase();
      const filtered = Array.from(this.store.values())
        .filter((d) => params.includeInactive || d.isActive)
        .filter(
          (d) =>
            !search ||
            d.name.toLowerCase().includes(search) ||
            d.code.toLowerCase().includes(search),
        )
        .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
      return {
        items: filtered.slice(params.skip, params.skip + params.take),
        totalCount: filtered.length,
      };
    },
    save: async (dept, tx) => {
      this.calls.push({ method: 'save', tx });
      this.store.set(dept.id, { ...dept });
    },
  };

  public readonly auditRepo: IBusinessAuditLogRepository = {
    append: async (event, tx) => {
      this.calls.push({ method: 'audit.append', tx });
      if (this.failAudit) {
        throw new Error('Simulated audit log failure');
      }
      this.audits.push(event);
    },
  };
}

describe('Stage 4A.4 — Department Application Use Cases Unit Tests', () => {
  it('CreateDepartmentUseCase: enforces permission, normalizes code, rejects duplicate, writes audit in same tx, and rolls back on audit failure', async () => {
    const h = new InMemoryDepartmentHarness();
    const uc = new CreateDepartmentUseCase(
      h.unitOfWork,
      h.departmentRepo,
      h.auditRepo,
      h.idGenerator,
      h.clock,
    );

    // Permission denied
    await assert.rejects(
      () =>
        uc.execute({
          actor: makeActor(['departments.read']),
          name: 'Engineering',
          code: 'eng',
        }),
      PermissionDeniedException,
    );

    // Invalid code rejected before tx
    await assert.rejects(
      () =>
        uc.execute({
          actor: makeActor(['departments.manage']),
          name: 'Engineering',
          code: '-BAD-',
        }),
      InvalidDepartmentCodeException,
    );

    // Success + normalization + atomic tx
    const created = await uc.execute({
      actor: makeActor(['departments.manage']),
      name: '  Engineering  ',
      code: '  eng-01  ',
      description: '  Core engineering  ',
      ipAddress: '127.0.0.1',
      userAgent: 'unit-test',
    });

    assert.strictEqual(created.name, 'Engineering');
    assert.strictEqual(created.code, 'ENG-01');
    assert.strictEqual(created.description, 'Core engineering');
    assert.strictEqual(created.isActive, true);
    assert.strictEqual(h.audits.length, 1);
    assert.strictEqual(h.audits[0]?.action, 'DEPARTMENT_CREATED');
    assert.strictEqual(h.audits[0]?.resourceType, 'Department');
    assert.strictEqual(h.audits[0]?.resourceId, created.id);

    const saveCall = h.calls.find((c) => c.method === 'save');
    const auditCall = h.calls.find((c) => c.method === 'audit.append');
    assert.ok(saveCall?.tx && auditCall?.tx && saveCall.tx === auditCall.tx);

    // Duplicate code rejected
    await assert.rejects(
      () =>
        uc.execute({
          actor: makeActor(['departments.manage']),
          name: 'Another Eng',
          code: 'eng-01',
        }),
      DuplicateResourceException,
    );

    // Audit failure causes full rollback
    h.failAudit = true;
    await assert.rejects(
      () =>
        uc.execute({
          actor: makeActor(['departments.manage']),
          name: 'Finance',
          code: 'FIN',
        }),
      /Simulated audit log failure/,
    );
    assert.strictEqual(h.store.size, 1);
    assert.strictEqual(h.audits.length, 1);
  });

  it('GetDepartmentDetailUseCase & ListDepartmentsUseCase: enforce departments.read, return 404 when missing, and support filtering & pagination', async () => {
    const h = new InMemoryDepartmentHarness();
    const createUc = new CreateDepartmentUseCase(
      h.unitOfWork,
      h.departmentRepo,
      h.auditRepo,
      h.idGenerator,
      h.clock,
    );
    const getUc = new GetDepartmentDetailUseCase(h.departmentRepo);
    const listUc = new ListDepartmentsUseCase(h.departmentRepo);

    const d1 = await createUc.execute({
      actor: makeActor(['departments.manage']),
      name: 'Engineering',
      code: 'ENG',
    });
    const d2 = await createUc.execute({
      actor: makeActor(['departments.manage']),
      name: 'Human Resources',
      code: 'HR',
    });
    h.store.set(d2.id, { ...d2, isActive: false });

    // Permission denied
    await assert.rejects(
      () =>
        getUc.execute({
          actor: makeActor([]),
          departmentId: d1.id,
        }),
      PermissionDeniedException,
    );
    await assert.rejects(
      () => listUc.execute({ actor: makeActor([]) }),
      PermissionDeniedException,
    );

    // Not found
    await assert.rejects(
      () =>
        getUc.execute({
          actor: makeActor(['departments.read']),
          departmentId: 'missing-id',
        }),
      EntityNotFoundException,
    );

    // Detail success
    const detail = await getUc.execute({
      actor: makeActor(['departments.read']),
      departmentId: d1.id,
    });
    assert.strictEqual(detail.code, 'ENG');

    // List default excludes inactive
    const activeOnly = await listUc.execute({
      actor: makeActor(['departments.read']),
      page: 1,
      limit: 10,
    });
    assert.strictEqual(activeOnly.totalCount, 1);
    assert.strictEqual(activeOnly.items[0]?.id, d1.id);

    // List with includeInactive + search
    const withInactive = await listUc.execute({
      actor: makeActor(['departments.read']),
      includeInactive: true,
      search: 'hr',
    });
    assert.strictEqual(withInactive.totalCount, 1);
    assert.strictEqual(withInactive.items[0]?.id, d2.id);
  });

  it('UpdateDepartmentUseCase: uses findByIdForUpdate, enforces duplicate code check, skips write/audit on no-op, and rolls back on audit failure', async () => {
    const h = new InMemoryDepartmentHarness();
    const createUc = new CreateDepartmentUseCase(
      h.unitOfWork,
      h.departmentRepo,
      h.auditRepo,
      h.idGenerator,
      h.clock,
    );
    const updateUc = new UpdateDepartmentUseCase(
      h.unitOfWork,
      h.departmentRepo,
      h.auditRepo,
      h.clock,
    );

    const d1 = await createUc.execute({
      actor: makeActor(['departments.manage']),
      name: 'Engineering',
      code: 'ENG',
      description: 'Core',
    });
    await createUc.execute({
      actor: makeActor(['departments.manage']),
      name: 'Finance',
      code: 'FIN',
    });
    h.calls = [];
    const auditsBefore = h.audits.length;

    // Permission denied
    await assert.rejects(
      () =>
        updateUc.execute({
          actor: makeActor(['departments.read']),
          departmentId: d1.id,
          name: 'Updated',
          code: 'ENG',
        }),
      PermissionDeniedException,
    );

    // Not found
    await assert.rejects(
      () =>
        updateUc.execute({
          actor: makeActor(['departments.manage']),
          departmentId: 'missing-id',
          name: 'Updated',
          code: 'ENG',
        }),
      EntityNotFoundException,
    );

    // Duplicate code conflict with another department
    await assert.rejects(
      () =>
        updateUc.execute({
          actor: makeActor(['departments.manage']),
          departmentId: d1.id,
          name: 'Engineering',
          code: 'fin',
        }),
      DuplicateResourceException,
    );

    // No-op with omitted description: preserves existing description, zero save, zero audit
    h.calls = [];
    const noopOmittedDesc = await updateUc.execute({
      actor: makeActor(['departments.manage']),
      departmentId: d1.id,
      name: '  Engineering  ',
      code: 'eng',
    });
    assert.strictEqual(noopOmittedDesc.name, 'Engineering');
    assert.strictEqual(noopOmittedDesc.description, 'Core');
    assert.strictEqual(h.audits.length, auditsBefore);
    assert.strictEqual(
      h.calls.some((c) => c.method === 'findByIdForUpdate' && Boolean(c.tx)),
      true,
    );
    assert.strictEqual(
      h.calls.some((c) => c.method === 'save'),
      false,
    );

    // Update name/code with omitted description -> preserves existing description ('Core')
    h.calls = [];
    h.currentTime = new Date('2026-12-02T10:30:00.000Z');
    const updatedPreserveDesc = await updateUc.execute({
      actor: makeActor(['departments.manage']),
      departmentId: d1.id,
      name: 'Platform Engineering',
      code: 'PLAT-ENG',
    });
    assert.strictEqual(updatedPreserveDesc.name, 'Platform Engineering');
    assert.strictEqual(updatedPreserveDesc.code, 'PLAT-ENG');
    assert.strictEqual(updatedPreserveDesc.description, 'Core');
    assert.strictEqual(h.audits.length, auditsBefore + 1);
    assert.deepStrictEqual(h.audits.at(-1)?.payloadBefore, {
      name: 'Engineering',
      code: 'ENG',
      description: 'Core',
    });
    assert.deepStrictEqual(h.audits.at(-1)?.payloadAfter, {
      name: 'Platform Engineering',
      code: 'PLAT-ENG',
      description: 'Core',
    });

    // Update with explicit string description -> updates description
    h.currentTime = new Date('2026-12-02T11:00:00.000Z');
    const updatedStringDesc = await updateUc.execute({
      actor: makeActor(['departments.manage']),
      departmentId: d1.id,
      name: 'Platform Engineering',
      code: 'PLAT-ENG',
      description: 'Platform team',
    });
    assert.strictEqual(updatedStringDesc.description, 'Platform team');
    assert.strictEqual(h.audits.length, auditsBefore + 2);
    assert.strictEqual(h.audits.at(-1)?.action, 'DEPARTMENT_UPDATED');

    // Update with explicit null description -> clears description to null
    h.currentTime = new Date('2026-12-02T11:15:00.000Z');
    const clearedDesc = await updateUc.execute({
      actor: makeActor(['departments.manage']),
      departmentId: d1.id,
      name: 'Platform Engineering',
      code: 'PLAT-ENG',
      description: null,
    });
    assert.strictEqual(clearedDesc.description, null);
    assert.strictEqual(h.audits.length, auditsBefore + 3);
    assert.deepStrictEqual(h.audits.at(-1)?.payloadBefore, {
      name: 'Platform Engineering',
      code: 'PLAT-ENG',
      description: 'Platform team',
    });
    assert.deepStrictEqual(h.audits.at(-1)?.payloadAfter, {
      name: 'Platform Engineering',
      code: 'PLAT-ENG',
      description: null,
    });

    // Audit failure rollback
    h.failAudit = true;
    await assert.rejects(
      () =>
        updateUc.execute({
          actor: makeActor(['departments.manage']),
          departmentId: d1.id,
          name: 'Should Rollback',
          code: 'ROLLBACK',
        }),
      /Simulated audit log failure/,
    );
    assert.strictEqual(h.store.get(d1.id)?.code, 'PLAT-ENG');
  });

  it('DeactivateDepartmentUseCase & ActivateDepartmentUseCase: use findByIdForUpdate, enforce idempotency, write audits, and roll back on audit failure', async () => {
    const h = new InMemoryDepartmentHarness();
    const createUc = new CreateDepartmentUseCase(
      h.unitOfWork,
      h.departmentRepo,
      h.auditRepo,
      h.idGenerator,
      h.clock,
    );
    const deactivateUc = new DeactivateDepartmentUseCase(
      h.unitOfWork,
      h.departmentRepo,
      h.auditRepo,
      h.clock,
    );
    const activateUc = new ActivateDepartmentUseCase(
      h.unitOfWork,
      h.departmentRepo,
      h.auditRepo,
      h.clock,
    );

    const d1 = await createUc.execute({
      actor: makeActor(['departments.manage']),
      name: 'Operations',
      code: 'OPS',
    });

    // Permission denied
    await assert.rejects(
      () =>
        deactivateUc.execute({
          actor: makeActor(['departments.read']),
          departmentId: d1.id,
        }),
      PermissionDeniedException,
    );
    await assert.rejects(
      () =>
        activateUc.execute({
          actor: makeActor(['departments.read']),
          departmentId: d1.id,
        }),
      PermissionDeniedException,
    );

    // Not found
    await assert.rejects(
      () =>
        deactivateUc.execute({
          actor: makeActor(['departments.manage']),
          departmentId: 'missing',
        }),
      EntityNotFoundException,
    );

    // Activate already active -> idempotent no-op
    h.calls = [];
    const auditsAfterCreate = h.audits.length;
    const noopAct = await activateUc.execute({
      actor: makeActor(['departments.manage']),
      departmentId: d1.id,
    });
    assert.strictEqual(noopAct.isActive, true);
    assert.strictEqual(h.audits.length, auditsAfterCreate);
    assert.strictEqual(
      h.calls.some((c) => c.method === 'save'),
      false,
    );

    // Deactivate -> uses findByIdForUpdate, saves & writes DEPARTMENT_DEACTIVATED
    h.calls = [];
    const deactivated = await deactivateUc.execute({
      actor: makeActor(['departments.manage']),
      departmentId: d1.id,
      reason: 'Org restructuring',
    });
    assert.strictEqual(deactivated.isActive, false);
    assert.strictEqual(
      h.calls.some((c) => c.method === 'findByIdForUpdate' && Boolean(c.tx)),
      true,
    );
    assert.strictEqual(h.audits.at(-1)?.action, 'DEPARTMENT_DEACTIVATED');
    assert.deepStrictEqual(h.audits.at(-1)?.payloadAfter, {
      isActive: false,
      reason: 'Org restructuring',
    });

    // Deactivate again -> idempotent no-op
    h.calls = [];
    const auditsAfterDeact = h.audits.length;
    const noopDeact = await deactivateUc.execute({
      actor: makeActor(['departments.manage']),
      departmentId: d1.id,
    });
    assert.strictEqual(noopDeact.isActive, false);
    assert.strictEqual(h.audits.length, auditsAfterDeact);
    assert.strictEqual(
      h.calls.some((c) => c.method === 'save'),
      false,
    );

    // Activate -> transitions back to active & writes DEPARTMENT_ACTIVATED
    const activated = await activateUc.execute({
      actor: makeActor(['departments.manage']),
      departmentId: d1.id,
    });
    assert.strictEqual(activated.isActive, true);
    assert.strictEqual(h.audits.at(-1)?.action, 'DEPARTMENT_ACTIVATED');

    // Audit failure rollback on deactivate
    h.failAudit = true;
    await assert.rejects(
      () =>
        deactivateUc.execute({
          actor: makeActor(['departments.manage']),
          departmentId: d1.id,
        }),
      /Simulated audit log failure/,
    );
    assert.strictEqual(h.store.get(d1.id)?.isActive, true);
  });
});
