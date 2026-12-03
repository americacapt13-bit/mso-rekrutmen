import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  BusinessAuditLogEntry,
  DepartmentRecord,
  DuplicateResourceException,
  EntityNotFoundException,
  IBusinessAuditLogRepository,
  IDepartmentRepository,
  IJobVacancyRepository,
  IUnitOfWork,
} from '../../src/application/ports';
import { PermissionDeniedException } from '../../src/modules/access-management/domain';
import {
  ArchiveVacancyUseCase,
  CloseVacancyUseCase,
  CreateVacancyUseCase,
  GetPublicVacancyDetailUseCase,
  GetVacancyDetailUseCase,
  ListInternalVacanciesUseCase,
  ListPublicVacanciesUseCase,
  PublishVacancyUseCase,
  UpdateVacancyUseCase,
} from '../../src/modules/vacancy/application';
import {
  DepartmentInactiveException,
  InvalidVacancyTransitionException,
  JobVacancy,
  VacancyAlreadyClosedException,
} from '../../src/modules/vacancy/domain';

const initialTime = new Date('2026-12-02T10:00:00.000Z');
const deadline = new Date('2026-12-03T10:00:00.000Z');
const actor = {
  userId: 'owner',
  sessionId: 'session',
  activeRoles: [],
  effectivePermissions: ['create', 'read', 'update', 'publish', 'close', 'archive'].map(
    (action) => `vacancies.${action}`
  ),
};
const createCommand = {
  actor,
  departmentId: 'engineering',
  title: 'Software Engineer',
  description: 'Build software',
  requirements: 'TypeScript',
  workLocation: 'Jakarta',
  closingAt: deadline,
};

function harness() {
  let stored: JobVacancy | null = null;
  const tx = { transactionId: 'vacancy-tx' };
  const calls: string[] = [];
  const audits: BusinessAuditLogEntry[] = [];
  const state = { now: initialTime, active: true, failAudit: false };
  const department = (id: string): DepartmentRecord | null => {
    if (id !== 'engineering' && id !== 'operations') {
      return null;
    }
    return {
      id,
      code: id.toUpperCase(),
      name: id,
      description: null,
      isActive: state.active,
      createdAt: initialTime,
      updatedAt: initialTime,
    };
  };
  const departmentRepo: IDepartmentRepository = {
    findById: async (id) => department(id),
    findByIdForShare: async (id, context) => {
      assert.equal(context, tx);
      calls.push(`department-share:${id}`);
      return department(id);
    },
    findByIdForUpdate: async () => assert.fail('unexpected department update lock'),
    findByCode: async () => assert.fail('unexpected department code lookup'),
    findAll: async () => assert.fail('unexpected department list'),
    findPaginated: async () => assert.fail('unexpected department pagination'),
    save: async () => assert.fail('unexpected department save'),
  };

  const repo: IJobVacancyRepository = {
    findById: async (id) => (stored?.id === id ? stored : null),
    findBySlug: async (slug, context) => {
      calls.push('slug');
      if (context) assert.equal(context, tx);
      return stored?.slug.getValue() === slug ? stored : null;
    },
    findByIdForUpdate: async (id, context) => {
      assert.equal(context, tx);
      calls.push('vacancy-update');
      const vacancy = await repo.findById(id);
      return (
        vacancy &&
        new JobVacancy({
          ...vacancySnapshot(vacancy),
          slug: vacancy.slug,
        })
      );
    },
    findByIdForShare: async () => assert.fail('unexpected vacancy share lock'),
    save: async (vacancy, context) => {
      assert.equal(context, tx);
      calls.push('save');
      stored = vacancy;
    },
    findInternalVacancies: async (params) => {
      assert.deepEqual(params, {
        skip: 5,
        take: 5,
        status: 'DRAFT',
        departmentId: 'engineering',
        employmentType: 'FULL_TIME',
        search: 'software',
      });
      return { items: stored ? [stored] : [], totalCount: stored ? 1 : 0 };
    },
    findPublicOpenVacancies: async (params) => {
      assert.deepEqual(params, {
        skip: 0,
        take: 20,
        departmentId: undefined,
        employmentType: undefined,
        search: undefined,
        now: state.now,
      });
      const items = stored?.isOpenForApplication(params.now) ? [stored] : [];
      return { items, totalCount: items.length };
    },
  };
  const unitOfWork: IUnitOfWork = {
    execute: async (work) => {
      const before = stored;
      const auditCount = audits.length;
      try {
        return await work(tx);
      } catch (error) {
        stored = before;
        audits.length = auditCount;
        throw error;
      }
    },
    acquireAdvisoryLock: async () => assert.fail('unexpected advisory lock'),
  };
  const audit: IBusinessAuditLogRepository = {
    append: async (entry, context) => {
      assert.equal(context, tx);
      calls.push('audit');
      audits.push(entry);
      if (state.failAudit) throw new Error('audit failed');
    },
  };
  const clock = { now: () => state.now };
  return {
    state,
    calls,
    audits,
    create: new CreateVacancyUseCase(
      unitOfWork,
      repo,
      departmentRepo,
      audit,
      { generateUuid: () => 'vacancy-1' },
      clock
    ),
    get: new GetVacancyDetailUseCase(repo, departmentRepo),
    list: new ListInternalVacanciesUseCase(repo),
    update: new UpdateVacancyUseCase(unitOfWork, repo, departmentRepo, audit, clock),
    publish: new PublishVacancyUseCase(unitOfWork, repo, departmentRepo, audit, clock),
    close: new CloseVacancyUseCase(unitOfWork, repo, audit, clock),
    archive: new ArchiveVacancyUseCase(unitOfWork, repo, audit, clock),
    publicGet: new GetPublicVacancyDetailUseCase(repo, departmentRepo, clock),
    publicList: new ListPublicVacanciesUseCase(repo, clock),
  };
}

function vacancySnapshot(vacancy: JobVacancy) {
  const {
    id,
    departmentId,
    title,
    description,
    requirements,
    employmentType,
    workLocation,
    quota,
    status,
    publishedAt,
    closingAt,
    closedAt,
    closedById,
    createdById,
    createdAt,
    updatedAt,
  } = vacancy;
  return {
    id,
    departmentId,
    title,
    description,
    requirements,
    employmentType,
    workLocation,
    quota,
    status,
    publishedAt,
    closingAt,
    closedAt,
    closedById,
    createdById,
    createdAt,
    updatedAt,
  };
}

test('creates a DRAFT, locks and audits atomically, and maps internal reads', async () => {
  const h = harness();
  const draft = await h.create.execute(createCommand);
  assert.equal(draft.status, 'DRAFT');
  assert.equal(draft.slug, 'software-engineer');
  assert.equal(draft.employmentType, 'FULL_TIME');
  assert.deepEqual(h.calls, ['department-share:engineering', 'slug', 'save', 'audit']);
  assert.equal(h.audits[0].action, 'VACANCY_CREATED');
  assert.equal((await h.get.execute({ actor, vacancyId: draft.id })).department.isActive, true);
  assert.deepEqual(
    await h.list.execute({
      actor,
      page: 2,
      limit: 5,
      status: 'DRAFT',
      departmentId: 'engineering',
      employmentType: 'FULL_TIME',
      search: 'software',
    }),
    { items: [draft], totalCount: 1 }
  );
  await assert.rejects(
    h.create.execute({ ...createCommand, slug: ' SOFTWARE-ENGINEER ' }),
    DuplicateResourceException
  );
  assert.equal(h.audits.length, 1);
});

test('all seven internal use cases require their permission before I/O', async () => {
  const h = harness();
  const denied = { actor: { ...actor, effectivePermissions: [] }, vacancyId: 'unknown' };
  for (const run of [
    () => h.create.execute({ ...createCommand, ...denied }),
    () => h.get.execute(denied),
    () => h.list.execute(denied),
    () => h.update.execute(denied),
    () => h.publish.execute(denied),
    () => h.close.execute(denied),
    () => h.archive.execute(denied),
  ]) {
    await assert.rejects(run, PermissionDeniedException);
  }
  assert.deepEqual(h.calls, []);
  assert.deepEqual(h.audits, []);
});

test('requires an active department on create, department change and publish', async () => {
  const h = harness();
  await assert.rejects(
    h.create.execute({ ...createCommand, departmentId: 'unknown' }),
    EntityNotFoundException
  );
  h.state.active = false;
  await assert.rejects(h.create.execute(createCommand), DepartmentInactiveException);
  h.state.active = true;
  const draft = await h.create.execute(createCommand);
  const command = { actor, vacancyId: draft.id };
  await h.update.execute({ ...command, slug: 'new-role', departmentId: 'operations' });
  assert.deepEqual(h.calls.slice(-5), [
    'vacancy-update',
    'department-share:operations',
    'slug',
    'save',
    'audit',
  ]);
  h.state.active = false;
  await assert.rejects(
    h.update.execute({ ...command, departmentId: 'engineering' }),
    DepartmentInactiveException
  );
  await assert.rejects(h.publish.execute(command), DepartmentInactiveException);
  assert.deepEqual(h.calls.slice(-2), ['vacancy-update', 'department-share:operations']);
  assert.deepEqual(
    h.audits.map((entry) => entry.action),
    ['VACANCY_CREATED', 'VACANCY_UPDATED']
  );
});

test('enforces lifecycle and exposes allowed published edits on both public reads', async () => {
  const h = harness();
  const draft = await h.create.execute(createCommand);
  const command = { actor, vacancyId: draft.id };
  const bySlug = { slug: draft.slug };
  await assert.rejects(h.publicGet.execute(bySlug), EntityNotFoundException);
  const published = await h.publish.execute(command);
  assert.deepEqual(h.calls.slice(-4), [
    'vacancy-update',
    'department-share:engineering',
    'save',
    'audit',
  ]);
  h.state.active = false;
  h.state.now = new Date(initialTime.getTime() + 1000);
  await assert.rejects(h.publish.execute(command), InvalidVacancyTransitionException);
  assert.deepEqual(h.calls.slice(-1), ['vacancy-update']);
  assert.equal(h.audits.length, 2);
  assert.equal((await h.get.execute(command)).updatedAt, published.updatedAt);
  await assert.rejects(
    h.update.execute({ ...command, slug: 'different-role' }),
    InvalidVacancyTransitionException
  );
  const editedDeadline = new Date(deadline.getTime() + 1000);
  const edited = await h.update.execute({
    ...command,
    title: 'Senior Engineer',
    description: 'Build services',
    closingAt: editedDeadline,
  });
  assert.deepEqual(h.calls.slice(-3), ['vacancy-update', 'save', 'audit']);
  assert.equal(edited.publishedAt, published.publishedAt);
  assert.equal(edited.status, 'PUBLISHED');
  assert.equal(edited.closingAt, editedDeadline);
  assert.equal(edited.slug, draft.slug);
  assert.equal(h.audits[2].action, 'VACANCY_UPDATED');
  assert.equal((h.audits[2].payloadBefore as { title: string }).title, draft.title);
  assert.equal((h.audits[2].payloadAfter as { title: string }).title, edited.title);

  const detail = await h.publicGet.execute({ slug: draft.slug.toUpperCase() });
  assert.deepEqual(detail.department, {
    id: 'engineering',
    name: 'engineering',
    code: 'ENGINEERING',
  });
  assert.equal(detail.description, 'Build services');
  const { items } = await h.publicList.execute({});
  assert.equal(items[0].title, 'Senior Engineer');
  for (const payload of [detail, items[0]]) {
    for (const field of [
      'createdById',
      'closedAt',
      'closedById',
      'status',
      'createdAt',
      'updatedAt',
    ]) {
      assert.equal(Object.hasOwn(payload, field), false);
    }
  }

  h.state.now = editedDeadline;
  await assert.rejects(h.publicGet.execute(bySlug), EntityNotFoundException);
  assert.deepEqual(await h.publicList.execute({}), { items: [], totalCount: 0 });
  const closed = await h.close.execute({ ...command, reason: 'Hiring complete' });
  assert.equal(closed.closedById, actor.userId);
  assert.deepEqual(h.calls.slice(-3), ['vacancy-update', 'save', 'audit']);
  assert.deepEqual(h.audits[3].payloadAfter, {
    status: 'CLOSED',
    closedById: actor.userId,
    closedAt: editedDeadline,
    reason: 'Hiring complete',
  });
  await assert.rejects(h.update.execute(command), VacancyAlreadyClosedException);
  await assert.rejects(h.close.execute(command), VacancyAlreadyClosedException);
  const archived = await h.archive.execute(command);
  assert.equal(archived.status, 'ARCHIVED');
  assert.equal(archived.closedAt, closed.closedAt);
  assert.equal(archived.closedById, closed.closedById);
  await assert.rejects(h.update.execute(command), InvalidVacancyTransitionException);
  assert.equal(h.audits.length, 5);
});

test('returns public not-found for invalid, unknown and scheduled slugs', async () => {
  const h = harness();
  const draft = await h.create.execute(createCommand);
  const count = h.calls.length;
  await assert.rejects(h.publicGet.execute({ slug: '!' }), EntityNotFoundException);
  assert.equal(h.calls.length, count);
  await assert.rejects(h.publicGet.execute({ slug: 'unknown' }), EntityNotFoundException);
  await h.publish.execute({
    actor,
    vacancyId: draft.id,
    publishedAt: new Date(initialTime.getTime() + 1000),
  });
  await assert.rejects(h.publicGet.execute({ slug: draft.slug }), EntityNotFoundException);
});

test('propagates audit failure and rolls back the saved vacancy under the unit of work', async () => {
  const h = harness();
  const draft = await h.create.execute(createCommand);
  h.state.failAudit = true;
  await assert.rejects(h.publish.execute({ actor, vacancyId: draft.id }), /audit failed/);
  const persisted = await h.get.execute({ actor, vacancyId: draft.id });
  assert.equal(persisted.status, 'DRAFT');
  assert.equal(persisted.publishedAt, null);
  assert.deepEqual(h.calls.slice(-4), [
    'vacancy-update',
    'department-share:engineering',
    'save',
    'audit',
  ]);
  assert.equal(h.audits.length, 1);
});
